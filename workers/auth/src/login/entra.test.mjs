import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../index.ts';
import {signAuthToken,verifyAuthToken} from '../token.ts';
import {fixture as providerFixture,config,tenantId,clientId,objectId,sign} from '../../../../packages/identity-entra/test/fixture.mjs';
class D1 {
 constructor(db){this.db=db;}
 prepare(sql){const statement=this.db.prepare(sql);const bound=(params=[])=>({bind:(...values)=>bound(values),async first(){return statement.get(...params)??null;},async all(){return{results:statement.all(...params),success:true};},async run(){const r=statement.run(...params);return{success:true,meta:{changes:Number(r.changes)}};}});return bound();}
 async batch(statements){this.db.exec('BEGIN IMMEDIATE');try{const rows=[];for(const statement of statements)rows.push(await statement.run());this.db.exec('COMMIT');return rows;}catch(e){this.db.exec('ROLLBACK');throw e;}}
}
async function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../../db/schema.sql',import.meta.url),'utf8'));
 db.prepare('UPDATE auth_login_email_policy SET allowed_domains_json=? WHERE id=1').run(JSON.stringify(['example.test']));
 const env={AUTH_DB:new D1(db),AUTH_JWT_SECRET:'synthetic-auth-platform-secret-long-enough',AUTH_ISSUER:'https://auth.example.test',AUTH_PUBLIC_URL:'https://portal.example.test',PORTAL_URL:'https://portal.example.test',WORKSPACE_ORG_ID:'test',ENTRA_TENANT_ID:tenantId,ENTRA_CLIENT_ID:clientId,ENTRA_CLIENT_SECRET:config.clientSecret,ENTRA_REDIRECT_URI:config.redirectUri};
 const seed=(id,{email=id+'@example.test',role='member',subject=tenantId+':'+objectId,status='active'}={})=>db.prepare('INSERT INTO auth_users(id,email,name,role,status,provider,provider_subject) VALUES(?,?,?,?,?,?,?)').run(id,email,id,role,status,subject?'microsoft_entra_id':'email_otp',subject);
 const cookie=async(id='owner',claims={})=>'workspace_session='+await signAuthToken(env,{typ:'workspace_session',sub:id,email:id+'@example.test',role:'admin',exp:Date.now()/1000+600,...claims});
 const request=(path,cookie='')=>new Request(env.PORTAL_URL+path,{headers:{Cookie:cookie}});
 const f=await providerFixture();const previous=globalThis.fetch;globalThis.fetch=f.fetcher;t.after(()=>globalThis.fetch=previous);
 const start=async({id,claims={},redirect='/home'}={})=>{
  const session=id?await cookie(id):'';
  const response=await worker.fetch(request('/auth/entra/start?redirect='+encodeURIComponent(redirect)+(id?'&link=1':''),session),env);
  assert.equal(response.status,302);const url=new URL(response.headers.get('location'));
  const stateCookie=response.headers.get('set-cookie').split(';')[0];
  const payload=await verifyAuthToken(env,stateCookie.slice(stateCookie.indexOf('=')+1));
  f.setToken(await sign({...claims,nonce:payload.nonce}));
  const callback=(extraCookie=session,returnedState=url.searchParams.get('state'))=>request('/auth/entra/callback?code=test-code&state='+returnedState,stateCookie+(extraCookie?'; '+extraCookie:''));
  return{response,url,payload,callback,stateCookie};
 };
 return{db,env,seed,cookie,request,f,start};
}
const loginError=response=>new URL(response.headers.get('location')).searchParams.get('auth_error');
async function sessionClaims(response,env){const cookies=response.headers.getSetCookie();const value=cookies.find(c=>c.startsWith('workspace_session='));assert.ok(value,'session issued');return verifyAuthToken(env,value.split(';')[0].slice('workspace_session='.length));}

test('real Auth callback keeps platform roles/email and consumes OAuth state once',async t=>{
 const x=await setup(t);x.seed('owner',{role:'member'});const s=await x.start({claims:{roles:['admin'],email:'attacker@example.test',name:'Attacker'}});
 const response=await worker.fetch(s.callback(),x.env);assert.equal(response.status,302);assert.equal(response.headers.get('location'),'https://portal.example.test/home');
 const claims=await sessionClaims(response,x.env);assert.equal(claims.sub,'owner');assert.equal(claims.role,'member');assert.equal(claims.email,'owner@example.test');assert.equal(claims.authenticationMethod,'microsoft_entra_id');
 assert.ok(response.headers.getSetCookie().some(c=>c.startsWith('workspace_oauth_state=;')));
 const before=x.f.calls.length;const replay=await worker.fetch(s.callback(),x.env);assert.equal(loginError(replay),'oauth_state_expired_or_consumed');assert.equal(x.f.calls.length,before);
});
test('a matching email in a verified ID token cannot automatically link or create a platform account',async t=>{
 const x=await setup(t);x.seed('owner',{subject:null});const s=await x.start({claims:{email:'owner@example.test',preferred_username:'owner@example.test'}});
 const response=await worker.fetch(s.callback(),x.env);assert.equal(loginError(response),'identity_link_required');assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_users').get().n,1);assert.equal(x.db.prepare("SELECT provider_subject FROM auth_users WHERE id='owner'").get().provider_subject,null);
});
test('explicit linking requires the same active platform session and preserves administrator ownership',async t=>{
 const x=await setup(t);x.seed('owner',{subject:null,role:'admin'});const s=await x.start({id:'owner'});assert.equal(s.url.searchParams.get('prompt'),'select_account');
 const response=await worker.fetch(s.callback(),x.env);assert.equal((await sessionClaims(response,x.env)).role,'admin');assert.equal(x.db.prepare("SELECT provider_subject FROM auth_users WHERE id='owner'").get().provider_subject,tenantId+':'+objectId);
});
test('a changed linking session cannot attach an identity to either account',async t=>{
 const x=await setup(t);x.seed('owner',{subject:null});x.seed('other',{subject:null});const s=await x.start({id:'owner'});
 const response=await worker.fetch(s.callback(await x.cookie('other')),x.env);assert.equal(loginError(response),'identity_link_session_changed');assert.equal(x.db.prepare("SELECT COUNT(*) AS n FROM auth_users WHERE provider_subject IS NOT NULL").get().n,0);
});
test('concurrent links to the same provider identity yield exactly one binding and one authenticated owner',async t=>{
 const x=await setup(t);x.seed('owner',{subject:null});x.seed('other',{subject:null});const a=await x.start({id:'owner'}),b=await x.start({id:'other'});
 // Both authorizations carry distinct nonces; the synthetic provider signs the matching code response.
 const tokens=new Map([[a.payload.verifier,await sign({nonce:a.payload.nonce})],[b.payload.verifier,await sign({nonce:b.payload.nonce})]]);
 globalThis.fetch=async(url,init)=>String(url).endsWith('/token')?Response.json({id_token:tokens.get(new URLSearchParams(init.body).get('code_verifier'))}):x.f.fetcher(url,init);
 const responses=await Promise.all([worker.fetch(a.callback(),x.env),worker.fetch(b.callback(),x.env)]);
 assert.equal(responses.filter(r=>r.headers.getSetCookie().some(c=>c.startsWith('workspace_session='))).length,1);
 assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_users WHERE provider_subject=?').get(tenantId+':'+objectId).n,1);
 assert.ok(responses.some(r=>['identity_link_conflict','identity_already_linked'].includes(loginError(r))));
});
test('legacy duplicate bindings are rejected rather than selecting a platform account',async t=>{
 const x=await setup(t);x.seed('owner');x.seed('other');const s=await x.start();const response=await worker.fetch(s.callback(),x.env);assert.equal(loginError(response),'identity_link_ambiguous');
});
test('existing different identity and another account binding cannot be overwritten',async t=>{
 for(const mode of['different','other-account']) await t.test(mode,async t=>{
  const x=await setup(t);x.seed('owner',{subject:mode==='different'?tenantId+':44444444-4444-4444-8444-444444444444':null});if(mode==='other-account')x.seed('other');const s=await x.start({id:'owner'});
  const response=await worker.fetch(s.callback(),x.env);assert.equal(loginError(response),mode==='different'?'identity_link_conflict':'identity_already_linked');
 });
});
test('inactive users and exact-email allowlist changes deny a valid external identity',async t=>{
 for(const mode of['inactive','allowlist']) await t.test(mode,async t=>{
  const x=await setup(t);x.seed('owner',{status:mode==='inactive'?'inactive':'active'});if(mode==='allowlist')x.env.AUTH_LOGIN_ALLOWED_EMAILS_JSON=JSON.stringify(['someone-else@example.test']);const s=await x.start();
  const response=await worker.fetch(s.callback(),x.env);assert.ok(loginError(response));assert.ok(!response.headers.getSetCookie().some(c=>c.startsWith('workspace_session=')));
 });
});
test('missing, mismatched, forged and expired state never reach the provider',async t=>{
 const x=await setup(t);x.seed('owner');const s=await x.start();
 for(const request of[x.request('/auth/entra/callback?code=test-code&state=missing'),s.callback('', 'wrong'),x.request('/auth/entra/callback?code=test-code&state='+s.payload.state,'workspace_oauth_state=forged')]){
  const response=await worker.fetch(request,x.env);assert.ok(loginError(response));assert.equal(x.f.calls.length,0);
 }
 x.db.prepare('UPDATE auth_oauth_states SET expires_at=0').run();assert.equal(loginError(await worker.fetch(s.callback(),x.env)),'oauth_state_expired_or_consumed');assert.equal(x.f.calls.length,0);
});
test('failed provider verification consumes state and cannot create a session',async t=>{
 const x=await setup(t);x.seed('owner');const s=await x.start();x.f.setToken(await sign({nonce:'wrong'}));
 const response=await worker.fetch(s.callback(),x.env);assert.equal(loginError(response),'invalid_id_token_nonce');const before=x.f.calls.length;
 assert.equal(loginError(await worker.fetch(s.callback(),x.env)),'oauth_state_expired_or_consumed');assert.equal(x.f.calls.length,before);
});
test('provider denial text stays out of redirects and disabled configuration stays unavailable',async t=>{
 const x=await setup(t);const response=await worker.fetch(x.request('/auth/entra/callback?error=access_denied&error_description=secret-material'),x.env);assert.equal(loginError(response),'entra_authorization_denied');assert.ok(!response.headers.get('location').includes('secret-material'));
 delete x.env.ENTRA_CLIENT_SECRET;const disabled=await worker.fetch(x.request('/auth/entra/start'),x.env);assert.equal(disabled.status,503);assert.equal(x.f.calls.length,0);
});

async function lifecycleSetup(t){
 const x=await setup(t);x.seed('owner',{role:'admin'});
 Object.assign(x.env,{AUTH_SERVICE_TOKEN:'synthetic-service-token',EMAIL_OTP_ENABLED:'1',AUTH_EMAIL_OTP_SECRET:'synthetic-email-otp-secret-long-enough',EMAIL_OTP_FROM:'login@example.test',AUTH_EMAIL:{send:async()=>({})}});
 x.freshCookie=await x.cookie('owner',{authenticationMethod:'email_otp',auth_time:Math.floor(Date.now()/1000)});
 x.manage=async({body,session=x.freshCookie,service=x.env.AUTH_SERVICE_TOKEN,headers={},query='',method=body?'POST':'GET'}={})=>worker.fetch(new Request('https://auth.example.test/v1/admin/identity-plugins/entra/lifecycle'+query,{method,headers:{authorization:'Bearer '+service,cookie:session,origin:x.env.PORTAL_URL,'content-type':'application/json','idempotency-key':'change-key-0001',...headers},...(body?{body:JSON.stringify(body)}:{})}),x.env);
 x.change=(enabled,baseRevision,options={})=>x.manage({body:{enabled,baseRevision,pluginVersion:'0.1.0',reason:'Synthetic acceptance change'},headers:{'idempotency-key':'change-key-'+baseRevision},...options});
 x.eventCount=()=>x.db.prepare('SELECT COUNT(*) AS n FROM auth_identity_plugin_events').get().n;
 return x;
}
const errorCode=async response=>(await response.json()).error;
test('identity management requires service authentication and a current authoritative administrator',async t=>{
 const x=await lifecycleSetup(t);x.seed('member',{role:'member',subject:null});
 assert.equal((await x.manage({service:'wrong'})).status,401);
 assert.equal((await x.manage({session:''})).status,401);
 assert.equal((await x.manage({session:await x.cookie('member'),headers:{'x-workspace-role':'admin','x-workspace-user-id':'owner'}})).status,403);
 const result=await x.manage();assert.equal(result.status,200);assert.equal(result.headers.get('cache-control'),'private, no-store');
 const view=await result.json();assert.equal(view.lifecycle.revision,0);assert.equal(view.plugin.lifecycleActions.canDisable,true);assert.ok(Array.isArray(view.plugin.capabilities));
 x.db.prepare("UPDATE auth_users SET role='member' WHERE id='owner'").run();assert.equal((await x.manage()).status,403);
 x.db.prepare("UPDATE auth_users SET role='admin',status='inactive' WHERE id='owner'").run();assert.equal((await x.manage()).status,403);
 x.db.prepare("UPDATE auth_users SET status='active' WHERE id='owner'").run();x.env.AUTH_LOGIN_ALLOWED_EMAILS_JSON='["someone-else@example.test"]';assert.equal((await x.manage()).status,403);assert.equal(x.eventCount(),0);
});
test('disabling requires a fresh email authentication for the current allowed address',async t=>{
 const x=await lifecycleSetup(t),now=Math.floor(Date.now()/1000);
 for(const claims of [{},{authenticationMethod:'microsoft_entra_id',auth_time:now},{authenticationMethod:'email_otp'},{authenticationMethod:'email_otp',auth_time:now-901},{authenticationMethod:'email_otp',auth_time:now+60},{authenticationMethod:'email_otp',auth_time:now,email:'different@example.test'}]){
  const session=await x.cookie('owner',claims),view=await(await x.manage({session})).json();assert.equal(view.plugin.lifecycleActions.canDisable,false);
  assert.equal(await errorCode(await x.change(false,0,{session})),'entra_recent_email_login_required');
 }
 delete x.env.AUTH_EMAIL;assert.equal(await errorCode(await x.change(false,0)),'entra_email_fallback_unavailable');assert.equal(x.eventCount(),0);
});
test('disable and re-enable persist immutable history, invalidate pending states, and preserve existing sessions and links',async t=>{
 const x=await lifecycleSetup(t);const pending=await x.start();const existingCookie=await x.cookie();
 const disabled=await x.change(false,0);assert.equal(disabled.status,200);const first=await disabled.json();assert.deepEqual(first.lifecycle.enabled,false);assert.equal(first.lifecycle.revision,1);assert.equal(first.events[0].actorUserId,'owner');assert.equal(first.events[0].requestKey,undefined);
 assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_oauth_states').get().n,0);
 assert.equal((await worker.fetch(x.request('/auth/entra/start'),x.env)).status,403);
 assert.equal(loginError(await worker.fetch(pending.callback(),x.env)),'oauth_state_expired_or_consumed');assert.equal(x.f.calls.length,0);
 const session=await(await worker.fetch(x.request('/auth/session',existingCookie),x.env)).json();assert.equal(session.authenticated,true);assert.equal(session.entraLoginConfigured,false);assert.equal(session.emailLoginConfigured,true);
 assert.equal(x.db.prepare("SELECT provider_subject FROM auth_users WHERE id='owner'").get().provider_subject,tenantId+':'+objectId);
 assert.throws(()=>x.db.exec('UPDATE auth_identity_plugin_events SET enabled=1'),/immutable/);assert.throws(()=>x.db.exec('DELETE FROM auth_identity_plugin_events'),/immutable/);
 assert.equal((await x.change(true,1)).status,200);const fresh=await x.start();
 const replay=await(await x.change(false,0)).json();assert.equal(replay.replayed,true);assert.equal(replay.lifecycle.enabled,true);
 assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_oauth_states').get().n,1,'old disable retry must not erase newer pending states');
 assert.equal((await sessionClaims(await worker.fetch(fresh.callback(),x.env),x.env)).sub,'owner');
 assert.equal(x.eventCount(),2);
});
test('lifecycle rejects stale versions, concurrent revisions, changed retries, missing configuration and cross-site writes',async t=>{
 const x=await lifecycleSetup(t);
 assert.equal(await errorCode(await x.manage({body:{enabled:false,baseRevision:0,pluginVersion:'old',reason:'test'}})),'admin_plugin_version_changed');
 assert.equal((await x.change(false,0,{headers:{origin:'https://evil.example','idempotency-key':'cross-site-test'}})).status,403);
 assert.equal((await x.change(false,0,{headers:{'sec-fetch-site':'cross-site','idempotency-key':'cross-site-test'}})).status,403);
 // Serialize SQLite transactions as D1 does, while allowing the preflight reads to race.
 const originalBatch=x.env.AUTH_DB.batch.bind(x.env.AUTH_DB);let queue=Promise.resolve();x.env.AUTH_DB.batch=statements=>{const next=queue.then(()=>originalBatch(statements));queue=next.catch(()=>{});return next;};
 const responses=await Promise.all(['parallel-a','parallel-b'].map(key=>x.change(false,0,{headers:{'idempotency-key':key}})));
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);assert.equal(x.eventCount(),1);
 const winner=x.db.prepare('SELECT request_key FROM auth_identity_plugin_events').get().request_key;
 assert.equal(await errorCode(await x.manage({body:{enabled:false,baseRevision:0,pluginVersion:'0.1.0',reason:'different'},headers:{'idempotency-key':winner}})),'idempotency_key_conflict');
 delete x.env.ENTRA_CLIENT_SECRET;assert.equal(await errorCode(await x.change(true,1)),'admin_plugin_dependencies_missing');assert.equal(x.eventCount(),1);
});
test('identity state and pending authorizations roll back together on storage failure',async t=>{
 const x=await lifecycleSetup(t);await x.start();
 x.db.exec("CREATE TRIGGER fail_oauth_delete BEFORE DELETE ON auth_oauth_states BEGIN SELECT RAISE(ABORT,'synthetic-storage-failure'); END");
 assert.equal((await x.change(false,0)).status,500);assert.equal(x.eventCount(),0);assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_oauth_states').get().n,1);
 x.db.exec('DROP TRIGGER fail_oauth_delete');assert.equal((await x.change(false,0)).status,200);
});
test('an in-flight provider response cannot complete or bind after disable and re-enable',async t=>{
 for(const link of [false,true])await t.test(link?'explicit link':'existing identity',async t=>{
  const x=await lifecycleSetup(t);if(link)x.db.prepare("UPDATE auth_users SET provider_subject=NULL WHERE id='owner'").run();
  const pending=await x.start(link?{id:'owner'}:{});let entered,release;const enteredPromise=new Promise(resolve=>entered=resolve),releasePromise=new Promise(resolve=>release=resolve);
  globalThis.fetch=async(url,init)=>{if(String(url).endsWith('/token')){entered();await releasePromise;}return x.f.fetcher(url,init);};
  const callback=worker.fetch(pending.callback(),x.env);await enteredPromise;
  assert.equal((await x.change(false,0)).status,200);assert.equal((await x.change(true,1)).status,200);release();
  const response=await callback;assert.equal(loginError(response),'entra_authorization_stale');assert.ok(!response.headers.getSetCookie().some(c=>c.startsWith('workspace_session=')));
  if(link)assert.equal(x.db.prepare("SELECT provider_subject FROM auth_users WHERE id='owner'").get().provider_subject,null);
 });
});
test('lifecycle history paginates and rechecks administrator and email policy at the write',async t=>{
 const x=await lifecycleSetup(t);for(let revision=0;revision<22;revision++)assert.equal((await x.change(revision%2===1,revision)).status,200);
 const first=await(await x.manage()).json();assert.equal(first.events.length,20);assert.equal(first.nextBefore,3);
 const next=await(await x.manage({query:'?before=3'})).json();assert.deepEqual(next.events.map(x=>x.revision),[2,1]);assert.equal(next.nextBefore,null);
 assert.equal((await x.manage({query:'?before=invalid'})).status,400);
 const original=x.env.AUTH_DB.batch.bind(x.env.AUTH_DB);x.env.AUTH_DB.batch=statements=>{x.db.prepare("UPDATE auth_users SET role='member' WHERE id='owner'").run();return original(statements);};
 assert.equal(await errorCode(await x.change(false,22)),'admin_plugin_revision_conflict');assert.equal(x.eventCount(),22);
 x.db.prepare("UPDATE auth_users SET role='admin' WHERE id='owner'").run();x.env.AUTH_DB.batch=statements=>{x.db.prepare('UPDATE auth_login_email_policy SET allowed_domains_json=?').run('["different.test"]');return original(statements);};
 assert.equal(await errorCode(await x.change(false,22)),'admin_plugin_revision_conflict');assert.equal(x.eventCount(),22);
});
test('identity lifecycle rejects malformed inputs and forged actor fields without recording changes',async t=>{
 const x=await lifecycleSetup(t),base={enabled:false,baseRevision:0,pluginVersion:'0.1.0',reason:'valid'};
 for(const body of[{...base,actorUserId:'forged'},{...base,enabled:'false'},{...base,baseRevision:-1},{...base,baseRevision:0.5},{...base,baseRevision:Number.MAX_SAFE_INTEGER},{...base,reason:''},{...base,reason:'x'.repeat(501)},{...base,reason:'\u0000'}])assert.equal((await x.manage({body})).status,400);
 assert.equal((await x.manage({body:{...base,reason:'x'.repeat(5000)}})).status,413);
 assert.equal((await x.change(false,0,{headers:{'idempotency-key':'short'}})).status,400);
 assert.equal((await x.change(false,0,{headers:{'content-type':'text/plain'}})).status,415);
 assert.equal((await x.manage({method:'DELETE'})).status,405);assert.equal(x.eventCount(),0);
});

test('uninstalling active Entra requires email proof and revokes pending state atomically',async t=>{
 const x=await lifecycleSetup(t),pending=await x.start(),withoutProof=await x.cookie();
 const change=(operation,baseRevision,session=x.freshCookie)=>x.manage({
  session,body:{operation,baseRevision,pluginVersion:'0.1.0',reason:'Synthetic registration change'},
  headers:{'idempotency-key':'registration-key-'+baseRevision}
 });
 const before=await(await x.manage({session:withoutProof})).json();
 assert.equal(before.plugin.lifecycleActions.canRemove,false);
 assert.equal(await errorCode(await change('remove',0,withoutProof)),'entra_recent_email_login_required');
 assert.equal(x.eventCount(),0);
 x.db.exec("CREATE TRIGGER fail_remove_state BEFORE DELETE ON auth_oauth_states BEGIN SELECT RAISE(ABORT,'synthetic-storage-failure'); END");
 assert.equal((await change('remove',0)).status,500);assert.equal(x.eventCount(),0);
 assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_oauth_states').get().n,1);
 x.db.exec('DROP TRIGGER fail_remove_state');
 const removed=await(await change('remove',0)).json();
 assert.equal(removed.lifecycle.installed,false);assert.equal(removed.lifecycle.enabled,false);
 assert.equal(removed.events[0].operation,'remove');assert.equal(removed.plugin.lifecycleActions.canInstall,true);
 assert.equal(loginError(await worker.fetch(pending.callback(),x.env)),'oauth_state_expired_or_consumed');
 assert.equal((await worker.fetch(x.request('/auth/entra/start'),x.env)).status,403);
 assert.equal(x.f.calls.length,0);
 assert.equal((await(await worker.fetch(x.request('/auth/session',withoutProof),x.env)).json()).authenticated,true);
 assert.equal(x.db.prepare("SELECT provider_subject FROM auth_users WHERE id='owner'").get().provider_subject,tenantId+':'+objectId);
 assert.equal(await errorCode(await x.change(true,1)),'admin_plugin_not_installed');
 const installed=await(await change('install',1,withoutProof)).json();
 assert.equal(installed.lifecycle.installed,true);assert.equal(installed.lifecycle.enabled,false);
 assert.equal(installed.events[0].operation,'install');
 assert.equal((await x.change(true,2)).status,200);
 await x.start();
 const duplicate=await(await change('remove',0,withoutProof)).json();
 assert.equal(duplicate.replayed,true);assert.equal(duplicate.lifecycle.enabled,true);
 assert.equal(x.db.prepare('SELECT COUNT(*) AS n FROM auth_oauth_states').get().n,1);
});

test('unconfigured Entra can be uninstalled and reinstalled with a current administrator session',async t=>{
 const x=await lifecycleSetup(t),session=await x.cookie();
 delete x.env.ENTRA_CLIENT_SECRET;
 delete x.env.AUTH_EMAIL;
 const change=(operation,baseRevision)=>x.manage({
  session,body:{operation,baseRevision,pluginVersion:'0.1.0',reason:'Synthetic registration change'},
  headers:{'idempotency-key':'registration-key-'+baseRevision}
 });
 assert.equal((await(await x.manage({session})).json()).plugin.lifecycleActions.canRemove,true);
 assert.equal((await change('remove',0)).status,200);
 assert.equal((await change('install',1)).status,200);
 assert.equal(await errorCode(await x.change(true,2,{session})),'admin_plugin_dependencies_missing');
 assert.equal(x.eventCount(),2);
});

test('registration migration treats pre-existing Entra history as installed',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(readFileSync(new URL('../../../../schemas/auth/0003_entra_plugin_lifecycle.sql',import.meta.url),'utf8'));
 db.prepare('INSERT INTO auth_identity_plugin_events VALUES(?,?,?,?,?,?,?,?,?)')
  .run('legacy-event',1,0,'0.1.0',0,'owner','legacy-key','Historical disable','2026-11-01T00:00:00Z');
 db.exec(readFileSync(new URL('../../../../schemas/auth/0004_entra_plugin_registration.sql',import.meta.url),'utf8'));
 const row=db.prepare('SELECT installed,enabled,operation FROM auth_identity_plugin_events').get();
 assert.deepEqual({...row},{installed:1,enabled:0,operation:'toggle'});
 assert.throws(()=>db.exec('UPDATE auth_identity_plugin_events SET installed=0'),/immutable/);
});
