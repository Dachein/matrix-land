import {proxyEntraLifecycle} from './entra.ts';
import {dispatchLiteLlmAdmin,liteLlmAdminManifest} from '../../../packages/admin-litellm/src/plugin.ts';
import {liteLlmDependencies, readLiteLlmAdmission, readLiteLlmLifecycle, updateLiteLlmLifecycle} from './lifecycle.ts';
import {requireAdminPortalUser} from '../identity/index.ts';
import {json} from '../http.ts';
import type {ApiRouteHandler} from '../routeTypes.ts';
import type {PagesContext} from '../env.ts';

/** Static, reviewed registrations only. A manifest is not permission to load arbitrary code. */
export function createAdminPluginDispatcher(authorize:(context:PagesContext)=>Promise<{id:string}>):ApiRouteHandler {
 return async(context,services,path)=>{
  if(path!=='admin/plugins'&&!path.startsWith('admin/plugins/'))return undefined;
  const actor=await authorize(context);
  if(!['GET','HEAD'].includes(context.request.method)){
   const origin=context.request.headers.get('origin');
   if((origin&&origin!==new URL(context.request.url).origin)||context.request.headers.get('sec-fetch-site')==='cross-site')return json({error:'admin_plugin_origin_invalid'},{status:403});
  }
  if(path==='admin/plugins/entra/lifecycle')return proxyEntraLifecycle(context);
  const {moduleEnabled,configured}=liteLlmDependencies(context);
  const lifecycle=await readLiteLlmAdmission(context.env.DB);
  const status=!lifecycle.installed?'not_installed':!lifecycle.enabled||!moduleEnabled?'disabled':!configured?'configuration_required':'available';
  const manifest={...liteLlmAdminManifest,status,lifecycle,dependencies:{moduleEnabled,configured}};
  const reply=(body:unknown,status=200)=>json(body,{status,headers:{'cache-control':'no-store'}});
  if(path==='admin/plugins'&&context.request.method==='GET')return reply({apiVersion:1,plugins:[manifest,{id:'entra',kind:'identity',status:'check_required',lifecycleEndpoint:'/api/admin/plugins/entra/lifecycle',requiredRole:'admin'}]});
  if(path==='admin/plugins/litellm/lifecycle'){
   if(context.request.method==='GET')return reply(await readLiteLlmLifecycle(context));
   if(context.request.method==='POST')return reply(await updateLiteLlmLifecycle(context,actor.id));
   return reply({error:'method_not_allowed'},405);
  }
  const prefix='admin/plugins/litellm/v1';
  if(path===prefix&&context.request.method==='GET')return reply(manifest);
  if(!path.startsWith(prefix+'/'))return reply({error:'admin_plugin_route_not_found'},404);
  if(!lifecycle.installed)return reply({error:'admin_plugin_not_installed'},409);
  if(!lifecycle.enabled)return reply({error:'admin_plugin_disabled'},409);
  if(!moduleEnabled)return reply({error:'module_not_enabled',module:'models'},404);
  if(!configured)return reply({error:'admin_plugin_not_configured',plugin:'litellm'},503);
  return await dispatchLiteLlmAdmin(context,{allocations:services.llmGatewayAdminAllocationsApi,usage:services.llmGatewayAdminUsageApi},path.slice(prefix.length+1))??reply({error:'admin_plugin_route_not_found'},404);
 };
}
export const dispatchAdminPluginRoutes=createAdminPluginDispatcher(requireAdminPortalUser);
