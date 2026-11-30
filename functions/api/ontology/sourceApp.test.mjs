import test from 'node:test';
import assert from 'node:assert/strict';
import {createOntologySourceClient} from './sourceApp.ts';
import {datasetFixture,datasetManifest} from '../../../sdk/auth/datasets.fixture.mjs';
const context={env:{APPS_ORG_ID:'org',APPS_WORKER_URL:'https://apps.test',AUTH_WORKER_URL:'https://auth.test',PORTAL_AUTH_SERVICE_TOKEN:'fixture-service'},request:new Request('https://portal.test/api/ontology')};
function client(f,override={}){return createOntologySourceClient({fetch:f.fetcher,identity:async()=>({id:'alice'}),signAppsToken:async(_env,claims)=>{assert.equal(claims.sub,'alice');assert.deepEqual(claims.scopes,['apps:apps:read']);assert.equal(claims.exp-claims.iat,60);return 'fixture-apps-token';},...override});}
test('source client binds the published registry, discovers live roles and reads real SDK/SQLite data',async t=>{
 const f=datasetFixture(t),source=client(f),ref='ml:v1:app:crm';const catalog=await source.catalog(context,ref);
 assert.deepEqual(catalog.binding,f.binding);assert.equal(catalog.datasets.length,1);assert.equal(Object.hasOwn(catalog,'manifest'),false);
 const first=await source.data(context,ref,catalog.binding,'customers',{limit:1});assert.equal(first.records[0].customer_id,'a');assert.ok(first.nextCursor);
 const second=await source.data(context,ref,catalog.binding,'customers',{limit:1,after:first.nextCursor});assert.deepEqual(second.records,[]);assert.ok(second.nextCursor);
 const detail=await source.data(context,ref,catalog.binding,'customers',{id:'c'});assert.deepEqual(detail.records,[{customer_id:'c',display_name:'Second Alice customer'}]);
 await assert.rejects(()=>source.data(context,ref,catalog.binding,'customers',{id:'b'}),{status:404});
 const queries=f.queryCount();f.denied.add('alice');await assert.rejects(()=>source.data(context,ref,catalog.binding,'customers',{}),{status:404});assert.equal(f.queryCount(),queries);
 const mint=f.calls.filter(c=>new URL(c.url).pathname==='/v1/resource-tokens/mint').map(c=>JSON.parse(c.init.body));assert.ok(mint.some(m=>m.toolName==='get_customer'&&m.scopes.join(',')==='crm:read'));assert.ok(mint.every(m=>m.principal.sub==='alice'&&Object.keys(m.principal).length===1));
});
test('source deployments and runtime manifest drift invalidate old bindings before returning data',async t=>{
 const f=datasetFixture(t),source=client(f),binding={...f.binding};f.binding.deploymentId='deploy-two';
 await assert.rejects(()=>source.data(context,'ml:v1:app:crm',binding,'customers',{}),{status:409});assert.equal(f.queryCount(),0);
 const runtimeDrift=client(f,{fetch:async(url,init)=>new URL(url).pathname==='/data/customers'?new Response(null,{status:412}):f.fetcher(url,init)});
 await assert.rejects(()=>runtimeDrift.data(context,'ml:v1:app:crm',f.binding,'customers',{}),{status:409});assert.equal(f.queryCount(),0);
});
test('source transport rejects oversized, redirected, malformed and credential-reflecting responses',async t=>{
 const f=datasetFixture(t),ref='ml:v1:app:crm';
 for(const response of [()=>new Response('x'.repeat(1024*1024+1)),()=>new Response(null,{status:302,headers:{location:'https://other.test'}}),()=>Response.json([]),()=>new Response('{')]){
  const source=client(f,{fetch:async()=>response()});await assert.rejects(()=>source.catalog(context,ref),{status:502});
 }
 const source=client(f,{fetch:async(url,init)=>{
  if(new URL(url).pathname!=='/data/customer')return f.fetcher(url,init);
  return Response.json({schemaVersion:'workspace.dataset-record/v1',dataset:'customers',manifestSha256:f.digest,record:{customer_id:'a',display_name:new Headers(init.headers).get('authorization').slice(7)}});
 }});await assert.rejects(()=>source.data(context,ref,f.binding,'customers',{id:'a'}),{status:502});
});
test('catalog works with dedicated resource header and refuses tampered publication digests',async t=>{
 const manifest=datasetManifest();manifest.authorization.resourceTokenHeader='x-workspace-resource-token';const f=datasetFixture(t,manifest),source=client(f);
 assert.equal((await source.data(context,'ml:v1:app:crm',f.binding,'customers',{id:'a'})).records.length,1);
 f.binding.manifestSha256='0'.repeat(64);await assert.rejects(()=>source.catalog(context,'ml:v1:app:crm'),{status:502});
});

test('source transport honors request cancellation before issuing downstream credentials or reads',async t=>{
 const f=datasetFixture(t),source=client(f),controller=new AbortController();controller.abort();
 const cancelled={...context,request:new Request(context.request,{signal:controller.signal})};
 await assert.rejects(()=>source.catalog(cancelled,'ml:v1:app:crm'),{status:502});assert.equal(f.calls.length,0);
});
