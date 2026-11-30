import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createAdminPluginDispatcher} from './routes.ts';
import {dispatchApiRoute} from '../routes.ts';
import {readLiteLlmAdmission,readLiteLlmLifecycle,updateLiteLlmLifecycle} from './lifecycle.ts';
import {liteLlmAdminManifest} from '../../../packages/admin-litellm/src/plugin.ts';
function setup(t,{beforeRegistration}={}){
 const db=new TestD1(new URL('../../../schemas/core/0010_admin_plugin_lifecycle.sql',import.meta.url));t.after(()=>db.database.close());
 beforeRegistration?.(db.database);
 db.database.exec(readFileSync(new URL('../../../schemas/core/0015_admin_plugin_registration.sql',import.meta.url),'utf8'));
 const env={DB:db,WORKSPACE_MODULES_JSON:'["models"]',LITELLM_URL:'https://provider.test',LITELLM_PROVISIONING_KEY:'synthetic-secret'};
 const context=(input,overrides={},key=crypto.randomUUID())=>({env:{...env,...overrides},request:new Request('https://portal.test/api/admin/plugins/litellm/lifecycle',{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key},...(input?{body:JSON.stringify(input)}:{})})});
 const input=(baseRevision,enabled,reason='Test change')=>({baseRevision,enabled,pluginVersion:liteLlmAdminManifest.version,reason});
 const update=(value,actor='admin',overrides={},key)=>updateLiteLlmLifecycle(context(value,overrides,key),actor);
 return{db,env,context,input,update};
}
test('lifecycle persists disable/enable with immutable actor evidence and no credential storage',async t=>{
 const x=setup(t);assert.deepEqual(await readLiteLlmAdmission(x.db),{installed:true,enabled:true,revision:0,updatedAt:null});
 const off=await x.update(x.input(0,false));assert.equal(off.lifecycle.enabled,false);assert.equal(off.lifecycle.revision,1);
 assert.equal(off.events[0].actorUserId,'admin');assert.equal(off.events[0].pluginVersion,liteLlmAdminManifest.version);
 assert.doesNotMatch(JSON.stringify(off),/synthetic-secret|provider.test|requestKey/);
 const on=await x.update(x.input(1,true));assert.equal(on.lifecycle.enabled,true);assert.equal(on.events.length,2);
 assert.throws(()=>x.db.database.exec('UPDATE admin_plugin_events SET enabled=0'),/admin_plugin_history_immutable/);
 assert.throws(()=>x.db.database.exec('DELETE FROM admin_plugin_events'),/admin_plugin_history_immutable/);
});
test('same request retries once, conflicting payload and stale admin revisions do not overwrite state',async t=>{
 const x=setup(t),value=x.input(0,false);await x.update(value,'admin',{},'stable-key');
 const retry=await x.update(value,'admin',{},'stable-key');assert.equal(retry.replayed,true);assert.equal(retry.events.length,1);
 await assert.rejects(x.update({...value,reason:'Changed reason'},'admin',{},'stable-key'),{status:409,message:'idempotency_key_conflict'});
 await assert.rejects(x.update(x.input(0,true),'other'),{status:409,message:'admin_plugin_revision_conflict'});
 await x.update(x.input(1,true));const after=await x.update(value,'admin',{},'stable-key');assert.equal(after.replayed,true);assert.equal(after.lifecycle.enabled,true);assert.equal(after.lifecycle.revision,2);
});
test('concurrent changes against one revision commit one state and one audit event',async t=>{
 const x=setup(t);const results=await Promise.allSettled([x.update(x.input(0,false),'alice'),x.update(x.input(0,false),'bob')]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
 assert.equal((await readLiteLlmLifecycle(x.context())).events.length,1);
});
test('failed database write cannot leave a changed state without its audit event',async t=>{
 const x=setup(t);x.db.database.exec("CREATE TRIGGER simulate_write_failure BEFORE INSERT ON admin_plugin_events BEGIN SELECT RAISE(ABORT,'simulated_failure'); END");
 await assert.rejects(x.update(x.input(0,false)),/simulated_failure/);assert.equal((await readLiteLlmAdmission(x.db)).revision,0);
});
test('enable requires installation dependencies and current package version; disable preserves configuration',async t=>{
 const x=setup(t);await x.update(x.input(0,false));
 for(const override of[{WORKSPACE_MODULES_JSON:'[]'},{LITELLM_URL:''},{LITELLM_PROVISIONING_KEY:'',LITELLM_MASTER_KEY:'not-a-provisioning-key'}])await assert.rejects(x.update(x.input(1,true),'admin',override),{status:409,message:'admin_plugin_dependencies_missing'});
 await assert.rejects(x.update({...x.input(1,true),pluginVersion:'0.0.0'}),{status:409,message:'admin_plugin_version_changed'});
 assert.equal(x.env.LITELLM_PROVISIONING_KEY,'synthetic-secret');assert.equal((await readLiteLlmAdmission(x.db)).enabled,false);
});
test('invalid, oversized and forged actor inputs never create history',async t=>{
 const x=setup(t);
 for(const input of[{...x.input(0,false),actorUserId:'forged'},x.input(-1,false),x.input(0,'false'),x.input(0,false,''),x.input(0,false,'x'.repeat(501)),x.input(0,false,'\u0000')])await assert.rejects(x.update(input),{status:400});
 await assert.rejects(x.update(x.input(0,false),'admin',{},'bad'),{status:400});
 await assert.rejects(x.update(x.input(0,false,'x'.repeat(5000))),{status:413});
 assert.equal((await readLiteLlmAdmission(x.db)).revision,0);
});
test('history is bounded and cursor validation does not change current admission state',async t=>{
 const x=setup(t);for(let i=0;i<23;i++)await x.update(x.input(i,i%2===1));
 const first=await readLiteLlmLifecycle(x.context());assert.equal(first.events.length,20);assert.equal(first.nextBefore,4);
 const c=x.context();c.request=new Request(c.request.url+'?before='+first.nextBefore);const second=await readLiteLlmLifecycle(c);assert.deepEqual(second.events.map(e=>e.revision),[3,2,1]);assert.equal(second.nextBefore,null);assert.equal(second.lifecycle.revision,23);
 c.request=new Request('https://portal.test/api/admin/plugins/litellm/lifecycle?before=bad');await assert.rejects(readLiteLlmLifecycle(c),{status:400});
});
test('modern and legacy administration including export tickets are blocked before any provider operation',async t=>{
 const x=setup(t);await x.update(x.input(0,false));
 const route=createAdminPluginDispatcher(async()=>({id:'admin'})),never=new Proxy({},{get(){throw Error('provider-must-not-run');}});
 for(const [method,suffix]of[['GET','allocations'],['GET','usage'],['POST','usage/export-link'],['GET','usage/export?ticket=old-ticket'],['PATCH','tokens/key'],['DELETE','tokens/key'],['POST','tokens/key/activate'],['POST','tokens/key/suspend'],['POST','allocations/user-limits']]){
  const modern={env:x.env,request:new Request('https://portal.test/api/admin/plugins/litellm/v1/'+suffix,{method})};
  assert.equal((await route(modern,never,'admin/plugins/litellm/v1/'+suffix.split('?')[0])).status,409);
  const legacy={...modern,request:new Request('https://portal.test/api/llm-gateway/admin/'+suffix,{method})};
  await assert.rejects(dispatchApiRoute(legacy,never,'llm-gateway/admin/'+suffix.split('?')[0]),{status:409,message:'admin_plugin_disabled'});
 }
 // Restart/new context observes persisted policy; no process-local switch or cache.
 assert.equal((await readLiteLlmAdmission(new TestD1Proxy(x.db))).enabled,false);
 await x.update(x.input(1,true));let calls=0;
 const services={llmGatewayAdminAllocationsApi:{getAdminAllocations:async()=>{calls++;return Response.json({ok:true});}},llmGatewayAdminUsageApi:{}};
 const context={env:x.env,request:new Request('https://portal.test/api/admin/plugins/litellm/v1/allocations')};
 assert.equal((await route(context,services,'admin/plugins/litellm/v1/allocations')).status,200);assert.equal(calls,1);
});
class TestD1Proxy{constructor(db){this.db=db;}prepare(sql){return this.db.prepare(sql);}}
test('lifecycle routes enforce administrator session and origin, and never grant capabilities from submitted manifests',async t=>{
 const x=setup(t),path='admin/plugins/litellm/lifecycle',never=new Proxy({},{get(){throw Error('handler-must-not-run');}});
 const anon=x.context(x.input(0,false));anon.env.AUTH_WORKER_URL='https://auth.test';await assert.rejects(dispatchApiRoute(anon,never,path),{status:401});
 const denied=createAdminPluginDispatcher(async()=>{throw Object.assign(Error('not-admin'),{status:403});});await assert.rejects(denied(x.context(x.input(0,false)),never,path),{status:403});
 const route=createAdminPluginDispatcher(async()=>({id:'verified-admin'}));const cross=x.context(x.input(0,false));cross.request.headers.set('origin','https://evil.test');assert.equal((await route(cross,never,path)).status,403);
 const response=await route(x.context(x.input(0,false)),never,path);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).events[0].actorUserId,'verified-admin');
});
test('missing lifecycle database fails closed before plugin calls',async t=>{
 const x=setup(t),route=createAdminPluginDispatcher(async()=>({id:'admin'}));
 await assert.rejects(route({...x.context(),env:{...x.env,DB:undefined}},{},'admin/plugins/litellm/v1/allocations'),{status:503});
 x.db.database.exec('DROP TRIGGER admin_plugin_events_no_delete; DROP TABLE admin_plugin_events');
 await assert.rejects(route(x.context(),{},'admin/plugins/litellm/v1/allocations'),/no such table/);
});

test('registration migration preserves the installed state and old audit entries',async t=>{
 const x=setup(t,{beforeRegistration:db=>db.prepare('INSERT INTO admin_plugin_events VALUES(?,?,?,?,?,?,?,?,?)')
  .run('litellm',1,0,liteLlmAdminManifest.version,0,'admin','historical-key','Historical change','2026-11-01T00:00:00Z')});
 const result=await readLiteLlmLifecycle(x.context());
 assert.deepEqual(result.lifecycle,{installed:true,enabled:false,revision:1,updatedAt:'2026-11-01T00:00:00Z'});
 assert.equal(result.events[0].operation,'toggle');
 const retry=await x.update(x.input(0,false,'Historical change'),'admin',{},'historical-key');
 assert.equal(retry.replayed,true);
});

test('LiteLLM uninstall blocks both routes and reinstall leaves management off until dependencies are ready',async t=>{
 const x=setup(t),change=(operation,baseRevision)=>({operation,baseRevision,pluginVersion:liteLlmAdminManifest.version,reason:'Change registration'});
 const remove=change('remove',0),disabledConfig={WORKSPACE_MODULES_JSON:'[]',LITELLM_PROVISIONING_KEY:''};
 const removed=await x.update(remove,'admin',disabledConfig,'remove-key');
 assert.equal(removed.lifecycle.installed,false);assert.equal(removed.lifecycle.enabled,false);
 assert.equal(removed.events[0].operation,'remove');
 const route=createAdminPluginDispatcher(async()=>({id:'admin'})),never=new Proxy({},{get(){throw Error('provider-must-not-run');}});
 const manifest=await(await route(x.context(),never,'admin/plugins/litellm/v1')).json();
 assert.equal(manifest.status,'not_installed');
 const blocked=await route(x.context(),never,'admin/plugins/litellm/v1/allocations');
 assert.equal(blocked.status,409);assert.equal((await blocked.json()).error,'admin_plugin_not_installed');
 await assert.rejects(dispatchApiRoute(x.context(),never,'llm-gateway/admin/allocations'),{status:409,message:'admin_plugin_not_installed'});
 await assert.rejects(x.update(x.input(1,true)),{status:409,message:'admin_plugin_not_installed'});
 assert.throws(()=>x.db.database.prepare('INSERT INTO admin_plugin_events(plugin_id,revision,enabled,plugin_version,base_revision,actor_user_id,request_key,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('litellm',2,1,liteLlmAdminManifest.version,1,'admin','legacy-enable','Legacy enable','2026-11-02T00:00:00Z'),/admin_plugin_not_installed/);
 const install=change('install',1);
 const installed=await x.update(install,'admin',disabledConfig,'install-key');
 assert.equal(installed.lifecycle.installed,true);assert.equal(installed.lifecycle.enabled,false);
 assert.deepEqual(installed.events.map(event=>event.operation),['install','remove']);
 await assert.rejects(x.update(x.input(2,true),'admin',disabledConfig),{status:409,message:'admin_plugin_dependencies_missing'});
 assert.equal((await x.update(x.input(2,true))).lifecycle.enabled,true);
 assert.equal((await x.update(remove,'admin',disabledConfig,'remove-key')).replayed,true);
 await assert.rejects(x.update({...install,operation:'remove'},'admin',disabledConfig,'install-key'),{status:409,message:'idempotency_key_conflict'});
 await assert.rejects(x.update({...change('remove',3),enabled:false}),{status:400});
 assert.equal((await readLiteLlmAdmission(x.db)).revision,3);
});
