import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createAutomaticIntakeApi,readAutomaticPolicy,receiveRuntimeFailure} from './automatic.ts';
import {createImprovementsApi} from './service.ts';
import {HttpError} from '../http.ts';

const reference={kind:'agent_run',mateId:'mate-one',taskId:'task-one',runId:'run-one'};
function fixture(t){
 const db=new TestD1('schemas/core/0004_improvements.sql'),sql=db.database;t.after(()=>sql.close());
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT);INSERT INTO users VALUES('alice','active'),('bob','active');");
 for(const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0009_improvement_executions.sql','0011_automatic_improvement_intake.sql'])sql.exec(readFileSync('schemas/core/'+file,'utf8'));
 // Match D1's serialized batches even when callers overlap on this one SQLite connection.
 const batch=db.batch.bind(db);let tail=Promise.resolve();db.batch=statements=>{const result=tail.then(()=>batch(statements));tail=result.catch(()=>{});return result;};
 const identity=async ctx=>{if(!ctx.user)throw new HttpError(401,'unauthorized');return{id:ctx.user};};
 const ctx=(input,{user='alice',key=crypto.randomUUID(),modules='["mate"]',headers={}}={})=>({user,env:{DB:db,WORKSPACE_MODULES_JSON:modules},request:new Request('https://portal.test/api/improvements/automatic-intake',{method:input?'POST':'GET',headers:{origin:'https://portal.test','content-type':'application/json','idempotency-key':key,...headers},...(input?{body:JSON.stringify(input)}:{})})});
 const api=createAutomaticIntakeApi(identity);
 const policy=(change={},options)=>api.update(ctx({enabled:true,locale:'en',baseRevision:0,confirmed:true,...change},options));
 const run=(change={})=>({id:'run-one',taskId:'task-one',attempt:1,status:'failed',releaseId:'release-one',startedAt:new Date(Date.now()-1000).toISOString(),completedAt:new Date().toISOString(),...change});
 const receive=(read=async()=>run(),ref=reference,user='alice')=>receiveRuntimeFailure(db,user,ref,read);
 const count=table=>sql.prepare(`SELECT count(*) n FROM ${table}`).get().n;
 return {db,sql,ctx,api,policy,run,receive,count,base:resolver=>createImprovementsApi({resolveCurrentUser:identity,resolveSource:resolver})};
}

test('automatic collection defaults off and isolates current user policies',async t=>{
 const f=fixture(t);assert.deepEqual(await readAutomaticPolicy(f.db,'alice'),{revision:0,enabled:false,locale:'en',enabledSince:null});
 assert.deepEqual(await f.receive(()=>{throw Error('must not read source');}),{outcome:'ignored'});
 await assert.rejects(()=>f.api.read(f.ctx(undefined,{user:''})),{status:401});
 await f.policy({locale:'zh-CN'});assert.equal((await f.api.read(f.ctx())).policy.locale,'zh-CN');
 assert.equal((await f.api.read(f.ctx(undefined,{user:'bob'}))).policy.enabled,false);
 assert.equal(f.count('improvement_signals'),0);
});

test('policy updates require confirmation, same-origin JSON, active identity and enabled Runtime',async t=>{
 const f=fixture(t);
 for(const change of [{confirmed:false},{baseRevision:-1},{locale:'fr'},{userId:'bob'}])await assert.rejects(()=>f.policy(change),{status:400});
 await assert.rejects(()=>f.policy({}, {headers:{origin:'https://evil.test'}}),{status:403});
 await assert.rejects(()=>f.policy({}, {headers:{'sec-fetch-site':'cross-site'}}),{status:403});
 await assert.rejects(()=>f.policy({}, {headers:{'content-type':'text/plain'}}),{status:415});
 await assert.rejects(()=>f.policy({}, {key:'short'}),{status:400});
 await assert.rejects(()=>f.policy({}, {modules:'[]'}),{status:409});
 f.sql.exec("UPDATE users SET status='inactive' WHERE id='alice'");await assert.rejects(()=>f.policy(),{status:409});
 assert.equal(f.count('improvement_intake_policy_events'),0);
});

test('immutable policy revisions reject stale writers and recover a lost response',async t=>{
 const f=fixture(t),key='policy-stable-key';await f.policy({}, {key});
 assert.equal((await f.policy({}, {key})).replayed,true);
 await assert.rejects(()=>f.policy({locale:'zh-CN'}, {key}),{status:409});
 await assert.rejects(()=>f.policy({enabled:false}),{status:409});
 const results=await Promise.allSettled([f.policy({baseRevision:1,enabled:false}),f.policy({baseRevision:1,locale:'zh-CN'})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(f.count('improvement_intake_policy_events'),2);
 assert.throws(()=>f.sql.exec('UPDATE improvement_intake_policy_events SET enabled=1'),/immutable/);
 assert.throws(()=>f.sql.exec('DELETE FROM improvement_intake_policy_events'),/immutable/);
 // Disabling remains possible after an installation disables the Runtime module.
 await f.policy({baseRevision:2,enabled:false},{modules:'[]'});
 assert.equal((await f.api.read(f.ctx(undefined,{modules:'[]'}))).runtimeAvailable,false);
});

test('failure intake creates one private localized report and metadata source, never execution',async t=>{
 const f=fixture(t);await f.policy({locale:'zh-CN'});
 const values=await Promise.all(Array.from({length:4},()=>f.receive(async()=>f.run({errorCode:'secret-error',prompt:'secret-prompt',summary:'secret-output'}))));
 assert.ok(values.every(value=>value.outcome==='recorded'));
 for(const table of ['improvement_signals','improvement_sources','improvement_events','improvement_runtime_receipts'])assert.equal(f.count(table),1,table);
 for(const table of ['improvement_tasks','improvement_execution_requests','improvement_delivery_events'])assert.equal(f.count(table),0,table);
 const signal=f.sql.prepare('SELECT * FROM improvement_signals').get();assert.equal(signal.author_user_id,'alice');assert.equal(signal.title,'Agent 运行失败');assert.equal(signal.status,'received');
 assert.equal(JSON.parse(signal.intake_context_json).policyRevision,1);
 const source=f.sql.prepare('SELECT * FROM improvement_sources').get();assert.equal(source.snapshot_json.includes('secret-'),false);
 assert.equal(JSON.parse(source.snapshot_json).projection,'failed_run_metadata');
 assert.equal((await f.base().list(f.ctx(undefined,{user:'bob'}))).signals.length,0);
 await assert.rejects(()=>f.base().detail(f.ctx(undefined,{user:'bob'}),signal.id),{status:404});
 assert.throws(()=>f.sql.exec('DELETE FROM improvement_runtime_receipts'),/immutable/);
 assert.equal(f.sql.prepare('PRAGMA foreign_key_check').all().length,0);
 assert.deepEqual(await f.receive(()=>{throw Error('replay must not read source');}),{outcome:'recorded'});
});

test('English policy creates English report text independently of the viewing locale',async t=>{
 const f=fixture(t);await f.policy();await f.receive();
 const signal=f.sql.prepare('SELECT title,description FROM improvement_signals').get();assert.equal(signal.title,'Agent run failed');assert.match(signal.description,/no repair or acceptance/);
});

test('disable and re-enable do not backfill failures from an older policy window',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T00:00:00Z')});
 const f=fixture(t);await f.policy();const old=f.run();t.mock.timers.tick(1000);
 await f.policy({baseRevision:1,enabled:false});t.mock.timers.tick(1000);await f.policy({baseRevision:2});
 assert.deepEqual(await f.receive(async()=>old),{outcome:'ignored'});
 assert.deepEqual(await f.receive(async()=>f.run({completedAt:new Date(Date.now()+61000).toISOString()})),{outcome:'ignored'});
 assert.equal(f.count('improvement_signals'),0);assert.deepEqual(await f.receive(),{outcome:'recorded'});
});

test('policy changes and user revocation during source lookup prevent any insert',async t=>{
 for(const revoke of ['policy','user']){
  const f=fixture(t);await f.policy();
  const result=await f.receive(async()=>{if(revoke==='policy')await f.policy({baseRevision:1,enabled:false});else f.sql.exec("UPDATE users SET status='inactive' WHERE id='alice'");return f.run();});
  assert.deepEqual(result,{outcome:'ignored'});assert.equal(f.count('improvement_signals'),0);assert.equal(f.count('improvement_runtime_receipts'),0);
 }
});

test('source faults and invalid coordinates do not create partial feedback',async t=>{
 const f=fixture(t);await f.policy();
 await assert.rejects(()=>f.receive(async()=>{throw new HttpError(404,'revoked');}),{status:404});
 for(const change of [{status:'completed'},{id:'run-other'},{taskId:'task-other'},{completedAt:'invalid'},{attempt:0}])await assert.rejects(()=>f.receive(async()=>f.run(change)),{status:502});
 assert.equal(f.count('improvement_signals'),0);
 assert.deepEqual(await f.receive(()=>{throw Error('inactive user must not read');},reference,'missing'),{outcome:'ignored'});
});

test('receipt failure rolls back signal, source and event together and allows recovery',async t=>{
 const f=fixture(t);await f.policy();
 f.sql.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON improvement_runtime_receipts BEGIN SELECT RAISE(ABORT,'injected');END;");
 await assert.rejects(()=>f.receive(),/injected/);
 for(const table of ['improvement_signals','improvement_sources','improvement_events','improvement_runtime_receipts'])assert.equal(f.count(table),0,table);
 f.sql.exec('DROP TRIGGER fail_receipt');assert.deepEqual(await f.receive(),{outcome:'recorded'});
});

test('manually attached run suppresses automatic duplicates including a concurrent source attach',async t=>{
 const f=fixture(t);await f.policy();const api=f.base(async()=>({title:'Run',content:'Manually inspected metadata'}));
 const signal=(await api.create(f.ctx({title:'Existing failure',description:'Already reported.'}))).signal;
 const result=await f.receive(async()=>{await api.attachSource(f.ctx(reference),signal.id);return f.run();});
 assert.deepEqual(result,{outcome:'ignored'});assert.equal(f.count('improvement_signals'),1);assert.equal(f.count('improvement_runtime_receipts'),0);
});

test('automatic snapshot uses the same metadata projection and rechecks access on every read',async t=>{
 const f=fixture(t);await f.policy();const run=f.run();await f.receive(async()=>run);
 const source=f.sql.prepare('SELECT id,signal_id FROM improvement_sources').get();let revoked=false,extra='first-private-error';
 const api=f.base(async()=>{if(revoked)throw new HttpError(404,'revoked');return{title:run.id,content:JSON.stringify({...run,errorCode:extra})};});
 assert.equal((await api.readSource(f.ctx(),source.signal_id,source.id)).changed,false);
 extra='changed-private-error';const result=await api.readSource(f.ctx(),source.signal_id,source.id);assert.equal(result.changed,false);assert.equal(JSON.stringify(result).includes(extra),false);
 revoked=true;await assert.rejects(()=>api.readSource(f.ctx(),source.signal_id,source.id),{status:404});
});

test('Portal automatic route resolves the current Auth session and binds policy ownership',async t=>{
 const {readdirSync}=await import('node:fs');const {dispatchImprovementRoutes}=await import('./routes.ts');
 const db=new TestD1('schemas/core/0001_initial.sql');t.after(()=>db.database.close());
 for(const file of readdirSync('schemas/core').filter(name=>name.endsWith('.sql')&&!name.startsWith('0001')).sort())db.database.exec(readFileSync('schemas/core/'+file,'utf8'));
 db.database.exec("INSERT INTO teams(id,name,slug) VALUES('team-ai-adoption','Synthetic','synthetic')");
 const native=globalThis.fetch;t.after(()=>globalThis.fetch=native);let user='route-alice';
 globalThis.fetch=async url=>{assert.equal(String(url),'https://auth.synthetic.test/auth/session');return Response.json({authenticated:true,user:{id:user,email:user+'@synthetic.test',name:user,role:'member'}});};
 const context=(input,cookie='workspace_session=synthetic')=>({env:{DB:db,AUTH_WORKER_URL:'https://auth.synthetic.test',WORKSPACE_MODULES_JSON:'["mate"]'},request:new Request('https://portal.test/api/improvements/automatic-intake',{method:input?'POST':'GET',headers:{cookie,origin:'https://portal.test','content-type':'application/json','idempotency-key':crypto.randomUUID()},...(input?{body:JSON.stringify(input)}:{})})});
 const route=ctx=>dispatchImprovementRoutes(ctx,{},'improvements/automatic-intake');
 await assert.rejects(()=>route(context(undefined,'')),{status:401});
 const first=await route(context({enabled:true,locale:'en',baseRevision:0,confirmed:true}));assert.equal(first.status,200);assert.equal(first.headers.get('cache-control'),'private, no-store');
 assert.equal((await first.json()).policy.enabled,true);
 assert.equal(db.database.prepare('SELECT user_id FROM improvement_intake_policy_events').get().user_id,'route-alice');
 assert.equal(db.database.prepare('SELECT user_id FROM improvement_auth_subjects WHERE auth_subject=?').get('route-alice').user_id,'route-alice');
 user='route-bob';assert.equal((await (await route(context())).json()).policy.enabled,false);
 user='route-alice';db.database.exec("UPDATE users SET status='disabled' WHERE id='route-alice'");await assert.rejects(()=>route(context()),{status:403});
 assert.equal(db.database.prepare('PRAGMA foreign_key_check').all().length,0);
});
