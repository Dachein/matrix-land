import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {HttpError} from '../http.ts';
import {createImprovementsApi} from './service.ts';
import {createImprovementVerificationApi} from './verification.ts';
import {executeVerificationRequest,readVerificationResult} from '../../../workers/mcp/src/verification/requests.ts';

const suite=(expected=2)=>({cases:[{id:'increment',criterion:'Increment returns the next integer',request:{method:'POST',path:'/increment',json:{value:1}},expected:{status:200,json:{value:expected}}}]});
const candidate=(value=2)=>({summary:'Increment handler',entrypoint:'index.js',modules:[{name:'index.js',source:`export default {fetch(){return Response.json({value:${value}})}}`}]});
async function fixture(t){
 const db=new TestD1('schemas/core/0004_improvements.sql'),sql=db.database;t.after(()=>sql.close());
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active');INSERT INTO users(id) VALUES('alice'),('bob');");
 for(const name of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0012_improvement_verifications.sql'])sql.exec(readFileSync('schemas/core/'+name,'utf8'));
 const deps={resolveCurrentUser:async context=>{if(!context.user)throw new HttpError(401,'not_authenticated');return{id:context.user};},enabled:()=>true};
 const api=createImprovementVerificationApi(deps),base=createImprovementsApi(deps);
 const ctx=(input,{user='alice',key=crypto.randomUUID(),query=''}={})=>({user,env:{DB:db},request:new Request('https://portal.test/api/improvements'+query,{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key},...(input?{body:JSON.stringify(input)}:{})})});
 const create=async(user='alice')=>{const signal=(await base.create(ctx({title:'Increment bug',description:'Expected the next integer'},{user}))).signal;await base.propose(ctx({objective:'Fix increment',acceptanceCriteria:'Input 1 produces 2'},{user}),signal.id);return signal;};
 const signal=await create();
 const publish=(revision=0,expected=2,options)=>api.publishSuite(ctx({baseRevision:revision,suite:suite(expected),confirmed:true},options),signal.id);
 const submit=(value=2,options)=>api.submitCandidate(ctx({candidate:candidate(value)},options),signal.id);
 const reserve=(suiteId,candidateId,options)=>api.reserve(ctx({suiteId,candidateId,confirmed:true},options),signal.id);
 const prepare=async()=>{const s=await publish(),c=await submit();return(await reserve(s.suite.id,c.candidate.id)).request;};
 return{db,sql,deps,api,base,ctx,signal,create,publish,submit,reserve,prepare};
}
const loader=(json={value:2})=>({load(){return{getEntrypoint(){return{fetch:async()=>Response.json(json)}}}}});

test('confirmed cases and candidates are immutable; results pin exact inputs, not latest revisions',async t=>{
 const f=await fixture(t),request=await f.prepare();await f.publish(1,3);
 const result=await executeVerificationRequest(f.db,loader(), 'alice',request.id);
 assert.equal(result.state,'passed');assert.equal(result.suite.revision,1);assert.equal(result.result.checks[0].actualJson.value,2);
 let calls=0;await executeVerificationRequest(f.db,{load(){calls++;throw Error('must not rerun')}},'alice',request.id);assert.equal(calls,0);
 const view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.currentSuite.revision,2);assert.equal(view.requests[0].outcome,'passed');assert.equal(view.candidates[0].sha256,result.candidate.sha256);
 const artifact=await f.api.artifact(f.ctx(),f.signal.id,'candidate',request.candidateId);assert.equal(artifact.candidate.modules[0].source,candidate().modules[0].source);
 for(const table of ['suites','candidates','requests','results']){
  assert.throws(()=>f.sql.exec(`DELETE FROM improvement_verification_${table}`),/improvement_verification_immutable/);
  const column=table==='requests'?'expires_at':table==='results'?'result_json':'input_json';assert.throws(()=>f.sql.exec(`UPDATE improvement_verification_${table} SET ${column}='changed'`),/improvement_verification_immutable/);
 }
 assert.equal(f.sql.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('anonymous, foreign and inactive owners cannot read artifacts, reserve or run',async t=>{
 const f=await fixture(t),request=await f.prepare();
 for(const [user,status] of [['',401],['bob',404]]){
  for(const method of ['read','publishSuite','submitCandidate','reserve'])await assert.rejects(()=>f.api[method](f.ctx(undefined,{user}),f.signal.id),{status});
  await assert.rejects(()=>f.api.artifact(f.ctx(undefined,{user}),f.signal.id,'candidate',request.candidateId),{status});
 }
 await assert.rejects(()=>executeVerificationRequest(f.db,loader(),'bob',request.id),{status:404});
 f.sql.exec("UPDATE users SET status='inactive' WHERE id='alice'");
 await assert.rejects(()=>executeVerificationRequest(f.db,loader(),'alice',request.id),{status:404});
 await assert.rejects(()=>f.api.read(f.ctx(),f.signal.id),{status:404});
});

test('Agents cannot approve cases or execution, and a disabled runner cannot impose new cases',async t=>{
 const f=await fixture(t),agent=createImprovementVerificationApi({...f.deps,intake:{kind:'mcp',context:{clientId:'test-client'}}});
 const c=await agent.submitCandidate(f.ctx({candidate:candidate()}),f.signal.id);assert.equal(c.candidate.actorKind,'mcp');
 await assert.rejects(()=>agent.publishSuite(f.ctx({baseRevision:0,suite:suite(),confirmed:true}),f.signal.id),{status:403});
 const s=await f.publish();await assert.rejects(()=>agent.reserve(f.ctx({suiteId:s.suite.id,candidateId:c.candidate.id,confirmed:true}),f.signal.id),{status:403});
 const disabled=createImprovementVerificationApi({resolveCurrentUser:f.deps.resolveCurrentUser});
 await assert.rejects(()=>disabled.publishSuite(f.ctx({baseRevision:1,suite:suite(3),confirmed:true}),f.signal.id),{status:503,message:'verification_not_configured'});
 assert.equal((await disabled.read(f.ctx(),f.signal.id)).currentSuite.revision,1);
 await assert.rejects(()=>disabled.reserve(f.ctx({suiteId:s.suite.id,candidateId:c.candidate.id,confirmed:true}),f.signal.id),{status:503});
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_requests').get().n,0);
});

test('idempotency and concurrent suite heads preserve one version and fixed reservations',async t=>{
 const f=await fixture(t),key={key:'stable-suite'};const first=await f.publish(0,2,key);
 assert.equal((await f.publish(0,2,key)).suite.id,first.suite.id);await assert.rejects(()=>f.publish(0,3,key),{status:409});
 const heads=await Promise.allSettled([f.publish(1,3),f.publish(1,4)]);assert.equal(heads.filter(r=>r.status==='fulfilled').length,1);
 const c=await f.submit(2,{key:'stable-candidate'});assert.equal((await f.submit(2,{key:'stable-candidate'})).candidate.id,c.candidate.id);await assert.rejects(()=>f.submit(3,{key:'stable-candidate'}),{status:409});
 await assert.rejects(()=>f.reserve(first.suite.id,c.candidate.id),{status:409});
 const current=(await f.api.read(f.ctx(),f.signal.id)).currentSuite;
 const run=await f.reserve(current.id,c.candidate.id,{key:'stable-request'});await f.publish(2,5);
 assert.equal((await f.reserve(current.id,c.candidate.id,{key:'stable-request'})).request.id,run.request.id);
 await assert.rejects(()=>f.reserve(first.suite.id,c.candidate.id,{key:'stable-request'}),{status:409});
});

test('cross-task inputs fail at both service and foreign key boundaries',async t=>{
 const f=await fixture(t),s=await f.publish(),c=await f.submit(),other=await f.create();
 await assert.rejects(()=>f.api.reserve(f.ctx({suiteId:s.suite.id,candidateId:c.candidate.id,confirmed:true}),other.id),{status:409});
 const otherTask=f.sql.prepare('SELECT id FROM improvement_tasks WHERE signal_id=?').get(other.id).id;
 assert.throws(()=>f.sql.prepare(`INSERT INTO improvement_verification_requests VALUES(?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(),otherTask,other.id,'alice',s.suite.id,c.candidate.id,'cross-task','2026-01-01','2026-01-02'),/FOREIGN KEY/);
 await assert.rejects(()=>f.api.artifact(f.ctx(),other.id,'suite',s.suite.id),{status:404});
 await assert.rejects(()=>f.api.read(f.ctx(undefined,{query:'?candidateBefore='+c.candidate.id}),other.id),{status:400});
});

test('concurrent execution claims run once; failed checks remain failures and cannot self-accept',async t=>{
 const f=await fixture(t),r=await f.prepare();let calls=0,release,ready;const started=new Promise(resolve=>ready=resolve);
 const slow={load(){calls++;return{getEntrypoint(){return{fetch(){ready();return new Promise(resolve=>release=resolve)}}}}}};
 const first=executeVerificationRequest(f.db,slow,'alice',r.id);await started;
 const duplicate=await executeVerificationRequest(f.db,loader(),'alice',r.id);assert.equal(duplicate.state,'running');assert.equal(duplicate.result,null);
 release(Response.json({passed:true}));const result=await first;assert.equal(calls,1);assert.equal(result.state,'failed');assert.equal(result.result.checks[0].reason,'body_mismatch');
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_results').get().n,1);
 assert.equal(f.sql.prepare('SELECT status FROM improvement_tasks').get().status,'draft');
});

test('lease recovery fences an earlier worker and caps attempts; expired reservations never execute',async t=>{
 const f=await fixture(t),r=await f.prepare();let release,ready;const started=new Promise(resolve=>ready=resolve);
 const first=executeVerificationRequest(f.db,{load(){return{getEntrypoint(){return{fetch(){ready();return new Promise(resolve=>release=resolve)}}}}}},'alice',r.id);await started;
 f.sql.exec("UPDATE improvement_verification_leases SET lease_until='2000-01-01T00:00:00.000Z'");
 const replacement=await executeVerificationRequest(f.db,loader({value:3}),'alice',r.id);assert.equal(replacement.state,'failed');
 release(Response.json({value:2}));assert.equal((await first).state,'failed');assert.equal((await readVerificationResult(f.db,'alice',r.id)).result.checks[0].actualJson.value,3);
 assert.equal(f.sql.prepare('SELECT attempts FROM improvement_verification_leases').get().attempts,2);
 const s=(await f.api.read(f.ctx(),f.signal.id)).currentSuite,c=await f.submit();const next=(await f.reserve(s.id,c.candidate.id)).request;
 f.sql.prepare('INSERT INTO improvement_verification_leases VALUES(?,?,?,3)').run(next.id,'old','2000-01-01T00:00:00.000Z');
 let calls=0;assert.equal((await executeVerificationRequest(f.db,{load(){calls++;}},'alice',next.id)).state,'exhausted');assert.equal(calls,0);
 t.mock.timers.enable({apis:['Date'],now:Date.now()+660000});assert.equal((await executeVerificationRequest(f.db,{load(){calls++;}},'alice',next.id)).state,'expired');assert.equal(calls,0);
});

test('active reservations block merging; completion releases merge guard and preserves history',async t=>{
 const f=await fixture(t),r=await f.prepare(),target=await f.create();
 await assert.rejects(()=>f.base.merge(f.ctx({targetId:target.id,reason:'Same issue'}),f.signal.id),{status:409,message:'improvement_verification_active'});
 await executeVerificationRequest(f.db,loader(),'alice',r.id);await f.base.merge(f.ctx({targetId:target.id,reason:'Same issue'}),f.signal.id);
 assert.equal((await f.api.read(f.ctx(),f.signal.id)).readOnly,true);
 await assert.rejects(()=>f.submit(),{status:409});await assert.rejects(()=>f.publish(1),{status:409});
 assert.equal((await readVerificationResult(f.db,'alice',r.id)).state,'passed');
});

test('one pending reservation per user and ten per day bound repeated execution',async t=>{
 const f=await fixture(t),s=await f.publish(),c=await f.submit();const first=(await f.reserve(s.suite.id,c.candidate.id)).request;
 await assert.rejects(()=>f.reserve(s.suite.id,c.candidate.id),{status:409});await executeVerificationRequest(f.db,loader(),'alice',first.id);
 for(let i=1;i<10;i++){const r=(await f.reserve(s.suite.id,c.candidate.id)).request;await executeVerificationRequest(f.db,loader(),'alice',r.id);}
 await assert.rejects(()=>f.reserve(s.suite.id,c.candidate.id),{status:409});assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_requests').get().n,10);
});

test('malformed inputs, missing confirmations and oversized bodies leave no artifacts',async t=>{
 const f=await fixture(t);
 for(const input of [{baseRevision:0,suite:suite()},{baseRevision:0,suite:suite(),confirmed:true,owner:'bob'}])await assert.rejects(()=>f.api.publishSuite(f.ctx(input),f.signal.id),{status:400});
 await assert.rejects(()=>f.api.submitCandidate(f.ctx({candidate:{...candidate(),env:{SECRET:'no'}}}),f.signal.id),{status:400});
 await assert.rejects(()=>f.api.submitCandidate(f.ctx({candidate:{...candidate(),summary:'x'.repeat(1400000)}}),f.signal.id),{status:413});
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_candidates').get().n,0);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_suites').get().n,0);
});

test('history pagination retains all versions and bundles without leaking source in listings',async t=>{
 const f=await fixture(t);for(let i=0;i<23;i++){await f.publish(i,i);await f.submit(i);}
 const first=await f.api.read(f.ctx(),f.signal.id);assert.equal(first.suites.length,20);assert.equal(first.candidates.length,20);assert.equal(JSON.stringify(first.candidates).includes('Response.json'),false);
 const next=await f.api.read(f.ctx(undefined,{query:`?suiteBefore=${first.suiteBefore}&candidateBefore=${first.candidateBefore}`}),f.signal.id);
 assert.equal(next.suites.length,3);assert.equal(next.candidates.length,3);assert.equal(next.currentSuite.revision,23);assert.equal(next.suiteBefore,null);assert.equal(next.candidateBefore,null);
 assert.equal(new Set([...first.candidates,...next.candidates].map(c=>c.id)).size,23);
});

test('account revocation during execution prevents recording a result',async t=>{
 const f=await fixture(t),r=await f.prepare();let release,ready;const started=new Promise(resolve=>ready=resolve);
 const pending=executeVerificationRequest(f.db,{load(){return{getEntrypoint(){return{fetch(){ready();return new Promise(resolve=>release=resolve)}}}}}},'alice',r.id);await started;
 f.sql.exec("UPDATE users SET status='inactive' WHERE id='alice'");release(Response.json({value:2}));
 await assert.rejects(()=>pending,{status:404});assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_results').get().n,0);
});

test('artifact integrity failures do not execute, and failed result storage remains recoverable',async t=>{
 const f=await fixture(t),r=await f.prepare();
 f.sql.exec("CREATE TRIGGER fail_result BEFORE INSERT ON improvement_verification_results BEGIN SELECT RAISE(ABORT,'synthetic storage failure');END;");
 await assert.rejects(()=>executeVerificationRequest(f.db,loader(),'alice',r.id),/synthetic storage failure/);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_results').get().n,0);
 f.sql.exec("DROP TRIGGER fail_result;UPDATE improvement_verification_leases SET lease_until='2000-01-01T00:00:00.000Z'");
 assert.equal((await executeVerificationRequest(f.db,loader(),'alice',r.id)).state,'passed');
 const c=await f.submit(),next=(await f.reserve(r.suiteId,c.candidate.id)).request;
 f.sql.exec('DROP TRIGGER improvement_verification_candidates_immutable_update');
 f.sql.prepare('UPDATE improvement_verification_candidates SET sha256=? WHERE id=?').run('0'.repeat(64),c.candidate.id);
 let calls=0;await assert.rejects(()=>executeVerificationRequest(f.db,{load(){calls++;}},'alice',next.id),{status:500,message:'verification_integrity_failed'});assert.equal(calls,0);
});

test('expiry during execution prevents a late pass from being recorded',async t=>{
 const f=await fixture(t),r=await f.prepare();let release,ready;const started=new Promise(resolve=>ready=resolve);
 const pending=executeVerificationRequest(f.db,{load(){return{getEntrypoint(){return{fetch(){ready();return new Promise(resolve=>release=resolve)}}}}}},'alice',r.id);await started;
 t.mock.timers.enable({apis:['Date'],now:Date.now()+660000});release(Response.json({value:2}));
 assert.equal((await pending).state,'expired');assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_results').get().n,0);
});

test('canonical replay tolerates JSON key order while cross-site confirmations are rejected',async t=>{
 const f=await fixture(t),original=suite();original.cases[0].expected.json={left:1,right:2};
 const first=await f.api.publishSuite(f.ctx({baseRevision:0,suite:original,confirmed:true},{key:'canonical-suite'}),f.signal.id);
 original.cases[0].expected.json={right:2,left:1};const replay=await f.api.publishSuite(f.ctx({baseRevision:0,suite:original,confirmed:true},{key:'canonical-suite'}),f.signal.id);assert.equal(replay.suite.id,first.suite.id);
 for(const method of ['publishSuite','submitCandidate','reserve']){
  const context=f.ctx({});context.request.headers.set('origin','https://attacker.invalid');
  await assert.rejects(()=>f.api[method](context,f.signal.id),{status:403,message:'verification_origin_invalid'});
 }
});

test('large escaped valid bundles fit the transport cap, while candidate count stays bounded',async t=>{
 const f=await fixture(t),input=candidate();input.modules[0].source='//'+String.fromCharCode(1).repeat(190000);
 const result=await f.api.submitCandidate(f.ctx({candidate:input}),f.signal.id);
 assert.equal((await f.api.artifact(f.ctx(),f.signal.id,'candidate',result.candidate.id)).candidate.modules[0].source.length,190002);
 for(let i=1;i<100;i++)await f.submit(i);
 await assert.rejects(()=>f.submit(),{status:409,message:'verification_candidate_limit_or_merged'});
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_candidates').get().n,100);
});

test('expired reservations do not permanently block merges or expose results to another owner',async t=>{
 const f=await fixture(t),s=await f.publish(),c=await f.submit(),id=crypto.randomUUID(),task=f.sql.prepare('SELECT id FROM improvement_tasks WHERE signal_id=?').get(f.signal.id).id;
 f.sql.prepare('INSERT INTO improvement_verification_requests VALUES(?,?,?,?,?,?,?,?,?)').run(id,task,f.signal.id,'alice',s.suite.id,c.candidate.id,'expired-request','2000-01-01T00:00:00.000Z','2000-01-01T00:10:00.000Z');
 const target=await f.create();await f.base.merge(f.ctx({targetId:target.id,reason:'Consolidate after expiration'}),f.signal.id);
 let calls=0;assert.equal((await executeVerificationRequest(f.db,{load(){calls++;}},'alice',id)).state,'expired');assert.equal(calls,0);
 await assert.rejects(()=>readVerificationResult(f.db,'bob',id),{status:404});
});
