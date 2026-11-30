import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeEventJson} from './runtimeEventTransport.ts';
const request=()=>new Request('https://runtime.internal/proof');
test('event transport rejects redirects, oversized or malformed responses and preserves status',async()=>{
 const result=await runtimeEventJson(request(),async value=>{assert.equal(value.redirect,'error');return Response.json({error:'unavailable'},{status:503});});
 assert.deepEqual(result,{ok:false,status:503,body:{error:'unavailable'}});
 for(const response of [new Response('{}',{status:302}),new Response('x'.repeat(4097)),new Response('[]'),new Response('null'),new Response('not-json'),new Response(new Uint8Array([0xff]))])await assert.rejects(()=>runtimeEventJson(request(),async()=>response));
});
test('deadline bounds a binding that never resolves and aborts its request',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let signal;
 const pending=runtimeEventJson(request(),async value=>{signal=value.signal;return new Promise(()=>{});},100);
 const rejected=assert.rejects(pending,/runtime_event_timeout/);t.mock.timers.tick(100);await rejected;assert.equal(signal.aborted,true);
});
test('deadline includes a stalled body and cancels the stream',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let cancelled=false,started;
 const ready=new Promise(resolve=>started=resolve);
 const pending=runtimeEventJson(request(),async()=>new Response(new ReadableStream({pull(){started();return new Promise(()=>{});},cancel(){cancelled=true;}})),100);
 const rejected=assert.rejects(pending,/runtime_event_timeout/);await ready;t.mock.timers.tick(100);await rejected;assert.equal(cancelled,true);
});
