import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {WorkspaceMcpAuthorization} from './appMcp.ts';
import {WorkspaceDatasetService} from './datasets.ts';
import {parseWorkspaceAppMcpManifest} from './manifest.ts';

export function datasetManifest(){return {
 schemaVersion:'workspace.app-mcp/v1',appId:'crm',name:'CRM',baseUrl:'https://crm.test',audience:'https://crm.test',resourceId:'app-mcp:crm',toolDefinitionVersion:'1',
 authorization:{model:'app-rbac',defaultRole:'member',toolsEndpoint:'/mcp/tools',toolsEndpointScope:'app:discover',roles:[{id:'member',name:'Member'}]},
 tools:[['list_customers','/data/customers',{type:'object',properties:{after:{type:'string',maxLength:1000},limit:{type:'integer',minimum:1,maximum:50}},additionalProperties:false}],['get_customer','/data/customer',{type:'object',properties:{id:{type:'string',maxLength:256}},required:['id'],additionalProperties:false}]].map(([name,path,inputSchema])=>({name,path,inputSchema,description:'Read customers',method:'GET',allowedRoles:['member'],requiredScopes:['crm:read'],readOnly:true,riskLevel:'low',requiresConfirmation:false})),
 datasets:[{key:'customers',label:'Customers',keyField:'customer_id',fields:[{key:'customer_id',label:'ID',type:'string',required:true},{key:'display_name',label:'Name',type:'string',required:true}],listTool:'list_customers',getTool:'get_customer'}]
};}
/** Local data and simulated credential issuer; source SDK and SQLite row checks are real. */
export function datasetFixture(t,raw=datasetManifest()){
 const manifest=parseWorkspaceAppMcpManifest(raw),digest=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 sql.exec("CREATE TABLE customers(customer_id TEXT PRIMARY KEY,display_name TEXT NOT NULL,owner TEXT NOT NULL,secret TEXT);INSERT INTO customers VALUES ('a','Alice customer','alice','private A'),('b','Bob customer','bob','private B'),('c','Second Alice customer','alice','private C');");
 const tokens=new Map(),denied=new Set(),calls=[];let queryCount=0;
 function issue(sub,scopes=['app:discover','crm:read']){const token=crypto.randomUUID();tokens.set(token,{sub,scopes});return token;}
 const authorization=new WorkspaceMcpAuthorization({manifest,resolveRoles:async({userId})=>({status:denied.has(userId)?'disabled':'active',roles:['member']}),auth:{authOrigin:'https://auth.test',introspectionToken:'fixture-introspection',fetcher:async(_url,init)=>{
  const request=JSON.parse(init.body),claims=tokens.get(request.token);return Response.json(claims?{active:true,aud:manifest.audience,resource_id:manifest.resourceId,scopes:claims.scopes,sub:claims.sub}:{active:false});
 }}});
 const readers={customers:{
  async list(_context,{after='',limit}){queryCount++;const rows=sql.prepare('SELECT * FROM customers WHERE customer_id>? ORDER BY customer_id LIMIT ?').all(after,limit+1);return {records:rows.slice(0,limit),nextCursor:rows.length>limit?rows[limit-1].customer_id:null};},
  async get(_context,id){queryCount++;return sql.prepare('SELECT * FROM customers WHERE customer_id=?').get(id)??null;},
  async canRead(context,row){return row.owner===context.principal.sub;}
 }};
 const service=new WorkspaceDatasetService({authorization,readers,cursorSecret:'fixture-source-cursor-key-at-least-32-characters'});
 const binding={kind:'app-mcp',manifestSha256:digest,toolDefinitionVersion:manifest.toolDefinitionVersion,deploymentId:'deploy-one'};
 function request(query='',user='alice',path='/data/customers'){const token=issue(user);return new Request(manifest.baseUrl+path+query,{headers:{[manifest.authorization.resourceTokenHeader==='x-workspace-resource-token'?'x-workspace-resource-token':'authorization']:manifest.authorization.resourceTokenHeader==='x-workspace-resource-token'?token:'Bearer '+token,'if-match':'"'+digest+'"'}});}
 const fetcher=async(input,init={})=>{
  const url=new URL(String(input));calls.push({url:url.href,init});assert.equal(init.redirect,'error');assert.ok(init.signal);
  if(url.origin==='https://apps.test'){assert.equal(url.pathname,'/mcp-apps/crm');return Response.json({manifest,manifestSha256:binding.manifestSha256,deploymentId:binding.deploymentId});}
  if(url.origin==='https://auth.test'){
   assert.equal(url.pathname,'/v1/resource-tokens/mint');assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-service');
   const body=JSON.parse(init.body);assert.equal(body.clientId,'workspace-ontology');assert.equal(body.resourceId,manifest.resourceId);assert.equal(body.audience,manifest.audience);
   return Response.json({access_token:issue(body.principal.sub,body.scopes)});
  }
  assert.equal(url.origin,manifest.baseUrl);
  try{const req=new Request(url,init);return url.pathname===manifest.authorization.toolsEndpoint?Response.json(await authorization.listTools(req)):await service.handle(req);}catch(e){return Response.json({error:e.code},{status:e.status??500});}
 };
 return {manifest,digest,binding,sql,tokens,denied,calls,readers,service,request,fetcher,issue,queryCount:()=>queryCount};
}
