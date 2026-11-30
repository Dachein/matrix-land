import test from 'node:test';import assert from 'node:assert/strict';import{DatabaseSync}from'node:sqlite';import{readFileSync}from'node:fs';import{fileURLToPath}from'node:url';import{build}from'esbuild';
import{callPublicMcpTool,mcpTools}from'./tools.ts';import{bindImprovementSubject}from'../../../functions/api/identity/subjectBindings.ts';import{DEFAULT_MCP_SCOPES,SUPPORTED_MCP_SCOPES}from'../../auth/src/repositories/mcp/constants.ts';import{runtimeWorkspacePassToolPolicy}from'./runtimeWorkspacePassTools.ts';import{handleWorkspaceMcpWorkerRequest}from'./worker.ts';import{testInstallation}from'../../../tests/helpers/installation.mjs';import{signJwt}from'./auth.ts';
const built=await build({entryPoints:[fileURLToPath(new URL('../../apps/src/worker.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});const{handleAppsWorkerRequest}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
function adapter(sql){return{prepare(query){return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};},async run(){return sql.prepare(query).run(...args);}};}};}};}
function fixture(t){
 const core=new DatabaseSync(':memory:'),apps=new DatabaseSync(':memory:');t.after(()=>{core.close();apps.close();});core.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,status TEXT);INSERT INTO users VALUES('alice','alice@test.invalid','active'),('bob','bob@test.invalid','active'),('disabled','disabled@test.invalid','disabled');");
 for(const name of ['0004_improvements.sql','0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0007_ontology_contracts.sql'])core.exec(readFileSync(new URL('../../../schemas/core/'+name,import.meta.url),'utf8'));
 for(const name of ['0001_initial.sql','0002_data_map_indexes.sql'])apps.exec(readFileSync(new URL('../../../schemas/apps/'+name,import.meta.url),'utf8'));
 const DB=adapter(core),secret='map-integration-secret-at-least-32-characters';const env={...testInstallation,DB,APPS_WORKER_URL:'https://apps.test',APPS_ORG_ID:'org-one',APPS_ORG_SLUG:'org-one',APPS_JWT_SECRET:secret,WORKSPACE_MODULES_JSON:'["studio","mate"]',MATE_RUNTIME_URL:'https://runtime.test',MATE_RUNTIME_JWT_SECRET:'map-runtime-key-at-least-32-characters'};
 const appEnv={...testInstallation,APPS_DB:adapter(apps),APPS_JWT_SECRET:secret};
 const principal={sub:'alice',scopes:['workspace:data-map:read'],clientId:'client',connectionId:'connection',agentType:'codex',email:'alice@test.invalid'};
 const previous=globalThis.fetch;const calls=[];globalThis.fetch=async(input,init)=>{const request=input instanceof Request?input:new Request(input,init);calls.push(request);if(new URL(request.url).hostname==='apps.test')return handleAppsWorkerRequest(request,appEnv,{});if(new URL(request.url).hostname==='runtime.test')return Response.json({runs:[{id:'run-one',taskId:'task-one',status:'done',secret:'hidden'}]});throw Error('unexpected endpoint');};t.after(()=>{globalThis.fetch=previous;});
 const app=(id,owner='alice')=>apps.prepare("INSERT INTO apps_apps(id,org_id,org_slug,owner_user_id,name,code,slug,type,status,visibility,data_service_id,created_at,updated_at) VALUES(?,'org-one','org-one',?,?,?,?,'web','published','private','data','now','now')").run(id,owner,'App '+id,id,id);
 const signal=(id,owner='alice')=>core.prepare("INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at) VALUES(?,?,?,'private report','private full body','workspace','current','now')").run(id,owner,id);
 const call=(args,p=principal)=>callPublicMcpTool('data_map_read',args,env,p);
 return{core,apps,env,appEnv,DB,principal,calls,call,app,signal};
}
test('MCP map requires explicit opt-in, exposes one read-only tool and rejects authority spoofing',async t=>{
 const{env,principal,call}=fixture(t);assert.equal(DEFAULT_MCP_SCOPES.includes('workspace:data-map:read'),false);assert.equal(SUPPORTED_MCP_SCOPES.includes('workspace:data-map:read'),true);
 const old={...principal,scopes:DEFAULT_MCP_SCOPES};await assert.rejects(()=>call({action:'schema'},old),{status:403});assert.equal((await mcpTools(env,old)).some(t=>t.name==='data_map_read'),false);assert.equal((await mcpTools(env,principal)).some(t=>t.name==='data_map_read'),true);
 assert.deepEqual((await call({action:'schema'})).actions,['read']);assert.equal(runtimeWorkspacePassToolPolicy('data_map_read').writeMode,'never');for(const input of [{action:'list',kind:'app',userId:'bob'},{action:'get',ref:'ml:v1:app:app-one',url:'https://evil.test'},{action:'write',kind:'app'}])await assert.rejects(()=>call(input),{status:400});
});
test('MCP uses explicit Portal identity binding and real source authorization, with stable paginated results',async t=>{
 const{DB,principal,call,app,calls}=fixture(t);for(let i=0;i<51;i++)app('app-'+String(i).padStart(3,'0'));app('hidden','bob');const legacy={...principal,sub:'auth-alice'};
 await assert.rejects(()=>call({action:'list',kind:'app'},legacy),{status:409});await bindImprovementSubject(DB,'auth-alice','alice');
 const first=await call({action:'list',kind:'app'},legacy);assert.equal(first.objects.length,50);assert.ok(first.nextCursor);const second=await call({action:'list',kind:'app',after:first.nextCursor},legacy);assert.equal(second.objects.length,1);assert.equal(second.nextCursor,null);
 const token=calls[0].headers.get('authorization').slice(7);const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));assert.equal(claims.sub,'alice');assert.deepEqual(claims.scopes,['apps:apps:read']);assert.equal(claims.exp-claims.iat,60);
 await assert.rejects(()=>call({action:'get',ref:'ml:v1:app:hidden'},legacy),{status:404});assert.equal(JSON.stringify(first).includes('hidden'),false);
});
test('MCP core metadata remains author-private and source reads follow revocation',async t=>{
 const{call,signal,principal,app,apps}=fixture(t);signal('signal-one');signal('signal-two','bob');assert.equal((await call({action:'list',kind:'feedback'})).objects.length,1);await assert.rejects(()=>call({action:'get',ref:'ml:v1:feedback:signal-two'}),{status:404});await assert.rejects(()=>call({action:'schema'},{...principal,sub:'disabled'}),{status:403});
 app('app-one');await call({action:'get',ref:'ml:v1:app:app-one'});apps.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='app-one'").run();await assert.rejects(()=>call({action:'get',ref:'ml:v1:app:app-one'}),{status:404});
});
test('Runtime run metadata uses the live signing domain, narrow scopes and bounded GET transport',async t=>{
 const{call,calls}=fixture(t);const result=await call({action:'get',ref:'ml:v1:run:mate-one:task-one:run-one'});assert.equal(result.object.kind,'run');assert.equal(JSON.stringify(result).includes('hidden'),false);const request=calls.find(r=>new URL(r.url).hostname==='runtime.test');const claims=JSON.parse(Buffer.from(request.headers.get('authorization').slice(7).split('.')[1],'base64url'));assert.equal(claims.token_use,undefined);assert.equal(claims.runtime_mode,'live');assert.deepEqual(claims.scopes,['mate:invoke']);assert.equal(claims.sub,'alice');assert.equal(claims.exp-claims.iat,60);assert.equal(request.redirect,'error');
});
test('Apps HTTP directory requires source read scope and Runtime HTTP map requires service authentication',async t=>{
 const{env,appEnv,app}=fixture(t);app('app-one');const token=await signJwt({sub:'alice',org_id:'org-one',scopes:['apps:skills:read'],exp:Math.floor(Date.now()/1000)+60},appEnv.APPS_JWT_SECRET);
 assert.equal((await handleAppsWorkerRequest(new Request('https://apps.test/data-map/apps',{headers:{authorization:'Bearer '+token}}),appEnv,{})).status,403);
 env.MATE_RUNTIME_SERVICE_TOKEN='runtime-service-test';const request=auth=>new Request('https://mcp.test/internal/runtime/workspace-pass/tools/data_map_read',{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json','x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org-one','x-workspace-runtime-mate-id':'mate-one'},body:JSON.stringify({action:'list',kind:'app'})});
 assert.equal((await handleWorkspaceMcpWorkerRequest(request('wrong'),env)).status,401);const response=await handleWorkspaceMcpWorkerRequest(request('runtime-service-test'),env);assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).objects.length,1);
});

test('MCP business-model graph requires both metadata scopes and current real Apps ownership',async t=>{
 const f=fixture(t);f.app('crm');f.app('accounts','bob');
 const seed=(key,app,relations=[])=>{const definition={schemaVersion:1,label:key,description:'private contract body',sourceAppRef:'ml:v1:app:'+app,types:[{key:'record',label:'Record',dataset:'records',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'id',required:true,type:'string'}]}],relations,actions:[]};f.core.prepare('INSERT INTO ontology_models VALUES(?,?,1,?,?)').run(key,definition.sourceAppRef,key,'now');f.core.prepare('INSERT INTO ontology_versions VALUES(?,?,1,?,?,?,?,?,?)').run(key+'-version',key,JSON.stringify(definition),'fixture-digest','Fixture','alice',key+'-request','now');};
 seed('accounts_model','accounts');seed('crm_model','crm',[{key:'account',label:'Account',fromType:'record',fromProperty:'id',toType:'record',cardinality:'one',targetModel:{key:'accounts_model',version:1}}]);
 const both={...f.principal,scopes:['workspace:data-map:read','workspace:ontology:read']};
 await assert.rejects(()=>f.call({action:'list',kind:'ontology_model'}),{status:403});await assert.rejects(()=>f.call({action:'list',kind:'ontology_model'},{...f.principal,scopes:['workspace:ontology:read']}),{status:403});
 assert.equal((await f.call({action:'get',ref:'ml:v1:app:crm'})).neighbors.some(n=>n.kind.startsWith('ontology_')),false);
 const models=await f.call({action:'list',kind:'ontology_model'},both);assert.deepEqual(models.objects.map(n=>n.ref),['ml:v1:ontology_model:crm_model']);
 let detail=await f.call({action:'get',ref:'ml:v1:ontology_version:crm_model:1'},both);assert.equal(detail.neighbors.some(n=>n.ref.includes('accounts_model')),false);assert.equal(JSON.stringify(detail).includes('private contract body'),false);
 f.apps.prepare("UPDATE apps_apps SET owner_user_id='alice' WHERE id='accounts'").run();detail=await f.call({action:'get',ref:'ml:v1:ontology_version:crm_model:1'},both);assert.ok(detail.neighbors.some(n=>n.ref==='ml:v1:ontology_version:accounts_model:1'));
 f.apps.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='crm'").run();await assert.rejects(()=>f.call({action:'get',ref:'ml:v1:ontology_model:crm_model'},both),{status:404});
});
