import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { createEntraIdentityProvider, resolveEntraConfig } from '../src/index.ts';
export const tenantId='11111111-1111-4111-8111-111111111111';
export const clientId='22222222-2222-4222-8222-222222222222';
export const objectId='33333333-3333-4333-8333-333333333333';
export const nonce='n'.repeat(43),verifier='v'.repeat(86),state='s'.repeat(43);
export const config=resolveEntraConfig({tenantId,clientId,clientSecret:'synthetic-client-secret',redirectUri:'https://portal.example.test/auth/entra/callback'});
const pair=await generateKeyPair('RS256',{extractable:true});
export const publicKey={...await exportJWK(pair.publicKey),kid:'test-key',use:'sig',alg:'RS256',issuer:'https://login.microsoftonline.com/{tenantid}/v2.0'};
export async function sign(overrides={},header={}) {
 const now=Math.floor(Date.now()/1000);
 return new SignJWT({iss:config.authority+'/v2.0',aud:clientId,exp:now+3600,iat:now,nbf:now-1,sub:'pairwise-subject',nonce,tid:tenantId,oid:objectId,ver:'2.0',...overrides})
  .setProtectedHeader({alg:'RS256',kid:publicKey.kid,typ:'JWT',...header}).sign(pair.privateKey);
}
export async function fixture(options={}) {
 const calls=[];let token=await sign(options.claims),keys=[publicKey];
 const fetcher=async(url,init={})=>{
  calls.push({url:String(url),init});
  if(options.respond){const r=await options.respond(String(url),init);if(r)return r;}
  if(String(url).endsWith('/token'))return Response.json({id_token:token,access_token:'must-never-leave-adapter',refresh_token:'must-never-leave-adapter'});
  if(String(url).endsWith('/openid-configuration'))return Response.json({issuer:config.authority+'/v2.0',jwks_uri:'https://login.microsoftonline.com/common/discovery/v2.0/keys',...options.discovery});
  if(String(url).includes('/discovery/v2.0/keys'))return Response.json({keys});
  throw new Error('unexpected_fixture_url');
 };
 return {calls,fetcher,provider:createEntraIdentityProvider(config,{fetcher,...options.ports}),setToken:value=>token=value,setKeys:value=>keys=value};
}
