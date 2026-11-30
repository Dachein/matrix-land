import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import authWorker from '../../auth/src/index.ts';
import {signMcpAccessToken} from '../../auth/src/token.ts';
import {handleWorkspaceMcpWorkerRequest} from './worker.ts';
import {callPublicMcpTool,mcpTools} from './tools.ts';
import {bindImprovementSubject} from '../../../functions/api/identity/subjectBindings.ts';
import {datasetManifest} from '../../../sdk/auth/datasets.fixture.mjs';
import {WorkspaceMcpAuthorization} from '../../../sdk/auth/appMcp.ts';
import {WorkspaceDatasetService} from '../../../sdk/auth/datasets.ts';
import {executeConversationWorkspacePassRead} from '../../mate/src/workspacePassMcpExecutor.ts';
import {listRuntimeWorkspacePassTools} from '../../mate/src/workspacePassMcpClient.ts';
import {DEFAULT_MCP_SCOPES,SUPPORTED_MCP_SCOPES} from '../../auth/src/repositories/mcp/constants.ts';
import {DEFAULT_MATE_MCP_CAPACITY,isMateMcpCapacity,mateCapacityIncludes} from '../../../src/shared/mateMcpCapacity.ts';
const built=await build({entryPoints:['workers/apps/src/worker.ts'],bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});
const{handleAppsWorkerRequest}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
const dataScope='workspace:ontology:data:read';
async function fixture(t){
 const auth=new TestD1('workers/auth/db/schema.sql'),apps=new TestD1('schemas/apps/0001_initial.sql'),core=new TestD1('schemas/core/0004_improvements.sql');t.after(()=>[auth,apps,core].forEach(db=>db.database.close()));
 core.database.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,status TEXT);INSERT INTO users VALUES('portal-alice','alice@example.test','active'),('bob','bob@example.test','active');");
 for(const name of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0007_ontology_contracts.sql','0014_ontology_reverse_dependencies.sql'])core.database.exec(readFileSync('schemas/core/'+name,'utf8'));
 core.database.exec(readFileSync('schemas/core/0001_initial.sql','utf8').match(/CREATE TABLE activity_events \([\s\S]*?\n\);/)[0]);
 await bindImprovementSubject(core,'auth-alice','portal-alice');
 const authEnv={AUTH_DB:auth,AUTH_ISSUER:'https://auth.test',AUTH_JWT_SECRET:'auth-test-key-at-least-32-characters',AUTH_SERVICE_TOKEN:'admin-service',MCP_INTROSPECTION_TOKEN:'broker-service',MATE_RUNTIME_AUTH_SERVICE_TOKEN:'runtime-auth-service',AUTH_RESOURCE_INTROSPECTION_TOKEN:'source-introspection',MCP_ACCESS_JWT_SECRET:'mcp-test-key-at-least-32-characters',MCP_RESOURCE_URL:'https://mcp.test',WORKSPACE_ORG_ID:'org',RESOURCE_TOKEN_TTL_SECONDS:'120'};
 for(const id of ['auth-alice','bob'])auth.database.prepare("INSERT INTO auth_users(id,email,name,role,status,department_path_json,team_path_json) VALUES(?,?,?,'member','active','[]','[]')").run(id,id+'@example.test',id);
 const env={DB:core,APPS_ORG_ID:'org',APPS_ORG_SLUG:'org',APPS_JWT_SECRET:'apps-test-key-at-least-32-characters',APPS_WORKER_URL:'https://apps.test',AUTH_WORKER_URL:'https://auth.test',AUTH_ISSUER:'https://auth.test',MCP_RESOURCE_URL:'https://mcp.test',MCP_ACCESS_JWT_SECRET:authEnv.MCP_ACCESS_JWT_SECRET,MCP_INTROSPECTION_TOKEN:'broker-service',MATE_RUNTIME_SERVICE_TOKEN:'runtime-bridge',WORKSPACE_MODULES_JSON:'["studio","mate"]'};
 const appEnv={APPS_DB:apps,APPS_JWT_SECRET:env.APPS_JWT_SECRET,APPS_BASE_DOMAIN:'example.test',PLATFORM_MCP_URL:'https://apps.test/mcp'};
 const manifest=datasetManifest(),denied=new Set(),mintBodies=[],authRequests=[];
 const sdk=new WorkspaceMcpAuthorization({manifest,resolveRoles:async({userId})=>({status:denied.has(userId)?'disabled':'active',roles:['member']}),auth:{authOrigin:'https://auth.test',introspectionToken:'source-introspection',fetcher:async(url,init)=>authWorker.fetch(new Request(url,init),authEnv)}});
 const digest=createHash('sha256').update(JSON.stringify(sdk.manifest)).digest('hex');
 apps.database.exec("INSERT INTO apps_apps(id,org_id,org_slug,owner_user_id,name,code,slug,type,status,visibility,data_service_id,agent_mcp_enabled,created_at,updated_at) VALUES('crm','org','org','portal-alice','CRM','crm','crm','web','published','public','data',1,'now','now');INSERT INTO apps_deployments(id,app_id,environment,version,status,url,created_by,created_at) VALUES('deploy-one','crm','production','1','published','https://crm.test','portal-alice','now');");
 apps.database.prepare('INSERT INTO apps_app_mcp_manifests VALUES(?,?,?,?,?,?,?,?,?)').run('manifest-one','crm','deploy-one',manifest.schemaVersion,'1',digest,JSON.stringify(sdk.manifest),'portal-alice','now');
 const registration=await authWorker.fetch(new Request('https://auth.test/v1/admin/resources',{method:'POST',headers:{authorization:'Bearer admin-service','content-type':'application/json'},body:JSON.stringify({id:manifest.resourceId,name:'CRM source',audience:manifest.audience,status:'listed',accessMode:'public',accessTargets:[],allowedScopes:['app:discover','crm:read']})}),authEnv);assert.equal(registration.status,201,await registration.clone().text());
 core.database.exec("CREATE TABLE test_customers(customer_id TEXT PRIMARY KEY,display_name TEXT,owner TEXT,secret TEXT);INSERT INTO test_customers VALUES('a','Alice customer','auth-alice','private a'),('b','Bob customer','bob','private b'),('c','Next Alice customer','auth-alice','private c');");
 const source=new WorkspaceDatasetService({authorization:sdk,cursorSecret:'source-cursor-material-at-least-32-characters',readers:{customers:{list:async(_ctx,{after='',limit})=>{const rows=core.database.prepare('SELECT * FROM test_customers WHERE customer_id>? ORDER BY customer_id LIMIT ?').all(after,limit+1);return{records:rows.slice(0,limit),nextCursor:rows.length>limit?rows[limit-1].customer_id:null};},get:async(_ctx,id)=>core.database.prepare('SELECT * FROM test_customers WHERE customer_id=?').get(id),canRead:async(ctx,row)=>row.owner===ctx.principal.sub}}});
 const definition={schemaVersion:1,label:'CRM model',description:'Local signed-chain acceptance',sourceAppRef:'ml:v1:app:crm',sourceBinding:{kind:'app-mcp',manifestSha256:digest,deploymentId:'deploy-one',toolDefinitionVersion:'1'},types:[{key:'customer',label:'Customer',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'customer_id',required:true,type:'string'},{key:'name',label:'Name',sourceField:'display_name',required:true,type:'string'}]}],relations:[{key:'self',label:'Same customer',fromType:'customer',fromProperty:'id',toType:'customer',cardinality:'one'}],actions:[]};
 core.database.exec("INSERT INTO ontology_models VALUES('crm_model','ml:v1:app:crm',1,'CRM model','now')");
 core.database.prepare('INSERT INTO ontology_versions(id,model_key,version,definition_json,digest,change_note,actor_user_id,request_key,created_at) VALUES(?,?,1,?,?,?,?,?,?)').run('model-version','crm_model',JSON.stringify(definition),'model-digest','Fixture','portal-alice','request-model','now');
 const previous=globalThis.fetch;globalThis.fetch=async(input,init)=>{
  const req=input instanceof Request?input:new Request(input,init),url=new URL(req.url);
  if(url.origin==='https://apps.test')return handleAppsWorkerRequest(req,appEnv,{});
  if(url.origin==='https://auth.test'){authRequests.push(url.pathname);if(url.pathname==='/v1/resource-tokens/mint')mintBodies.push(await req.clone().json());return authWorker.fetch(req,authEnv);}
  if(url.origin==='https://crm.test'){try{return url.pathname==='/mcp/tools'?Response.json(await sdk.listTools(req)):await source.handle(req);}catch(e){return Response.json({error:e.code},{status:e.status??500});}}
  throw Error('unexpected network');
 };t.after(()=>{globalThis.fetch=previous;});
 const principal={sub:'auth-alice',email:'alice@example.test',scopes:[dataScope],clientId:'workspace-ai-mcp',connectionId:'connection-one',agentType:'codex'};
 const call=(args,p=principal)=>callPublicMcpTool('ontology_data_read',{key:'crm_model',version:1,type:'customer',...args},env,p);
 return{env,authEnv,auth,apps,core,denied,principal,call,mintBodies,authRequests};
}
test('business records require separate scope and reject caller authority before any source request',async t=>{
 const f=await fixture(t);assert.equal(DEFAULT_MCP_SCOPES.includes(dataScope),false);assert.equal(SUPPORTED_MCP_SCOPES.includes(dataScope),true);
 for(const scopes of [DEFAULT_MCP_SCOPES,['workspace:ontology:read']]){await assert.rejects(()=>f.call({action:'list'},{...f.principal,scopes}),{status:403});assert.equal((await mcpTools(f.env,{...f.principal,scopes})).some(t=>t.name==='ontology_data_read'),false);}
 for(const args of [{action:'get',id:'a',userId:'bob'},{action:'list',url:'https://other.test'},{action:'get',id:'a',after:'x'},{action:'write'}])await assert.rejects(()=>f.call(args),{status:400});
 await assert.rejects(()=>f.call({action:'list'},{...f.principal,connectionId:undefined}),{status:403});assert.equal(f.mintBodies.length,0);
});
test('MCP to Apps, Auth mint/introspection and source SDK reads the actual subject, not the Portal ID',async t=>{
 const f=await fixture(t),first=await f.call({action:'list',limit:1});assert.deepEqual(first.records,[{id:'a',name:'Alice customer'}]);assert.ok(first.nextCursor);
 const next=await f.call({action:'list',limit:1,after:first.nextCursor});assert.deepEqual(next.records,[]);assert.ok(next.nextCursor);
 assert.deepEqual((await f.call({action:'get',id:'c'})).record,{id:'c',name:'Next Alice customer'});
 await assert.rejects(()=>f.call({action:'get',id:'b'}),{status:404});
 assert.ok(f.mintBodies.every(b=>b.principal.sub==='auth-alice'&&b.clientId==='workspace-ai-mcp'&&b.connectionId==='connection-one'&&b.mcpBrokered===true));
 assert.equal(JSON.stringify(first).includes('private a'),false);assert.equal(JSON.stringify(first).includes('access_token'),false);
 f.denied.add('auth-alice');await assert.rejects(()=>f.call({action:'list'}),{status:404});f.denied.clear();
 f.auth.database.prepare("UPDATE auth_users SET status='suspended' WHERE id='auth-alice'").run();await assert.rejects(()=>f.call({action:'list'}),{status:404});
});
test('signed external MCP access and authenticated Runtime use distinct resource-mint authorities',async t=>{
 const f=await fixture(t),now=Math.floor(Date.now()/1000);
 f.auth.database.prepare("INSERT INTO auth_mcp_clients(id,name,status,resource_url,allowed_scopes_json) VALUES('workspace-ai-mcp','MCP','active','https://mcp.test',?)").run(JSON.stringify([dataScope]));
 f.auth.database.prepare("INSERT INTO auth_mcp_connections(id,client_id,user_id,agent_type,resource_url,scopes_json,status,last_seen_at) VALUES('connection-one','workspace-ai-mcp','auth-alice','codex','https://mcp.test',?,'active',CURRENT_TIMESTAMP)").run(JSON.stringify([dataScope]));
 const token=await signMcpAccessToken(f.authEnv,{typ:'mcp_access',iss:f.authEnv.AUTH_ISSUER,aud:'workspace-mcp',resource:'https://mcp.test',sub:'auth-alice',client_id:'workspace-ai-mcp',connection_id:'connection-one',agent_type:'codex',scopes:[dataScope],iat:now,exp:now+120});
 const response=await handleWorkspaceMcpWorkerRequest(new Request('https://mcp.test/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ontology_data_read',arguments:{action:'get',key:'crm_model',version:1,type:'customer',id:'a'}}})}),f.env);
 assert.equal(response.status,200,await response.clone().text());const payload=await response.json();assert.equal(payload.error,undefined,JSON.stringify(payload));assert.equal(payload.result?.isError,false,JSON.stringify(payload));assert.ok(JSON.stringify(payload).includes('Alice customer'));
 const request=(bridge='runtime-bridge',auth='runtime-auth-service')=>new Request('https://mcp.test/internal/runtime/workspace-pass/tools/ontology_data_read',{method:'POST',headers:{authorization:'Bearer '+bridge,'content-type':'application/json','x-workspace-runtime-user-id':'auth-alice','x-workspace-runtime-org-id':'org','x-workspace-runtime-mate-id':'mate-one','x-workspace-runtime-auth-service-token':auth},body:JSON.stringify({action:'get',key:'crm_model',version:1,type:'customer',id:'a'})});
 assert.equal((await handleWorkspaceMcpWorkerRequest(request('wrong'),f.env)).status,401);
 assert.equal((await handleWorkspaceMcpWorkerRequest(request('runtime-bridge',''),f.env)).status,403);
 const runtime=await handleWorkspaceMcpWorkerRequest(request(),f.env);assert.equal(runtime.status,200,await runtime.clone().text());assert.equal((await runtime.json()).record.id,'a');
 assert.equal(f.mintBodies.at(-1).clientId,'workspace-mate-runtime');assert.equal(f.mintBodies.at(-1).mcpBrokered,undefined);
 f.auth.database.prepare("UPDATE auth_mcp_connections SET status='revoked' WHERE id='connection-one'").run();const before=f.mintBodies.length;
 const revoked=await handleWorkspaceMcpWorkerRequest(new Request('https://mcp.test/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})}),f.env);assert.equal(revoked.status,401);assert.equal(f.mintBodies.length,before);
 const activities=f.core.database.prepare('SELECT metadata_json,target_title FROM activity_events').all();assert.ok(activities.length);assert.equal(JSON.stringify(activities).includes('Alice customer'),false);
});
test('new and legacy Agent capacity declarations do not enable business data implicitly',()=>{
 const legacy={ai_capacity:{mode:'all'},forum_hub:{mode:'all'}};assert.equal(isMateMcpCapacity(legacy),true);assert.equal(mateCapacityIncludes(legacy.business_data,'ontology_records'),false);
 assert.equal(mateCapacityIncludes(DEFAULT_MATE_MCP_CAPACITY.business_data,'ontology_records'),false);assert.equal(isMateMcpCapacity({...legacy,business_data:{mode:'all'}}),true);assert.equal(isMateMcpCapacity({...legacy,business_data:{mode:'invalid'}}),false);
});

test('Runtime execution requires the published business-data capability and forwards only its Auth credential',async t=>{
 const f=await fixture(t),requests=[],runtimeEnv={MATE_AUTH_SERVICE_TOKEN:'runtime-auth-service',MATE_RUNTIME_SERVICE_TOKEN:'runtime-bridge',WORKSPACE_MCP_SERVICE:{fetch:async req=>{requests.push(req.clone());return handleWorkspaceMcpWorkerRequest(req,f.env);}}};
 const principal={userId:'auth-alice',orgId:'org',callerKind:'user'},definition={mate:{id:'mate-one',ownerUserId:'auth-alice',orgId:'org'},release:{manifest:{resources:{mcpCapacity:{ai_capacity:{mode:'all'},forum_hub:{mode:'all'}}}}}};
 const catalog=await listRuntimeWorkspacePassTools(runtimeEnv,principal),tool=catalog.tools.find(t=>t.name==='ontology_data_read');assert.deepEqual(tool.capacity,{group:'business_data',child:'ontology_records'});
 const args={action:'get',key:'crm_model',version:1,type:'customer',id:'a'};
 await assert.rejects(()=>executeConversationWorkspacePassRead(runtimeEnv,definition,principal,tool,args,'live'),{status:403});assert.equal(requests.length,1);
 definition.release.manifest.resources.mcpCapacity.business_data={mode:'all'};
 assert.equal((await executeConversationWorkspacePassRead(runtimeEnv,definition,principal,tool,args,'live')).record.id,'a');
 assert.equal(requests.at(-1).headers.get('x-workspace-runtime-auth-service-token'),'runtime-auth-service');assert.equal(requests.at(-1).headers.get('x-workspace-runtime-mate-id'),'mate-one');
 definition.release.manifest.resources.mcpCapacity.business_data={mode:'none'};const count=requests.length;await assert.rejects(()=>executeConversationWorkspacePassRead(runtimeEnv,definition,principal,tool,args,'live'),{status:403});assert.equal(requests.length,count);
});

test('MCP follows only a declared relationship with business-data scope and current source authorization',async t=>{
 const f=await fixture(t),args={action:'related',key:'crm_model',version:1,relation:'self',id:'a'};
 const result=await callPublicMcpTool('ontology_data_read',args,f.env,f.principal);
 assert.equal(result.records[0].name,'Alice customer');assert.equal(result.target.modelKey,'crm_model');assert.equal(result.verification,'returned-target-records-only');
 await assert.rejects(()=>callPublicMcpTool('ontology_data_read',args,f.env,{...f.principal,scopes:['workspace:ontology:read']}),{status:403});
 await assert.rejects(()=>callPublicMcpTool('ontology_data_read',{...args,targetId:'b'},f.env,f.principal),{status:400});
 f.denied.add('auth-alice');await assert.rejects(()=>callPublicMcpTool('ontology_data_read',args,f.env,f.principal),{status:404});
});

test('MCP discovers and checks incoming references with the actual Auth subject and immutable source',async t=>{
 const f=await fixture(t);
 const incoming=await f.call({action:'incoming',id:'a'});
 assert.deepEqual(incoming.local.relations.map(relation=>relation.key),['self']);
 const input={action:'referrers',source:'crm_model',sourceVersion:1,relation:'self',id:'a'};
 const result=await f.call(input);
 assert.deepEqual(result.records,[{id:'a',name:'Alice customer'}]);
 assert.equal(result.verification,'returned-referring-records-only');
 assert.ok(f.mintBodies.every(body=>body.principal.sub==='auth-alice'&&body.mcpBrokered===true));
 await assert.rejects(f.call(input,{...f.principal,scopes:['workspace:ontology:read']}),{status:403});
 await assert.rejects(f.call({...input,sourceUrl:'https://unrelated.test'}),{status:400});
 f.core.database.prepare("UPDATE test_customers SET owner='bob' WHERE customer_id='a'").run();
 await assert.rejects(f.call(input),{status:404});
});
