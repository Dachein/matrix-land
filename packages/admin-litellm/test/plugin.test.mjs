import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createLiteLlmAdminPlugin,liteLlmAdminManifest} from '../src/plugin.ts';
import {loadAdminGatewayAllocations,updateAdminGatewayToken,setAdminGatewayTokenStatus,deleteAdminGatewayToken,loadAdminGatewayUsage,createAdminUsageExportLink} from '../src/client.ts';

function fixture(){
 const calls=[],tickets=new Map();let actor={id:'admin',email:'admin@test.invalid',role:'admin'};
 const token={token:'key-1',key_alias:'Initial',max_budget:10,models:['model-a'],rpm_limit:60,tpm_limit:2000000};
 const common={
  async requireAdminPortalUser(){if(!actor)throw Object.assign(new Error('not_authenticated'),{status:401});if(actor.role!=='admin')throw Object.assign(new Error('admin_required'),{status:403});return actor;},
  httpError:(status,code)=>Object.assign(new Error(code),{status}),json:(body,init)=>Response.json(body,init),readBody:request=>request.json(),
  async adminJson(_context,path,init){calls.push({path,init});if(path.startsWith('/key/list'))return{keys:[token]};if(path.startsWith('/user/list'))return{users:[]};if(path.startsWith('/spend/logs/v2'))return{data:[],total:0,page:1,total_pages:0};if(path==='/key/info')return{info:token};if(path==='/key/update'){Object.assign(token,init.body);return token;}return{data:[]};}
 };
 const plugin=createLiteLlmAdminPlugin({allocations:{...common,baseUrl:()=> 'https://models.test.invalid',modelOptions:()=>[{id:'model-a',displayName:'Model A'}],requireText(value,code,max){if(typeof value!=='string'||!value.trim())throw common.httpError(400,code);return value.trim().slice(0,max);}},usage:{...common,optionalText:(value,max)=>String(value??'').trim().slice(0,max),readUsageLedgerCoverage:async()=>({available:true,dataThroughDate:'2026-11-29'}),readAdminUsageLedger:async()=>({available:true,usage:[],series:[],requestTotal:0}),exportTickets:()=>({get:async key=>tickets.get(key)??null,put:async(key,value)=>tickets.set(key,value),delete:async key=>tickets.delete(key)}),exportPath:()=>liteLlmAdminManifest.apiBase+'/usage/export'}});
 const fetcher=async(input,init)=>{const url=new URL(input,'https://workspace.test.invalid');assert.ok(url.pathname.startsWith(liteLlmAdminManifest.apiBase+'/'));try{return await plugin.handle({request:new Request(url,init)},url.pathname.slice(liteLlmAdminManifest.apiBase.length+1))??new Response(null,{status:404});}catch(e){return Response.json({error:e.message},{status:e.status??500});}};
 return{plugin,fetcher,calls,tickets,token,setActor:value=>actor=value};
}

test('standalone client and service run inventory, mutations and usage through the versioned contract',async()=>{
 const f=fixture();const allocation=await loadAdminGatewayAllocations({fetcher:f.fetcher});assert.equal(allocation.tokens[0].name,'Initial');assert.equal(allocation.source.provider,'litellm');
 await updateAdminGatewayToken('key-1',{name:'Updated',monthlyBudgetUsd:'25',requestLimitPerMinute:'30',tokensPerMinute:'1000000',allowedModels:'model-a'},f.fetcher);
 assert.equal(f.token.key_alias,'Updated');assert.equal(f.token.max_budget,25);
 await setAdminGatewayTokenStatus('key-1','suspended',f.fetcher);await setAdminGatewayTokenStatus('key-1','active',f.fetcher);await deleteAdminGatewayToken('key-1',f.fetcher);
 assert.ok(f.calls.some(c=>c.path==='/key/block'));assert.ok(f.calls.some(c=>c.path==='/key/unblock'));assert.ok(f.calls.some(c=>c.path==='/key/delete'));
 const usage=await loadAdminGatewayUsage({fetcher:f.fetcher,from:'2026-11-01',to:'2026-11-29',groupBy:'model'});assert.equal(usage.requestTotal,0);
});
test('plugin admission denies missing and non-admin identities before transport or ticket access',async()=>{
 const f=fixture();for(const [actor,status]of[[null,401],[{id:'member',email:'member@test.invalid',role:'member'},403]]){
  f.setActor(actor);for(const [path,method]of[['allocations','GET'],['tokens/key-1','DELETE'],['usage/export?ticket=secret','GET']])assert.equal((await f.fetcher(liteLlmAdminManifest.apiBase+'/'+path,{method})).status,status);
 }
 assert.equal(f.calls.length,0);assert.equal(f.tickets.size,0);
});
test('export links stay on plugin API and are consumed by an authorized download',async()=>{
 const f=fixture();const result=await createAdminUsageExportLink({fetcher:f.fetcher,from:'2026-11-01',to:'2026-11-29'});assert.ok(new URL(result.url).pathname.startsWith(liteLlmAdminManifest.apiBase+'/'));assert.equal(f.tickets.size,1);
 const csv=await f.fetcher(result.url);assert.equal(csv.status,200);assert.match(csv.headers.get('content-type'),/text\/csv/);assert.equal(f.tickets.size,0);assert.equal((await f.fetcher(result.url)).status,410);
});
test('unknown routes and malformed token encodings do not call the provider',async()=>{
 const f=fixture();for(const path of['anything','tokens/%E0%A4%A','tokens/key/other'])assert.equal((await f.fetcher(liteLlmAdminManifest.apiBase+'/'+path,{method:'DELETE'})).status,404);assert.equal(f.calls.length,0);
});
test('package entry and client import outside the repository without Cloudflare or Portal globals',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'matrixland-litellm-package-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await cp(new URL('../src/',import.meta.url),join(directory,'src'),{recursive:true});await cp(new URL('../package.json',import.meta.url),join(directory,'package.json'));
 const entry=pathToFileURL(join(directory,'src/plugin.ts')).href,client=pathToFileURL(join(directory,'src/client.ts')).href;
 const output=execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`const p=await import(${JSON.stringify(entry)});await import(${JSON.stringify(client)});console.log(p.liteLlmAdminManifest.id);`],{encoding:'utf8'});assert.equal(output.trim(),'litellm');
});
