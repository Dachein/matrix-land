import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {callPublicMcpTool,mcpTools} from './tools.ts';
import {bindImprovementSubject} from '../../../functions/api/improvements/identity.ts';
import {DEFAULT_MCP_SCOPES,SUPPORTED_MCP_SCOPES} from '../../auth/src/repositories/mcp/constants.ts';
import {runtimeWorkspacePassToolPolicy} from './runtimeWorkspacePassTools.ts';
import {createImprovementVerificationApi} from '../../../functions/api/improvements/verification.ts';
import {executeVerificationRequest} from './verification/requests.ts';
import {parsePortalRoute} from '../../../apps/portal/src/routing/portalRoutes.ts';
function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,status TEXT);INSERT INTO users VALUES('alice','same@test.invalid','active'),('bob','same@test.invalid','active'),('inactive','inactive@test.invalid','disabled');");
 for(const name of ['0004_improvements.sql','0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0009_improvement_executions.sql','0012_improvement_verifications.sql'])sql.exec(readFileSync(new URL('../../../schemas/core/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};},async run(){const result=sql.prepare(query).run(...args);return{...result,meta:result};}};}};},async batch(statements){sql.exec('BEGIN');try{for(const statement of statements)await statement.run();sql.exec('COMMIT');}catch(error){sql.exec('ROLLBACK');throw error;}}};
 const principal={sub:'alice',scopes:['workspace:improvements:read','workspace:improvements:write'],clientId:'client-one',connectionId:'connection-one',agentType:'codex'};
 const call=(name,args={},p=principal)=>callPublicMcpTool(name,args,{DB:db},p,'request-one');
 return {sql,db,principal,call};
}
const feedback={title:'Failure observed',description:'Observed behavior and reproduction steps.',idempotencyKey:'stable-retry-1'};
test('authorized MCP submits private feedback with trusted origin and idempotent retry, then drafts and reads it',async t=>{
 const {call}=fixture(t);const first=await call('improvement_submit',feedback);assert.equal(first.replayed,false);
 assert.equal(first.signal.intakeKind,'mcp');assert.deepEqual(JSON.parse(first.signal.intakeContext),{agentType:'codex',clientId:'client-one',connectionId:'connection-one',requestId:'request-one'});
 assert.equal((await call('improvement_submit',feedback)).signal.id,first.signal.id);
 await call('improvement_propose',{id:first.signal.id,objective:'Fix observed failure',acceptanceCriteria:'The reproducer passes'});
 const detail=await call('improvement_read',{action:'get',id:first.signal.id});assert.equal(detail.task.status,'draft');assert.equal(detail.events[1].actorKind,'mcp');assert.equal(JSON.parse(detail.events[1].actorContext).connectionId,'connection-one');
 assert.equal((await call('improvement_read',{action:'list'})).signals.length,1);
});
test('tools require dedicated scopes; existing scopes and defaults do not acquire improvement permissions',async t=>{
 const {call,principal}=fixture(t);const old={...principal,scopes:DEFAULT_MCP_SCOPES};
 await assert.rejects(()=>call('improvement_submit',feedback,old),{status:403});
 assert.equal((await mcpTools({},old)).some(tool=>tool.name.startsWith('improvement_')),false);
 assert.equal((await mcpTools({},principal)).filter(tool=>tool.name.startsWith('improvement_')).length,6);
 assert.equal(DEFAULT_MCP_SCOPES.includes('workspace:improvements:write'),false);assert.equal(SUPPORTED_MCP_SCOPES.includes('workspace:improvements:write'),true);
 await assert.rejects(()=>call('improvement_read',{action:'list'},{...principal,scopes:['workspace:improvements:write']}),{status:403});
});
test('identity binding is explicit, immutable and status checked; an email match never resolves another user',async t=>{
 const {call,principal,db}=fixture(t);const legacy={...principal,sub:'auth-alice',email:'same@test.invalid'};
 await assert.rejects(()=>call('improvement_submit',feedback,legacy),{status:409});
 await bindImprovementSubject(db,'auth-alice','alice');
 const report=await call('improvement_submit',feedback,legacy);
 await assert.rejects(()=>bindImprovementSubject(db,'auth-alice','bob'),{status:409});
 await assert.rejects(()=>call('improvement_read',{action:'get',id:report.signal.id},{...principal,sub:'bob'}),{status:404});
 await assert.rejects(()=>call('improvement_submit',feedback,{...principal,sub:'inactive'}),{status:403});
});
test('spoofed origin and authority fields are rejected and retry keys are connection-scoped',async t=>{
 const {call,principal}=fixture(t);
 for(const extra of [{authorUserId:'bob'},{intakeKind:'portal'},{intakeContext:{clientId:'other'}},{status:'released'}])await assert.rejects(()=>call('improvement_submit',{...feedback,...extra}),{status:400});
 const first=await call('improvement_submit',feedback);const second=await call('improvement_submit',feedback,{...principal,connectionId:'connection-two'});
 assert.notEqual(first.signal.id,second.signal.id);
 await assert.rejects(()=>call('improvement_submit',{...feedback,title:'Different'}),{status:409});
});
test('Runtime feedback records its authenticated Agent identity and retains existing approval policy',async t=>{
 const {call,principal}=fixture(t);const result=await call('improvement_submit',feedback,{...principal,runtimeService:true,connectionId:undefined,mateId:'mate-one'});
 assert.equal(result.signal.intakeKind,'runtime');assert.equal(JSON.parse(result.signal.intakeContext).mateId,'mate-one');
 assert.equal(runtimeWorkspacePassToolPolicy('improvement_submit').writeRisk,'medium');
 assert.equal(runtimeWorkspacePassToolPolicy('improvement_merge').writeMode,'always');
 assert.equal(runtimeWorkspacePassToolPolicy('improvement_read').writeMode,'never');
});
test('MCP merges duplicates without overwriting either original report',async t=>{
 const {call}=fixture(t);const a=(await call('improvement_submit',feedback)).signal;const b=(await call('improvement_submit',{...feedback,idempotencyKey:'another-retry-key'})).signal;
 await call('improvement_merge',{id:a.id,targetId:b.id,reason:'Same reproducible failure'});
 const original=await call('improvement_read',{action:'get',id:a.id});assert.equal(original.signal.description,feedback.description);assert.equal(original.signal.mergedInto,b.id);
 assert.equal((await call('improvement_read',{action:'get',id:b.id})).mergedReports[0].id,a.id);
});
test('Runtime HTTP feedback requires service authentication and the existing per-write approval before persisting',async t=>{
 const {db,sql}=fixture(t);const {handleWorkspaceMcpWorkerRequest}=await import('./worker.ts');
 const {testInstallation}=await import('../../../tests/helpers/installation.mjs');
 const env={...testInstallation,DB:db,MATE_RUNTIME_SERVICE_TOKEN:'runtime-service-test'};
 const headers={'content-type':'application/json',authorization:'Bearer runtime-service-test','x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org-one','x-workspace-runtime-mate-id':'mate-one'};
 const request=(extra={},input=feedback)=>new Request('https://mcp.test/internal/runtime/workspace-pass/tools/improvement_submit',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(input)});
 const denied=await handleWorkspaceMcpWorkerRequest(request(),env);assert.equal(denied.status,403);assert.equal((await denied.json()).error,'runtime_workspace_pass_approval_required');
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_signals').get().n,0);
 const unauthorized=await handleWorkspaceMcpWorkerRequest(request({authorization:'Bearer wrong','x-workspace-runtime-approval':'single-use-approved'}),env);assert.equal(unauthorized.status,401);
 const accepted=await handleWorkspaceMcpWorkerRequest(request({'x-workspace-runtime-approval':'single-use-approved'}),env);assert.equal(accepted.status,200,await accepted.clone().text());
 const report=await accepted.json();assert.equal(report.signal.intakeKind,'runtime');assert.equal(JSON.parse(report.signal.intakeContext).mateId,'mate-one');
 const spoofed=await handleWorkspaceMcpWorkerRequest(request({'x-workspace-runtime-approval':'single-use-approved'},{...feedback,userId:'bob'}),env);assert.equal(spoofed.status,400);
});

test('Agents submit deliveries and read review history without an approval tool',async t=>{
 const {call,principal}=fixture(t),signal=(await call('improvement_submit',feedback)).signal;
 await call('improvement_propose',{id:signal.id,objective:'Correct routing',acceptanceCriteria:'Empty inbox succeeds'});
 const input={id:signal.id,idempotencyKey:'delivery-0001',baseRevision:0,report:{summary:'Route repaired',checks:[{criterion:'Empty inbox',outcome:'passed',evidence:'Signed proxy regression passes'}],artifacts:[]}};
 const first=await call('improvement_deliver',input);assert.equal(first.replayed,false);assert.equal((await call('improvement_deliver',input)).replayed,true);
 const view=await call('improvement_read',{action:'deliveries',id:signal.id});assert.equal(view.state,'submitted');assert.equal(view.delivery.actorKind,'mcp');assert.equal(view.events.length,1);
 await assert.rejects(()=>call('improvement_deliver',input,{...principal,scopes:['workspace:improvements:read']}),{status:403});
 await assert.rejects(()=>call('improvement_review',{id:signal.id,decision:'accepted'}));
 assert.equal(runtimeWorkspacePassToolPolicy('improvement_deliver').writeMode,'always');
});

test('linked run metadata uses the bound user and short-lived signed Runtime credentials',async t=>{
 const {call,principal,db}=fixture(t),signal=(await call('improvement_submit',feedback)).signal;
 await call('improvement_propose',{id:signal.id,objective:'Fix routing',acceptanceCriteria:'Reproduction passes'});
 const env={DB:db,WORKSPACE_MODULES_JSON:'["mate"]',APPS_ORG_ID:'org-one',MATE_RUNTIME_URL:'https://runtime.invalid',MATE_RUNTIME_JWT_SECRET:'synthetic-runtime-secret-longer-than-32-characters'};
 const {resolveRuntimePrincipal}=await import('../../mate/src/auth.ts');let calls=0;
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  assert.equal(String(url),'https://runtime.invalid/v1/mates/mate-one/tasks/task-one/runs');assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
  const authenticated=await resolveRuntimePrincipal(new Request(url,init),env);assert.equal(authenticated.userId,'alice');assert.equal(authenticated.orgId,'org-one');assert.deepEqual(authenticated.scopes,['mate:invoke']);
  const payload=JSON.parse(Buffer.from(init.headers.authorization.split('.')[1],'base64url'));assert.ok(payload.exp-payload.iat<=60);calls++;
  return Response.json({runs:[{id:'run-one',taskId:'task-one',status:'completed',releaseId:'release-one',secret:'never-return'}]});
 });
 const args={id:signal.id,idempotencyKey:'delivery-with-run',baseRevision:0,report:{summary:'Checked',checks:[{criterion:'Reproducer',outcome:'passed',evidence:'Run completed'}],artifacts:[],run:{mateId:'mate-one',taskId:'task-one',runId:'run-one'}}};
 await callPublicMcpTool('improvement_deliver',args,env,principal);
 const view=await callPublicMcpTool('improvement_read',{action:'deliveries',id:signal.id},env,principal);assert.equal(view.delivery.run.status,'completed');assert.equal(calls,2);assert.equal(JSON.stringify(view).includes('never-return'),false);
});

const candidate={summary:'Return the next integer',entrypoint:'index.js',modules:[{name:'index.js',source:'export default {fetch(){return Response.json({value:2});}}'}]};

test('MCP hands off a private candidate to a human and can reuse the platform result as delivery evidence',async t=>{
 const {call,db,principal,sql}=fixture(t),env={DB:db,PORTAL_URL:'https://workspace.invalid',WORKSPACE_VERIFICATION_ENABLED:'1'};
 const signal=(await call('improvement_submit',feedback)).signal;
 const input={id:signal.id,idempotencyKey:'candidate-0001',candidate};
 const submit=(args=input,actor=principal)=>callPublicMcpTool('improvement_submit_candidate',args,env,actor,'candidate-request');
 await assert.rejects(()=>submit(),{status:404});
 await call('improvement_propose',{id:signal.id,objective:'Fix increment',acceptanceCriteria:'Input 1 returns 2'});
 await assert.rejects(()=>submit(input,{...principal,scopes:['workspace:improvements:read']}),{status:403});
 await assert.rejects(()=>submit({...input,actorKind:'portal'}),{status:400});
 await assert.rejects(()=>submit(input,{...principal,sub:'bob'}),{status:404});
 const first=await submit(),replay=await submit();
 assert.equal(replay.candidate.id,first.candidate.id);
 assert.equal(replay.replayed,true);
 await assert.rejects(()=>submit({...input,candidate:{...candidate,summary:'Different'}}),{status:409});
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_verification_candidates').get().n,1);
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_verification_requests').get().n,0);
 assert.deepEqual(parsePortalRoute(new URL(first.reviewUrl).pathname),{page:'improvements',signalId:signal.id,candidateId:first.candidate.id});
 assert.equal(new URL(first.reviewUrl).origin,'https://workspace.invalid');

 const human=createImprovementVerificationApi({resolveCurrentUser:async()=>({id:'alice'}),enabled:()=>true});
 const ctx=(input,key)=>({env,request:new Request('https://workspace.invalid/api/improvements',{
  method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key??'human-read'},
  ...(input?{body:JSON.stringify(input)}:{})
 })});
 const artifact=await human.artifact(ctx(),signal.id,'candidate',first.candidate.id);
 assert.equal(artifact.actorKind,'mcp');
 assert.equal(JSON.parse(artifact.actorContext).connectionId,'connection-one');
 assert.equal(artifact.candidate.modules[0].source,candidate.modules[0].source);
 const cases={cases:[{id:'next',criterion:'Input 1 returns 2',request:{method:'POST',path:'/increment',json:{value:1}},expected:{status:200,json:{value:2}}}]};
 const {suite}=await human.publishSuite(ctx({baseRevision:0,confirmed:true,suite:cases},'human-suite'),signal.id);
 const readArgs={action:'verifications',id:signal.id};
 const list=await call('improvement_read',readArgs);
 assert.deepEqual(list.currentSuite.suite,cases);
 assert.equal(list.candidates[0].id,first.candidate.id);
 assert.equal(JSON.stringify(list).includes('export default'),false);
 await assert.rejects(()=>call('improvement_read',readArgs,{...principal,scopes:['workspace:improvements:write']}),{status:403});
 await assert.rejects(()=>call('improvement_read',readArgs,{...principal,sub:'bob'}),{status:404});
 await assert.rejects(()=>call('improvement_read',{...readArgs,action:'verify'}),{status:400});

 const {request}=await human.reserve(ctx({suiteId:suite.id,candidateId:first.candidate.id,confirmed:true},'human-reservation'),signal.id);
 await executeVerificationRequest(db,{load:()=>({getEntrypoint:()=>({fetch:async()=>Response.json({value:2})})})},'alice',request.id);
 const resultArgs={action:'verification_result',id:signal.id,requestId:request.id};
 const result=await call('improvement_read',resultArgs);
 assert.equal(result.state,'passed');
 assert.equal(result.candidate.sha256,first.candidate.sha256);
 await assert.rejects(()=>call('improvement_read',resultArgs,{...principal,sub:'bob'}),{status:404});
 const other=(await call('improvement_submit',{...feedback,idempotencyKey:'second-task'})).signal;
 await call('improvement_propose',{id:other.id,objective:'Other improvement',acceptanceCriteria:'A different check'});
 await assert.rejects(()=>call('improvement_read',{...resultArgs,id:other.id}),{status:404});
 const verification={requestId:result.requestId,candidateSha256:result.candidate.sha256};
 await call('improvement_deliver',{id:signal.id,idempotencyKey:'proof-report',baseRevision:0,report:{
  summary:'Return the incremented value',checks:[{criterion:'Input 1 returns 2',outcome:'passed',evidence:'Platform observed HTTP 200 and value 2'}],artifacts:[],verification
 }});
 const delivery=await call('improvement_read',{action:'deliveries',id:signal.id});
 assert.equal(delivery.state,'submitted');
 assert.equal(delivery.delivery.verification.state,'passed');
 assert.equal(delivery.delivery.verificationCurrent,true);
});

test('Runtime candidate submission requires an approved write and records the authenticated Agent',async t=>{
 const {call,db,sql}=fixture(t),signal=(await call('improvement_submit',feedback)).signal;
 await call('improvement_propose',{id:signal.id,objective:'Fix increment',acceptanceCriteria:'Input 1 returns 2'});
 const {handleWorkspaceMcpWorkerRequest}=await import('./worker.ts');
 const {testInstallation}=await import('../../../tests/helpers/installation.mjs');
 const env={...testInstallation,DB:db,MATE_RUNTIME_SERVICE_TOKEN:'runtime-service-test'};
 const headers={'content-type':'application/json',authorization:'Bearer runtime-service-test','x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org-one','x-workspace-runtime-mate-id':'mate-one'};
 const request=(extra={})=>new Request('https://mcp.test/internal/runtime/workspace-pass/tools/improvement_submit_candidate',{
  method:'POST',headers:{...headers,...extra},body:JSON.stringify({id:signal.id,idempotencyKey:'runtime-candidate',candidate})
 });
 const denied=await handleWorkspaceMcpWorkerRequest(request(),env);
 assert.equal(denied.status,403);
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_verification_candidates').get().n,0);
 const allowed=await handleWorkspaceMcpWorkerRequest(request({'x-workspace-runtime-approval':'single-use-approved'}),env);
 assert.equal(allowed.status,200,await allowed.clone().text());
 const {candidate:stored}=await allowed.json();
 assert.equal(stored.actorKind,'runtime');
 const row=sql.prepare('SELECT actor_context_json FROM improvement_verification_candidates WHERE id=?').get(stored.id);
 assert.equal(JSON.parse(row.actor_context_json).mateId,'mate-one');
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_verification_requests').get().n,0);
});

test('execution discovery pages host metadata without entering Runtime and keeps drafts private',async t=>{
 const {sql,call,principal}=fixture(t),id=(await call('improvement_submit',feedback)).signal.id;
 await call('improvement_propose',{id,objective:'Test coordinated work',acceptanceCriteria:'Check the worker evidence'});
 const task=sql.prepare('SELECT id FROM improvement_tasks WHERE signal_id=?').get(id).id;
 const limits={maxModelRequests:5,maxToolCalls:8,timeoutSeconds:90};
 const request=sql.prepare('INSERT INTO improvement_execution_requests VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 const bind=sql.prepare('INSERT INTO improvement_execution_dispatch(execution_id,runtime_task_id,updated_at) VALUES(?,?,?)');
 const now='2026-11-30T09:00:00Z';
 for(let attempt=1;attempt<=22;attempt++){
  const entry=crypto.randomUUID();
  request.run(entry,id,task,'alice',attempt,'coordinator','coordinator-r1',JSON.stringify({limits}),'never-disclose-instruction','attempt-'+attempt,now);
  bind.run(entry,attempt===22?'admitted-runtime-task':null,now);
 }
 t.mock.method(globalThis,'fetch',async()=>{throw Error('metadata read must not touch Runtime');});
 const args={action:'executions',id},onlyRead={...principal,scopes:['workspace:improvements:read']};
 const page=await call('improvement_read',args,onlyRead);
 assert.equal(page.executions.length,20);
 assert.equal(page.executions[0].runtimeTaskId,'admitted-runtime-task');
 assert.equal(page.executions[0].mateId,'coordinator');
 assert.deepEqual(page.executions[0].limits,limits);
 assert.equal(page.nextBefore,3);
 assert.doesNotMatch(JSON.stringify(page),/never-disclose-instruction|attempt-22/);
 const earlier=await call('improvement_read',{...args,before:page.nextBefore},onlyRead);
 assert.deepEqual(earlier.executions.map(entry=>entry.attempt),[2,1]);assert.equal(earlier.nextBefore,null);
 await assert.rejects(call('improvement_read',args,{...onlyRead,sub:'bob'}),{status:404});
 await assert.rejects(call('improvement_read',args,{...onlyRead,scopes:['workspace:apps:read']}),{status:403});
 await assert.rejects(call('improvement_read',{...args,before:0},onlyRead),{status:400});
 await assert.rejects(call('improvement_read',{...args,taskId:'forged'},onlyRead),{status:400});
 assert.equal(sql.prepare('SELECT count(*) n FROM improvement_execution_events').get().n,0);
});
