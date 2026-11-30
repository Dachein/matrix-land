import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createImprovementsApi} from './service.ts';
import {createImprovementDeliveriesApi} from './deliveries.ts';
import {dispatchImprovementRoutes} from './routes.ts';
import {HttpError} from '../http.ts';
import {createImprovementVerificationApi} from './verification.ts';
import {executeVerificationRequest} from '../../../workers/mcp/src/verification/requests.ts';
import {createDataMapApi} from '../dataMap/service.ts';
import {objectRef} from '../../../src/shared/dataMap.ts';
const report=()=>({summary:'Fix Studio ownership routing',checks:[{criterion:'Empty inbox loads without error',outcome:'passed',evidence:'Real dispatcher, signed proxy, Apps Worker and SQLite regression passes.'}],artifacts:[{label:'Fix PR',url:'https://github.com/Dachein/matrix-land/pull/9',revision:'4f425f056052319b73ea22bdffa5385e494cbe10'}]});
async function fixture(t){
 const db=new TestD1('schemas/core/0004_improvements.sql'),sql=db.database;t.after(()=>sql.close());
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active');INSERT INTO users(id) VALUES('alice'),('bob');");
 for(const name of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0012_improvement_verifications.sql'])sql.exec(readFileSync('schemas/core/'+name,'utf8'));
 const resolveCurrentUser=async ctx=>{if(!ctx.user)throw new HttpError(401,'not_authenticated');return{id:ctx.user}};
 let source={id:'run-one',taskId:'task-one',status:'completed',releaseId:'release-one',secret:'never-return'};
 const deps={resolveCurrentUser,readRun:async()=>{if(source instanceof Error)throw source;return source;}};
 const api=createImprovementDeliveriesApi(deps),base=createImprovementsApi(deps);
 const ctx=(input,{user='alice',key=crypto.randomUUID(),query='',method}={})=>({user,env:{DB:db,WORKSPACE_MODULES_JSON:'["mate"]'},request:new Request('https://portal.test/api/improvements'+query,{method:method??(input?'POST':'GET'),headers:{'content-type':'application/json','idempotency-key':key},...(input?{body:JSON.stringify(input)}:{})})});
 const signal=(await base.create(ctx({title:'Studio fails',description:'Ownership list fails before any transfer.'}))).signal;
 await base.propose(ctx({objective:'Fix inbox routing',acceptanceCriteria:'Empty state works; retry errors are accurate.'}),signal.id);
 const submit=(revision=0,body=report(),options)=>api.submit(ctx({baseRevision:revision,report:body},options),signal.id);
 const review=(decision,revision,deliveryId,options)=>api.review(ctx({baseRevision:revision,deliveryId,decision,reason:'Checked against the proposal criteria',confirmed:true},options),signal.id);
 return{api,base,ctx,signal,submit,review,sql,db,deps,setSource:value=>{source=value}};
}
async function verifiedFixture(t,{passes=true}={}){
 const f=await fixture(t),verification=createImprovementVerificationApi({...f.deps,enabled:()=>true});
 const suite={cases:[{id:'inbox',criterion:'Inbox returns an empty list',request:{method:'GET',path:'/inbox'},expected:{status:200,json:{items:[]}}}]};
 const publish=revision=>verification.publishSuite(f.ctx({baseRevision:revision,suite,confirmed:true}),f.signal.id);
 const s=await publish(0),candidate=(await verification.submitCandidate(f.ctx({candidate:{summary:'Inbox fix',entrypoint:'index.js',modules:[{name:'index.js',source:'export default {fetch(){return Response.json({items:[]})}}'}]}}),f.signal.id)).candidate;
 const request=(await verification.reserve(f.ctx({suiteId:s.suite.id,candidateId:candidate.id,confirmed:true}),f.signal.id)).request;
 await executeVerificationRequest(f.db,{load:()=>({getEntrypoint:()=>({fetch:async()=>Response.json(passes?{items:[]}:{error:'failed'})})})},'alice',request.id);
 const reference={requestId:request.id,candidateSha256:candidate.sha256};
 return{...f,verification,publish,reference};
}
test('delivery to human acceptance, reopening and replacement retains immutable evidence',async t=>{
 const f=await fixture(t);let view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.state,'draft');
 const first=await f.submit();view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.state,'submitted');assert.equal(view.delivery.report.artifacts[0].revision,report().artifacts[0].revision);
 await f.review('accepted',1,first.eventId);assert.equal((await f.api.read(f.ctx(),f.signal.id)).state,'accepted');
 await assert.rejects(()=>f.submit(2),{status:409});await f.review('reopened',2,first.eventId);
 const replacement=await f.submit(3,{...report(),summary:'Second delivery'});await f.review('rejected',4,replacement.eventId);
 view=await f.api.read(f.ctx(undefined,{query:'?delivery='+first.eventId}),f.signal.id);assert.equal(view.state,'rejected');assert.equal(view.delivery.report.summary,report().summary);assert.deepEqual(view.events.map(e=>e.kind),['rejected','submitted','reopened','accepted','submitted']);
 assert.throws(()=>f.sql.exec("UPDATE improvement_delivery_events SET payload_json='{}'"),/improvement_delivery_immutable/);
 assert.throws(()=>f.sql.exec('DELETE FROM improvement_delivery_events'),/improvement_delivery_immutable/);
 assert.equal(f.sql.prepare('PRAGMA foreign_key_check').all().length,0);
});
test('reported success never auto-accepts; failures and unrun checks block acceptance',async t=>{
 const f=await fixture(t);const body=report();body.checks[0].outcome='not_run';const first=await f.submit(0,body);
 assert.equal((await f.api.read(f.ctx(),f.signal.id)).state,'submitted');await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409});
 await f.review('rejected',1,first.eventId);body.checks[0].outcome='failed';const second=await f.submit(2,body);await assert.rejects(()=>f.review('accepted',3,second.eventId),{status:409});
});
test('idempotency, conflicting inputs and concurrent heads cannot overwrite events',async t=>{
 const f=await fixture(t),options={key:'submit-stable'};const first=await f.submit(0,report(),options);assert.equal((await f.submit(0,report(),options)).eventId,first.eventId);await assert.rejects(()=>f.submit(0,{...report(),summary:'changed'},options),{status:409});
 const results=await Promise.allSettled([f.review('accepted',1,first.eventId),f.review('rejected',1,first.eventId)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_delivery_events').get().n,2);
 await assert.rejects(()=>f.review('reopened',1,first.eventId),{status:409});
});
test('anonymous and other authors cannot read or change deliveries',async t=>{
 const f=await fixture(t);await f.submit();for(const [user,status] of [['',401],['bob',404]])for(const method of ['read','submit','review'])await assert.rejects(()=>f.api[method](f.ctx(undefined,{user}),f.signal.id),{status});
});
test('Agent callers can report evidence but cannot make human review decisions',async t=>{
 const f=await fixture(t),agent=createImprovementDeliveriesApi({...f.deps,intake:{kind:'mcp',context:{clientId:'synthetic'}}});const first=await agent.submit(f.ctx({baseRevision:0,report:report()}),f.signal.id);
 assert.equal((await f.api.read(f.ctx(),f.signal.id)).delivery.actorKind,'mcp');await assert.rejects(()=>agent.review(f.ctx({baseRevision:1,deliveryId:first.eventId,decision:'accepted',reason:'self approval',confirmed:true}),f.signal.id),{status:403});
});
test('Runtime references are verified on submit/read/accept and revoked snapshots are not returned',async t=>{
 const f=await fixture(t),body={...report(),run:{mateId:'mate-one',taskId:'task-one',runId:'run-one'}};
 const first=await f.submit(0,body);let view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.delivery.run.status,'completed');assert.equal(JSON.stringify(view).includes('never-return'),false);
 f.setSource(new HttpError(403,'revoked'));view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.delivery.runAvailable,false);assert.equal(view.delivery.run,null);await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:403});
 f.setSource({id:'run-one',taskId:'task-one',status:'failed'});await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409});f.setSource({id:'different',taskId:'task-one',status:'completed'});await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:502});
 f.setSource({id:'run-one',taskId:'task-one',status:'completed'});await f.review('accepted',1,first.eventId);const saved=f.sql.prepare("SELECT payload_json FROM improvement_delivery_events WHERE kind='accepted'").get();assert.equal(JSON.parse(saved.payload_json).verifiedRun.status,'completed');
});
test('an execution-backed delivery is bound to the completed run, current access, and pinned release', async t=>{
 const f=await fixture(t);
 f.sql.exec(readFileSync('schemas/core/0009_improvement_executions.sql','utf8'));
 const task=(await f.base.detail(f.ctx(),f.signal.id)).task;
 const executionId=crypto.randomUUID(),run={mateId:'mate-one',taskId:'task-one',runId:'run-one'},releaseId='release-one';
 const now=new Date().toISOString();
 f.sql.prepare(`INSERT INTO improvement_execution_requests
   (id,signal_id,task_id,author_user_id,attempt,mate_id,release_id,input_json,instruction,request_key,created_at)
   VALUES(?,?,?,'alice',1,?,?,'{}','Authorized execution','approved-execution',?)`)
   .run(executionId,f.signal.id,task.id,run.mateId,releaseId,now);
 f.sql.prepare('INSERT INTO improvement_execution_dispatch(execution_id,runtime_task_id,updated_at) VALUES(?,?,?)')
   .run(executionId,run.taskId,now);
 const delivery={...report(),executionId,run};
 await assert.rejects(()=>f.submit(0,delivery),{status:409,message:'delivery_execution_changed'});
 f.sql.prepare("UPDATE improvement_execution_dispatch SET terminal_status='completed',settled_at=? WHERE execution_id=?").run(now,executionId);
 f.sql.prepare("INSERT INTO improvement_execution_events VALUES(?,?,'settled',?,?)").run(
   crypto.randomUUID(),executionId,JSON.stringify({status:'completed',taskId:run.taskId,runId:run.runId}),now);
 await assert.rejects(()=>f.submit(0,{...delivery,run:undefined}),{status:400});
 await assert.rejects(()=>f.submit(0,{...delivery,run:{...run,runId:'another-run'}}),{status:409,message:'delivery_execution_changed'});
 const another=(await f.base.create(f.ctx({title:'Another report',description:'Unrelated'}))).signal;
 await f.base.propose(f.ctx({objective:'Different objective',acceptanceCriteria:'Different test'}),another.id);
 await assert.rejects(()=>f.api.submit(f.ctx({baseRevision:0,report:delivery}),another.id),{status:409,message:'delivery_execution_changed'});
 const actualRun={id:run.runId,taskId:run.taskId,status:'completed',releaseId};
 f.setSource({...actualRun,releaseId:'wrong-release'});
 await assert.rejects(()=>f.submit(0,delivery),{status:409,message:'delivery_execution_changed'});
 f.setSource(actualRun);
 const key='linked-delivery', first=await f.submit(0,delivery,{key});
 assert.deepEqual((await f.api.read(f.ctx(),f.signal.id)).delivery.run,actualRun);
 const source=objectRef({kind:'improvement_delivery',id:first.eventId});
 const target=objectRef({kind:'run',id:run.runId,parentId:run.taskId,agentId:run.mateId});
 const map=createDataMapApi({resolveCurrentUser:f.deps.resolveCurrentUser,allowImprovementEvidence:true,run:f.deps.readRun,
   apps:async()=>{assert.fail('Run lookup must not use Apps');}});
 assert.deepEqual((await map.detail(f.ctx(),source)).edges.find(edge=>edge.kind==='uses_run'),{from:source,to:target,kind:'uses_run'});
 await assert.rejects(()=>map.detail(f.ctx(undefined,{user:'bob'}),source),{status:404});
 f.setSource(new HttpError(404,'revoked'));
 assert(!(await map.detail(f.ctx(),source)).edges.some(edge=>edge.kind==='uses_run'));
 assert.equal((await f.api.read(f.ctx(),f.signal.id)).delivery.runAvailable,false);
 assert.equal((await f.submit(0,delivery,{key})).eventId,first.eventId);
 await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:404});
 f.setSource({...actualRun,releaseId:'wrong-release'});
 assert.equal((await map.detail(f.ctx(),source)).incomplete,true);
 f.setSource(actualRun);
 const accepted=await f.review('accepted',1,first.eventId);
 const acceptanceRef=objectRef({kind:'improvement_acceptance',id:accepted.eventId});
 assert((await map.detail(f.ctx(),acceptanceRef)).edges.some(edge=>edge.kind==='accepts_delivery'&&edge.to===source));
});
test('merged reports retain history but cannot receive deliveries or new decisions',async t=>{
 const f=await fixture(t);const first=await f.submit();const target=(await f.base.create(f.ctx({title:'Main report',description:'Same issue'}))).signal;
 await f.base.merge(f.ctx({targetId:target.id,reason:'Duplicate'}),f.signal.id);assert.equal((await f.api.read(f.ctx(),f.signal.id)).readOnly,true);await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409});
});
test('invalid evidence, spoofed authority, absent confirmation and oversized bodies fail before append',async t=>{
 const f=await fixture(t);const invalid=[{...report(),status:'accepted'},{...report(),checks:[]},{...report(),checks:[report().checks[0],report().checks[0]]},{...report(),artifacts:[{label:'unsafe',url:'javascript:alert(1)'}]},{...report(),artifacts:[{label:'secret',url:'https://user:secret@example.invalid'}]}];
 for(const input of invalid)await assert.rejects(()=>f.submit(0,input),{status:400});
 await assert.rejects(()=>f.submit(0,{...report(),summary:'x'.repeat(40000)}),{status:413});const first=await f.submit();await assert.rejects(()=>f.api.review(f.ctx({baseRevision:1,deliveryId:first.eventId,decision:'accepted',reason:'checked'}),f.signal.id),{status:400});
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_delivery_events').get().n,1);
});
test('history pagination and selected prior deliveries preserve current state',async t=>{
 const f=await fixture(t);let first;for(let index=0;index<12;index++){const submitted=await f.submit(index*2,{...report(),summary:'Delivery '+index});first??=submitted.eventId;await f.review('rejected',index*2+1,submitted.eventId);}
 const page=await f.api.read(f.ctx(),f.signal.id);assert.equal(page.events.length,20);assert.equal(page.revision,24);const next=await f.api.read(f.ctx(undefined,{query:'?before='+page.nextBefore+'&delivery='+first}),f.signal.id);assert.equal(next.events.length,4);assert.equal(next.nextBefore,null);assert.equal(next.delivery.report.summary,'Delivery 0');assert.equal(next.revision,24);
 await assert.rejects(()=>f.api.read(f.ctx(undefined,{query:'?delivery='+crypto.randomUUID()}),f.signal.id),{status:404});await assert.rejects(()=>f.api.read(f.ctx(undefined,{query:'?before=NaN'}),f.signal.id),{status:400});
});
test('HTTP delivery routes use private no-store and stable replay status codes',async t=>{
 const f=await fixture(t),services={improvementDeliveriesApi:f.api},path='improvements/'+f.signal.id+'/deliveries',input={baseRevision:0,report:report()};const first=await dispatchImprovementRoutes(f.ctx(input,{key:'http-stable'}),services,path);assert.equal(first.status,201);assert.equal(first.headers.get('cache-control'),'private, no-store');assert.equal((await dispatchImprovementRoutes(f.ctx(input,{key:'http-stable'}),services,path)).status,200);assert.equal((await dispatchImprovementRoutes(f.ctx(),services,path)).status,200);
});

test('confirmed suites require a passing immutable candidate receipt before human acceptance',async t=>{
 const f=await verifiedFixture(t),manual=await f.submit();
 await assert.rejects(()=>f.review('accepted',1,manual.eventId),{status:409,message:'delivery_verification_required'});
 await f.review('rejected',1,manual.eventId);
 const fixed=await f.submit(2,{...report(),verification:f.reference});
 const view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.verificationRequired,true);assert.equal(view.delivery.verificationCurrent,true);assert.equal(view.delivery.verification.candidate.sha256,f.reference.candidateSha256);
 await f.review('accepted',3,fixed.eventId);
 const accepted=JSON.parse(f.sql.prepare("SELECT payload_json FROM improvement_delivery_events WHERE kind='accepted'").get().payload_json);
 assert.equal(accepted.verifiedVerification.requestId,f.reference.requestId);assert.equal(accepted.verifiedVerification.result.outcome,'passed');
});

test('failed observations cannot be substituted by reported passing checks, and hashes must match',async t=>{
 const f=await verifiedFixture(t,{passes:false});
 await assert.rejects(()=>f.submit(0,{...report(),verification:{...f.reference,candidateSha256:'0'.repeat(64)}}),{status:409,message:'verification_candidate_changed'});
 const first=await f.submit(0,{...report(),verification:f.reference});await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409,message:'delivery_verification_required'});
 assert.equal((await f.api.read(f.ctx(),f.signal.id)).delivery.verification.result.outcome,'failed');
 const other=(await f.base.create(f.ctx({title:'Other task',description:'Unrelated task'}))).signal;
 await f.base.propose(f.ctx({objective:'Other work',acceptanceCriteria:'Independent criteria'}),other.id);
 await assert.rejects(()=>f.api.submit(f.ctx({baseRevision:0,report:{...report(),verification:f.reference}}),other.id),{status:404});
});

test('new suite revisions invalidate old receipts for new acceptance, without rewriting history',async t=>{
 const f=await verifiedFixture(t),first=await f.submit(0,{...report(),verification:f.reference});await f.publish(1);
 const view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.delivery.verification.suite.revision,1);assert.equal(view.delivery.verificationCurrent,false);
 await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409,message:'delivery_verification_required'});
 await f.review('rejected',1,first.eventId);assert.equal((await f.api.read(f.ctx(),f.signal.id)).state,'rejected');
});

test('atomic acceptance rejects a suite published between checking proof and writing the decision',async t=>{
 const f=await verifiedFixture(t),first=await f.submit(0,{...report(),verification:f.reference});
 const prepare=f.db.prepare.bind(f.db);let injected=false;
 f.db.prepare=sql=>{
  const statement=prepare(sql);if(!sql.startsWith('INSERT INTO improvement_delivery_events'))return statement;
  return{...statement,bind(...args){const bound=statement.bind(...args);return{...bound,async run(){if(args[5]==='accepted'&&!injected){injected=true;await f.publish(1);}return bound.run();}};}};
 };
 await assert.rejects(()=>f.review('accepted',1,first.eventId),{status:409});assert.equal(injected,true);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM improvement_delivery_events WHERE kind='accepted'").get().n,0);
});
