import {runtimeFailureReferenceSchema,failedRunMetadataSchema} from '../../../src/shared/runtimeFailure.ts';
import {resolveUserRuntimePrincipal} from './runtimeIdentity.ts';
import {loadRuntimeDefinition} from './controlPlane.ts';
import {RuntimeHttpError,type RuntimeEnv} from './types.ts';

/** Current Auth identity plus current Agent ACL; never trust a queued role snapshot. */
export async function readImprovementEventProof(request:Request,env:RuntimeEnv){
 const expected=env.MATE_RUNTIME_SERVICE_TOKEN?.trim(),supplied=request.headers.get('authorization')?.replace(/^Bearer\s+/i,'').trim()??'';
 if(!expected)throw new RuntimeHttpError(503,'runtime_event_service_unavailable');
 let mismatch=supplied.length^expected.length;for(let i=0;i<expected.length;i++)mismatch|=expected.charCodeAt(i)^(supplied.charCodeAt(i)||0);
 if(mismatch)throw new RuntimeHttpError(401,'runtime_event_service_unauthorized');
 if(request.method!=='GET')throw new RuntimeHttpError(405,'method_not_allowed');
 if(!env.APPS_ORG_ID||request.headers.get('x-workspace-runtime-org-id')!==env.APPS_ORG_ID)throw new RuntimeHttpError(403,'runtime_event_org_invalid');
 const query=new URL(request.url).searchParams,userId=query.get('userId')??'';
 if(!userId||userId.length>180||[...query.keys()].some(key=>!['userId','mateId','taskId','runId'].includes(key)))throw new RuntimeHttpError(400,'runtime_event_reference_invalid');
 const parsed=runtimeFailureReferenceSchema.safeParse({kind:'agent_run',mateId:query.get('mateId'),taskId:query.get('taskId'),runId:query.get('runId')});
 if(!parsed.success)throw new RuntimeHttpError(400,'runtime_event_reference_invalid');
 const principal=await resolveUserRuntimePrincipal(env,userId);
 if(principal.orgId!==env.APPS_ORG_ID)throw new RuntimeHttpError(403,'runtime_event_org_invalid');
 await loadRuntimeDefinition(env,principal,parsed.data.mateId,'live');
 const run=await env.RUNTIME_DB.prepare(`SELECT id,task_id AS taskId,attempt,status,release_id AS releaseId,
  started_at AS startedAt,completed_at AS completedAt FROM mate_task_runs
  WHERE mate_id=? AND user_id=? AND runtime_mode='live' AND task_id=? AND id=? AND status='failed'`)
  .bind(parsed.data.mateId,principal.userId,parsed.data.taskId,parsed.data.runId).first();
 const result=failedRunMetadataSchema.safeParse(run);
 if(!result.success)throw new RuntimeHttpError(404,'runtime_failure_not_found');
 return {run:result.data};
}
