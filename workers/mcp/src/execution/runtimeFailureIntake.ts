import {receiveRuntimeFailure} from '../../../../functions/api/improvements/automatic.ts';
import {runtimeFailureReferenceSchema} from '../../../../functions/api/improvements/runtimeFailureSource.ts';
import {body} from '../../../../functions/api/improvements/service.ts';
import {workspaceModulesFromEnv} from '../../../../src/shared/workspaceModules.ts';
import {runtimeEventJson} from '../../../../src/shared/runtimeEventTransport.ts';
import {HttpError,type Env} from '../types.ts';

/** Internal event transport, not an Agent tool. Collection needs an opted-in user policy. */
export async function receiveRuntimeFailureRequest(request:Request,env:Env){
 const userId=request.headers.get('x-workspace-runtime-user-id')??'',org=request.headers.get('x-workspace-runtime-org-id');
 if(!env.APPS_ORG_ID||org!==env.APPS_ORG_ID)throw new HttpError(403,'runtime_event_org_invalid');
 if(!userId||userId.length>180)throw new HttpError(400,'runtime_event_user_invalid');
 if(!workspaceModulesFromEnv(env).includes('mate'))return {outcome:'ignored'};
 try{
  const parsed=runtimeFailureReferenceSchema.safeParse(await body(request));
  if(!parsed.success)throw new HttpError(400,'runtime_failure_reference_invalid');
  // Runtime stores the canonical Portal user ID; never reinterpret it as an Auth
  // subject or infer ownership from email or caller-supplied role headers.
  const user=await env.DB.prepare('SELECT id FROM users WHERE id=? AND status=\'active\'').bind(userId).first<{id:string}>();
  if(!user)return {outcome:'ignored'};
  return await receiveRuntimeFailure(env.DB,user.id,parsed.data,async()=>{
   if(!env.MATE_RUNTIME)throw new HttpError(503,'runtime_event_source_unavailable');
   const query=new URLSearchParams({userId:user.id,mateId:parsed.data.mateId,taskId:parsed.data.taskId,runId:parsed.data.runId});
   const result=await runtimeEventJson(new Request('https://runtime.internal/internal/events/failed-run?'+query,{headers:{authorization:'Bearer '+env.MATE_RUNTIME_SERVICE_TOKEN!.trim(),'x-workspace-runtime-org-id':org}}),request=>env.MATE_RUNTIME!.fetch(request),15000);
   if(!result.ok)throw new HttpError([403,404].includes(result.status)?404:502,'runtime_event_source_unavailable');
   return result.body.run;
  });
 }catch(error){
  if(error instanceof Error&&'status' in error&&error.status===404)return {outcome:'ignored'};
  if(error instanceof Error&&'status' in error)throw new HttpError(Number(error.status),error.message);
  throw error;
 }
}
