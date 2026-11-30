import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createImprovementsApi } from './service.ts';
import { dispatchImprovementRoutes } from './routes.ts';

function fixture(t) {
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('alice'),('bob');");
  const migration = readFileSync(new URL('../../../schemas/core/0004_improvements.sql',import.meta.url),'utf8');
  sql.exec(migration); sql.exec(migration);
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
  }});
  const ctx = (user='alice', input, key='request-0001') => ({user, env:{DB:db},request:new Request('https://portal.test/api/improvements', {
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
 for (const method of ['list','create','detail','propose']) await assert.rejects(()=>api[method](ctx('',feedback),'unknown'),{status:401});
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
