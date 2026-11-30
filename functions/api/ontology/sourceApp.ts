import {parseWorkspaceAppMcpManifest,type WorkspaceAppMcpManifest} from '../../../sdk/auth/manifest.ts';
import {projectDatasetRecord} from '../../../sdk/auth/datasets.ts';
import {parseObjectRef} from '../../../src/shared/dataMap.ts';
import {ontologySourceBindingSchema,type OntologySourceBinding,type OntologySourceCatalog} from '../../../src/shared/ontology.ts';
import type {PagesContext} from '../env.ts';
import {HttpError} from '../http.ts';
import {signAppsToken} from '../appsProxy/tokenSigner.ts';
import {readAuthWorkerSessionPrincipal} from '../identity/authSessionClient.ts';

type SourceIdentity={id:string;email?:string;name?:string;departmentId?:string;departmentPath?:string[]};
type Dependencies={fetch?:typeof fetch;identity?(context:PagesContext):Promise<SourceIdentity>;signAppsToken?:typeof signAppsToken;resourceAuthority?(context:PagesContext):{token:string;clientId:string;connectionId?:string;mcpBrokered?:true}};
type Registered={manifest:WorkspaceAppMcpManifest;binding:OntologySourceBinding;user:SourceIdentity};
/** This reads current source authorization, independently of model management
 * access. Resource tokens use the verified Auth subject, never an email guess
 * or a legacy Portal database ID supplied by the browser. */
export function createOntologySourceClient(deps:Dependencies={}) {
  const fetchImpl=deps.fetch??fetch,sign=deps.signAppsToken??signAppsToken;
  const identity=deps.identity??(async(context:PagesContext)=>{
    const principal=await readAuthWorkerSessionPrincipal(context.request,context.env);
    if(!principal)throw new HttpError(401,'not_authenticated');
    return {...principal,id:principal.userId};
  });
  async function registered(context:PagesContext,ref:string):Promise<Registered> {
    let id:string;try{const parsed=parseObjectRef(ref);if(parsed.kind!=='app')throw Error();id=parsed.id;}catch{throw new HttpError(400,'ontology_source_invalid');}
    const user=await identity(context),now=Math.floor(Date.now()/1000),env=context.env;
    if(!env.APPS_ORG_ID)throw new HttpError(503,'ontology_source_unavailable');
    const token=await sign(env,{typ:'apps_access',iss:env.PORTAL_ISSUER??'frontier-workspace',sub:user.id,email:user.email,name:user.name,org_id:env.APPS_ORG_ID,org_slug:env.APPS_ORG_SLUG??env.APPS_ORG_ID,department_id:user.departmentId,department_path:user.departmentPath??[],scopes:['apps:apps:read'],iat:now,exp:now+60});
    const payload=await json(new URL('/mcp-apps/'+encodeURIComponent(id),origin(env.APPS_WORKER_URL)),{headers:{authorization:`Bearer ${token}`}},fetchImpl,context.request.signal);
    let manifest:WorkspaceAppMcpManifest;try{manifest=parseWorkspaceAppMcpManifest(payload.manifest,{appId:id});}catch{throw new HttpError(502,'ontology_source_invalid');}
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(manifest)))),byte=>byte.toString(16).padStart(2,'0')).join('');
    const parsed=ontologySourceBindingSchema.safeParse({kind:'app-mcp',manifestSha256:payload.manifestSha256,toolDefinitionVersion:manifest.toolDefinitionVersion,deploymentId:payload.deploymentId});
    if(!parsed.success||parsed.data.manifestSha256!==digest)throw new HttpError(502,'ontology_source_invalid');
    return {manifest,binding:parsed.data,user};
  }
  async function mint(context:PagesContext,source:Registered,scopes:string[],toolName?:string) {
    const authority=deps.resourceAuthority?.(context)??{token:context.env.PORTAL_AUTH_SERVICE_TOKEN?.trim()||context.env.AUTH_SERVICE_TOKEN?.trim(),clientId:'workspace-ontology'};
    if(!authority.token)throw new HttpError(503,'ontology_source_unavailable');
    const {token,...actor}=authority;
    const result=await json(new URL('/v1/resource-tokens/mint',origin(context.env.AUTH_WORKER_URL)),{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({resourceId:source.manifest.resourceId,audience:source.manifest.audience,...actor,scopes,toolName,principal:{sub:source.user.id}})},fetchImpl,context.request.signal);
    if(typeof result.access_token!=='string'||!result.access_token||result.access_token.length>8192)throw new HttpError(502,'ontology_source_invalid');
    return result.access_token;
  }
  function headers(manifest:WorkspaceAppMcpManifest,token:string):Record<string,string> {
    return {[manifest.authorization.resourceTokenHeader==='x-workspace-resource-token'?'x-workspace-resource-token':'authorization']:manifest.authorization.resourceTokenHeader==='x-workspace-resource-token'?token:`Bearer ${token}`};
  }
  async function visible(context:PagesContext,source:Registered) {
    const token=await mint(context,source,[source.manifest.authorization.toolsEndpointScope]);
    const response=await json(new URL(source.manifest.authorization.toolsEndpoint,source.manifest.baseUrl),{headers:headers(source.manifest,token)},fetchImpl,context.request.signal);
    if(response.appId!==source.manifest.appId||!Array.isArray(response.tools))throw new HttpError(502,'ontology_source_invalid');
    const names=new Set(response.tools.flatMap(value=>value&&typeof value==='object'&&typeof value.name==='string'?[value.name]:[]));
    return (source.manifest.datasets??[]).filter(dataset=>names.has(dataset.listTool)&&names.has(dataset.getTool));
  }
  async function data(context:PagesContext,ref:string,binding:OntologySourceBinding,datasetKey:string,input:{id?:string;after?:string;limit?:number}) {
    const source=await registered(context,ref);
    if(!sameBinding(source.binding,binding))throw new HttpError(409,'ontology_source_version_changed');
    const datasets=await visible(context,source),dataset=datasets.find(value=>value.key===datasetKey);
    if(!dataset)throw new HttpError(404,'ontology_dataset_unavailable');
    const single=input.id!==undefined,tool=source.manifest.tools.find(tool=>tool.name===(single?dataset.getTool:dataset.listTool))!;
    const token=await mint(context,source,tool.requiredScopes,tool.name),url=new URL(tool.path,source.manifest.baseUrl);
    if(single){if(!input.id||input.id.length>256)throw new HttpError(400,'ontology_record_id_invalid');url.searchParams.set('id',input.id);}
    else {const limit=input.limit??20;if(!Number.isInteger(limit)||limit<1||limit>50||input.after!==undefined&&(!/^[A-Za-z0-9_-]{1,1000}$/.test(input.after)))throw new HttpError(400,'ontology_record_cursor_invalid');url.searchParams.set('limit',String(limit));if(input.after)url.searchParams.set('after',input.after);}
    const result=await json(url,{headers:{...headers(source.manifest,token),'if-match':`"${binding.manifestSha256}"`}},fetchImpl,context.request.signal);
    if(result.schemaVersion!==(single?'workspace.dataset-record/v1':'workspace.dataset-page/v1')||result.dataset!==datasetKey||result.manifestSha256!==binding.manifestSha256)throw new HttpError(502,'ontology_source_invalid');
    const raw=single?[result.record]:result.records;
    if(!Array.isArray(raw)||raw.length>(single?1:input.limit??20)||!single&&!(result.nextCursor===null||typeof result.nextCursor==='string'&&/^[A-Za-z0-9_-]{1,1000}$/.test(result.nextCursor)))throw new HttpError(502,'ontology_source_invalid');
    let records:Record<string,unknown>[];
    try{records=raw.map(value=>projectDatasetRecord(dataset,value));}catch{throw new HttpError(502,'ontology_record_invalid');}
    const ids=records.map(record=>String(record[dataset.keyField]));
    if(new Set(ids).size!==ids.length||single&&ids[0]!==input.id)throw new HttpError(502,'ontology_record_invalid');
    // A source must not reflect the bearer credential into a business field.
    if(JSON.stringify(records).includes(token))throw new HttpError(502,'ontology_source_invalid');
    return {dataset,records,nextCursor:single?null:result.nextCursor as string|null,binding:source.binding};
  }
  return {
    async catalog(context:PagesContext,ref:string):Promise<OntologySourceCatalog>{const source=await registered(context,ref);return {appId:source.manifest.appId,label:source.manifest.name,binding:source.binding,datasets:await visible(context,source)};},
    data
  };
}
export function sameBinding(left:OntologySourceBinding,right:OntologySourceBinding){return left.manifestSha256===right.manifestSha256&&left.deploymentId===right.deploymentId&&left.toolDefinitionVersion===right.toolDefinitionVersion&&left.kind===right.kind;}
function origin(value:string|undefined){try{const url=new URL(value??'');if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error();return url.origin;}catch{throw new HttpError(503,'ontology_source_unavailable');}}
async function json(url:URL,options:RequestInit,fetchImpl:typeof fetch,signal:AbortSignal):Promise<Record<string,unknown>> {
  let response:Response;
  try{signal.throwIfAborted();response=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),headers:{accept:'application/json',...options.headers}});}catch{throw new HttpError(502,'ontology_source_unavailable');}
  if(!response.ok){await response.body?.cancel();throw new HttpError([401,403,404].includes(response.status)?404:response.status===412?409:502,response.status===412?'ontology_source_version_changed':'ontology_source_unavailable');}
  const reader=response.body?.getReader();if(!reader)throw new HttpError(502,'ontology_source_invalid');
  const chunks:Uint8Array[]=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024){await reader.cancel();throw new HttpError(502,'ontology_source_too_large');}chunks.push(value);}}catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'ontology_source_unavailable');}finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
  try{const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;}catch{throw new HttpError(502,'ontology_source_invalid');}
}
