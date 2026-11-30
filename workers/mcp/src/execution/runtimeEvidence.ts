import {readRunSummary,type RunReference} from '../../../../functions/api/mateRuntime/runReader.ts';
import {signJwt} from '../auth.ts';
import {HttpError,type Env,type Principal} from '../types.ts';

export async function readImprovementRun(env: Env, principal: Principal, userId: string, reference: RunReference) {
  const secret = env.MATE_RUNTIME_JWT_SECRET;
  if (!env.MATE_RUNTIME_URL || !secret || secret.trim().length < 32 || !env.APPS_ORG_ID) throw new HttpError(503,'delivery_runtime_unavailable');
  const origin = new URL(env.MATE_RUNTIME_URL);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') throw new HttpError(503,'delivery_runtime_unavailable');
  const now = Math.floor(Date.now()/1000);
  const token = await signJwt({typ:'mate_runtime_access',aud:'workspace-mate-runtime',iss:env.AUTH_ISSUER,sub:userId,org_id:env.APPS_ORG_ID,org_slug:env.APPS_ORG_SLUG,email:principal.email,name:principal.name,caller_kind:'user',department_id:principal.departmentId,department_path:principal.departmentPath??[],scopes:['mate:invoke'],runtime_mode:'live',mate_id:reference.mateId,iat:now,exp:now+60},secret);
  return readRunSummary(origin.origin,token,reference);
}
