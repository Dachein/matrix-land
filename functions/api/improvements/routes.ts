import { json } from '../http.ts';
import type { ApiRouteHandler } from '../routeTypes.ts';
export const dispatchImprovementRoutes: ApiRouteHandler = async (context,services,path) => {
  const deliveryMatch = /^improvements\/([a-f0-9-]{36})\/deliveries(\/review)?$/.exec(path);
  if (deliveryMatch) {
    const api = services.improvementDeliveriesApi;
    if (!deliveryMatch[2] && context.request.method === 'GET') return json(await api.read(context,deliveryMatch[1]), {headers:{'Cache-Control':'private, no-store'}});
    if (context.request.method === 'POST') {
      const result = await api[deliveryMatch[2]?'review':'submit'](context,deliveryMatch[1]);
      return json(result,{status:result.replayed?200:201,headers:{'Cache-Control':'private, no-store'}});
    }
    return undefined;
  }
  if (path === 'improvements' && context.request.method === 'GET') return json(await services.improvementsApi.list(context), { headers: { 'Cache-Control': 'no-store' } });
  if (path === 'improvements' && context.request.method === 'POST') {
    const result = await services.improvementsApi.create(context);
    return json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  }
  const mergeMatch = /^improvements\/([a-f0-9-]{36})\/merge$/.exec(path);
  if (mergeMatch && context.request.method === 'POST') {
    const result = await services.improvementsApi.merge(context, mergeMatch[1]);
    return json(result, {status: result.replayed ? 200 : 201, headers: {'Cache-Control':'no-store'}});
  }
  const sourceMatch = /^improvements\/([a-f0-9-]{36})\/sources(?:\/([a-f0-9-]{36}))?$/.exec(path);
  if (sourceMatch && !sourceMatch[2] && context.request.method === 'POST') {
    const result = await services.improvementsApi.attachSource(context, sourceMatch[1]);
    return json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  }
  if (sourceMatch?.[2] && context.request.method === 'GET') return json(await services.improvementsApi.readSource(context, sourceMatch[1], sourceMatch[2]), { headers: { 'Cache-Control': 'no-store' } });
  const match = /^improvements\/([a-f0-9-]{36})(\/proposal)?$/.exec(path);
  if (match && !match[2] && context.request.method === 'GET') return json(await services.improvementsApi.detail(context,match[1]), { headers: { 'Cache-Control': 'no-store' } });
  if (match?.[2] && context.request.method === 'POST') {
    const result = await services.improvementsApi.propose(context,match[1]);
    return json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  }
};
