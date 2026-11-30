import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../../tests/integrations/fixtures.mjs';
import {createImprovementsApi} from '../../../../functions/api/improvements/service.ts';
import {createImprovementVerificationApi} from '../../../../functions/api/improvements/verification.ts';
import {dispatchVerification} from '../../../../functions/api/improvements/verificationDispatch.ts';
import {dispatchImprovementRoutes} from '../../../../functions/api/improvements/routes.ts';
import {handleWorkspaceMcpWorkerRequest} from '../worker.ts';

async function fixture(t){
 const db=new TestD1('schemas/core/0004_improvements.sql'),sql=db.database;t.after(()=>sql.close());
 sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active');INSERT INTO users(id) VALUES('alice'),('bob');");
 for(const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0012_improvement_verifications.sql'])sql.exec(readFileSync('schemas/core/'+file,'utf8'));
 sql.prepare('INSERT INTO improvement_auth_subjects VALUES(?,?,?)').run('auth-alice','alice',new Date().toISOString());
 const env={DB:db,AUTH_WORKER_URL:'https://auth.test',PORTAL_URL:'https://portal.test',MCP_RESOURCE_URL:'https://mcp.test',WORKSPACE_VERIFICATION_ENABLED:'1'};
 const ctx=(input,key=crypto.randomUUID())=>({env,request:new Request('https://portal.test/api/improvements',{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key,cookie:'session=alice',origin:'https://portal.test'},...(input?{body:JSON.stringify(input)}:{})})});
 const deps={resolveCurrentUser:async()=>({id:'alice'}),enabled:context=>context.env.WORKSPACE_VERIFICATION_ENABLED==='1'},api=createImprovementVerificationApi(deps),base=createImprovementsApi(deps);
 const signal=(await base.create(ctx({title:'Increment',description:'Return next number'}))).signal;await base.propose(ctx({objective:'Increment input',acceptanceCriteria:'1 -> 2'}),signal.id);
 const cases={cases:[{id:'increment',criterion:'Returns next integer',request:{method:'GET',path:'/increment'},expected:{status:200,json:{value:2}}}]};
 const suite=(await api.publishSuite(ctx({baseRevision:0,suite:cases,confirmed:true}),signal.id)).suite;
 const candidate=(await api.submitCandidate(ctx({candidate:{summary:'Increment',entrypoint:'index.js',modules:[{name:'index.js',source:'export default {fetch(){return Response.json({value:2})}}'}]}}),signal.id)).candidate;
 const reservation=(await api.reserve(ctx({suiteId:suite.id,candidateId:candidate.id,confirmed:true}),signal.id)).request;
 let calls=0;
 env.VERIFICATION_LOADER={load(code){
  calls++;assert.deepEqual(code.env,{});assert.equal(code.globalOutbound,null);
  return{getEntrypoint:()=>({fetch:async request=>{
   assert.equal(request.headers.get('cookie'),null);assert.equal(request.headers.get('authorization'),null);return Response.json({value:2});
  }})};
 }};
 const internal=()=>new Request('https://mcp.test/internal/improvements/verifications/'+reservation.id+'/run',{method:'POST',headers:{cookie:'session=alice',origin:'https://portal.test'}});
 const upstream=[];
 const fetch=async request=>{
  upstream.push(request);
  if(new URL(request.url).origin==='https://auth.test'){
   assert.equal(request.url,'https://auth.test/auth/session');assert.equal(request.redirect,'error');
   return Response.json(request.headers.get('cookie')==='session=alice'?{authenticated:true,user:{id:'auth-alice'}}:{authenticated:false});
  }
  if(new URL(request.url).origin==='https://mcp.test')return handleWorkspaceMcpWorkerRequest(request,env);
  throw Error('unexpected fetch');
 };
 t.mock.method(globalThis,'fetch',fetch);
 return{db,sql,env,ctx,api,signal,suite,candidate,reservation,internal,upstream,fetch,calls:()=>calls};
}

test('Portal route dispatches only a confirmed reservation through current Auth session and private MCP response',async t=>{
 const f=await fixture(t),services={improvementVerificationApi:{...f.api,execute:(context,id,request)=>dispatchVerification(context,'alice',id,request)}};
 const path='improvements/'+f.signal.id+'/verifications';
 const result=await dispatchImprovementRoutes(f.ctx({}),services,path+'/requests/'+f.reservation.id+'/run');
 assert.equal(result.status,200);assert.equal(result.headers.get('cache-control'),'private, no-store');assert.equal((await result.json()).state,'passed');assert.equal(f.calls(),1);
 assert.equal(f.upstream[0].body,null);assert.equal(f.upstream[0].headers.get('x-workspace-runtime-user-id'),null);
 const read=await dispatchImprovementRoutes(f.ctx(),services,path+'/requests/'+f.reservation.id);assert.equal((await read.json()).candidate.sha256,f.candidate.sha256);
 const artifact=await dispatchImprovementRoutes(f.ctx(),services,path+'/candidates/'+f.candidate.id);assert.equal((await artifact.json()).candidate.entrypoint,'index.js');
 const invalid=f.ctx();invalid.request=new Request(invalid.request,{method:'DELETE'});assert.equal((await dispatchImprovementRoutes(invalid,services,path)).status,405);
});

test('anonymous, forged Runtime identity and revoked sessions cannot start verification',async t=>{
 const f=await fixture(t);
 for(const headers of [{},{authorization:'Bearer runtime-service','x-workspace-runtime-user-id':'alice',origin:'https://portal.test'},{cookie:'revoked',origin:'https://portal.test'}]){
  const response=await handleWorkspaceMcpWorkerRequest(new Request(f.internal().url,{method:'POST',headers}),f.env);assert.equal(response.status,401);assert.equal(response.headers.get('cache-control'),'private, no-store');
 }
 assert.equal(f.calls(),0);
});

test('origin, disabled capability, body injection and current core status are checked before loading code',async t=>{
 const f=await fixture(t);
 const external=f.internal();external.headers.set('origin','https://attacker.test');assert.equal((await handleWorkspaceMcpWorkerRequest(external,f.env)).status,403);
 const injected=new Request(f.internal(),{body:JSON.stringify({userId:'alice',candidate:'arbitrary program'})});assert.equal((await handleWorkspaceMcpWorkerRequest(injected,f.env)).status,400);
 assert.equal((await handleWorkspaceMcpWorkerRequest(f.internal(),{...f.env,WORKSPACE_VERIFICATION_ENABLED:'0'})).status,503);
 f.sql.exec("UPDATE users SET status='inactive' WHERE id='alice'");assert.equal((await handleWorkspaceMcpWorkerRequest(f.internal(),f.env)).status,403);assert.equal(f.calls(),0);
});

test('lost dispatch response is recovered from authoritative results without a second execution',async t=>{
 const f=await fixture(t);
 t.mock.method(globalThis,'fetch',async request=>{const response=await f.fetch(request);if(new URL(request.url).origin==='https://mcp.test')throw Error('response lost');return response;});
 await assert.rejects(()=>dispatchVerification(f.ctx({}),'alice',f.signal.id,f.reservation.id),{status:502,message:'verification_dispatch_uncertain'});
 assert.equal(f.calls(),1);assert.equal((await dispatchVerification(f.ctx({}),'alice',f.signal.id,f.reservation.id)).state,'passed');assert.equal(f.calls(),1);
});

test('redirects and forged acknowledgements cannot supply a verification result',async t=>{
 const f=await fixture(t);
 for(const response of [new Response(null,{status:302,headers:{location:'https://attacker.test'}}),Response.json({requestId:crypto.randomUUID(),state:'passed'})]){
  t.mock.method(globalThis,'fetch',async request=>{assert.equal(request.redirect,'error');return response;});
  await assert.rejects(()=>dispatchVerification(f.ctx({}),'alice',f.signal.id,f.reservation.id),{status:502});
 }
 assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_results').get().n,0);assert.equal(f.calls(),0);
});

test('a stalled dispatch has a bounded uncertainty response and keeps the existing reservation',async t=>{
 const f=await fixture(t);t.mock.timers.enable({apis:['setTimeout']});let ready;const started=new Promise(resolve=>ready=resolve);
 t.mock.method(globalThis,'fetch',()=>{ready();return new Promise(()=>{});});
 const pending=dispatchVerification(f.ctx({}),'alice',f.signal.id,f.reservation.id);await started;t.mock.timers.tick(25000);
 await assert.rejects(()=>pending,{status:502,message:'verification_dispatch_uncertain'});assert.equal(f.sql.prepare('SELECT count(*) n FROM improvement_verification_requests').get().n,1);assert.equal(f.calls(),0);
});
