import {dispatchLiteLlmAdmin,liteLlmAdminManifest} from '../../../packages/admin-litellm/src/plugin.ts';
import {workspaceModulesFromEnv} from '../../../src/shared/workspaceModules.ts';
import {requireAdminPortalUser} from '../identity/index.ts';
import {json} from '../http.ts';
import type {ApiRouteHandler} from '../routeTypes.ts';
import type {PagesContext} from '../env.ts';

/** Static, reviewed registrations only. A manifest is not permission to load arbitrary code. */
export function createAdminPluginDispatcher(authorize:(context:PagesContext)=>Promise<unknown>):ApiRouteHandler {
 return async(context,services,path)=>{
  if(path!=='admin/plugins'&&!path.startsWith('admin/plugins/'))return undefined;
  await authorize(context);
  if(!['GET','HEAD'].includes(context.request.method)){
   const origin=context.request.headers.get('origin');
   if((origin&&origin!==new URL(context.request.url).origin)||context.request.headers.get('sec-fetch-site')==='cross-site')return json({error:'admin_plugin_origin_invalid'},{status:403});
  }
  const enabled=workspaceModulesFromEnv(context.env).includes('models');
  const configured=Boolean(context.env.LITELLM_URL?.trim()&&context.env.LITELLM_PROVISIONING_KEY?.trim());
  const status=!enabled?'disabled':!configured?'configuration_required':'available';
  const manifest={...liteLlmAdminManifest,status};
  const reply=(body:unknown,status=200)=>json(body,{status,headers:{'cache-control':'no-store'}});
  if(path==='admin/plugins'&&context.request.method==='GET')return reply({apiVersion:1,plugins:[manifest]});
  const prefix='admin/plugins/litellm/v1';
  if(path===prefix&&context.request.method==='GET')return reply(manifest);
  if(!path.startsWith(prefix+'/'))return reply({error:'admin_plugin_route_not_found'},404);
  if(!enabled)return reply({error:'module_not_enabled',module:'models'},404);
  if(!configured)return reply({error:'admin_plugin_not_configured',plugin:'litellm'},503);
  return await dispatchLiteLlmAdmin(context,{allocations:services.llmGatewayAdminAllocationsApi,usage:services.llmGatewayAdminUsageApi},path.slice(prefix.length+1))??reply({error:'admin_plugin_route_not_found'},404);
 };
}
export const dispatchAdminPluginRoutes=createAdminPluginDispatcher(requireAdminPortalUser);
