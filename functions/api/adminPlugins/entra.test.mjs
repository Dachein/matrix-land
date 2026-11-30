import test from 'node:test';
import assert from 'node:assert/strict';
import {proxyEntraLifecycle} from './entra.ts';
import {createAdminPluginDispatcher,dispatchAdminPluginRoutes} from './routes.ts';
const context=({method='GET',body,headers={},env={},query=''}={})=>({env:{AUTH_WORKER_URL:'https://auth.example.test/base',PORTAL_AUTH_SERVICE_TOKEN:'synthetic-service-secret',...env},request:new Request('https://portal.example.test/api/admin/plugins/entra/lifecycle'+query,{method,headers:{cookie:'other=private; workspace_session=synthetic-session; ignored=secret',authorization:'Bearer attacker-token','x-workspace-role':'admin','content-type':'application/json','idempotency-key':'synthetic-request-key',...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})})});
test('identity proxy forwards a fixed Auth route, scoped session and service credential only',async()=>{
 const body={enabled:false,baseRevision:0,pluginVersion:'0.1.0',reason:'test'};
 for(const method of ['GET','POST']){
  const response=await proxyEntraLifecycle(context({method,query:'?before=22&actor=attacker',...(method==='POST'?{body}:{})}),async(url,init)=>{
   assert.equal(url,'https://auth.example.test/v1/admin/identity-plugins/entra/lifecycle?before=22');assert.equal(init.redirect,'error');assert.equal(init.headers.get('authorization'),'Bearer synthetic-service-secret');assert.equal(init.headers.get('cookie'),'workspace_session=synthetic-session');assert.equal(init.headers.get('x-workspace-role'),null);assert.equal(init.headers.get('origin'),'https://portal.example.test');
   assert.equal(init.body,method==='POST'?JSON.stringify(body):undefined);assert.equal(init.headers.get('idempotency-key'),method==='POST'?'synthetic-request-key':null);
   return Response.json({lifecycle:{enabled:true,revision:0}},{headers:{'set-cookie':'untrusted=value'}});
  });
  assert.equal(response.status,200);assert.equal(response.headers.get('set-cookie'),null);assert.equal(response.headers.get('cache-control'),'private, no-store');
 }
});
test('identity proxy rejects missing session, credential, insecure host, unsupported methods and oversized input before forwarding',async()=>{
 const never=()=>{throw Error('must not call');};
 for(const [options,status]of [[{headers:{cookie:''}},401],[{env:{PORTAL_AUTH_SERVICE_TOKEN:''}},503],[{env:{AUTH_WORKER_URL:'http://untrusted.test'}},503],[{env:{AUTH_WORKER_URL:'https://user:secret@auth.test'}},503],[{method:'DELETE'},405],[{method:'POST',body:{reason:'x'.repeat(5000)}},413]])await assert.rejects(proxyEntraLifecycle(context(options),never),{status});
});
test('identity proxy sanitizes upstream errors and rejects redirects, malformed and excessive replies',async()=>{
 const response=await proxyEntraLifecycle(context(),async()=>Response.json({error:'provider secret token leaked',credential:'private'},{status:403}));assert.deepEqual(await response.json(),{error:'identity_plugin_unavailable'});assert.equal(response.status,403);
 for(const fixture of [()=>new Response('{}',{status:302,headers:{location:'https://elsewhere.test'}}),()=>Response.json([]),()=>new Response('not json'),()=>Response.json({data:'x'.repeat(131072)})])await assert.rejects(proxyEntraLifecycle(context(),async()=>fixture()),{status:502});
});
test('identity proxy deadline bounds a non-cooperative fetch and cancels stalled body reads',async t=>{
 for(const streaming of [false,true])await t.test(streaming?'stalled body':'stalled fetch',async t=>{
  let expire,cancelled=false;const originalTimer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{if(ms===10000){expire=fn;return 0;}return originalTimer(fn,ms,...args);});
  let signal;
  const pending=proxyEntraLifecycle(context(),async(_,init)=>{signal=init.signal;return streaming?new Response(new ReadableStream({start(){},cancel(){cancelled=true;}})):new Promise(()=>{});});
  // Let the operation reach either the uncooperative fetch or pending reader.read().
  await Promise.resolve();await Promise.resolve();expire();
  await assert.rejects(pending,{status:504,message:'identity_plugin_timeout'});assert.equal(signal.aborted,true);if(streaming)assert.equal(cancelled,true);
 });
});
test('identity management dispatch is independent of the LiteLLM database and retains outer authorization and origin checks',async t=>{
 const path='admin/plugins/entra/lifecycle',route=createAdminPluginDispatcher(async()=>({id:'admin'})),never={};let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({lifecycle:{enabled:true,revision:0}});});
 const response=await route(context(),never,path);assert.equal(response.status,200);assert.equal(calls,1);
 const cross=await route(context({method:'POST',body:{},headers:{origin:'https://evil.test'}}),never,path);assert.equal(cross.status,403);assert.equal(calls,1);
 await assert.rejects(dispatchAdminPluginRoutes(context({headers:{cookie:'',authorization:''}}),never,path),{status:401});assert.equal(calls,1);
});
