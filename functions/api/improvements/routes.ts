import { json } from '../http.ts';
import type { ApiRouteHandler } from '../routeTypes.ts';
export const dispatchImprovementRoutes: ApiRouteHandler = async (context,services,path) => {
  if (path === 'improvements' && context.request.method === 'GET') return json(await services.improvementsApi.list(context), { headers: { 'Cache-Control': 'no-store' } });
  if (path === 'improvements' && context.request.method === 'POST') {
    const result = await services.improvementsApi.create(context);
    return json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  }
  const match = /^improvements\/([a-f0-9-]{36})(\/proposal)?$/.exec(path);
  if (match && !match[2] && context.request.method === 'GET') return json(await services.improvementsApi.detail(context,match[1]), { headers: { 'Cache-Control': 'no-store' } });
  if (match?.[2] && context.request.method === 'POST') {
    const result = await services.improvementsApi.propose(context,match[1]);
    return json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  }
};
