import test from 'node:test';import assert from 'node:assert/strict';import{DatabaseSync}from'node:sqlite';import{readFileSync}from'node:fs';import{fileURLToPath}from'node:url';import{build}from'esbuild';
import{callPublicMcpTool,mcpTools}from'./tools.ts';import{bindImprovementSubject}from'../../../functions/api/identity/subjectBindings.ts';import{DEFAULT_MCP_SCOPES,SUPPORTED_MCP_SCOPES}from'../../auth/src/repositories/mcp/constants.ts';import{runtimeWorkspacePassToolPolicy}from'./runtimeWorkspacePassTools.ts';import{handleWorkspaceMcpWorkerRequest}from'./worker.ts';import{testInstallation}from'../../../tests/helpers/installation.mjs';import{signJwt}from'./auth.ts';
const built=await build({entryPoints:[fileURLToPath(new URL('../../apps/src/worker.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});const{handleAppsWorkerRequest}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
function adapter(sql){return{prepare(query){return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};},async run(){return sql.prepare(query).run(...args);}};}};}};}
function fixture(t){
 const core=new DatabaseSync(':memory:'),apps=new DatabaseSync(':memory:');t.after(()=>{core.close();apps.close();});core.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,status TEXT);INSERT INTO users VALUES('alice','alice@test.invalid','active'),('bob','bob@test.invalid','active'),('disabled','disabled@test.invalid','disabled');");
 for(const name of ['0004_improvements.sql','0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0007_ontology_contracts.sql','0014_ontology_reverse_dependencies.sql'])core.exec(readFileSync(new URL('../../../schemas/core/'+name,import.meta.url),'utf8'));
 for(const name of ['0001_initial.sql','0002_data_map_indexes.sql'])apps.exec(readFileSync(new URL('../../../schemas/apps/'+name,import.meta.url),'utf8'));
 const DB=adapter(core),secret='map-integration-secret-at-least-32-characters';const env={...testInstallation,DB,APPS_WORKER_URL:'https://apps.test',APPS_ORG_ID:'org-one',APPS_ORG_SLUG:'org-one',APPS_JWT_SECRET:secret,WORKSPACE_MODULES_JSON:'["studio","mate"]',MATE_RUNTIME_URL:'https://runtime.test',MATE_RUNTIME_JWT_SECRET:'map-runtime-key-at-least-32-characters'};
 const appEnv={...testInstallation,APPS_DB:adapter(apps),APPS_JWT_SECRET:secret};
 const principal={sub:'alice',scopes:['workspace:ontology:read'],clientId:'client',connectionId:'connection',agentType:'codex',email:'alice@test.invalid'};
 const previous=globalThis.fetch;const calls=[];globalThis.fetch=async(input,init)=>{const request=input instanceof Request?input:new Request(input,init);calls.push(request);if(new URL(request.url).hostname==='apps.test')return handleAppsWorkerRequest(request,appEnv,{});if(new URL(request.url).hostname==='runtime.test')return Response.json({runs:[{id:'run-one',taskId:'task-one',status:'done',secret:'hidden'}]});throw Error('unexpected endpoint');};t.after(()=>{globalThis.fetch=previous;});
 const app=(id,owner='alice')=>apps.prepare("INSERT INTO apps_apps(id,org_id,org_slug,owner_user_id,name,code,slug,type,status,visibility,data_service_id,created_at,updated_at) VALUES(?,'org-one','org-one',?,?,?,?,'web','published','private','data','now','now')").run(id,owner,'App '+id,id,id);
 const signal=(id,owner='alice')=>core.prepare("INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at) VALUES(?,?,?,'private report','private full body','workspace','current','now')").run(id,owner,id);
 const call=(args,p=principal)=>callPublicMcpTool('ontology_read',args,env,p);
 return{core,apps,env,appEnv,DB,principal,calls,call,app,signal};
}
function model(core,key='commerce',sourceAppRef='ml:v1:app:app-one',relations=[]){
 const definition={schemaVersion:1,label:'Commerce',description:'Business model',sourceAppRef,types:[{key:'customer',label:'Customer',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'id',type:'string',required:true}]}],relations,actions:[]};
 core.prepare("INSERT INTO ontology_models(key,source_app_ref,current_version,label,updated_at) VALUES(?,?,1,'Commerce','now')").run(key,sourceAppRef);
 core.prepare("INSERT INTO ontology_versions(id,model_key,version,definition_json,digest,change_note,actor_user_id,request_key,created_at) VALUES(?,?,1,?,'digest','Initial','alice',?,'now')").run('version-'+key,key,JSON.stringify(definition),'request-'+key);
}
test('ontology MCP requires separate explicit permission and cannot publish or accept a forged user',async t=>{
 const{env,principal,call}=fixture(t);assert.equal(DEFAULT_MCP_SCOPES.includes('workspace:ontology:read'),false);assert.equal(SUPPORTED_MCP_SCOPES.includes('workspace:ontology:read'),true);
 for(const scopes of [DEFAULT_MCP_SCOPES,['workspace:data-map:read']]){const p={...principal,scopes};await assert.rejects(()=>call({action:'list'},p),{status:403});assert.equal((await mcpTools(env,p)).some(t=>t.name==='ontology_read'),false);}
 assert.equal((await mcpTools(env,principal)).some(t=>t.name==='ontology_read'),true);assert.equal(runtimeWorkspacePassToolPolicy('ontology_read').writeMode,'never');
 for(const args of [{action:'publish',key:'commerce'},{action:'list',userId:'bob'},{action:'get',key:'commerce',url:'https://other.test'},{action:'validate',key:'commerce',type:'customer',record:{id:'x'}}])await assert.rejects(()=>call(args),{status:400});
});
test('ontology MCP uses real Apps authorization and pinned version validation without storing records',async t=>{
 const{core,apps,app,call,calls}=fixture(t);app('app-one');model(core);const listed=await call({action:'list'});assert.equal(listed.models.length,1);assert.equal(listed.canPublish,false);
 const result=await call({action:'validate',key:'commerce',version:1,type:'customer',record:{id:'private-customer-id'}});assert.equal(result.valid,true);assert.equal(result.actionsExecutable,false);assert.equal(JSON.stringify(result).includes('private-customer-id'),false);
 const claims=JSON.parse(Buffer.from(calls[0].headers.get('authorization').slice(7).split('.')[1],'base64url'));assert.deepEqual(claims.scopes,['apps:apps:read']);assert.equal(claims.sub,'alice');assert.equal(claims.exp-claims.iat,60);
 apps.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='app-one'").run();await assert.rejects(()=>call({action:'get',key:'commerce'}),{status:404});assert.equal((await call({action:'list'})).models.length,0);
});
test('ontology identity bindings are explicit and inactive users cannot read contracts',async t=>{
 const{DB,core,app,call,principal}=fixture(t);app('app-one');model(core);const p={...principal,sub:'auth-alice'};await assert.rejects(()=>call({action:'get',key:'commerce'},p),{status:409});await bindImprovementSubject(DB,'auth-alice','alice');assert.equal((await call({action:'get',key:'commerce'},p)).revision.version,1);await assert.rejects(()=>call({action:'get',key:'commerce'},{...principal,sub:'disabled'}),{status:403});
});
test('Runtime ontology reads require service authentication and source authorization for the invoking user',async t=>{
 const{env,core,app}=fixture(t);app('app-one');model(core);env.MATE_RUNTIME_SERVICE_TOKEN='runtime-service-test';const request=(auth,user='alice')=>new Request('https://mcp.test/internal/runtime/workspace-pass/tools/ontology_read',{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json','x-workspace-runtime-user-id':user,'x-workspace-runtime-org-id':'org-one','x-workspace-runtime-mate-id':'mate-one'},body:JSON.stringify({action:'get',key:'commerce'})});
 assert.equal((await handleWorkspaceMcpWorkerRequest(request('wrong'),env)).status,401);assert.equal((await handleWorkspaceMcpWorkerRequest(request('runtime-service-test','bob'),env)).status,404);const response=await handleWorkspaceMcpWorkerRequest(request('runtime-service-test'),env);assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).revision.version,1);
});

test('MCP dependents uses metadata consent and the current permissions of both Apps',async t=>{
 const {core,apps,app,call,principal}=fixture(t);
 app('app-one');app('app-two');model(core);
 model(core,'subscriptions','ml:v1:app:app-two',[
  {key:'subscriber',label:'Subscriber',fromType:'customer',fromProperty:'id',toType:'customer',targetModel:{key:'commerce',version:1},cardinality:'one'}
 ]);
 const args={action:'dependents',key:'commerce',version:1};
 await assert.rejects(()=>call(args,{...principal,scopes:['workspace:ontology:data:read']}),{status:403});
 const result=await call(args);
 assert.equal(result.dependents[0].modelKey,'subscriptions');
 assert.equal(result.dependents[0].relations[0].key,'subscriber');
 apps.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='app-two'").run();
 assert.deepEqual((await call(args)).dependents,[]);
 apps.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='app-one'").run();
 await assert.rejects(()=>call(args),{status:404});
});
