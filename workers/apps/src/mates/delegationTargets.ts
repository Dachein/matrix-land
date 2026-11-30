import {invocationTargetMatchesPrincipal} from '../../../../src/shared/mateInvocationTargets.ts';
import {HttpError,type Env,type Principal} from '../core/types';
import {decodeMapCursor,encodeMapCursor} from '../dataMap/cursor.ts';
import {readActiveMateRuntimeRelease} from './service';

/** Published metadata only. A candidate must permit the current user to invoke
 * it as a worker; Runtime repeats authorization when the task actually runs. */
export async function listDelegationTargets(env:Env,principal:Principal,url:URL) {
  if([...url.searchParams.keys()].some(key=>key!=='after')||url.searchParams.getAll('after').length>1)throw new HttpError(400,'delegation_query_invalid');
  const purpose='mate-delegation-targets',cursor=url.searchParams.get('after');
  const after=cursor?await decodeMapCursor(env,principal,purpose,cursor):'';
  const rows=await env.APPS_DB.prepare(`SELECT id FROM apps_mates WHERE org_id=? AND status='published' AND active_release_id IS NOT NULL AND id>? ORDER BY id LIMIT 21`)
    .bind(principal.orgId,after).all<{id:string}>();
  const page=(rows.results??[]).slice(0,20);
  const targets=[];
  for(const row of page) {
    const definition=await readActiveMateRuntimeRelease(env,row.id,principal,{includeSkills:false});
    const {mate,release}=definition,manifest=release.manifest,policy=manifest.invocationPolicy;
    if(mate.orgId!==principal.orgId||!policy.allowedCallerKinds.includes('mate')||!manifest.channels.inbox.mateCall.enabled)continue;
    if(policy.visibility==='private'&&mate.ownerUserId!==principal.sub)continue;
    if(policy.visibility==='targets'&&!invocationTargetMatchesPrincipal(policy.targetIds??[],{userId:principal.sub,departmentId:principal.departmentId,departmentPath:principal.departmentPath}))continue;
    targets.push({mateId:mate.id,releaseId:release.id,version:release.version,displayName:mate.displayName,jobRole:mate.jobRole});
  }
  return {targets,nextCursor:(rows.results??[]).length>20?await encodeMapCursor(env,principal,purpose,page.at(-1)!.id):null};
}
