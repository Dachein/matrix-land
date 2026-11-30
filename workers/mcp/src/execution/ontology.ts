import {createOntologyApi} from '../../../../functions/api/ontology/service.ts';
import {readMapApps,type MapSourceUser} from '../../../../functions/api/dataMap/api.ts';
import {parseObjectRef} from '../../../../src/shared/dataMap.ts';
import {improvementUserForSubject} from '../../../../functions/api/identity/subjectBindings.ts';
import {assertScope,signJwt} from '../auth.ts';
import {HttpError,type Env,type Principal} from '../types.ts';
import type {PagesContext} from '../../../../functions/api/env.ts';
import {createOntologySourceClient} from '../../../../functions/api/ontology/sourceApp.ts';
export async function callOntologyTool(name:string,args:Record<string,unknown>,env:Env,principal:Principal){
 const data=['ontology_records','ontology_record','ontology_related_records','ontology_incoming','ontology_referrers'].includes(name);
 assertScope(principal,[data?'workspace:ontology:data:read':'workspace:ontology:read']);
 if(data){
  if(principal.runtimeService){if(!principal.mateId||!principal.runtimeAuthServiceToken)throw new HttpError(403,'ontology_runtime_authority_required');}
  else if(principal.clientId!=='workspace-ai-mcp'||!principal.connectionId)throw new HttpError(403,'ontology_connection_required');
 }
 try{
  const bound=await improvementUserForSubject(env.DB,principal.sub);
  const user:MapSourceUser={id:bound.id,name:principal.name??'',email:principal.email??'',team:principal.team??'',role:'member'};
  const params=new URLSearchParams(Object.entries(args).filter(([k,v])=>(data?['after','version','type','limit','id','relation','source','sourceVersion']:['after','version','before']).includes(k)&&['string','number'].includes(typeof v)).map(([k,v])=>[k,String(v)]));
  const input=name==='ontology_validate'?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version:args.version,type:args.type,record:args.record})}:{};
  const context={env:{...env,PORTAL_ISSUER:env.PORTAL_URL??env.AUTH_ISSUER},request:new Request('https://ontology.internal/api/ontology?'+params,input)} as PagesContext;
  const signAppsToken=async(_:unknown,payload:Record<string,unknown>)=>signJwt(payload,env.APPS_JWT_SECRET);
  const records=data?createOntologySourceClient({identity:async()=>({id:principal.sub,email:principal.email,name:principal.name,departmentId:principal.departmentId,departmentPath:principal.departmentPath}),signAppsToken,resourceAuthority:()=>principal.runtimeService?{token:principal.runtimeAuthServiceToken!,clientId:'workspace-mate-runtime'}:{token:env.MCP_INTROSPECTION_TOKEN?.trim()??'',clientId:'workspace-ai-mcp',connectionId:principal.connectionId,mcpBrokered:true}}):undefined;
  const api=createOntologyApi({records,resolveCurrentUser:async()=>user,resolveSource:(ctx,ref)=>readMapApps(ctx,'/data-map/apps/'+parseObjectRef(ref).id,fetch,{resolveCurrentUser:async()=>user,signAppsToken})});
  if(name==='ontology_related_records')return await api.related(context,String(args.key));
  if(name==='ontology_incoming')return await api.incoming(context,String(args.key));
  if(name==='ontology_referrers')return await api.referrers(context,String(args.key));
  if(data)return await api.records(context,String(args.key));
  if(name==='ontology_list')return await api.list(context);
  if(name==='ontology_get')return await api.detail(context,String(args.key));
  if(name==='ontology_dependents')return await api.dependents(context,String(args.key));
  if(name==='ontology_validate')return await api.validate(context,String(args.key));
  throw new HttpError(404,'unknown_mcp_tool');
 }catch(error){if(error instanceof Error&&'status'in error)throw new HttpError(Number(error.status),error.message);throw error;}
}
