import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {runIsolatedVerification} from './isolate.ts';
import {verificationCandidateSchema,verificationSuiteSchema,verificationJsonSchema,verificationDigest,canonicalVerificationJson} from '../../../../src/shared/improvementVerification.ts';
const candidate=source=>({summary:'Synthetic candidate',entrypoint:'index.js',modules:[{name:'index.js',source}]});
const suite=(json,cases=1)=>({cases:Array.from({length:cases},(_,i)=>({id:'case-'+i,criterion:'Expected behavior '+i,request:{method:'GET',path:'/items'},expected:{status:200,json}}))});

test('verification contracts bound modules, case inputs and JSON nesting before code executes',async()=>{
 for(const change of [{entrypoint:'../index.js'},{modules:[{name:'index.js',source:'x'},{name:'index.js',source:'y'}]},{modules:[{name:'index.js',source:'x'.repeat(196609)}]},{env:{SECRET:'never'}},{globalOutbound:'https://example.com'}])assert.equal(verificationCandidateSchema.safeParse({...candidate('export default {}'),...change}).success,false);
 const normal=suite({ok:true});assert.equal(verificationSuiteSchema.safeParse(normal).success,true);
 for(const request of [{method:'GET',path:'//external.test'},{method:'GET',path:'/\\external.test'},{method:'GET',path:'/ok',json:{}},{method:'POST',path:'https://external.test'}])assert.equal(verificationSuiteSchema.safeParse({cases:[{...normal.cases[0],request}]}).success,false);
 let nested={};for(let i=0;i<20;i++)nested={child:nested};assert.equal(verificationSuiteSchema.safeParse(suite(nested)).success,false);
 const cyclic={};cyclic.self=cyclic;for(const value of [cyclic,new Date(),new Map(),undefined,NaN,Infinity])assert.equal(verificationJsonSchema.safeParse(value).success,false);
 assert.equal(verificationSuiteSchema.safeParse(suite({},9)).success,false);
 assert.equal(canonicalVerificationJson({b:2,a:1}),canonicalVerificationJson({a:1,b:2}));assert.equal(await verificationDigest({a:1,b:2}),await verificationDigest({b:2,a:1}));
});

test('real Dynamic Workers validate observations, isolate state and deny host capabilities',async t=>{
 // Only these fixed, authored test programs run locally. Miniflare is not a
 // hardened host security boundary for arbitrary user or downloaded code.
 let outbound=0;
 const bundle=await build({stdin:{contents:`import {runIsolatedVerification} from './workers/mcp/src/verification/isolate.ts';export default {async fetch(request,env){const {candidate,suite}=await request.json();return Response.json(await runIsolatedVerification(env.LOADER,candidate,suite));}};`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'neutral',conditions:['workerd','worker','browser'],external:['cloudflare:*','node:*'],logLevel:'silent'});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-10-01',workerLoaders:{LOADER:{}},bindings:{HOST_SECRET:'never-in-candidate'},outboundService(){outbound++;throw Error('unexpected external request');}}));t.after(()=>mf.dispose());
 const run=async(code,tests)=>{const response=await mf.dispatchFetch('https://host.test/run',{method:'POST',body:JSON.stringify({candidate:typeof code==='string'?candidate(code):code,suite:tests})});assert.equal(response.status,200,await response.clone().text());return response.json();};
 const valid=await run('export default {fetch(r){return Response.json({b:2,a:1})}}',suite({a:1,b:2}));assert.equal(valid.outcome,'passed');assert.equal(valid.checks[0].reason,'matched');
 const wrong=await run('export default {fetch(){return Response.json({passed:true,outcome:"passed"})}}',suite({a:1}));assert.equal(wrong.outcome,'failed');assert.equal(wrong.checks[0].reason,'body_mismatch');
 const status=await run('export default {fetch(){return Response.json({a:1},{status:403})}}',suite({a:1}));assert.equal(status.checks[0].reason,'status_mismatch');
 const fresh=await run('let count=0;export default {fetch(){return Response.json({count:++count})}}',suite({count:1},2));assert.equal(fresh.outcome,'passed');
 const isolated=await run('import {env as imported} from "cloudflare:workers";export default {async fetch(r,env){let denied=false;try{await fetch("https://must-not-be-called.invalid")}catch{denied=true}return Response.json({denied,env:Object.keys(env),imported:Object.keys(imported),authorization:r.headers.get("authorization"),cookie:r.headers.get("cookie")})}}',suite({denied:true,env:[],imported:[],authorization:null,cookie:null}));assert.equal(isolated.outcome,'passed');assert.equal(outbound,0);
 const modules=await run({summary:'Bundled local modules',entrypoint:'src/index.js',modules:[{name:'src/index.js',source:'import {answer} from "./answer.js";export default {fetch(){return Response.json({answer})}}'},{name:'src/answer.js',source:'export const answer=42;'}]},suite({answer:42}));assert.equal(modules.outcome,'passed');
 const post=await run('export default {async fetch(r){const input=await r.json();return Response.json({value:input.value+1,path:new URL(r.url).pathname})}}',{cases:[{id:'post',criterion:'Adds one',request:{method:'POST',path:'/increment',json:{value:4}},expected:{status:200,json:{value:5,path:'/increment'}}}]});assert.equal(post.outcome,'passed');
 for(const [source,reason] of [['export default {fetch(){return new Response("not-json")}}','invalid_json'],['export default {fetch(){return new Response("x".repeat(9000))}}','response_too_large'],['export default {fetch(){throw Error("private stack")}}','execution_failed'],['invalid syntax !!','execution_failed']]){
  const result=await run(source,suite({}));assert.equal(result.outcome,'failed');assert.equal(result.checks[0].reason,reason);assert.equal(JSON.stringify(result).includes('private stack'),false);
 }
});

test('a non-cooperative fetch is bounded and cannot replace a timed-out observation later',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let resolve,signal,configuration;
 const loader={load(code){configuration=code;return{getEntrypoint(){return{fetch(request){signal=request.signal;return new Promise(done=>resolve=done);}}}};}};
 const pending=runIsolatedVerification(loader,candidate('irrelevant'),suite({ok:true}));t.mock.timers.tick(2000);const result=await pending;
 assert.equal(result.checks[0].reason,'deadline_exceeded');assert.equal(signal.aborted,true);assert.deepEqual(configuration.env,{});assert.equal(configuration.globalOutbound,null);assert.deepEqual(configuration.limits,{cpuMs:50,subRequests:0});
 resolve(Response.json({ok:true}));await Promise.resolve();assert.equal(result.outcome,'failed');assert.equal(result.checks[0].actualJson,undefined);
});

test('a stalled response body shares the deadline and is cancelled',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let ready,cancelled=false;const pulling=new Promise(resolve=>ready=resolve);
 const stream=new ReadableStream({pull(){ready();return new Promise(()=>{});},cancel(){cancelled=true;}});
 const loader={load:()=>({getEntrypoint:()=>({fetch:async()=>new Response(stream)})})};
 const pending=runIsolatedVerification(loader,candidate('irrelevant'),suite({ok:true}));await pulling;t.mock.timers.tick(2000);const result=await pending;
 assert.equal(result.checks[0].reason,'deadline_exceeded');assert.equal(cancelled,true);
});
