import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeFeedbackFixture} from '../../../tests/helpers/runtime-feedback.mjs';
import {runImprovementEventTick} from './improvementEvents.ts';
import {concludeTask} from './storage.ts';
import {handleWorkspaceMcpWorkerRequest} from '../../mcp/src/worker.ts';
import {handleMateRuntimeRequest} from './index.ts';
const setup=t=>{const f=runtimeFeedbackFixture();t.after(()=>f.close());return f;};
const rows=f=>f.runtime.database.prepare('SELECT * FROM mate_improvement_outbox ORDER BY id').all();
const reports=f=>f.core.database.prepare('SELECT * FROM improvement_signals').all();
const eventRequest=(f,reference,headers={},method='POST')=>new Request('https://mcp.test/internal/runtime/events/run-failed',{method,headers:{authorization:'Bearer '+f.env.MATE_RUNTIME_SERVICE_TOKEN,'content-type':'application/json','x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org-one',...headers},...(method==='POST'?{body:JSON.stringify(reference)}:{})});

test('actual task failure reaches MCP and private feedback through fresh Runtime proof',async t=>{
 const f=setup(t);await f.enable();const failed=await f.task();assert.equal(rows(f).length,1);
 const result=await runImprovementEventTick(f.env);assert.equal(result.recorded,1);assert.equal(rows(f)[0].state,'recorded');assert.equal(f.state.authCalls,1);assert.equal(f.state.appsCalls,1);
 assert.equal(reports(f).length,1);assert.equal(reports(f)[0].author_user_id,'alice');assert.equal(reports(f)[0].intake_kind,'runtime');
 const source=f.core.database.prepare('SELECT * FROM improvement_sources').get();assert.deepEqual(JSON.parse(source.reference_json),failed.reference);assert.equal(source.snapshot_json.includes('private'),false);
 assert.equal(f.runtime.database.prepare('PRAGMA foreign_key_check').all().length,0);
 assert.equal((await runImprovementEventTick(f.env)).recorded,0);assert.equal(f.state.deliveryCalls,1);
});

test('only failed live runs enqueue; preview, completion, cancellation and queued failures do not',async t=>{
 const f=setup(t);
 for(const options of [{mode:'preview'},{outcome:'completed'},{outcome:'cancelled'},{start:false}])await f.task(options);
 assert.equal(rows(f).length,0);await f.task();assert.equal(rows(f).length,1);
 // An explicit opt-in is needed even with a valid internal service credential.
 assert.equal((await runImprovementEventTick(f.env)).ignored,1);assert.equal(f.state.authCalls,0);assert.equal(reports(f).length,0);
});

test('outbox insertion and task conclusion commit or roll back together',async t=>{
 const f=setup(t),running=await f.task({outcome:null});
 f.runtime.database.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON mate_improvement_outbox BEGIN SELECT RAISE(ABORT,'synthetic rollback');END;");
 const finish=()=>concludeTask(f.runtime,'mate-one','alice','live',running.task.id,{outcome:'failed',summary:'failure'});
 await assert.rejects(finish,/synthetic rollback/);
 assert.equal(f.runtime.database.prepare('SELECT status FROM mate_tasks').get().status,'running');assert.equal(f.runtime.database.prepare('SELECT status FROM mate_task_runs').get().status,'running');assert.equal(rows(f).length,0);
 f.runtime.database.exec('DROP TRIGGER fail_outbox');await finish();assert.equal(rows(f).length,1);
});

test('lost MCP reply retries after backoff without duplicating the report',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T00:00:00Z')});
 const f=setup(t);await f.enable();await f.task();f.state.dropReply=true;
 assert.equal((await runImprovementEventTick(f.env)).retried,1);assert.equal(reports(f).length,1);assert.equal(rows(f)[0].state,'pending');assert.equal(rows(f)[0].next_attempt_at,Date.now()+60000);
 assert.equal((await runImprovementEventTick(f.env)).recorded,0);t.mock.timers.tick(60000);
 assert.equal((await runImprovementEventTick(f.env)).recorded,1);assert.equal(reports(f).length,1);assert.equal(rows(f)[0].attempts,2);assert.equal(f.state.authCalls,1);
});

test('concurrent ticks respect durable leases and a crashed lease can be recovered',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T00:00:00Z')});
 const f=setup(t);await f.enable();await f.task();
 const results=await Promise.all([runImprovementEventTick(f.env),runImprovementEventTick(f.env)]);assert.equal(results.reduce((n,r)=>n+r.recorded,0),1);assert.equal(f.state.deliveryCalls,1);
 await f.task();f.runtime.database.prepare("UPDATE mate_improvement_outbox SET lease_token='crashed',lease_until=? WHERE state='pending'").run(Date.now()+120000);
 assert.equal((await runImprovementEventTick(f.env)).recorded,0);t.mock.timers.tick(120001);assert.equal((await runImprovementEventTick(f.env)).recorded,1);assert.equal(reports(f).length,2);
});

test('service authentication, org binding, strict references and run ownership reject forgery',async t=>{
 const f=setup(t);await f.enable();await f.enable({},'bob');const {reference}=await f.task();
 for(const [headers,input,status,method] of [[{authorization:'Bearer wrong'},reference,401],[{'x-workspace-runtime-org-id':'other'},reference,403],[{}, {...reference,userId:'bob'},400],[{},reference,405,'GET']]){
  const response=await handleWorkspaceMcpWorkerRequest(eventRequest(f,input,headers,method),f.mcp);assert.equal(response.status,status,await response.clone().text());
 }
 const stolen=await handleWorkspaceMcpWorkerRequest(eventRequest(f,reference,{'x-workspace-runtime-user-id':'bob','x-workspace-runtime-role':'admin'}),f.mcp);assert.deepEqual(await stolen.json(),{outcome:'ignored'});assert.equal(reports(f).length,0);
 const proofUrl='https://runtime.test/internal/events/failed-run?'+new URLSearchParams({userId:'alice',mateId:'mate-one',taskId:reference.taskId,runId:reference.runId});
 assert.equal((await handleMateRuntimeRequest(new Request(proofUrl),f.env)).status,401);
 assert.equal((await handleMateRuntimeRequest(new Request(proofUrl,{headers:{authorization:'Bearer '+f.env.MATE_RUNTIME_SERVICE_TOKEN,'x-workspace-runtime-org-id':'wrong'}}),f.env)).status,403);
 assert.equal((await runImprovementEventTick(f.env)).recorded,1);
});

test('fresh Auth status, organization and Agent ACL are checked before recording',async t=>{
 for(const revoke of ['auth','org','agent','department','core']){
  const f=setup(t);await f.enable();await f.task();
  if(revoke==='auth')f.state.authActive=false;
  if(revoke==='org')f.state.authOrg='wrong';
  if(revoke==='agent')f.definition.release.manifest.invocationPolicy.visibility='private';
  if(revoke==='department'){f.definition.release.manifest.invocationPolicy.visibility='targets';f.definition.release.manifest.invocationPolicy.targetIds=['department:engineering'];f.state.departmentId='revoked';}
  if(revoke==='core')f.core.database.exec("UPDATE users SET status='inactive' WHERE id='alice'");
  assert.equal((await runImprovementEventTick(f.env)).ignored,1,revoke);assert.equal(reports(f).length,0,revoke);
 }
});

test('transient proof failure retries, while disabled module terminally ignores the event',async t=>{
 const f=setup(t);await f.enable();await f.task();f.state.authStatus=503;
 assert.equal((await runImprovementEventTick(f.env)).retried,1);assert.equal(reports(f).length,0);assert.equal(rows(f)[0].last_error,'runtime_event_delivery_failed');
 f.runtime.database.exec('UPDATE mate_improvement_outbox SET next_attempt_at=0');f.mcp.WORKSPACE_MODULES_JSON='[]';
 assert.equal((await runImprovementEventTick(f.env)).ignored,1);assert.equal(reports(f).length,0);
});

test('a tick is bounded, expires old events, and prunes only old delivery metadata',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T00:00:00Z')});
 const f=setup(t);await f.enable();for(let i=0;i<11;i++)await f.task();
 assert.equal((await runImprovementEventTick(f.env)).recorded,10);assert.equal(rows(f).filter(r=>r.state==='pending').length,1);
 t.mock.timers.tick(8*86400000);assert.equal((await runImprovementEventTick(f.env)).expired,1);assert.equal(f.state.deliveryCalls,10);
 t.mock.timers.tick(31*86400000);await runImprovementEventTick(f.env);assert.equal(rows(f).length,0);assert.equal(reports(f).length,10);assert.equal(f.runtime.database.prepare('SELECT count(*) n FROM mate_task_runs').get().n,11);
 assert.equal((await runImprovementEventTick({...f.env,WORKSPACE_MCP_SERVICE:undefined})).configured,false);
});

test('parent termination enqueues failed running delegates through the same transaction',async t=>{
 const {createTask,startTask}=await import('./storage.ts');const {defaultTaskExecutionLimits}=await import('../../../src/shared/taskExecution.ts');
 const f=setup(t),parent=await createTask(f.runtime,f.definition,f.principal,'live',{channel:'mate_call',instruction:'Coordinate',executionLimits:defaultTaskExecutionLimits},{internalToolTask:true});
 const running=await startTask(f.runtime,'mate-one',f.principal,'live',parent.id,'release-one');
 const child=await createTask(f.runtime,f.definition,{...f.principal,callerKind:'mate'},'live',{channel:'mate_call',instruction:'Delegate',executionLimits:defaultTaskExecutionLimits},{internalToolTask:true,delegation:{mateId:'mate-one',taskId:parent.id,runId:running.run.id,deadline:new Date(Date.now()+60000).toISOString(),maxChildren:1}});
 await startTask(f.runtime,'mate-one',f.principal,'live',child.id,'release-one');
 await concludeTask(f.runtime,'mate-one','alice','live',parent.id,{outcome:'failed',summary:'Coordinator stopped'});
 assert.equal(rows(f).length,2);assert.deepEqual(new Set(rows(f).map(r=>r.task_id)),new Set([parent.id,child.id]));
 assert.equal(f.runtime.database.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('delivery backoff grows to one hour without retaining upstream error text',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T00:00:00Z')});
 const f=setup(t);await f.task();f.env.WORKSPACE_MCP_SERVICE={fetch:async()=>{throw Error('sensitive upstream detail');}};
 for(let attempt=0;attempt<9;attempt++){
  assert.equal((await runImprovementEventTick(f.env)).retried,1);
  const delay=Math.min(3600000,60000*2**Math.min(attempt,6));assert.equal(rows(f)[0].next_attempt_at,Date.now()+delay);assert.equal(rows(f)[0].last_error,'runtime_event_delivery_failed');t.mock.timers.tick(delay);
 }
 assert.equal(rows(f)[0].attempts,9);assert.equal(reports(f).length,0);
});
