import {createDataMapApi} from './service.ts';
import {resolveBoundPortalUser as resolveCurrentUser} from '../identity/subjectBindings.ts';
import {HttpError} from '../http.ts';
import {appsOrgContext} from '../appsProxy/context.ts';
import {signAppsToken} from '../appsProxy/tokenSigner.ts';
import {createMateRuntimeServices} from '../mateRuntime/api.ts';
import {readAppReleaseEvidence} from '../improvements/releaseSource.ts';
import {readPortalReleaseEvidence} from '../improvements/portalReleaseSource.ts';
import {readPortalKnowledgeMap} from './knowledge.ts';
import type {PagesContext} from '../env.ts';
import type {PortalCatalog} from '../../../src/shared/types.ts';
export type MapSourceUser=Pick<PortalCatalog['currentUser'],'id'|'name'|'email'|'team'|'role'|'departmentId'|'departmentPath'>;
type SourceIdentity={resolveCurrentUser(context:PagesContext):Promise<MapSourceUser>;signAppsToken:typeof signAppsToken};

export async function readMapApps(context:PagesContext,path:string,fetchImpl:typeof fetch=fetch,identity:SourceIdentity={resolveCurrentUser,signAppsToken}){
 // Paths are constructed from validated coordinates; never accept an upstream URL.
 const parsed=new URL(path,'https://data-map.internal');
 if(!path.startsWith('/')||path.startsWith('//')||parsed.origin!=='https://data-map.internal'||!/^\/data-map\/(apps|mates)(\/[A-Za-z0-9_-]+(\/versions(\/[A-Za-z0-9_-]+)?)?)?$/.test(parsed.pathname)||[...parsed.searchParams.keys()].some(k=>k!=='after')||parsed.searchParams.getAll('after').length>1||parsed.hash)throw new HttpError(400,'data_map_invalid_source_path');
 if(parsed.searchParams.has('after')&&!/^[A-Za-z0-9_-]{40,1000}$/.test(parsed.searchParams.get('after')!))throw new HttpError(400,'data_map_invalid_source_path');
 const configured=context.env.APPS_WORKER_URL;if(!configured)throw new HttpError(503,'data_map_source_unavailable');
 const origin=new URL(configured);if(origin.protocol!=='https:')throw new HttpError(503,'data_map_source_unavailable');
 const user=await identity.resolveCurrentUser(context),{orgId,orgSlug}=appsOrgContext(context.env,user),now=Math.floor(Date.now()/1000);
 const token=await identity.signAppsToken(context.env,{typ:'apps_access',iss:context.env.PORTAL_ISSUER??'frontier-workspace',sub:user.id,org_id:orgId,org_slug:orgSlug,email:user.email,name:user.name,platform_role:user.role,department_id:user.departmentId,department_path:user.departmentPath??[],scopes:[path.startsWith('/data-map/mates')?'apps:mates:read':'apps:apps:read'],iat:now,exp:now+60});
 let response:Response;try{response=await fetchImpl(new URL(path,origin),{method:'GET',headers:{authorization:`Bearer ${token}`,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(10000)});}catch{throw new HttpError(502,'data_map_source_unavailable');}
 if(!response.ok)throw new HttpError([403,404].includes(response.status)?404:502,'data_map_source_unavailable');
 const reader=response.body?.getReader();if(!reader)throw new HttpError(502,'data_map_source_invalid');
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>2*1024*1024){await reader.cancel();throw new HttpError(502,'data_map_source_too_large');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 let body:unknown;try{body=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new HttpError(502,'data_map_source_invalid');}
 if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(502,'data_map_source_invalid');
 return body as Record<string,unknown>;
}
export function createDataMapServices(){
 const {matePreviewSessionApi}=createMateRuntimeServices();
 return{dataMapApi:createDataMapApi({resolveCurrentUser,apps:readMapApps,run:(context,ref)=>matePreviewSessionApi.readFeedbackRun(context,ref),allowImprovementEvidence:true,readRelease:readAppReleaseEvidence,readPortalRelease:readPortalReleaseEvidence,knowledge:readPortalKnowledgeMap})};
}
