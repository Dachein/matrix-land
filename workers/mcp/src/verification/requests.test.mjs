import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';

test('native D1 and isolated Worker preserve the confirmed candidate-to-result chain',async t=>{
 const bundle=await build({stdin:{contents:`
  import {createImprovementsApi} from './functions/api/improvements/service.ts';
  import {createImprovementVerificationApi} from './functions/api/improvements/verification.ts';
  import {executeVerificationRequest,readVerificationResult} from './workers/mcp/src/verification/requests.ts';
  // This synthetic-identity transport exists only in the local test bundle.
  export default {async fetch(request,env){
   const {action,id,input,key,user='alice'}=await request.json();
   const context={env,request:new Request('https://portal.test/api/improvements',{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key??crypto.randomUUID()},...(input?{body:JSON.stringify(input)}:{})})};
   const deps={resolveCurrentUser:async()=>({id:user}),enabled:()=>true};
   const base=createImprovementsApi(deps),api=createImprovementVerificationApi(deps);
   try{
    if(action==='create')return Response.json(await base.create(context));
    if(action==='propose')return Response.json(await base.propose(context,id));
    if(action==='run')return Response.json(await executeVerificationRequest(env.DB,env.LOADER,user,id));
    if(action==='result')return Response.json(await readVerificationResult(env.DB,user,id));
    if(!['publishSuite','submitCandidate','reserve','read'].includes(action))return new Response(null,{status:404});
    return Response.json(await api[action](context,id));
   }catch(error){return Response.json({error:error.message},{status:error.status??500});}
  }};`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'neutral',conditions:['workerd','worker','browser'],external:['cloudflare:*','node:*'],logLevel:'silent'});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-10-01',d1Databases:['DB'],workerLoaders:{LOADER:{}},bindings:{HOST_SECRET:'test-only-secret'},outboundService(){throw Error('No external services or models in this test');}}));t.after(()=>mf.dispose());
 const db=await mf.getD1Database('DB');await db.prepare("CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active')").run();await db.prepare("INSERT INTO users(id) VALUES('alice'),('bob')").run();
 for(const file of ['0004_improvements.sql','0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0012_improvement_verifications.sql']){
  // These checked-in migrations use simple statements and single BEGIN/END
  // triggers; preserve each whole trigger rather than splitting its body.
  const schema=readFileSync('schemas/core/'+file,'utf8').replace(/^--.*$/gm,'');
  for(const statement of schema.match(/\s*CREATE TRIGGER\b[\s\S]*?\bEND;|[^;]+;/g)??[])await db.prepare(statement.trim()).run();
 }
 const send=async(action,id,input,options={})=>{
  const response=await mf.dispatchFetch('https://host.test/fixture',{method:'POST',body:JSON.stringify({action,id,input,...options})});
  const result=await response.json();assert.equal(response.status,options.status??200,JSON.stringify(result));return result;
 };
 const signal=(await send('create',undefined,{title:'Increment bug',description:'Expected next integer'})).signal;
 await send('propose',signal.id,{objective:'Fix increment',acceptanceCriteria:'1 -> 2'});
 const suite={cases:[{id:'increment',criterion:'Returns next integer',request:{method:'POST',path:'/increment',json:{value:1}},expected:{status:200,json:{value:2}}}]};
 const published=await Promise.all(Array.from({length:4},()=>send('publishSuite',signal.id,{baseRevision:0,suite,confirmed:true},{key:'native-suite-key'})));
 assert.equal(new Set(published.map(r=>r.suite.id)).size,1);
 const candidate={summary:'Fixed increment',entrypoint:'index.js',modules:[{name:'index.js',source:'export default {async fetch(r,env){const value=await r.json();if(Object.keys(env).length)throw Error("host bindings leaked");return Response.json({value:value.value+1});}}'}]};
 const saved=await send('submitCandidate',signal.id,{candidate});
 const inputs={suiteId:published[0].suite.id,candidateId:saved.candidate.id,confirmed:true};
 const reservations=await Promise.all(Array.from({length:4},()=>send('reserve',signal.id,inputs,{key:'native-reservation-key'})));
 assert.equal(new Set(reservations.map(r=>r.request.id)).size,1);
 const id=reservations[0].request.id;
 await send('run',id,undefined,{user:'bob',status:404});
 const attempts=await Promise.all(Array.from({length:4},()=>send('run',id)));assert.ok(attempts.every(r=>['running','passed'].includes(r.state)));
 const result=await send('result',id);assert.equal(result.state,'passed');assert.equal(result.result.checks[0].actualJson.value,2);assert.equal(result.suite.sha256,published[0].suite.sha256);assert.equal(result.candidate.sha256,saved.candidate.sha256);
 assert.equal((await db.prepare('SELECT count(*) n FROM improvement_verification_results').first()).n,1);assert.equal((await db.prepare('SELECT attempts FROM improvement_verification_leases').first()).attempts,1);
 await assert.rejects(()=>db.prepare("UPDATE improvement_verification_results SET outcome='failed'").run(),/improvement_verification_immutable/);
 assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
});
