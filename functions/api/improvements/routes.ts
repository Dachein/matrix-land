import {createAutomaticIntakeApi} from './automatic.ts';
import {resolveBoundPortalUser} from '../identity/subjectBindings.ts';
import { json } from '../http.ts';
import type { ApiRouteHandler } from '../routeTypes.ts';
export const dispatchImprovementRoutes: ApiRouteHandler = async (context,services,path) => {
  const verificationMatch=/^improvements\/([a-f0-9-]{36})\/verifications(?:\/(suites|candidates|requests)(?:\/([a-f0-9-]{36})(?:\/(run))?)?)?$/.exec(path);
  if(verificationMatch){
    const [,id,kind,resource,action]=verificationMatch,api=services.improvementVerificationApi,headers={'Cache-Control':'private, no-store'};
    if(context.request.method==='GET'&&!kind)return json(await api.read(context,id),{headers});
    if(context.request.method==='GET'&&resource&&!action){
      if(kind==='requests')return json(await api.result(context,id,resource),{headers});
      if(kind==='suites'||kind==='candidates')return json(await api.artifact(context,id,kind==='suites'?'suite':'candidate',resource),{headers});
    }
    if(context.request.method==='POST'&&kind&&!resource){
      const result=await api[kind==='suites'?'publishSuite':kind==='candidates'?'submitCandidate':'reserve'](context,id);
      return json(result,{status:result.replayed?200:201,headers});
    }
    if(context.request.method==='POST'&&kind==='requests'&&resource&&action==='run')return json(await api.execute(context,id,resource),{headers});
    return json({error:'method_not_allowed'},{status:405,headers});
  }
  if(path==='improvements/automatic-intake'||path==='improvements/automatic-intake/forum'){
    const api=createAutomaticIntakeApi(resolveBoundPortalUser,path.endsWith('/forum')?'forum':'runtime');
    const headers={'Cache-Control':'private, no-store'};
    if(context.request.method==='GET')return json(await api.read(context),{headers});
    if(context.request.method==='POST')return json(await api.update(context),{headers});
    return json({error:'method_not_allowed'},{status:405,headers});
  }
  const executionMatch=/^improvements\/([a-f0-9-]{36})\/executions(?:\/(agent|[a-f0-9-]{36})(?:\/(resume|cancel|collaboration))?)?$/.exec(path);
  if(executionMatch) {
    const api=services.improvementExecutionsApi,id=executionMatch[1],resource=executionMatch[2],action=executionMatch[3];
    const headers={'Cache-Control':'private, no-store'};
    if(context.request.method==='GET'&&!resource)return json(await api.read(context,id),{headers});
    if(context.request.method==='GET'&&resource&&resource!=='agent'&&action==='collaboration')return json(await api.collaboration(context,id,resource),{headers});
    if(context.request.method==='GET'&&resource==='agent'&&!action)return json({agent:await api.inspect(context,id,new URL(context.request.url).searchParams.get('mateId')??'')},{headers});
    if(context.request.method==='POST'&&!resource){const result=await api.submit(context,id);return json(result,{status:result.replayed?200:202,headers});}
    if(context.request.method==='POST'&&resource&&resource!=='agent'&&(action==='cancel'||action==='resume'))return json(await api[action](context,id,resource),{headers});
    return undefined;
  }
  const followUpsMatch = /^improvements\/([a-f0-9-]{36})\/release-observations\/([a-f0-9-]{36})\/follow-ups$/.exec(path);
  if (followUpsMatch) {
    const headers = {'Cache-Control':'private, no-store'};
    if (context.request.method === 'POST') {
      const saved=await services.improvementReleaseObservationsApi.reportRecurrence(context,followUpsMatch[1],followUpsMatch[2]);
      return json(saved,{status:saved.replayed?200:201,headers});
    }
    if (context.request.method !== 'GET') return json({error:'method_not_allowed'}, {status:405,headers});
    return json(await services.improvementReleaseObservationsApi.followUps(context,followUpsMatch[1],followUpsMatch[2]), {headers});
  }
  const releaseMatch = /^improvements\/([a-f0-9-]{36})\/release-observations(?:\/(current))?$/.exec(path);
  if (releaseMatch) {
    const api = services.improvementReleaseObservationsApi, id = releaseMatch[1];
    const headers = {'Cache-Control':'private, no-store'};
    if (context.request.method === 'GET') return json(await (releaseMatch[2] ? api.currentRelease(context,id) : api.read(context,id)), {headers});
    if (context.request.method === 'POST' && !releaseMatch[2]) {
      const saved = await api.submit(context, id);
      return json(saved, {status:saved.replayed?200:201,headers});
    }
    return json({error:'method_not_allowed'}, {status:405,headers});
  }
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
