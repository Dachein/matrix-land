import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createImprovementsApi} from './service.ts';
import {createImprovementExecutionsApi} from './executions.ts';
import {dispatchImprovementRoutes} from './routes.ts';
import {defaultTaskExecutionLimits} from '../../../src/shared/taskExecution.ts';
import {HttpError} from '../http.ts';

async function fixture(t) {
  const db=new TestD1('schemas/core/0004_improvements.sql'),sql=db.database;t.after(()=>sql.close());
  sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('alice'),('bob');");
  for(const name of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0009_improvement_executions.sql'])sql.exec(readFileSync('schemas/core/'+name,'utf8'));
  const resolveCurrentUser=async ctx=>{if(!ctx.user)throw new HttpError(401,'not_authenticated');return{id:ctx.user};};
  const ctx=(input,{user='alice',key=crypto.randomUUID(),query='',headers={},modules='["mate"]',method}={})=>({user,env:{DB:db,WORKSPACE_MODULES_JSON:modules},request:new Request('https://portal.test/api/improvements'+query,{method:method??(input?'POST':'GET'),headers:{'content-type':'application/json','idempotency-key':key,origin:'https://portal.test',...headers},...(input?{body:JSON.stringify(input)}:{})})});
  const base=createImprovementsApi({resolveCurrentUser});
  const signal=(await base.create(ctx({title:'Improve Studio',description:'Show the correct empty state.'}))).signal;
  await base.propose(ctx({objective:'Explain the Studio failure',acceptanceCriteria:'Provide checked evidence and state what remains untested.'}),signal.id);
  const tasks=new Map(),sealed=new Set(),calls=[];
  let failure,revoked=false,releaseId='release-one';
  const runtime=async(context,reference,action,input)=>{
    calls.push({user:context.user,reference,action,input});
    if(revoked)throw new HttpError(404,'revoked');
    if(failure?.action===action&&failure.before){failure=undefined;throw new HttpError(502,'injected_before_response');}
    let result;
    if(action==='inspect')return {mate:{id:reference.mateId,displayName:'Research Agent'},release:{id:releaseId},surface:{channels:['mate_call']},taskExecution:{schemaVersion:'workspace.task-execution/v1',admissionReady:true}};
    if(action==='collaboration')return {requested:{...reference},coordinator:{mateId:reference.mateId,taskId:reference.taskId,releaseId,displayName:'Coordinator',status:'running',secret:'filtered'},workers:[],unavailable:false};
    if(action==='create') {
      if(sealed.has(input.key))throw new HttpError(410,'task_admission_cancelled');
      if(!tasks.has(input.key)) {
        if(input.body.expectedReleaseId!==releaseId)throw new HttpError(409,'task_release_changed');
        tasks.set(input.key,{id:'task-'+crypto.randomUUID(),mateId:reference.mateId,mode:'live',releaseId,status:'queued',attemptCount:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),execution:{limits:input.body.executionLimits,usage:{modelRequests:0,toolCalls:0}}});
      }
      result={task:structuredClone(tasks.get(input.key))};
    } else if(action==='cancel') {
      const task=tasks.get(input.key);
      if(task&&!['queued','cancelled'].includes(task.status))throw new HttpError(409,'task_not_queued');
      sealed.add(input.key);if(task)task.status='cancelled';result={task:task?structuredClone(task):null,cancelled:true};
    } else {
      const task=[...tasks.values()].find(task=>task.id===reference.taskId);
      if(!task)throw new HttpError(404,'missing');
      // A successful run response is durable queue acceptance, not completion.
      result={task:structuredClone(task)};
    }
    if(failure?.action===action){failure=undefined;throw new HttpError(502,'injected_lost_response');}
    return result;
  };
  const api=createImprovementExecutionsApi({resolveCurrentUser,runtime});
  const input={baseAttempt:0,mateId:'mate-one',releaseId:'release-one',limits:defaultTaskExecutionLimits,locale:'en',confirmed:true};
  return {db,sql,base,api,ctx,signal,input,tasks,calls,sealed,fail:value=>{failure=value;},revoke:()=>{revoked=true;},release:value=>{releaseId=value;},submit:(change={},options)=>api.submit(ctx({...input,...change},options),signal.id)};
}

test('collaboration is bound to the owned improvement execution and clears unauthorized results',async t=>{
 const f=await fixture(t),created=await f.submit();
 const view=await f.api.collaboration(f.ctx(),f.signal.id,created.execution.id);
 assert.equal(view.requested.taskId,created.task.id);assert.equal('secret' in view.coordinator,false);
 const count=f.calls.length;
 await assert.rejects(f.api.collaboration(f.ctx(undefined,{user:'bob'}),f.signal.id,created.execution.id),error=>error.status===404);
 assert.equal(f.calls.length,count);
 const path=`improvements/${f.signal.id}/executions/${created.execution.id}/collaboration`;
 const response=await dispatchImprovementRoutes(f.ctx(),{improvementExecutionsApi:f.api},path);
 assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'private, no-store');
 assert.equal(await dispatchImprovementRoutes(f.ctx({}, {method:'POST'}),{improvementExecutionsApi:f.api},path),undefined);
 f.revoke();await assert.rejects(f.api.collaboration(f.ctx(),f.signal.id,created.execution.id),error=>error.status===404);
});

test('confirmed execution preserves its immutable objective, limits and current Runtime result',async t=>{
  const f=await fixture(t),result=await f.submit();assert.equal(result.execution.attempt,1);assert.equal(result.task.status,'queued');
  const sent=f.calls.find(call=>call.action==='create').input.body;
  assert.match(sent.instruction,/Explain the Studio failure/);assert.match(sent.instruction,/Respond in English/);
  assert.match(sent.instruction,/Do not automatically approve a delivery or publish/);
  assert.equal(sent.expectedReleaseId,'release-one');assert.deepEqual(sent.executionLimits,defaultTaskExecutionLimits);
  assert.equal(Object.hasOwn(sent,'userId'),false);
  const source=[...f.tasks.values()][0];source.status='completed';source.activeRunId='run-one';source.attemptCount=1;
  source.conclusion={summary:'Evidence only; acceptance still required.',failures:[],pendingApprovals:[],secret:'never-return'};
  let view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.task.status,'completed');assert.equal(view.selected.settled,true);
  assert.equal(JSON.stringify(view).includes('never-return'),false);
  source.conclusion.summary='x'.repeat(10000);
  view=await f.api.read(f.ctx(),f.signal.id);
  assert.equal(view.task.status,'completed');assert.equal(view.task.conclusion.summary.length,8000);assert.equal(view.task.conclusion.summaryTruncated,true);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_delivery_events').get().n,0);
  assert.throws(()=>f.sql.exec("UPDATE improvement_execution_requests SET instruction='changed'"),/improvement_execution_immutable/);
  assert.throws(()=>f.sql.exec('DELETE FROM improvement_execution_events'),/improvement_execution_immutable/);
  f.revoke();view=await f.api.read(f.ctx(),f.signal.id);assert.equal(view.task,null);assert.equal(view.runtimeAvailable,false);
  assert.equal(f.sql.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('lost create and run responses recover the same reservation and Runtime task',async t=>{
  for(const action of ['create','run']) {
    const f=await fixture(t),key='stable-execution-'+action;
    f.fail({action});await assert.rejects(()=>f.submit({}, {key}),{status:502});
    assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_execution_requests').get().n,1);
    const recovered=await f.submit({}, {key});assert.equal(recovered.replayed,true);assert.equal(f.tasks.size,1);
    await assert.rejects(()=>f.submit({limits:{...defaultTaskExecutionLimits,maxToolCalls:1}},{key}),{status:409});
    assert.equal(f.tasks.size,1);
  }
});

test('only one attempt wins concurrent requests and active attempts prevent merging',async t=>{
  const f=await fixture(t),results=await Promise.allSettled([f.submit(),f.submit()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.tasks.size,1);
  const target=(await f.base.create(f.ctx({title:'Target',description:'Consolidated issue.'}))).signal;
  await assert.rejects(()=>f.base.merge(f.ctx({targetId:target.id,reason:'Duplicate'}),f.signal.id),{status:409,message:'improvement_execution_active'});
  const execution=(await f.api.read(f.ctx(),f.signal.id)).selected;
  await f.api.cancel(f.ctx({}),f.signal.id,execution.id);
  await f.base.merge(f.ctx({targetId:target.id,reason:'Duplicate'}),f.signal.id);
  assert.equal((await f.api.read(f.ctx(),f.signal.id)).readOnly,true);
  await assert.rejects(()=>f.submit({baseAttempt:1}),{status:409});
});

test('unknown admission can be cancelled by its original key without creating or starting work',async t=>{
  const f=await fixture(t);f.fail({action:'create',before:true});await assert.rejects(()=>f.submit(),{status:502});
  const execution=(await f.api.read(f.ctx(),f.signal.id)).selected;
  const closed=await f.api.cancel(f.ctx({}),f.signal.id,execution.id);
  assert.equal(closed.execution.admissionClosed,true);assert.equal(closed.task,null);assert.equal(f.tasks.size,0);
  assert.equal(f.calls.filter(call=>call.action==='run').length,0);
  assert.equal((await f.api.resume(f.ctx({}),f.signal.id,execution.id)).task,null);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM improvement_execution_events WHERE kind='settled'").get().n,1);
});

test('new attempts require a terminal observation and a fresh explicit confirmation',async t=>{
  const f=await fixture(t);await f.submit();await assert.rejects(()=>f.submit({baseAttempt:1}),{status:409,message:'execution_active'});
  [...f.tasks.values()][0].status='failed';
  await assert.rejects(()=>f.submit({baseAttempt:1,confirmed:false}),{status:400});
  const second=await f.submit({baseAttempt:1,locale:'zh-CN'});assert.equal(second.execution.attempt,2);
  assert.match(f.calls.filter(call=>call.action==='create').at(-1).input.body.instruction,/Respond in Simplified Chinese/);
  assert.equal(f.tasks.size,2);
});

test('authentication, author isolation, same-origin JSON and current Release precede reservation',async t=>{
  const f=await fixture(t);
  for(const [user,status] of [['',401],['bob',404]])await assert.rejects(()=>f.submit({}, {user}),{status});
  await assert.rejects(()=>f.submit({}, {headers:{origin:'https://other.test'}}),{status:403});
  await assert.rejects(()=>f.submit({}, {headers:{'content-type':'text/plain'}}),{status:415});
  await assert.rejects(()=>f.submit({confirmed:false}),{status:400});
  await assert.rejects(()=>f.submit({limits:{...defaultTaskExecutionLimits,maxModelRequests:100}}),{status:400});
  f.release('release-two');await assert.rejects(()=>f.submit(),{status:409,message:'task_release_changed'});
  assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_execution_requests').get().n,0);
});

test('route responses are private and queued execution is not reported as completed',async t=>{
  const f=await fixture(t),services={improvementExecutionsApi:f.api};
  const result=await dispatchImprovementRoutes(f.ctx(f.input),services,`improvements/${f.signal.id}/executions`);
  assert.equal(result.status,202);assert.equal(result.headers.get('cache-control'),'private, no-store');
  const {execution,task}=await result.json();assert.equal(task.status,'queued');
  const cancelled=await dispatchImprovementRoutes(f.ctx({}),services,`improvements/${f.signal.id}/executions/${execution.id}/cancel`);
  assert.equal(cancelled.status,200);assert.equal((await cancelled.json()).task.status,'cancelled');
});
