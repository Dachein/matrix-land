import test, {after} from 'node:test';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
const db=new TestD1(new URL('../../../schemas/core/0001_initial.sql',import.meta.url));
db.database.exec(readFileSync(new URL('../../../schemas/core/0010_admin_plugin_lifecycle.sql',import.meta.url),'utf8'));
db.database.exec(readFileSync(new URL('../../../schemas/core/0015_admin_plugin_registration.sql',import.meta.url),'utf8'));
db.database.prepare("INSERT INTO teams(id,name,slug) VALUES('team-ai-adoption','Synthetic team','synthetic')").run();
after(()=>db.database.close());
import assert from 'node:assert/strict';
import {createAdminPluginDispatcher,dispatchAdminPluginRoutes} from './routes.ts';
import {dispatchApiRoute} from '../routes.ts';
import {createLlmGatewayServices} from '../llmGateway/api.ts';
const prefix='admin/plugins/litellm/v1';
const ctx=(path=prefix,method='GET',env={},headers={})=>({request:new Request('https://portal.test/api/'+path,{method,headers}),env:{DB:db,AUTH_WORKER_URL:'https://auth.test',WORKSPACE_MODULES_JSON:'["models"]',LITELLM_URL:'https://litellm.test',LITELLM_PROVISIONING_KEY:'private-fixture-key',...env}});
const never=new Proxy({},{get(){throw Error('handler-must-not-run');}});

test('actual portal admission requires authentication for discovery, reads, writes and ticket downloads',async()=>{
 for(const [path,method]of[['admin/plugins','GET'],[prefix,'GET'],[prefix+'/allocations','GET'],[prefix+'/tokens/key','PATCH'],[prefix+'/usage/export?ticket=synthetic','GET']])await assert.rejects(()=>dispatchApiRoute(ctx(path,method),never,path.split('?')[0]),{status:401});
});
test('real session resolution denies members before plugin capabilities are exposed',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});globalThis.fetch=async()=>Response.json({authenticated:true,user:{id:'member',email:'member@test.invalid',role:'member'}});
 await assert.rejects(()=>dispatchAdminPluginRoutes(ctx('admin/plugins','GET',{}, {cookie:'workspace_session=synthetic'}),never,'admin/plugins'),{status:403});
});
test('registry returns only reviewed manifests, version and status without configuration secrets',async()=>{
 const route=createAdminPluginDispatcher(async()=>({id:'admin'}));
 for(const [env,status]of[[{},'available'],[{WORKSPACE_MODULES_JSON:'[]'},'disabled'],[{LITELLM_PROVISIONING_KEY:''},'configuration_required'],[{LITELLM_PROVISIONING_KEY:'',LITELLM_MASTER_KEY:'not-a-provisioning-key'},'configuration_required']]){
  const response=await route(ctx('admin/plugins','GET',env),never,'admin/plugins');const body=await response.json();assert.equal(body.plugins[0].status,status);assert.equal(body.plugins[0].apiVersion,1);assert.equal(response.headers.get('cache-control'),'no-store');assert.doesNotMatch(JSON.stringify(body),/private-fixture-key|https:\/\/litellm.test/);
 }
});
test('disabled, unconfigured, wrong-version and cross-origin requests never reach plugin services',async()=>{
 const route=createAdminPluginDispatcher(async()=>({id:'admin'}));
 assert.equal((await route(ctx(prefix+'/allocations','GET',{WORKSPACE_MODULES_JSON:'[]'}),never,prefix+'/allocations')).status,404);
 assert.equal((await route(ctx(prefix+'/allocations','GET',{LITELLM_PROVISIONING_KEY:''}),never,prefix+'/allocations')).status,503);
 assert.equal((await route(ctx('admin/plugins/litellm/v2/allocations'),never,'admin/plugins/litellm/v2/allocations')).status,404);
 assert.equal((await route(ctx(prefix+'/tokens/key','DELETE',{}, {origin:'https://other.test'}),never,prefix+'/tokens/key')).status,403);
 assert.equal(await route(ctx('other'),never,'other'),undefined);
});
test('host registration reaches the extracted allocation service and keeps old routes compatible',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});const calls=[];
 globalThis.fetch=async(input,init)=>{const url=String(input);calls.push(url);if(url.startsWith('https://auth.test'))return Response.json({authenticated:true,user:{id:'admin',email:'admin@test.invalid',role:'admin'}});assert.equal(init.headers.Authorization,'Bearer private-fixture-key');if(url.includes('/key/list'))return Response.json({keys:[{token:'key-1',key_alias:'Example'}]});if(url.includes('/user/list'))return Response.json({users:[]});return Response.json({data:[]});};
 const services=createLlmGatewayServices();const headers={cookie:'workspace_session=synthetic'};
 const modern=await dispatchApiRoute(ctx(prefix+'/allocations','GET',{},headers),services,prefix+'/allocations');assert.equal((await modern.json()).tokens[0].name,'Example');
 const old=await dispatchApiRoute(ctx('llm-gateway/admin/allocations','GET',{},headers),services,'llm-gateway/admin/allocations');assert.equal((await old.json()).tokens[0].name,'Example');
 assert.equal(calls.filter(url=>url.includes('/key/list')).length,2);
});
