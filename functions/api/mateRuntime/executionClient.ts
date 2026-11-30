import { improvementRuntimeTaskSchema, type ImprovementAgent, type ImprovementRuntimeTask } from '../../../src/shared/improvementExecution.ts';
import { HttpError } from '../http.ts';

/** Fixed-origin, bounded server-to-server transport. Never expose the token. */
export async function executionRuntimeRequest(origin: string, token: string, path: string,
  options: { method?: 'GET'|'POST'; body?: Record<string,unknown>; key?: string } = {}, fetchImpl: typeof fetch = fetch
) {
  let response: Response;
  try {
    response = await fetchImpl(new URL(path,origin), {
      method: options.method ?? 'GET', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{accept:'application/json',authorization:`Bearer ${token}`,
        ...(options.body ? {'content-type':'application/json'} : {}), ...(options.key ? {'Idempotency-Key':options.key} : {})},
      ...(options.body ? {body:JSON.stringify(options.body)} : {})
    });
  } catch { throw new HttpError(502,'execution_runtime_unavailable'); }
  const reader=response.body?.getReader(); if(!reader)throw new HttpError(502,'execution_runtime_invalid');
  const chunks:Uint8Array[]=[];let size=0;
  try {
    while(true){const{value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144){await reader.cancel();throw new HttpError(502,'execution_runtime_invalid');}chunks.push(value);}
  } catch(error) {
    if(error instanceof HttpError)throw error;
    throw new HttpError(502,'execution_runtime_unavailable');
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let payload:Record<string,unknown>;
  try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error();}
  catch{throw new HttpError(502,'execution_runtime_invalid');}
  if(!response.ok){
    const code=typeof payload.error==='string'&&['task_not_queued','task_state_changed','task_release_changed','task_admission_cancelled','task_admission_gone','task_queue_timeout','task_idempotency_conflict'].includes(payload.error)?payload.error:'execution_runtime_unavailable';
    throw new HttpError([403,404].includes(response.status)?404:[409,410].includes(response.status)?response.status:502,code);
  }
  return payload;
}

export function runtimeTask(payload:Record<string,unknown>,mateId:string,taskId?:string):ImprovementRuntimeTask {
  const candidate=payload.task as Record<string,unknown>|undefined;
  const conclusion=candidate?.conclusion as Record<string,unknown>|undefined;
  const projected=typeof conclusion?.summary==='string'?{...candidate,conclusion:{...conclusion,summary:conclusion.summary.slice(0,8000),summaryTruncated:conclusion.summary.length>8000}}:candidate;
  const parsed=improvementRuntimeTaskSchema.safeParse(projected);
  if(!parsed.success||parsed.data.mateId!==mateId||taskId&&parsed.data.id!==taskId)throw new HttpError(502,'execution_runtime_invalid');
  return parsed.data;
}

export function runtimeAgent(payload:Record<string,unknown>,mateId:string):ImprovementAgent {
  const mate=payload.mate as Record<string,unknown>|undefined,release=payload.release as Record<string,unknown>|undefined;
  const capabilities=payload.taskExecution as Record<string,unknown>|undefined;
  const surface=payload.surface as {channels?:string[]}|undefined;
  if(mate?.id!==mateId||typeof mate.displayName!=='string'||typeof release?.id!=='string')throw new HttpError(502,'execution_runtime_invalid');
  if(capabilities?.schemaVersion!=='workspace.task-execution/v1')throw new HttpError(503,'execution_runtime_upgrade_required');
  return {id:mateId,name:mate.displayName.slice(0,160),releaseId:release.id,
    admissionReady:capabilities.admissionReady===true&&surface?.channels?.includes('mate_call')===true,
    cancellationReady:capabilities.admissionReady===true};
}
