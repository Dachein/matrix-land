import { createImprovementsApi } from '../../../../functions/api/improvements/service.ts';
import { createImprovementDeliveriesApi } from '../../../../functions/api/improvements/deliveries.ts';
import { readImprovementRun } from './runtimeEvidence.ts';
import { improvementUserForSubject } from '../../../../functions/api/improvements/identity.ts';
import type { PagesContext } from '../../../../functions/api/env.ts';
import { assertScope } from '../auth.ts';
import { HttpError, type Env, type Principal } from '../types.ts';

export async function callImprovementTool(name: string, args: Record<string, unknown>, env: Env, principal: Principal, requestId?: string) {
  const read = name === 'improvement_list' || name === 'improvement_get' || name === 'improvement_deliveries';
  assertScope(principal, [read ? 'workspace:improvements:read' : 'workspace:improvements:write']);
  const context = Object.fromEntries(Object.entries({
    agentType: principal.agentType, clientId: principal.clientId, connectionId: principal.connectionId,
    mateId: principal.runtimeService ? principal.mateId : undefined, requestId
  }).filter((entry): entry is [string,string] => typeof entry[1] === 'string').map(([key,value]) => [key,value.slice(0,240)]));
  const api = createImprovementsApi({
    resolveCurrentUser: () => improvementUserForSubject(env.DB, principal.sub),
    intake: {kind: principal.runtimeService ? 'runtime' : 'mcp', context}
  });
  const deliveries = createImprovementDeliveriesApi({
    resolveCurrentUser: () => improvementUserForSubject(env.DB,principal.sub),
    intake: {kind:principal.runtimeService?'runtime':'mcp',context},
    readRun: async (_context,reference) => readImprovementRun(env,principal,(await improvementUserForSubject(env.DB,principal.sub)).id,reference)
  });
  let key = '';
  if (name === 'improvement_submit' || name === 'improvement_deliver') {
    if (typeof args.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(args.idempotencyKey)) throw new HttpError(400,'idempotency_key_required');
    const namespace = JSON.stringify([principal.runtimeService ? 'runtime' : 'mcp', principal.sub, principal.connectionId ?? principal.mateId ?? principal.clientId ?? '', args.idempotencyKey]);
    key = 'agent.' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(namespace))),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const { id, idempotencyKey: _key, ...input } = args;
  const {before,delivery} = args;
  const query = new URLSearchParams();
  if (read && (typeof before === 'string' || typeof before === 'number')) query.set('before',String(before));
  if (read && typeof delivery === 'string') query.set('delivery',delivery);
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
      case 'improvement_deliveries': return await deliveries.read(ctx,String(id));
      case 'improvement_deliver': return await deliveries.submit(ctx,String(id));
      default: throw new HttpError(404,'unknown_mcp_tool');
    }
  } catch(error) {
    if (error instanceof Error && 'status' in error) throw new HttpError(Number(error.status),error.message);
    throw error;
  }
}
