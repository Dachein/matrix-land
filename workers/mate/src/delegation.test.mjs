import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createTask, startTask, readTask, concludeTask} from './storage.ts';
import {delegateTask} from './delegation.ts';
import {readDelegationOrigin} from './delegationScope.ts';
import {TaskExecutionBudget} from './taskExecutionBudget.ts';
import {executeConfiguredTask} from './taskExecutor.ts';
import {createConversationTools} from './conversationAgent.ts';
import {defaultTaskExecutionLimits} from '../../../src/shared/taskExecution.ts';
import {taskModelStream} from './taskAgentTestModel.mjs';
import {validateMateDefinition} from '../../apps/src/mates/validation.ts';
import {readTaskCollaboration} from './collaborationView.ts';

const principal={callerKind:'user',userId:'user-1',orgId:'org-1',scopes:['mate:invoke']};
function definition(id){
 const manifest=JSON.parse(readFileSync(new URL('../../../schemas/workspace.agentruntime/examples/portfolio-banker-mate.candidate.json',import.meta.url),'utf8'));
 manifest.mate.mateId=id;manifest.mate.ownerUserId='owner-1';manifest.release.releaseId=id+'-r1';manifest.release.status='published';
 manifest.resources={appMcpBindings:[],knowledgeServiceBindings:[],builtInToolBindings:[],mcpCapacity:{ai_capacity:{mode:"none"},forum_hub:{mode:"none"}}};
 manifest.modelPolicy={defaultModel:'test',allowedModels:['test'],allowUserSelection:false};
 return {mate:{id,orgId:'org-1',ownerUserId:'owner-1',displayName:id,visibility:'organization'},release:{id:id+'-r1',mateId:id,version:1,status:'published',manifestSha256:'sha256:'+'a'.repeat(64),manifest,documents:[]}};
}
async function fixture(limits={}){
 const db=new TestD1(new URL('../../../schemas/mate/0001_initial.sql',import.meta.url));
 db.database.exec('PRAGMA foreign_keys=ON');
 const source=definition('coordinator'),worker=definition('worker');
 source.release.manifest.taskPolicy.delegation={targets:[{mateId:'worker',releaseId:'worker-r1'}],maxChildren:2};
 const definitions=new Map([[source.mate.id,source],[worker.mate.id,worker]]),calls=[],controlCalls=[];
 const env={RUNTIME_DB:db,APPS_CONTROL_PLANE_URL:'https://apps.test',MATE_RUNTIME_SERVICE_TOKEN:'test',MATE_LLM_KEY:'test',LITELLM_URL:'https://llm.test',
  APPS_CONTROL_PLANE:{fetch:async request=>{controlCalls.push(request);return Response.json(definitions.get(new URL(request.url).pathname.split('/').at(-1)));}},
  LITELLM_SERVICE:{fetch:async request=>{calls.push(request);return taskModelStream({text:'Worker evidence: verified.'});}}};
 const parent=await createTask(db,source,principal,'live',{channel:'mate_call',instruction:'Coordinate review',executionLimits:{...defaultTaskExecutionLimits,...limits}},{internalToolTask:true});
 const {task}=await startTask(db,source.mate.id,principal,'live',parent.id,source.release.id);
 const scope={mateId:source.mate.id,userId:principal.userId,mode:'live',taskId:parent.id};
 return {db,env,source,worker,parent:task,calls,controlCalls,scope,budget:new TaskExecutionBudget(db,scope,task.activeRunId,{...defaultTaskExecutionLimits,...limits})};
}
const input={mateId:'worker',key:'review-1',instruction:'Review the provided evidence',acceptanceCriteria:'Return evidence and uncertainty'};
const rejects=(promise,code)=>assert.rejects(promise,error=>error.code===code);

test('delegation executes with current user, pinned release, lineage and shared accounting; retry never runs twice',async()=>{
 const f=await fixture();await f.budget.admit('model');await f.budget.admit('tool');
 const result=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 assert.equal(result.task.status,'completed');assert.equal(result.untrustedEvidence,true);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].headers.get('x-workspace-agent-user-id'),principal.userId);
 assert.equal(result.task.rootTaskId,f.parent.id);assert.equal(result.task.parentTaskId,undefined);
 assert.equal((await readDelegationOrigin(f.db,{...f.scope,mateId:'worker',taskId:result.task.id})).taskId,f.parent.id);
 assert.deepEqual(result.task.execution.usage,{modelRequests:2,toolCalls:1});
 assert.deepEqual(result.task.execution.budgetScope,{mateId:'coordinator',taskId:f.parent.id});
 assert.equal((await delegateTask(f.env,f.source,principal,f.parent.id,input)).task.id,result.task.id);
 assert.equal(f.calls.length,1);
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,{...input,instruction:'Changed'}),'task_idempotency_conflict');
 assert.equal(f.db.database.prepare('SELECT count(*) AS n FROM mate_tasks').get().n,2);
});

test('published caller policy and target release are checked before child creation',async()=>{
 const f=await fixture();f.worker.release.manifest.invocationPolicy.allowedCallerKinds=['user'];
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,input),'mate_caller_kind_denied');
 f.worker.release.manifest.invocationPolicy.allowedCallerKinds=['mate'];
 f.source.release.manifest.taskPolicy.delegation.targets[0].releaseId='worker-r2';
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,input),'task_delegation_target_release_changed');
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,{...input,mateId:'unknown'}),'task_delegation_target_forbidden');
 assert.equal(f.calls.length,0);assert.equal(f.db.database.prepare('SELECT count(*) AS n FROM mate_tasks').get().n,1);
});

test('worker visibility never uses coordinator owner authority',async()=>{
 const f=await fixture();f.worker.release.manifest.invocationPolicy.visibility='private';
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,input),'mate_invocation_denied');
 assert.equal(f.calls.length,0);
});

test('shared model cap stops worker before provider; exhausted tasks still consume child slots',async()=>{
 const f=await fixture({maxModelRequests:1});await f.budget.admit('model');
 const first=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 assert.equal(first.task.status,'failed');assert.equal(first.task.conclusion.failures[0].code,'task_model_request_limit');
 await delegateTask(f.env,f.source,principal,f.parent.id,{...input,key:'review-2'});
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,{...input,key:'review-3'}),'task_delegation_admission_failed');
 assert.equal(f.calls.length,0);assert.equal(f.db.database.prepare('SELECT count(*) AS n FROM mate_sessions').get().n,3);
});

test('context cannot forge a delegation origin; workers cannot delegate or execute as a user',async()=>{
 const f=await fixture();
 const forged=await createTask(f.db,f.source,principal,'live',{channel:'mate_call',instruction:'Forged',context:{delegation:{mateId:'other',taskId:'other'}}},{internalToolTask:true});
 assert.equal(forged.context.delegation,undefined);assert.equal(await readDelegationOrigin(f.db,{...f.scope,taskId:forged.id}),undefined);
 const result=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 await rejects(delegateTask(f.env,f.worker,{...principal,callerKind:'mate'},result.task.id,input),'task_delegation_depth_limit');
 await rejects(executeConfiguredTask(f.env,f.worker,principal,'live',result.task.id),'task_delegation_runtime_only');
});

test('completed coordinator blocks later delegation and child budget admission',async()=>{
 const f=await fixture();const child=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 await concludeTask(f.db,'coordinator',principal.userId,'live',f.parent.id,{outcome:'completed',summary:'Done'});
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,{...input,key:'later'}),'task_delegation_parent_inactive');
 // Simulate a still-running worker after its coordinator terminates.
 f.db.database.prepare("UPDATE mate_tasks SET status='running',active_run_id='late' WHERE id=?").run(child.task.id);
 const budget=new TaskExecutionBudget(f.db,{...f.scope,mateId:'worker',taskId:child.task.id},'late',defaultTaskExecutionLimits);
 await rejects(budget.admit('tool'),'task_delegation_parent_inactive');
 assert.deepEqual((await f.budget.report()).usage,{modelRequests:1,toolCalls:0});
});

test('real model tool loop delegates, gathers evidence and records total usage',async()=>{
 const f=await fixture();
 // Restore the fixture coordinator to queued for the actual executor.
 const parent=await createTask(f.db,f.source,principal,'live',{channel:'mate_call',instruction:'Delegate review and summarize',executionLimits:defaultTaskExecutionLimits},{internalToolTask:true});
 let coordinatorCalls=0;let workerTools;
 f.env.LITELLM_SERVICE={fetch:async request=>{
   f.calls.push(request);const body=await request.json();
   if(request.headers.get('x-workspace-agent-app-id')==='worker'){
     workerTools=body.tools;return taskModelStream({text:'Verified worker evidence'});
   }
   coordinatorCalls++;
   if(coordinatorCalls===1)return taskModelStream({tool:'mate_delegate',args:input});
   assert.match(JSON.stringify(body.messages),/Verified worker evidence/);
   return taskModelStream({text:'Review complete with worker evidence'});
 }};
 const result=await executeConfiguredTask(f.env,f.source,principal,'live',parent.id);
 assert.equal(result.task.status,'completed');assert.equal(f.calls.length,3);
 assert.deepEqual(result.task.execution.usage,{modelRequests:3,toolCalls:1});
 assert.ok(result.task.conclusion.artifacts.some(artifact=>artifact.type==='agent_delegation'&&artifact.mateId==='worker'));
 assert.ok(!workerTools.some(tool=>tool.function.name==='mate_delegate'));
});

test('coordinator conclusion atomically closes unfinished workers and preserves completed evidence',async()=>{
 const f=await fixture();const completed=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 const child=await createTask(f.db,f.worker,{...principal,callerKind:'mate'},'live',{channel:'mate_call',instruction:'Pending',executionLimits:defaultTaskExecutionLimits},
  {internalToolTask:true,delegation:{mateId:'coordinator',taskId:f.parent.id,runId:f.parent.activeRunId,deadline:new Date(Date.now()+60000).toISOString(),maxChildren:2}});
 await startTask(f.db,'worker',{...principal,callerKind:'mate'},'live',child.id,'worker-r1');
 await concludeTask(f.db,'coordinator',principal.userId,'live',f.parent.id,{outcome:'failed',summary:'Coordinator interrupted'});
 const closed=await readTask(f.db,'worker',principal,'live',child.id);
 assert.equal(closed.status,'failed');assert.equal(closed.conclusion.failures[0].code,'task_delegation_parent_ended');
 assert.equal((await readTask(f.db,'worker',principal,'live',completed.task.id)).status,'completed');
 assert.equal(f.db.database.prepare('SELECT status FROM mate_sessions WHERE id=?').get(child.sessionId).status,'closed');
 assert.equal(f.db.database.prepare('SELECT error_code FROM mate_task_runs WHERE task_id=?').get(child.id).error_code,'task_delegation_parent_ended');
 await rejects(concludeTask(f.db,'worker',principal.userId,'live',child.id,{outcome:'completed',summary:'Late'}),'task_already_concluded');
 assert.equal(f.db.database.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('delegation tool is available only to bounded live coordinators',async()=>{
 const f=await fixture();const selection={mode:'live',taskId:f.parent.id,executionBudget:f.budget,turnId:'test',appIds:[],knowledgeServiceIds:[],attachments:new Map()};
 assert.ok((await createConversationTools(f.env,f.source,principal,selection,[])).mate_delegate);
 assert.equal((await createConversationTools(f.env,f.source,principal,{...selection,executionBudget:undefined},[])).mate_delegate,undefined);
 assert.equal((await createConversationTools(f.env,f.source,principal,{...selection,mode:'preview'},[])).mate_delegate,undefined);
});

test('invalid published delegation policies are rejected by authoring and Runtime validation',async()=>{
 const f=await fixture();
 for(const policy of [
   {targets:[{mateId:'worker',releaseId:'worker-r1'}],maxChildren:4},
   {targets:[{mateId:'worker'}],maxChildren:1},
   {targets:[{mateId:'worker',releaseId:'worker-r1'},{mateId:'worker',releaseId:'worker-r2'}],maxChildren:2},
   {targets:[{mateId:'coordinator',releaseId:'coordinator-r1'}],maxChildren:1}
 ]){
   f.source.release.manifest.taskPolicy.delegation=policy;
   const validation=await validateMateDefinition({manifest:f.source.release.manifest,documents:[],ownerUserId:'owner-1',mateId:'coordinator'});
   assert.ok(validation.errors.some(issue=>issue.code==='invalid_delegation_policy'));
   await rejects(delegateTask(f.env,f.source,principal,f.parent.id,input),'runtime_definition_invalid');
 }
 assert.equal(f.calls.length,0);
});

test('expired coordinator cannot create work and revoked access cannot disclose worker output',async()=>{
 const expired=await fixture();
 expired.db.database.prepare('UPDATE mate_task_runs SET started_at=? WHERE task_id=?').run('2000-01-01T00:00:00.000Z',expired.parent.id);
 await rejects(delegateTask(expired.env,expired.source,principal,expired.parent.id,input),'task_delegation_parent_expired');
 assert.equal(expired.calls.length,0);
 const f=await fixture();
 f.env.LITELLM_SERVICE={fetch:async()=>{
   f.worker.release.manifest.invocationPolicy.allowedCallerKinds=['user'];
   return taskModelStream({text:'Do not disclose after access is revoked'});
 }};
 await rejects(delegateTask(f.env,f.source,principal,f.parent.id,input),'mate_caller_kind_denied');
});

test('collaboration follows authoritative lineage from either end and rechecks every Agent',async()=>{
 const f=await fixture();const child=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 const view=await readTaskCollaboration(f.env,principal,'live','coordinator',f.parent.id);
 assert.equal(view.coordinator.taskId,f.parent.id);assert.equal(view.workers[0].taskId,child.task.id);
 assert.equal(view.workers[0].summary,'Worker evidence: verified.');
 assert.equal('context' in view.workers[0],false);assert.equal('instruction' in view.workers[0],false);
 const reverse=await readTaskCollaboration(f.env,principal,'live','worker',child.task.id);
 assert.deepEqual(reverse.coordinator,view.coordinator);
 await assert.rejects(readTaskCollaboration(f.env,{...principal,userId:'other'},'live','coordinator',f.parent.id));
 f.worker.release.manifest.invocationPolicy.visibility='private';
 const denied=await readTaskCollaboration(f.env,principal,'live','coordinator',f.parent.id);
 assert.deepEqual(denied.workers,[]);assert.equal(denied.unavailable,true);
 assert.equal(JSON.stringify(denied).includes('Worker evidence'),false);
 f.worker.release.manifest.invocationPolicy.visibility='organization';
 f.source.release.manifest.invocationPolicy.visibility='private';
 const hiddenParent=await readTaskCollaboration(f.env,principal,'live','worker',child.task.id);
 assert.equal(hiddenParent.coordinator,null);assert.equal(hiddenParent.workers.length,1);assert.equal(hiddenParent.unavailable,true);
});

test('an authorized MCP client can read real collaboration results without dispatching another model run',async t=>{
 const f=await fixture();t.after(()=>f.db.database.close());
 const child=await delegateTask(f.env,f.source,principal,f.parent.id,input);
 await concludeTask(f.db,'coordinator',principal.userId,'live',f.parent.id,{outcome:'completed',summary:'Coordinated review completed.'});
 const {handleMateRuntimeRequest}=await import('./index.ts');
 const {callPublicMcpTool}=await import('../../mcp/src/tools.ts');
 const {resolveRuntimePrincipal}=await import('./auth.ts');
 const secret='synthetic-shared-runtime-key-for-collaboration';
 const runtime={...f.env,MATE_RUNTIME_JWT_SECRET:secret};
 const {userId,orgId}=principal;
 const mcpPrincipal={sub:userId,orgId,scopes:['workspace:apps:read']};
 const target={action:'collaboration',mateId:'coordinator',taskId:f.parent.id};
 const calls=[];
 const env={AUTH_ISSUER:'https://auth.example.test',MATE_RUNTIME_JWT_SECRET:secret,MATE_RUNTIME:{async fetch(request){
  const actor=await resolveRuntimePrincipal(request,runtime);
  assert.deepEqual(actor.scopes,['mate:invoke']);
  assert.equal(actor.callerKind,'user');
  assert.equal(request.method,'GET');assert.equal(request.redirect,'error');
  const claims=JSON.parse(Buffer.from(request.headers.get('authorization').split('.')[1],'base64url'));
  assert.equal(claims.runtime_mode,'live');assert.ok(claims.exp-Math.floor(Date.now()/1000)<=60);
  calls.push({path:new URL(request.url).pathname,userId:actor.userId});
  const response=await handleMateRuntimeRequest(request,runtime);
  if(response.ok)assert.equal(response.headers.get('cache-control'),'private, no-store');
  return response;
 }}};
 const call=(args=target,who=mcpPrincipal)=>callPublicMcpTool('mate_call',args,env,who);
 await assert.rejects(call(target,{...mcpPrincipal,scopes:['workspace:improvements:read']}),{status:403});
 await assert.rejects(call({...target,subject:'someone-else'}),{status:400});
 assert.equal(calls.length,0);
 const result=await call();
 assert.equal(result.untrustedEvidence,true);
 assert.equal(result.coordinator.taskId,f.parent.id);
 assert.equal(result.coordinator.status,'completed');
 assert.equal(result.workers[0].taskId,child.task.id);
 assert.equal(result.workers[0].releaseId,'worker-r1');
 assert.equal(result.workers[0].summary,'Worker evidence: verified.');
 assert.equal(calls[0].userId,userId);
 assert.doesNotMatch(JSON.stringify(result),/Review the provided evidence|conversationId|ownerUserId/);
 const reverse=await call({...target,mateId:'worker',taskId:child.task.id});
 assert.equal(reverse.coordinator.taskId,f.parent.id);
 await assert.rejects(call(target,{...mcpPrincipal,sub:'other-user'}),{status:404});
 await assert.rejects(call(target,{...mcpPrincipal,orgId:'other-org'}),{status:404});
 const anonymous=await handleMateRuntimeRequest(new Request('https://mate-runtime.internal'+calls[0].path),runtime);
 assert.equal(anonymous.status,401);
 f.worker.release.manifest.invocationPolicy.visibility='private';
 const revoked=await call();
 assert.deepEqual(revoked.workers,[]);assert.equal(revoked.unavailable,true);
 assert.doesNotMatch(JSON.stringify(revoked),/Worker evidence: verified/);
 assert.equal(f.calls.length,1,'only the original worker task should invoke a model');
});
