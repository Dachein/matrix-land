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

test('forum source input accepts workspace links and rejects external or unrelated URLs', async()=>{
 const {topicIdFromInput}=await import('./api.ts');const origin='https://portal.test';
 assert.equal(topicIdFromInput('https://portal.test/discussions/topic-one?from=home',origin),'topic-one');
 assert.equal(topicIdFromInput('/discussions/topic-one',origin),'topic-one');
 assert.equal(topicIdFromInput(' topic-one ',origin),'topic-one');
 for(const input of ['https://other.test/discussions/topic-one','//other.test/discussions/topic-one','/admin/topic-one','javascript:alert(1)'])assert.equal(topicIdFromInput(input,origin),'');
});
test('source API uses scoped endpoints and forwards cancellation without accepting remote URLs',async t=>{
 const {improvementSourcesClient}=await import('./api.ts');const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url,...init});return Response.json({});};
 const reference={kind:'forum_topic',topicId:'topic-one'};const controller=new AbortController();
 await improvementSourcesClient.attach('report/one',reference);await improvementSourcesClient.read('report/one','source?two',controller.signal);
 assert.equal(calls[0].url,'/api/improvements/report%2Fone/sources');assert.deepEqual(JSON.parse(calls[0].body),reference);
 assert.equal(calls[1].url,'/api/improvements/report%2Fone/sources/source%3Ftwo');assert.equal(calls[1].signal,controller.signal);
});

test('automatic intake uses scoped policy requests and an explicit stable confirmation',async t=>{
 const {automaticIntakeClient,isAutomaticFailure}=await import('./api.ts');const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url,...init});return Response.json({policy:{revision:1,enabled:true,locale:'en',enabledSince:'2026-11-30T00:00:00Z'},runtimeAvailable:true});};
 const controller=new AbortController(),input={enabled:true,locale:'en',baseRevision:0,confirmed:true};
 await automaticIntakeClient.read(controller.signal);await automaticIntakeClient.update(input,'policy-retry-key',controller.signal);
 assert.equal(calls[0].url,'/api/improvements/automatic-intake');assert.equal(calls[0].credentials,'same-origin');assert.equal(calls[0].signal,controller.signal);
 assert.equal(calls[1].headers['Idempotency-Key'],'policy-retry-key');assert.deepEqual(JSON.parse(calls[1].body),input);assert.equal(calls[1].signal,controller.signal);
 assert.equal(isAutomaticFailure({intakeKind:'runtime',intakeContext:'{"eventKind":"runtime.run.failed"}'}),true);
 for(const signal of [{intakeKind:'portal',intakeContext:'{"eventKind":"runtime.run.failed"}'},{intakeKind:'runtime',intakeContext:'invalid'},{intakeKind:'runtime',intakeContext:'{}'}])assert.equal(isAutomaticFailure(signal),false);
});
