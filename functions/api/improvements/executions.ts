import { executionCoordinate, improvementExecutionInputSchema, type ImprovementExecution, type ImprovementExecutionInput, type ImprovementExecutionView, type ImprovementRuntimeTask } from '../../../src/shared/improvementExecution.ts';
import type { PagesContext } from '../env.ts';
import { HttpError, requireDb } from '../http.ts';
import { runtimeAgent, runtimeTask } from '../mateRuntime/executionClient.ts';
import {mateCollaborationSchema} from '../../../src/shared/mateCollaboration.ts';
import { body, requestKey } from './service.ts';
import { requireSourceModule } from './sources.ts';

type RuntimeCall = (context:PagesContext,reference:{mateId:string;taskId?:string},action:'inspect'|'create'|'read'|'run'|'cancel'|'collaboration',input?:{body?:Record<string,unknown>;key?:string})=>Promise<Record<string,unknown>>;
type Dependencies = {resolveCurrentUser(context:PagesContext):Promise<{id:string}>;runtime:RuntimeCall};
type Row = {id:string;signal_id:string;task_id:string;author_user_id:string;attempt:number;mate_id:string;release_id:string;input_json:string;instruction:string;request_key:string;created_at:string;runtime_task_id:string|null;terminal_status:string|null;settled_at:string|null};
const projection='r.*,d.runtime_task_id,d.terminal_status,d.settled_at';
const from='improvement_execution_requests r JOIN improvement_execution_dispatch d ON d.execution_id=r.id';
const terminal=new Set(['completed','failed','cancelled']);
function assertWrite(request:Request) {
  if(!request.headers.get('content-type')?.toLowerCase().includes('application/json'))throw new HttpError(415,'execution_json_required');
  const origin=request.headers.get('origin');
  if(origin&&origin!==new URL(request.url).origin)throw new HttpError(403,'execution_origin_invalid');
}

async function owned(context:PagesContext,id:string,resolveCurrentUser:Dependencies['resolveCurrentUser']) {
  const user=await resolveCurrentUser(context),db=requireDb(context.env.DB);
  const task=await db.prepare(`SELECT t.id,t.objective,t.acceptance_criteria AS criteria,
    EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=t.signal_id) AS merged
    FROM improvement_tasks t WHERE t.signal_id=? AND t.author_user_id=?`)
    .bind(id,user.id).first<{id:string;objective:string;criteria:string;merged:number}>();
  if(!task)throw new HttpError(404,'improvement_task_not_found');
  return {user,db,task};
}
function metadata(value:Row):ImprovementExecution {
  const input=JSON.parse(value.input_json) as ImprovementExecutionInput;
  return {id:value.id,attempt:value.attempt,mateId:value.mate_id,releaseId:value.release_id,createdAt:value.created_at,
    limits:input.limits,runtimeTaskId:value.runtime_task_id,settled:Boolean(value.settled_at),
    admissionClosed:value.terminal_status==='cancelled'&&!value.runtime_task_id};
}

function executionBefore(request:Request) {
  const query=new URL(request.url).searchParams;
  const before=query.has('before')?Number(query.get('before')):1001;
  if(!Number.isInteger(before)||before<1||before>1001)throw new HttpError(400,'invalid_execution_cursor');
  return before;
}

async function executionHistory(db:D1Database,taskId:string,before:number) {
  const values=await db.prepare(`SELECT ${projection} FROM ${from} WHERE r.task_id=? AND r.attempt<? ORDER BY r.attempt DESC LIMIT 21`)
  .bind(taskId,before).all<Row>();
  const executions=(values.results??[]).slice(0,20).map(metadata);
  return {executions,nextBefore:(values.results??[]).length>20?executions.at(-1)!.attempt:null};
}

/** Returns host-owned attempt metadata without contacting or changing Runtime. */
export async function readImprovementExecutionHistory(context:PagesContext,id:string,resolveCurrentUser:Dependencies['resolveCurrentUser']) {
  const {db,task}=await owned(context,id,resolveCurrentUser);
  return executionHistory(db,task.id,executionBefore(context.request));
}

export function createImprovementExecutionsApi(deps:Dependencies) {
  function enabled(context:PagesContext) {requireSourceModule(context,{kind:'agent_run',mateId:'pending',taskId:'pending',runId:'pending'});}
  async function row(db:D1Database,taskId:string,id?:string) {
    return db.prepare(`SELECT ${projection} FROM ${from} WHERE r.task_id=? ${id?'AND r.id=?':''} ORDER BY r.attempt DESC LIMIT 1`)
      .bind(taskId,...(id?[id]:[])).first<Row>();
  }
  function request(value:Row) {
    const input=JSON.parse(value.input_json) as ImprovementExecutionInput;
    return {key:`improvement-execution:${value.id}`,body:{channel:'mate_call',instruction:value.instruction,
      title:input.locale==='zh-CN'?`改进任务 · 第 ${value.attempt} 次执行`:`Improvement · attempt ${value.attempt}`,
      expectedReleaseId:value.release_id,executionLimits:input.limits,
      context:{locale:input.locale,recordType:'improvement',recordId:value.signal_id}}};
  }
  function checked(payload:Record<string,unknown>,value:Row,known=true) {
    const task=runtimeTask(payload,value.mate_id,known?value.runtime_task_id??undefined:undefined);
    const input=JSON.parse(value.input_json) as ImprovementExecutionInput;
    if(task.releaseId!==value.release_id||JSON.stringify(task.execution.limits)!==JSON.stringify(input.limits))throw new HttpError(502,'execution_runtime_contract_changed');
    return task;
  }
  async function bind(db:D1Database,value:Row,task:ImprovementRuntimeTask) {
    const now=new Date().toISOString();
    await db.batch([
      db.prepare(`UPDATE improvement_execution_dispatch SET runtime_task_id=?,updated_at=? WHERE execution_id=?
        AND (runtime_task_id IS NULL OR runtime_task_id=?) AND (settled_at IS NULL OR runtime_task_id=?)`)
        .bind(task.id,now,value.id,task.id,task.id),
      db.prepare(`INSERT INTO improvement_execution_events(id,execution_id,kind,payload_json,created_at)
        SELECT ?,?,'admitted',?,? WHERE EXISTS(SELECT 1 FROM improvement_execution_dispatch WHERE execution_id=? AND runtime_task_id=?)
        ON CONFLICT(execution_id,kind) DO NOTHING`)
        .bind(crypto.randomUUID(),value.id,JSON.stringify({taskId:task.id,releaseId:task.releaseId}),now,value.id,task.id)
    ]);
    const current=await row(db,value.task_id,value.id);
    if(current?.runtime_task_id!==task.id)throw new HttpError(409,'execution_changed');
    return current;
  }
  async function settle(db:D1Database,value:Row,status:string,task?:ImprovementRuntimeTask) {
    if(!terminal.has(status))return;
    const now=new Date().toISOString();
    await db.batch([
      db.prepare(`UPDATE improvement_execution_dispatch SET terminal_status=?,settled_at=?,updated_at=? WHERE execution_id=? AND settled_at IS NULL`)
        .bind(status,now,now,value.id),
      db.prepare(`INSERT INTO improvement_execution_events(id,execution_id,kind,payload_json,created_at)
        SELECT ?,?,'settled',?,? WHERE EXISTS(SELECT 1 FROM improvement_execution_dispatch WHERE execution_id=? AND terminal_status=?)
        ON CONFLICT(execution_id,kind) DO NOTHING`)
        .bind(crypto.randomUUID(),value.id,JSON.stringify({status,taskId:task?.id??null,runId:task?.activeRunId??null,admissionClosed:!task}),now,value.id,status)
    ]);
  }
  async function readCurrent(context:PagesContext,db:D1Database,value:Row) {
    if(!value.runtime_task_id)return null;
    enabled(context);
    const task=checked(await deps.runtime(context,{mateId:value.mate_id,taskId:value.runtime_task_id},'read'),value);
    if(terminal.has(task.status))await settle(db,value,task.status,task);
    return task;
  }
  async function inspect(context:PagesContext,mateId:string) {
    enabled(context);
    if(!executionCoordinate.safeParse(mateId).success)throw new HttpError(400,'mate_id_invalid');
    return runtimeAgent(await deps.runtime(context,{mateId},'inspect'),mateId);
  }
  async function continueRequest(context:PagesContext,id:string,executionId:string,action:'resume'|'cancel') {
    const {db,task}=await owned(context,id,deps.resolveCurrentUser);
    let value=await row(db,task.id,executionId);
    if(!value)throw new HttpError(404,'execution_not_found');
    if(value.settled_at)return {execution:metadata(value),task:await readCurrent(context,db,value)};
    if(task.merged&&action==='resume')throw new HttpError(409,'improvement_merged');
    const agent=await inspect(context,value.mate_id);
    if(action==='cancel'?!agent.cancellationReady:!agent.admissionReady)throw new HttpError(503,'execution_admission_unavailable');
    const input=request(value);
    if(action==='cancel') {
      const response=await deps.runtime(context,{mateId:value.mate_id},'cancel',input);
      if(response.cancelled!==true)throw new HttpError(502,'execution_runtime_invalid');
      const cancelled=response.task===null?null:checked(response,value);
      if(cancelled&&cancelled.status!=='cancelled')throw new HttpError(502,'execution_runtime_invalid');
      if(cancelled)value=await bind(db,value,cancelled);
      await settle(db,value,'cancelled',cancelled??undefined);
      return {execution:metadata((await row(db,task.id,value.id))!),task:cancelled};
    }
    let current:ImprovementRuntimeTask;
    try {current=checked(await deps.runtime(context,{mateId:value.mate_id},'create',input),value);}
    catch(error) {
      // A concurrent cancellation may seal the admission before create arrives.
      if(error instanceof HttpError&&error.message==='task_admission_cancelled') {
        await settle(db,value,'cancelled');
        return {execution:metadata((await row(db,task.id,value.id))!),task:null};
      }
      throw error;
    }
    value=await bind(db,value,current);
    if(current.status==='queued') {
      try {current=checked(await deps.runtime(context,{mateId:value.mate_id,taskId:current.id},'run'),value);}
      catch(error) {
        if(!(error instanceof HttpError&&['task_not_queued','task_state_changed','task_queue_timeout'].includes(error.message)))throw error;
        current=checked(await deps.runtime(context,{mateId:value.mate_id,taskId:current.id},'read'),value);
      }
    }
    if(terminal.has(current.status))await settle(db,value,current.status,current);
    return {execution:metadata((await row(db,task.id,value.id))!),task:current};
  }
  return {
    async collaboration(context:PagesContext,id:string,executionId:string) {
      const {db,task}=await owned(context,id,deps.resolveCurrentUser);enabled(context);
      const value=await row(db,task.id,executionId);
      if(!value?.runtime_task_id)throw new HttpError(404,'execution_not_found');
      const parsed=mateCollaborationSchema.safeParse(await deps.runtime(context,{mateId:value.mate_id,taskId:value.runtime_task_id},'collaboration'));
      if(!parsed.success||parsed.data.requested.mateId!==value.mate_id||parsed.data.requested.taskId!==value.runtime_task_id)throw new HttpError(502,'execution_runtime_invalid');
      return parsed.data;
    },
    async inspect(context:PagesContext,id:string,mateId:string) {await owned(context,id,deps.resolveCurrentUser);return inspect(context,mateId);},
    async submit(context:PagesContext,id:string) {
      const {user,db,task}=await owned(context,id,deps.resolveCurrentUser);enabled(context);
      assertWrite(context.request);
      const key=requestKey(context.request),parsed=improvementExecutionInputSchema.safeParse(await body(context.request));
      if(!parsed.success)throw new HttpError(400,'invalid_execution_input');
      const input=parsed.data,inputJson=JSON.stringify(input);
      const prior=await db.prepare(`SELECT ${projection} FROM ${from} WHERE r.author_user_id=? AND r.request_key=?`).bind(user.id,key).first<Row>();
      if(prior) {
        if(prior.task_id!==task.id||prior.input_json!==inputJson)throw new HttpError(409,'idempotency_key_conflict');
        return {...await continueRequest(context,id,prior.id,'resume'),replayed:true};
      }
      if(task.merged)throw new HttpError(409,'improvement_merged');
      const latest=await row(db,task.id);
      if((latest?.attempt??0)!==input.baseAttempt)throw new HttpError(409,'execution_attempt_conflict');
      if(latest&&!latest.settled_at) {
        await readCurrent(context,db,latest);
        if(!(await row(db,task.id,latest.id))?.settled_at)throw new HttpError(409,'execution_active');
      }
      const agent=await inspect(context,input.mateId);
      if(!agent.admissionReady)throw new HttpError(503,'execution_admission_unavailable');
      if(agent.releaseId!==input.releaseId)throw new HttpError(409,'task_release_changed');
      const executionId=crypto.randomUUID(),now=new Date().toISOString();
      const instruction=[
        'Work on this explicitly authorized improvement proposal within the published Agent capabilities and supplied execution limits.',
        'Keep all tool authorization and write approvals. Do not automatically approve a delivery or publish changes. Report evidence, unfinished checks and pending approvals accurately.',
        input.locale==='zh-CN'?'Respond in Simplified Chinese.':'Respond in English.',
        'Approved objective:',task.objective,'Acceptance criteria (must be verified; task completion alone is not acceptance):',task.criteria
      ].join('\n\n');
      await db.batch([
        db.prepare(`INSERT INTO improvement_execution_requests(id,signal_id,task_id,author_user_id,attempt,mate_id,release_id,input_json,instruction,request_key,created_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(attempt) FROM improvement_execution_requests WHERE task_id=?),0)=?
          AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
          AND NOT EXISTS(SELECT 1 FROM ${from} WHERE r.task_id=? AND d.settled_at IS NULL)
          ON CONFLICT DO NOTHING`).bind(executionId,id,task.id,user.id,input.baseAttempt+1,input.mateId,input.releaseId,inputJson,instruction,key,now,task.id,input.baseAttempt,id,task.id),
        db.prepare(`INSERT INTO improvement_execution_dispatch(execution_id,updated_at) SELECT id,? FROM improvement_execution_requests WHERE id=? ON CONFLICT DO NOTHING`).bind(now,executionId)
      ]);
      const saved=await db.prepare(`SELECT ${projection} FROM ${from} WHERE r.author_user_id=? AND r.request_key=?`).bind(user.id,key).first<Row>();
      if(!saved)throw new HttpError(409,'execution_attempt_conflict');
      if(saved.task_id!==task.id||saved.input_json!==inputJson)throw new HttpError(409,'idempotency_key_conflict');
      return {...await continueRequest(context,id,saved.id,'resume'),replayed:saved.id!==executionId};
    },
    resume:async(context:PagesContext,id:string,executionId:string)=>{assertWrite(context.request);return continueRequest(context,id,executionId,'resume');},
    cancel:async(context:PagesContext,id:string,executionId:string)=>{assertWrite(context.request);return continueRequest(context,id,executionId,'cancel');},
    async read(context:PagesContext,id:string):Promise<ImprovementExecutionView> {
      const {db,task}=await owned(context,id,deps.resolveCurrentUser),query=new URL(context.request.url).searchParams;
      const before=executionBefore(context.request);
      const latest=await row(db,task.id),selectedId=query.get('execution')??latest?.id;
      let selected=selectedId?await row(db,task.id,selectedId):null;
      if(selectedId&&!selected)throw new HttpError(404,'execution_not_found');
      let current:ImprovementRuntimeTask|null=null,runtimeAvailable=true;
      if(selected) {
        try{current=await readCurrent(context,db,selected);}catch{runtimeAvailable=false;}
        selected=await row(db,task.id,selected.id);
      }
      return {latestAttempt:latest?.attempt??0,readOnly:Boolean(task.merged),...await executionHistory(db,task.id,before),
        selected:selected?metadata(selected):null,task:current,runtimeAvailable};
    }
  };
}
