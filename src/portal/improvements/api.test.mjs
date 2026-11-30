import test from 'node:test';
import assert from 'node:assert/strict';
import { improvementsClient, ImprovementError } from './api.ts';
test('feedback retries preserve supplied idempotency keys and structured payloads',async t=>{
 const original=globalThis.fetch; t.after(()=>globalThis.fetch=original);const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url,...init});return Response.json({signal:{id:'one'},replayed:calls.length>1});};
 const input={title:'Issue',description:'Details',subjectType:'workspace',subjectId:'current'};
 await improvementsClient.create(input,'stable-attempt');await improvementsClient.create(input,'stable-attempt');
 assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].headers['Idempotency-Key'],'stable-attempt');assert.equal(calls[0].credentials,'same-origin');assert.deepEqual(JSON.parse(calls[0].body),input);
});
test('HTTP failures surface status without displaying server content',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async()=>new Response('private debug context',{status:401});
 await assert.rejects(()=>improvementsClient.list(),e=>e instanceof ImprovementError&&e.status===401&&!e.message.includes('private'));
});
test('detail and cursor values are encoded and abort signals are forwarded',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url,...init});return Response.json({});};const controller=new AbortController();
 await improvementsClient.list('id&other=1',controller.signal);await improvementsClient.detail('id/other',controller.signal);
 assert.equal(calls[0].url,'/api/improvements?before=id%26other%3D1');assert.equal(calls[1].url,'/api/improvements/id%2Fother');assert.equal(calls[1].signal,controller.signal);
});
