import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,cp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createEntraIdentityProvider,resolveEntraConfig,EntraIdentityError} from '../src/index.ts';
import {config,tenantId,clientId,objectId,nonce,verifier,state,publicKey,sign,fixture} from './fixture.mjs';
const rejectsCode=(promise,code)=>assert.rejects(promise,e=>e instanceof EntraIdentityError && e.message===code);

test('authorization URL binds PKCE, nonce, fixed client/callback and explicit account selection without exposing secrets',async()=>{
 const f=await fixture();const url=new URL(await f.provider.authorizationUrl({state,nonce,verifier,selectAccount:true}));
 assert.equal(url.origin,'https://login.microsoftonline.com');assert.equal(url.pathname,`/${tenantId}/oauth2/v2.0/authorize`);
 for(const [key,value]of Object.entries({client_id:clientId,redirect_uri:config.redirectUri,state,nonce,code_challenge_method:'S256',prompt:'select_account',scope:'openid profile email'}))assert.equal(url.searchParams.get(key),value);
 assert.equal(url.searchParams.get('code_challenge'),createHash('sha256').update(verifier).digest('base64url'));assert.ok(!url.href.includes(config.clientSecret));assert.equal(f.calls.length,0);
 await rejectsCode(f.provider.authorizationUrl({state,nonce,verifier:'short'}),'invalid_oauth_challenge');
});
test('code exchange verifies a real RSA signature and returns only the stable provider identity',async()=>{
 const f=await fixture({claims:{email:'owner@example.test',roles:['admin'],name:'Claimed administrator'}});
 const identity=await f.provider.authenticate({code:'test-code',verifier,nonce});
 assert.deepEqual(identity,{provider:'microsoft_entra_id',providerSubject:tenantId+':'+objectId,tenantId,objectId});assert.ok(Object.isFrozen(identity));
 const body=new URLSearchParams(f.calls[0].init.body);assert.equal(body.get('client_secret'),config.clientSecret);assert.equal(body.get('code_verifier'),verifier);assert.equal(body.get('redirect_uri'),config.redirectUri);
 assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.init.redirect==='error'&&c.init.signal));
});
for(const [name,claims]of Object.entries({audience:{aud:'another-client'},issuer:{iss:'https://evil.test'},tenant:{tid:'44444444-4444-4444-8444-444444444444'},nonce:{nonce:'x'.repeat(43)},expired:{exp:Math.floor(Date.now()/1000)-1},future:{nbf:Math.floor(Date.now()/1000)+120},futureIssued:{iat:Math.floor(Date.now()/1000)+120},missingExpiry:{exp:undefined},invalidTime:{nbf:'tomorrow'},missingSubject:{sub:''},invalidObject:{oid:'email@example.test'},version:{ver:'1.0'},multipleAudience:{aud:[clientId,'another-client']},wrongParty:{azp:'another-client'}})) {
 test('rejects a signed token with invalid '+name,async()=>{const f=await fixture({claims});await assert.rejects(f.provider.authenticate({code:'code',verifier,nonce}),e=>e.status===401);});
}
test('accepts a multi-audience token only when its authorized party is the configured client',async()=>{
 const f=await fixture({claims:{aud:[clientId,'another-client'],azp:clientId}});assert.equal((await f.provider.authenticate({code:'code',verifier,nonce})).objectId,objectId);
});
test('rejects signature tampering, unsupported algorithm, extra segments and embedded key URLs',async()=>{
 const f=await fixture();const valid=await sign();const parts=valid.split('.');
 parts[1]=Buffer.from(JSON.stringify({aud:clientId,oid:objectId,nonce})).toString('base64url');
 await assert.rejects(f.provider.verifyIdToken(parts.join('.'),nonce),e=>e.status===401);
 for(const token of[valid+'.extra',`${Buffer.from(JSON.stringify({alg:'none',kid:'test-key'})).toString('base64url')}.${valid.split('.')[1]}.signature`,await sign({},{jku:'https://evil.test/keys'})])await assert.rejects(f.provider.verifyIdToken(token,nonce),e=>e.status===401);
});
test('unknown, duplicate, encryption-only and wrong-issuer signing keys fail closed',async()=>{
 const f=await fixture();const token=await sign();
 for(const keys of[[],[{...publicKey,kid:'unknown'}],[publicKey,publicKey],[{...publicKey,use:'enc'}],[{...publicKey,issuer:'https://evil.test'}],[{...publicKey,key_ops:['encrypt']}],[{...publicKey,d:'private-key-material'}]]){
  f.setKeys(keys);await assert.rejects(f.provider.verifyIdToken(token,nonce),e=>e.status===401);
 }
});
test('key rotation is observed on the next verification without trusting token-provided keys',async()=>{
 const f=await fixture();f.setKeys([{...publicKey,kid:'rotated'}]);assert.equal((await f.provider.verifyIdToken(await sign({},{kid:'rotated'}),nonce)).objectId,objectId);
});
for(const jwks_uri of['http://login.microsoftonline.com/common/discovery/v2.0/keys','https://evil.test/keys','https://login.microsoftonline.com/other/path','https://login.microsoftonline.com/common/discovery/v2.0/keys?appid=other']){
 test('discovery cannot redirect verification to '+jwks_uri,async()=>{const f=await fixture({discovery:{jwks_uri}});await rejectsCode(f.provider.verifyIdToken(await sign(),nonce),'entra_jwks_uri_invalid');assert.equal(f.calls.length,1);});
}
test('discovery cannot replace the configured issuer',async()=>{const f=await fixture({discovery:{issuer:'https://evil.test'}});await rejectsCode(f.provider.verifyIdToken(await sign(),nonce),'entra_discovery_issuer_invalid');assert.equal(f.calls.length,1);});
test('provider errors never expose response descriptions, codes, secrets or tokens',async()=>{
 const f=await fixture({respond:async()=>Response.json({error_description:'secret:'+config.clientSecret},{status:400})});
 await rejectsCode(f.provider.authenticate({code:'private-code',verifier,nonce}),'entra_token_exchange_failed');
});
test('a stalled transport and stalled response body share a bounded deadline',async()=>{
 for(const fetcher of[()=>new Promise(()=>{}),async()=>new Response(new ReadableStream({start(){}}))]){
  const provider=createEntraIdentityProvider(config,{fetcher,timeoutMs:15});
  await rejectsCode(provider.authenticate({code:'code',verifier,nonce}),'entra_provider_timeout');
 }
});
test('oversized, malformed and redirected responses fail before identity release',async()=>{
 for(const response of[new Response('x'.repeat(65537)),new Response('not json'),new Response('{}',{status:302,headers:{location:'https://evil.test'}})]){
  const provider=createEntraIdentityProvider(config,{fetcher:async()=>response});await rejectsCode(provider.authenticate({code:'code',verifier,nonce}),'entra_token_exchange_failed');
 }
});
test('configuration restricts authority to a fixed tenant in supported Microsoft clouds and keeps host-configured scopes',()=>{
 for(const authority of['https://login.microsoftonline.com/common','https://login.microsoftonline.com.evil.test/'+tenantId,'http://login.microsoftonline.com/'+tenantId,'https://user:password@login.microsoftonline.com/'+tenantId])assert.throws(()=>resolveEntraConfig({...config,authority}),EntraIdentityError);
 for(const host of['login.microsoftonline.com','login.microsoftonline.us','login.partner.microsoftonline.cn'])assert.equal(resolveEntraConfig({...config,authority:`https://${host}/${tenantId}/v2.0/`}).authority,`https://${host}/${tenantId}`);
 assert.throws(()=>resolveEntraConfig({...config,tenantId:'organizations'}),EntraIdentityError);
 assert.throws(()=>resolveEntraConfig({...config,redirectUri:'http://evil.test/callback'}),EntraIdentityError);
 assert.equal(resolveEntraConfig({...config,scopes:'openid profile email User.Read'}).scopes,'openid profile email User.Read');
});
test('provider package bundles outside the repository using only its declared jose dependency',async t=>{
 const dir=await realpath(await mkdtemp(join(tmpdir(),'matrixland-entra-')));t.after(()=>rm(dir,{recursive:true,force:true}));await cp(new URL('../src/',import.meta.url),join(dir,'src'),{recursive:true});
 const require=createRequire(import.meta.url),outfile=join(dir,'provider.mjs');
 const result=await build({entryPoints:[join(dir,'src/index.ts')],outfile,bundle:true,format:'esm',platform:'node',metafile:true,plugins:[{name:'declared-dependency',setup(b){b.onResolve({filter:/^jose$/},()=>({path:require.resolve('jose'),external:true}));}}]});
 assert.ok(Object.keys(result.metafile.inputs).every(p=>resolve(p).startsWith(dir+'/')));
 const isolated=await import(pathToFileURL(outfile).href);const f=await fixture();assert.equal((await isolated.createEntraIdentityProvider(config,{fetcher:f.fetcher}).verifyIdToken(await sign(),nonce)).objectId,objectId);
});
