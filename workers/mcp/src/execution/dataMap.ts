import {createDataMapApi} from '../../../../functions/api/dataMap/service.ts';
import {readMapApps,type MapSourceUser} from '../../../../functions/api/dataMap/api.ts';
import {readRunSummary} from '../../../../functions/api/mateRuntime/runReader.ts';
import {readAppReleaseEvidence} from '../../../../functions/api/improvements/releaseSource.ts';
import {improvementUserForSubject} from '../../../../functions/api/identity/subjectBindings.ts';
import {dataMapSchema} from '../../../../src/shared/dataMap.ts';
import {assertScope,signJwt} from '../auth.ts';
import {HttpError,type Env,type Principal} from '../types.ts';
import type {PagesContext} from '../../../../functions/api/env.ts';
import {callKnowledgeMapWorker} from './clients/knowledge.ts';
import {createMcpPortalReleaseReader} from './clients/portalRelease.ts';
export async function callDataMapTool(name:string,args:Record<string,unknown>,env:Env,principal:Principal){
 assertScope(principal,['workspace:data-map:read']);
 try{
  const bound=await improvementUserForSubject(env.DB,principal.sub);
  if(name==='data_map_schema')return dataMapSchema;
  const user:MapSourceUser={id:bound.id,name:principal.name??'',email:principal.email??'',team:principal.team??'',role:principal.role==='admin'?'admin':'member',departmentId:principal.departmentId,departmentPath:principal.departmentPath};
  const query=new URLSearchParams(Object.fromEntries(Object.entries(args).filter(([key,value])=>['kind','after','parent'].includes(key)&&typeof value==='string')) as Record<string,string>);
  const context={env:{...env,PORTAL_ISSUER:env.PORTAL_URL??env.AUTH_ISSUER},request:new Request('https://data-map.internal/api/data-map?'+query)} as PagesContext;
  const canReadImprovements=principal.scopes.includes('workspace:improvements:read');
  const api=createDataMapApi({allowOntology:principal.scopes.includes('workspace:ontology:read'),
   allowImprovementEvidence:canReadImprovements&&!principal.folderEditScope&&(!env.WORKSPACE_ORG_ID||!principal.orgId||env.WORKSPACE_ORG_ID===principal.orgId),
   knowledge:principal.scopes.includes('workspace:knowledge:read')&&!principal.folderEditScope?(_ctx,path)=>callKnowledgeMapWorker(env,principal,path):undefined,
   readRelease:canReadImprovements?readAppReleaseEvidence:undefined,
   readPortalRelease:canReadImprovements?createMcpPortalReleaseReader(env,principal):undefined,
   resolveCurrentUser:async()=>user,apps:(ctx,path)=>readMapApps(ctx,path,fetch,{resolveCurrentUser:async()=>user,signAppsToken:async(_env,payload)=>signJwt(payload,env.APPS_JWT_SECRET)}),run:async(_ctx,reference)=>{
   const configured=env.MATE_RUNTIME_URL,secret=env.MATE_RUNTIME_JWT_SECRET;if(!configured||!secret||secret.trim().length<32||!env.APPS_ORG_ID)throw new HttpError(503,'data_map_runtime_unavailable');
   const origin=new URL(configured);if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/')throw new HttpError(503,'data_map_runtime_unavailable');
   const now=Math.floor(Date.now()/1000);const token=await signJwt({typ:'mate_runtime_access',aud:'workspace-mate-runtime',iss:env.AUTH_ISSUER,sub:user.id,org_id:env.APPS_ORG_ID,org_slug:env.APPS_ORG_SLUG,email:user.email,name:user.name,caller_kind:'user',department_id:principal.departmentId,department_path:principal.departmentPath??[],scopes:['mate:invoke'],runtime_mode:'live',mate_id:reference.mateId,iat:now,exp:now+60},secret);
   return readRunSummary(origin.origin,token,reference);
  }});
  if(name==='data_map_list')return await api.list(context);
  if(name==='data_map_get')return await api.detail(context,String(args.ref));
  throw new HttpError(404,'unknown_mcp_tool');
 }catch(error){if(error instanceof Error&&'status'in error)throw new HttpError(Number(error.status),error.message);throw error;}
}
