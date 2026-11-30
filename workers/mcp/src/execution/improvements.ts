import { createImprovementsApi } from '../../../../functions/api/improvements/service.ts';
import { readImprovementExecutionHistory } from '../../../../functions/api/improvements/executions.ts';
import { createImprovementDeliveriesApi } from '../../../../functions/api/improvements/deliveries.ts';
import { createImprovementVerificationApi } from '../../../../functions/api/improvements/verification.ts';
import { readImprovementRun } from './runtimeEvidence.ts';
import { improvementUserForSubject } from '../../../../functions/api/improvements/identity.ts';
import type { PagesContext } from '../../../../functions/api/env.ts';
import { assertScope } from '../auth.ts';
import { HttpError, type Env, type Principal } from '../types.ts';
import {readMcpImprovementRelease} from './improvementRelease.ts';

export async function callImprovementTool(name: string, args: Record<string, unknown>, env: Env, principal: Principal, requestId?: string) {
  const read = ['improvement_list','improvement_get','improvement_executions','improvement_deliveries','improvement_verifications','improvement_verification_result','improvement_release_observations','improvement_release_follow_ups','improvement_release_origin'].includes(name);
  assertScope(principal, [read ? 'workspace:improvements:read' : 'workspace:improvements:write']);
  const context = Object.fromEntries(Object.entries({
    agentType: principal.agentType, clientId: principal.clientId, connectionId: principal.connectionId,
    mateId: principal.runtimeService ? principal.mateId : undefined, requestId
  }).filter((entry): entry is [string,string] => typeof entry[1] === 'string').map(([key,value]) => [key,value.slice(0,240)]));
  const deps = {
    resolveCurrentUser: () => improvementUserForSubject(env.DB, principal.sub),
    intake: {kind: principal.runtimeService ? 'runtime' as const : 'mcp' as const, context}
  };
  const api = createImprovementsApi(deps);
  const deliveries = createImprovementDeliveriesApi({
    ...deps,
    readRun: async (_context,reference) => readImprovementRun(env,principal,(await deps.resolveCurrentUser()).id,reference)
  });
  const verification = createImprovementVerificationApi({...deps,enabled:()=>env.WORKSPACE_VERIFICATION_ENABLED==='1'});
  let key = '';
  if (['improvement_submit','improvement_deliver','improvement_submit_candidate'].includes(name)) {
    if (typeof args.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(args.idempotencyKey)) throw new HttpError(400,'idempotency_key_required');
    const namespace = JSON.stringify([principal.runtimeService ? 'runtime' : 'mcp', principal.sub, principal.connectionId ?? principal.mateId ?? principal.clientId ?? '', args.idempotencyKey]);
    key = 'agent.' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(namespace))),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const { id, idempotencyKey: _key, ...input } = args;
  const {before,delivery} = args;
  const query = new URLSearchParams();
  if (read && (typeof before === 'string' || typeof before === 'number')) query.set('before',String(before));
  if (read && typeof delivery === 'string') query.set('delivery',delivery);
  if (name === 'improvement_verifications') {
    if (typeof args.candidateBefore === 'string') query.set('candidateBefore',args.candidateBefore);
    if (typeof args.suiteBefore === 'number') query.set('suiteBefore',String(args.suiteBefore));
  }
  const request = new Request('https://improvements.internal/api/improvements?'+query, {
    method: read ? 'GET' : 'POST', headers: {'content-type':'application/json','idempotency-key':key},
    ...(!read ? {body:JSON.stringify(input)} : {})
  });
  // This service only needs request and DB; no browser session is fabricated.
  const ctx = {request,env:{DB:env.DB,WORKSPACE_MODULES_JSON:env.WORKSPACE_MODULES_JSON}} as PagesContext;
  try {
    switch(name) {
      case 'improvement_list': return await api.list(ctx);
      case 'improvement_get': return await api.detail(ctx,String(id));
      case 'improvement_submit': return await api.create(ctx);
      case 'improvement_propose': return await api.propose(ctx,String(id));
      case 'improvement_merge': return await api.merge(ctx,String(id));
      case 'improvement_executions': return await readImprovementExecutionHistory(ctx,String(id),deps.resolveCurrentUser);
      case 'improvement_deliveries': return await deliveries.read(ctx,String(id));
      case 'improvement_deliver': return await deliveries.submit(ctx,String(id));
      case 'improvement_verifications': return await verification.read(ctx,String(id));
      case 'improvement_verification_result': return await verification.result(ctx,String(id),String(args.requestId));
      case 'improvement_release_observations': return await readMcpImprovementRelease(request,env,principal,deps.resolveCurrentUser,String(id),{action:'observations'});
      case 'improvement_release_follow_ups': return await readMcpImprovementRelease(request,env,principal,deps.resolveCurrentUser,String(id),{action:'follow_ups',observationId:String(args.observationId)});
      case 'improvement_release_origin': return await readMcpImprovementRelease(request,env,principal,deps.resolveCurrentUser,String(id),{action:'origin'});
      case 'improvement_submit_candidate': {
        const saved = await verification.submitCandidate(ctx,String(id));
        const { id: candidateId, summary, sha256, actorKind, createdAt } = saved.candidate;
        const path = '/improvements/'+String(id)+'/candidates/'+candidateId;
        const portal = env.PORTAL_URL && URL.canParse(env.PORTAL_URL) ? new URL(env.PORTAL_URL) : undefined;
        const reviewUrl = portal?.protocol === 'https:' ? portal.origin + path : path;
        return {candidate:{id:candidateId,summary,sha256,actorKind,createdAt},replayed:saved.replayed,reviewUrl};
      }
      default: throw new HttpError(404,'unknown_mcp_tool');
    }
  } catch(error) {
    if (error instanceof Error && 'status' in error) throw new HttpError(Number(error.status),error.message);
    throw error;
  }
}
