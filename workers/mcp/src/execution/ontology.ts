import {createOntologyApi} from '../../../../functions/api/ontology/service.ts';
import {readMapApps,type MapSourceUser} from '../../../../functions/api/dataMap/api.ts';
import {parseObjectRef} from '../../../../src/shared/dataMap.ts';
import {improvementUserForSubject} from '../../../../functions/api/identity/subjectBindings.ts';
import {assertScope,signJwt} from '../auth.ts';
import {HttpError,type Env,type Principal} from '../types.ts';
import type {PagesContext} from '../../../../functions/api/env.ts';
export async function callOntologyTool(name:string,args:Record<string,unknown>,env:Env,principal:Principal){
 assertScope(principal,['workspace:ontology:read']);
 try{
  const bound=await improvementUserForSubject(env.DB,principal.sub);
  const user:MapSourceUser={id:bound.id,name:principal.name??'',email:principal.email??'',team:principal.team??'',role:'member'};
  const params=new URLSearchParams(Object.entries(args).filter(([k,v])=>['after','version','before'].includes(k)&&['string','number'].includes(typeof v)).map(([k,v])=>[k,String(v)]));
  const input=name==='ontology_validate'?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version:args.version,type:args.type,record:args.record})}:{};
  const context={env:{...env,PORTAL_ISSUER:env.PORTAL_URL??env.AUTH_ISSUER},request:new Request('https://ontology.internal/api/ontology?'+params,input)} as PagesContext;
  const api=createOntologyApi({resolveCurrentUser:async()=>user,resolveSource:(ctx,ref)=>readMapApps(ctx,'/data-map/apps/'+parseObjectRef(ref).id,fetch,{resolveCurrentUser:async()=>user,signAppsToken:async(_,payload)=>signJwt(payload,env.APPS_JWT_SECRET)})});
  if(name==='ontology_list')return await api.list(context);
  if(name==='ontology_get')return await api.detail(context,String(args.key));
  if(name==='ontology_validate')return await api.validate(context,String(args.key));
  throw new HttpError(404,'unknown_mcp_tool');
 }catch(error){if(error instanceof Error&&'status'in error)throw new HttpError(Number(error.status),error.message);throw error;}
}
