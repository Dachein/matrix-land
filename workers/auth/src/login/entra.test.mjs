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
 const cookie=async(id='owner')=>'workspace_session='+await signAuthToken(env,{typ:'workspace_session',sub:id,email:id+'@example.test',role:'admin',exp:Date.now()/1000+600});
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
