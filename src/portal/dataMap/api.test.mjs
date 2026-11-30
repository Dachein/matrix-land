import test from 'node:test';
import assert from 'node:assert/strict';
import {dataMapClient,DataMapError} from './api.ts';
test('map client encodes references and cursors, uses session credentials and cancellation',async t=>{
 const previous=globalThis.fetch,calls=[];t.after(()=>{globalThis.fetch=previous;});
 globalThis.fetch=async(url,options)=>{calls.push({url,options});return Response.json({});};
 const controller=new AbortController();await dataMapClient.list('feedback','ml:v1:feedback:a&other=1',controller.signal);await dataMapClient.detail('ml:v1:app:a#fragment',controller.signal);await dataMapClient.list('app_version',undefined,controller.signal,'ml:v1:app:parent');
 assert.equal(new URL(calls[0].url,'https://test').searchParams.get('after'),'ml:v1:feedback:a&other=1');assert.equal(new URL(calls[1].url,'https://test').searchParams.get('ref'),'ml:v1:app:a#fragment');
 assert.equal(new URL(calls[2].url,'https://test').searchParams.get('parent'),'ml:v1:app:parent');
 assert.equal(calls[0].options.credentials,'same-origin');assert.equal(calls[1].options.signal,controller.signal);
});
test('map client does not display upstream error contents',async t=>{
 const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});globalThis.fetch=async()=>Response.json({error:'private diagnostic'},{status:403});
 await assert.rejects(()=>dataMapClient.detail('ml:v1:app:a'),error=>error instanceof DataMapError&&error.status===403&&!error.message.includes('private'));
});
