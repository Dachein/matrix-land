import {createLlmGatewayAdminAllocationsApi} from './allocations.ts';
import {createLlmGatewayAdminUsageApi} from './usage.ts';
import type {PluginContext,AllocationsPorts,UsagePorts} from './ports.ts';
export type {PluginContext,AllocationsPorts,UsagePorts} from './ports.ts';

export const liteLlmAdminManifest = {
  id: 'litellm', version: '0.2.0', apiVersion: 1,
  apiBase: '/api/admin/plugins/litellm/v1',
  requiredModule: 'models', requiredRole: 'admin',
  capabilities: ['tokens:read','tokens:manage','allocations:manage','usage:read','usage:export'],
  storage: 'host-capabilities', execution: 'trusted-in-process'
} as const;

export function createLiteLlmAdminPlugin<C extends PluginContext>(ports: {
  allocations: AllocationsPorts<C>; usage: UsagePorts<C>;
}) {
  const allocations=createLlmGatewayAdminAllocationsApi(ports.allocations);
  const usage=createLlmGatewayAdminUsageApi(ports.usage);
  return {manifest:liteLlmAdminManifest,async handle(context:C,path:string){
    await ports.allocations.requireAdminPortalUser(context);
    return dispatchLiteLlmAdmin(context,{allocations,usage},path);
  }};
}

export type LiteLlmAdminHandlers<C extends PluginContext> = {
  allocations: ReturnType<typeof createLlmGatewayAdminAllocationsApi<C>>;
  usage: ReturnType<typeof createLlmGatewayAdminUsageApi<C>>;
};

/** Relative paths only. The host authenticates and enables this registered plugin before dispatch. */
export async function dispatchLiteLlmAdmin<C extends PluginContext>(context:C,handlers:LiteLlmAdminHandlers<C>,path:string):Promise<Response|undefined> {
  const method=context.request.method;
  const {allocations,usage}=handlers;
  if(method==='GET'&&path==='allocations')return allocations.getAdminAllocations(context);
  if(method==='POST'&&path==='allocations/user-limits')return allocations.upsertAdminUserLimit(context);
  if(method==='GET'&&path==='usage')return usage.getAdminUsage(context);
  if(method==='POST'&&path==='usage/export-link')return usage.createUsageExportLink(context);
  if(method==='GET'&&path==='usage/export')return usage.downloadUsageExport(context);
  const token=path.match(/^tokens\/([^/]+)(?:\/(activate|suspend))?$/);
  if(!token)return undefined;
  let id:string;try{id=decodeURIComponent(token[1]);}catch{return undefined;}
  if(!id||id.length>512)return undefined;
  if(!token[2]&&method==='PATCH')return allocations.updateAdminToken(context,id);
  if(!token[2]&&method==='DELETE')return allocations.deleteAdminToken(context,id);
  if(token[2]==='activate'&&method==='POST')return allocations.activateAdminToken(context,id);
  if(token[2]==='suspend'&&method==='POST')return allocations.suspendAdminToken(context,id);
  return undefined;
}
