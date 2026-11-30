import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createImprovementsApi } from './service.ts';
import { dispatchImprovementRoutes } from './routes.ts';

function fixture(t, overrides = {}) {
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('alice'),('bob');");
  const migration = readFileSync(new URL('../../../schemas/core/0004_improvements.sql',import.meta.url),'utf8');
  sql.exec(migration); sql.exec(migration);
  sql.exec(readFileSync(new URL('../../../schemas/core/0005_improvement_sources.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../../../schemas/core/0006_improvement_intake_merges.sql',import.meta.url),'utf8'));
  const db = {
    prepare(query) {
      return { bind(...args) {
        return { async first() { return sql.prepare(query).get(...args) ?? null; },
          async all() { return {results:sql.prepare(query).all(...args)}; },
          async run() { return sql.prepare(query).run(...args); }
        };
      }};
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try { const result=[]; for (const statement of statements) result.push(await statement.run()); sql.exec('COMMIT'); return result; }
      catch(e) { sql.exec('ROLLBACK'); throw e; }
    }
  };
  const api = createImprovementsApi({ async resolveCurrentUser(context) {
    if (!context.user) throw Object.assign(new Error('unauthorized'),{status:401});
    return {id:context.user};
  }, ...overrides });
  const ctx = (user='alice', input, key='request-0001') => ({user, env:{DB:db,WORKSPACE_MODULES_JSON:'["discussions","mate"]'},request:new Request('https://portal.test/api/improvements', {
    method:input===undefined?'GET':'POST', headers:{'content-type':'application/json','idempotency-key':key},
    ...(input===undefined?{}:{body:JSON.stringify(input)})
  })});
  return {sql,api,ctx,db};
}
const feedback={title:'Ownership status fails',description:'Opening Studio shows an error before any transfer.'};
const proposal={objective:'Correct ownership request loading',acceptanceCriteria:'Fresh accounts see an empty state; failed requests retain a retry action.'};

test('feedback persists with a draft task and ordered provenance; retries do not duplicate records',async t=>{
 const {api,ctx,sql}=fixture(t);
 const {signal,replayed}=await api.create(ctx('alice',feedback)); assert.equal(replayed,false);
 const retry=await api.create(ctx('alice',feedback)); assert.equal(retry.signal.id,signal.id); assert.equal(retry.replayed,true);
 const first=await api.propose(ctx('alice',proposal),signal.id); assert.equal(first.task.status,'draft');
 assert.equal((await api.propose(ctx('alice',proposal),signal.id)).replayed,true);
 const detail=await api.detail(ctx(),signal.id); assert.equal(detail.signal.status,'proposed');
 assert.deepEqual(detail.events.map(e=>e.kind),['signal.received','task.proposed']);
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_tasks').get().n,1);
});
test('authors cannot list, read or propose against another author feedback',async t=>{
 const {api,ctx}=fixture(t); const {signal}=await api.create(ctx('alice',feedback));
 assert.equal((await api.list(ctx('bob'))).signals.length,0);
 await assert.rejects(()=>api.detail(ctx('bob'),signal.id),{status:404});
 await assert.rejects(()=>api.propose(ctx('bob',proposal),signal.id),{status:404});
 assert.equal((await api.detail(ctx(),signal.id)).signal.status,'received');
});
test('authentication is required before all operations',async t=>{
 const {api,ctx}=fixture(t);
 for (const method of ['list','create','detail','propose','attachSource','readSource','merge']) await assert.rejects(()=>api[method](ctx('',feedback),'unknown'),{status:401});
});
test('idempotency key conflicts preserve original content; keys are author scoped',async t=>{
 const {api,ctx}=fixture(t); await api.create(ctx('alice',feedback));
 await assert.rejects(()=>api.create(ctx('alice',{...feedback,title:'Changed'})),{status:409});
 assert.equal((await api.list(ctx())).signals[0].title,feedback.title);
 assert.equal((await api.create(ctx('bob',feedback))).replayed,false);
});
test('a conflicting proposal cannot replace the draft or append audit events',async t=>{
 const {api,ctx}=fixture(t); const {signal}=await api.create(ctx('alice',feedback)); await api.propose(ctx('alice',proposal),signal.id);
 await assert.rejects(()=>api.propose(ctx('alice',{...proposal,objective:'Delete everything'}),signal.id),{status:409});
 const detail=await api.detail(ctx(),signal.id); assert.equal(detail.task.objective,proposal.objective); assert.equal(detail.events.length,2);
});
test('malformed, oversized or privilege-bearing submissions are rejected',async t=>{
 const {api,ctx}=fixture(t);
 for (const input of [null,[],{}, {...feedback,title:' '},{...feedback,authorUserId:'bob'},{...feedback,status:'released'},{...feedback,subjectType:'secret'},{...feedback,subjectType:'app'}]) {
   await assert.rejects(()=>api.create(ctx('alice',input)),{status:400});
 }
 await assert.rejects(()=>api.create(ctx('alice',feedback,'short')),{status:400});
 await assert.rejects(()=>api.create(ctx('alice',{...feedback,description:'a'.repeat(40000)})),{status:413});
 const malformed=ctx();malformed.request=new Request('https://portal.test',{method:'POST',headers:{'content-type':'application/json','idempotency-key':'request-0001'},body:'{'});
 await assert.rejects(()=>api.create(malformed),{status:400});
 assert.equal((await api.list(ctx())).signals.length,0);
});
test('subject references remain opaque and never reveal referenced resources',async t=>{
 const {api,ctx}=fixture(t);const {signal}=await api.create(ctx('alice',{...feedback,subjectType:'app',subjectId:'private-app'}));
 const detail=await api.detail(ctx(),signal.id); assert.equal(detail.signal.subjectId,'private-app');
 assert.equal(Object.hasOwn(detail,'app'),false); assert.equal(detail.task,null);
});
test('audit failure rolls back signal creation',async t=>{
 const {api,ctx,sql}=fixture(t);
 sql.exec("CREATE TRIGGER reject_event BEFORE INSERT ON improvement_events BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
 await assert.rejects(()=>api.create(ctx('alice',feedback)),/audit unavailable/);
 assert.equal((await api.list(ctx())).signals.length,0);
});
test('proposal audit failure rolls back both task and signal status',async t=>{
 const {api,ctx,sql}=fixture(t);const {signal}=await api.create(ctx('alice',feedback));
 sql.exec("CREATE TRIGGER reject_proposal BEFORE INSERT ON improvement_events WHEN NEW.kind='task.proposed' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
 await assert.rejects(()=>api.propose(ctx('alice',proposal),signal.id),/audit unavailable/);
 const detail=await api.detail(ctx(),signal.id); assert.equal(detail.task,null);assert.equal(detail.signal.status,'received');
});
test('routes distinguish creation from replay and disable caching of private feedback',async t=>{
 const {api,ctx}=fixture(t);const services={improvementsApi:api};
 const created=await dispatchImprovementRoutes(ctx('alice',feedback),services,'improvements');assert.equal(created.status,201);
 assert.equal(created.headers.get('cache-control'),'no-store');
 const {signal}=await created.json();
 assert.equal((await dispatchImprovementRoutes(ctx('alice',feedback),services,'improvements')).status,200);
 assert.equal((await dispatchImprovementRoutes(ctx('alice',proposal),services,`improvements/${signal.id}/proposal`)).status,201);
 assert.equal((await dispatchImprovementRoutes(ctx(),services,`improvements/${signal.id}`)).status,200);
 assert.equal(await dispatchImprovementRoutes(ctx(),services,'other'),undefined);
});
test('stable keyset pagination neither loses tied timestamps nor accepts another author cursor',async t=>{
 const {api,ctx,sql}=fixture(t);
 const insert=sql.prepare('INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at) VALUES(?,?,?,?,?,?,?,?)');
 for(let i=0;i<102;i++) insert.run(String(i).padStart(3,'0'),'alice',`key-${i}`,'Title','Description','workspace','current','2026-11-30T00:00:00Z');
 const page1=await api.list(ctx());assert.equal(page1.signals.length,100);assert.ok(page1.nextCursor);
 const context=ctx();context.request=new Request(`https://portal.test/api/improvements?before=${page1.nextCursor}`);
 const page2=await api.list(context);assert.equal(page2.signals.length,2);assert.equal(page2.nextCursor,null);
 assert.equal(new Set([...page1.signals,...page2.signals].map(s=>s.id)).size,102);
 context.user='bob';await assert.rejects(()=>api.list(context),{status:404});
});

test('source attachment is private, deduplicated and preserves original provenance across edits',async t=>{
 let content='Original post'; const seen=[];
 const {api,ctx,sql}=fixture(t,{resolveSource:async(context,ref)=>{seen.push({user:context.user,ref});return{title:'Forum title',content};}});
 const {signal}=await api.create(ctx('alice',feedback));const ref={kind:'forum_topic',topicId:'topic-one'};
 const first=await api.attachSource(ctx('alice',ref),signal.id);assert.equal(first.replayed,false);
 content='Edited post';const replay=await api.attachSource(ctx('alice',ref),signal.id);assert.equal(replay.replayed,true);assert.equal(replay.source.id,first.source.id);
 const detail=await api.detail(ctx(),signal.id);assert.equal(detail.sources.length,1);assert.equal(detail.events.filter(e=>e.kind==='source.attached').length,1);
 assert.equal(JSON.stringify(detail).includes('Original post'),false);
 const source=await api.readSource(ctx(),signal.id,first.source.id);assert.equal(source.snapshot.content,'Original post');assert.equal(source.changed,true);
 assert.equal(source.snapshot.sha256.length,64);assert.deepEqual(seen[0],{user:'alice',ref});
 await assert.rejects(()=>api.readSource(ctx('bob'),signal.id,first.source.id),{status:404});
 await assert.rejects(()=>api.attachSource(ctx('bob',ref),signal.id),{status:404});
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_sources').get().n,1);
});
test('revoked sources never expose stored snapshots and unavailable sources do not get attached',async t=>{
 let allowed=true; const {api,ctx}=fixture(t,{resolveSource:async()=>{if(!allowed)throw Object.assign(new Error('not found'),{status:404});return{title:'Private',content:'private source content'};}});
 const {signal}=await api.create(ctx('alice',feedback));const ref={kind:'forum_topic',topicId:'topic-one'};
 const {source}=await api.attachSource(ctx('alice',ref),signal.id);allowed=false;
 await assert.rejects(()=>api.readSource(ctx(),signal.id,source.id),{status:404});
 await assert.rejects(()=>api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic-two'}),signal.id),{status:404});
 assert.equal((await api.detail(ctx(),signal.id)).sources.length,1);
});
test('one author can consolidate distinct sources but cannot link a source to two reports; other authors remain independent',async t=>{
 const {api,ctx}=fixture(t,{resolveSource:async()=>({title:'Post',content:'Text'})});
 const a=(await api.create(ctx('alice',feedback))).signal;
 const b=(await api.create(ctx('alice',feedback,'another-key'))).signal;
 const c=(await api.create(ctx('bob',feedback))).signal;
 const ref={kind:'forum_topic',topicId:'topic-one'};
 await api.attachSource(ctx('alice',ref),a.id);
 await api.attachSource(ctx('alice',{kind:'agent_run',mateId:'mate-one',taskId:'task-one',runId:'run-one'}),a.id);
 await assert.rejects(()=>api.attachSource(ctx('alice',ref),b.id),{status:409});
 assert.equal((await api.detail(ctx(),b.id)).sources.length,0);
 assert.equal((await api.detail(ctx(),a.id)).sources.length,2);
 assert.equal((await api.attachSource(ctx('bob',ref),c.id)).replayed,false);
});
test('source validation rejects privilege fields and arbitrary URLs before resolving; snapshots are bounded',async t=>{
 let calls=0;const {api,ctx}=fixture(t,{resolveSource:async()=>{calls++;return{title:'T'.repeat(200),content:'C'.repeat(9000)};}});
 const {signal}=await api.create(ctx('alice',feedback));
 for(const ref of [{kind:'forum_topic',topicId:'https://evil.test'},{kind:'forum_topic',topicId:'topic',userId:'bob'},{kind:'agent_run',mateId:'mate',taskId:'task'},{kind:'other'},{}]) await assert.rejects(()=>api.attachSource(ctx('alice',ref),signal.id),{status:400});
 assert.equal(calls,0);
 const {source}=await api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic'}),signal.id);
 const result=await api.readSource(ctx(),signal.id,source.id);assert.equal(result.snapshot.title.length,160);assert.equal(result.snapshot.content.length,8000);assert.equal(result.snapshot.truncated,true);
});
test('source cap is atomic and retries at the cap still resolve the original attachment',async t=>{
 const {api,ctx}=fixture(t,{resolveSource:async()=>({title:'Post',content:'Text'})});const {signal}=await api.create(ctx('alice',feedback));
 for(let i=0;i<20;i++)await api.attachSource(ctx('alice',{kind:'forum_topic',topicId:`topic-${i}`}),signal.id);
 await assert.rejects(()=>api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic-extra'}),signal.id),{status:409});
 assert.equal((await api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic-0'}),signal.id)).replayed,true);
 assert.equal((await api.detail(ctx(),signal.id)).sources.length,20);
});
test('source routes use replay status and never cache source snapshots',async t=>{
 const {api,ctx}=fixture(t,{resolveSource:async()=>({title:'Post',content:'Text'})});const services={improvementsApi:api};const {signal}=await api.create(ctx('alice',feedback));const ref={kind:'forum_topic',topicId:'topic-one'};
 const path=`improvements/${signal.id}/sources`;const first=await dispatchImprovementRoutes(ctx('alice',ref),services,path);assert.equal(first.status,201);
 const {source}=await first.json();assert.equal((await dispatchImprovementRoutes(ctx('alice',ref),services,path)).status,200);
 const read=await dispatchImprovementRoutes(ctx(),services,`${path}/${source.id}`);assert.equal(read.headers.get('cache-control'),'no-store');assert.equal((await read.json()).snapshot.content,'Text');
});
test('disabling a source module blocks attachment and snapshot reads before contacting that source',async t=>{
 let calls=0;const {api,ctx}=fixture(t,{resolveSource:async()=>{calls++;return{title:'Post',content:'Text'};}});
 const {signal}=await api.create(ctx('alice',feedback));const ref={kind:'forum_topic',topicId:'topic-one'};const {source}=await api.attachSource(ctx('alice',ref),signal.id);
 const disabled=ctx('alice',ref);disabled.env.WORKSPACE_MODULES_JSON='[]';
 await assert.rejects(()=>api.attachSource(disabled,signal.id),{status:404});
 await assert.rejects(()=>api.readSource(disabled,signal.id,source.id),{status:404});
 assert.equal(calls,1);
});

test('merge preserves original reports, drafts and sources while groups follow one canonical root',async t=>{
 const {api,ctx}=fixture(t,{resolveSource:async()=>({title:'Source',content:'Evidence'})});
 const a=(await api.create(ctx('alice',feedback,'merge-key-a'))).signal;
 const b=(await api.create(ctx('alice',feedback,'merge-key-b'))).signal;
 const c=(await api.create(ctx('alice',feedback,'merge-key-c'))).signal;
 await api.propose(ctx('alice',proposal),a.id);
 const {source}=await api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic-one'}),a.id);
 const first=await api.merge(ctx('alice',{targetId:b.id,reason:'Same underlying failure'}),a.id);assert.equal(first.replayed,false);
 assert.equal((await api.merge(ctx('alice',{targetId:b.id,reason:'Same underlying failure'}),a.id)).replayed,true);
 await api.merge(ctx('alice',{targetId:c.id,reason:'Consolidate the group'}),b.id);
 const original=await api.detail(ctx(),a.id);assert.equal(original.signal.mergedInto,c.id);assert.equal(original.merge.originalTargetId,b.id);
 assert.equal(original.task.objective,proposal.objective);assert.equal(original.sources[0].id,source.id);
 assert.equal((await api.readSource(ctx(),a.id,source.id)).snapshot.content,'Evidence');
 assert.equal((await api.detail(ctx(),c.id)).mergedReports.length,2);
 assert.equal((await api.detail(ctx(),b.id)).mergedReports.length,0);
 assert.equal((await api.merge(ctx('alice',{targetId:b.id,reason:'Same underlying failure'}),a.id)).merge.targetId,c.id);
});
test('merge rejects cross-user targets, cycles, self merges and changed retries without losing reports',async t=>{
 const {api,ctx}=fixture(t);const a=(await api.create(ctx('alice',feedback))).signal;
 const b=(await api.create(ctx('alice',feedback,'second-key'))).signal;
 const other=(await api.create(ctx('bob',feedback))).signal;
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:other.id,reason:'Duplicate'}),a.id),{status:404});
 await assert.rejects(()=>api.merge(ctx('bob',{targetId:b.id,reason:'Duplicate'}),a.id),{status:404});
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:a.id,reason:'Duplicate'}),a.id),{status:400});
 await api.merge(ctx('alice',{targetId:b.id,reason:'Duplicate'}),a.id);
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:a.id,reason:'Reverse'}),b.id),{status:409});
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:b.id,reason:'Changed'}),a.id),{status:409});
 await assert.rejects(()=>api.propose(ctx('alice',proposal),a.id),{status:409});
 await assert.rejects(()=>api.attachSource(ctx('alice',{kind:'forum_topic',topicId:'topic-one'}),a.id),{status:409});
 assert.equal((await api.list(ctx())).signals.length,2);
});
test('merge transaction rollback leaves both existing group links and new source intact',async t=>{
 const {api,ctx,sql}=fixture(t);const a=(await api.create(ctx('alice',feedback,'roll-key-a'))).signal;
 const b=(await api.create(ctx('alice',feedback,'roll-key-b'))).signal;
 const c=(await api.create(ctx('alice',feedback,'roll-key-c'))).signal;
 await api.merge(ctx('alice',{targetId:b.id,reason:'Duplicate'}),a.id);
 sql.exec("CREATE TRIGGER reject_merge_update BEFORE UPDATE ON improvement_merges BEGIN SELECT RAISE(ABORT,'merge storage failure'); END;");
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:c.id,reason:'Duplicate'}),b.id),/merge storage failure/);
 assert.equal((await api.detail(ctx(),a.id)).signal.mergedInto,b.id);
 assert.equal((await api.detail(ctx(),b.id)).signal.mergedInto,null);
});
test('merges enforce the 100-report group limit and root state atomically',async t=>{
 const {api,ctx,sql,db}=fixture(t);const root=(await api.create(ctx('alice',feedback,'group-root'))).signal;
 for(let i=0;i<99;i++){const other=(await api.create(ctx('alice',feedback,`group-${String(i).padStart(4,'0')}`))).signal;await api.merge(ctx('alice',{targetId:root.id,reason:'Duplicate'}),other.id);}
 const extra=(await api.create(ctx('alice',feedback,'extra-key'))).signal;
 await assert.rejects(()=>api.merge(ctx('alice',{targetId:root.id,reason:'Duplicate'}),extra.id),{status:409});
 assert.equal((await api.detail(ctx(),root.id)).mergedReports.length,99);
 const target=(await api.create(ctx('alice',feedback,'race-target'))).signal;
 const batch=db.batch;let intercept=true;
 db.batch=async statements=>{if(intercept){intercept=false;sql.prepare('INSERT INTO improvement_merges(id,source_signal_id,target_signal_id,original_target_id,author_user_id,reason,created_at) VALUES(?,?,?,?,?,?,?)').run(crypto.randomUUID(),extra.id,target.id,target.id,'alice','Concurrent merge',new Date().toISOString());}return batch(statements);};
 await assert.rejects(()=>api.propose(ctx('alice',proposal),extra.id),{status:409});
 assert.equal((await api.detail(ctx(),extra.id)).task,null);
});
