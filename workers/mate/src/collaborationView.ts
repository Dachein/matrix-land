import {mateCollaborationSchema} from '../../../src/shared/mateCollaboration.ts';
import {loadRuntimeDefinition} from './controlPlane.ts';
import {readDelegationOrigin} from './delegationScope.ts';
import {readTask} from './storage.ts';
import {RuntimeHttpError,type RuntimeEnv,type RuntimePrincipal,type RuntimeMode} from './types.ts';

/** Follow only server-authored lineage, checking each Agent's current access.
 * Cached task artifacts and caller-provided context never authorize a link. */
export async function readTaskCollaboration(env:RuntimeEnv,principal:RuntimePrincipal,mode:RuntimeMode,mateId:string,taskId:string) {
 if(mode!=='live')throw new RuntimeHttpError(409,'task_collaboration_live_only');
 await readTask(env.RUNTIME_DB,mateId,principal,mode,taskId);
 const origin=await readDelegationOrigin(env.RUNTIME_DB,{mateId,userId:principal.userId,mode,taskId});
 const root={mateId:origin?.mateId??mateId,taskId:origin?.taskId??taskId};
 let unavailable=false;
 const signal=AbortSignal.timeout(8000);
 async function node(reference:{mateId:string;taskId:string}) {
  try {
   const definition=await loadRuntimeDefinition(env,principal,reference.mateId,mode,{abortSignal:signal});
   if(definition.mate.id!==reference.mateId)throw new RuntimeHttpError(502,'task_collaboration_invalid');
   const task=await readTask(env.RUNTIME_DB,reference.mateId,principal,mode,reference.taskId);
   const summary=(task.conclusion as {summary?:string}|undefined)?.summary;
   return {...reference,releaseId:task.releaseId,displayName:definition.mate.displayName.slice(0,240),status:task.status,
    ...(typeof summary==='string'?{summary:summary.slice(0,8000)}:{}),...(task.execution?{execution:task.execution}:{})};
  } catch(error) {
   if(error instanceof RuntimeHttpError&&[403,404].includes(error.status)){unavailable=true;return null;}
   throw error;
  }
 }
 const coordinator=await node(root);
 const workers=[];
 if(coordinator) {
  const children=await env.RUNTIME_DB.prepare(`SELECT mate_id AS mateId,task_id AS taskId FROM mate_task_events
   WHERE user_id=? AND runtime_mode=? AND sequence=1 AND type='mate.task.created'
    AND json_extract(payload_json,'$.delegation.mateId')=? AND json_extract(payload_json,'$.delegation.taskId')=? ORDER BY created_at,task_id LIMIT 4`)
   .bind(principal.userId,mode,root.mateId,root.taskId).all<{mateId:string;taskId:string}>();
  if((children.results??[]).length>3)throw new RuntimeHttpError(502,'task_collaboration_invalid');
  for(const reference of children.results??[]) {const worker=await node(reference);if(worker)workers.push(worker);}
 } else if(origin) {
  const worker=await node({mateId,taskId});if(worker)workers.push(worker);
 }
 const result=mateCollaborationSchema.safeParse({requested:{mateId,taskId},coordinator,workers,unavailable});
 if(!result.success)throw new RuntimeHttpError(502,'task_collaboration_invalid');
 return result.data;
}
