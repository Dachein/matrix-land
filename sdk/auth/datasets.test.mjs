import test from 'node:test';
import assert from 'node:assert/strict';
import {datasetFixture,datasetManifest} from './datasets.fixture.mjs';
import {parseWorkspaceAppMcpManifest} from './manifest.ts';
import {projectDatasetRecord} from './datasets.ts';

test('source dataset pages use actual SQLite rows, strip hidden fields and recheck row ownership',async t=>{
 const f=datasetFixture(t);
 const read=(q='',user='alice')=>f.service.handle(f.request(q,user)).then(r=>{assert.equal(r.headers.get('cache-control'),'private, no-store');return r.json();});
 const first=await read('?limit=1');assert.deepEqual(first.records,[{customer_id:'a',display_name:'Alice customer'}]);assert.ok(first.nextCursor);assert.equal(first.nextCursor.includes('alice'),false);
 const empty=await read('?limit=1&after='+first.nextCursor);assert.deepEqual(empty.records,[]);assert.ok(empty.nextCursor);
 const last=await read('?limit=1&after='+empty.nextCursor);assert.deepEqual(last.records,[{customer_id:'c',display_name:'Second Alice customer'}]);assert.equal(last.nextCursor,null);
 await assert.rejects(()=>read('?after='+first.nextCursor,'bob'),{status:400});
 await assert.rejects(()=>f.service.handle(f.request('?id=b','alice','/data/customer')),{status:404});
 f.sql.prepare("UPDATE customers SET owner='bob' WHERE customer_id='a'").run();
 await assert.rejects(()=>f.service.handle(f.request('?id=a','alice','/data/customer')),{status:404});
 f.denied.add('alice');const before=f.queryCount();await assert.rejects(()=>read(),{status:403});assert.equal(f.queryCount(),before);
});
test('dataset SDK rejects wrong versions, missing scopes and invalid cursors before querying storage',async t=>{
 const f=datasetFixture(t);const bad=f.request();bad.headers.set('if-match','"old"');await assert.rejects(()=>f.service.handle(bad),{status:412});
 const missing=f.request();missing.headers.set('authorization','Bearer '+f.issue('alice',['app:discover']));await assert.rejects(()=>f.service.handle(missing),{status:403});
 for(const q of ['?after=','?after=bad','?limit=0','?limit=51','?limit=2&limit=3','?sql=SELECT'])await assert.rejects(()=>f.service.handle(f.request(q)),{status:400});
 assert.equal(f.queryCount(),0);
});
test('dataset credential header follows the manifest, not an unrelated Authorization header',async t=>{
 const raw=datasetManifest();raw.authorization.resourceTokenHeader='x-workspace-resource-token';const f=datasetFixture(t,raw),req=f.request('?id=a','alice','/data/customer');
 req.headers.set('authorization','Bearer '+f.issue('bob'));
 assert.equal((await (await f.service.handle(req)).json()).record.customer_id,'a');
 req.headers.delete('x-workspace-resource-token');await assert.rejects(()=>f.service.handle(req),{status:401});
});
test('source rejects duplicate or oversized records, and does not emit undeclared values',async t=>{
 const f=datasetFixture(t);f.readers.customers.list=async()=>({records:[{customer_id:'a',display_name:'x',owner:'alice'},{customer_id:'a',display_name:'y',owner:'alice'}],nextCursor:null});
 await assert.rejects(()=>f.service.handle(f.request()),{code:'dataset_duplicate_key'});
 const dataset={key:'wide',keyField:'id',fields:[{key:'id',type:'string',required:true},{key:'values',type:'string[]',required:true}]};
 assert.throws(()=>projectDatasetRecord(dataset,{id:'a',values:Array(100).fill('x'.repeat(1000))}),{code:'dataset_record_too_large'});
 assert.throws(()=>projectDatasetRecord(f.manifest.datasets[0],{customer_id:'a',display_name:null}),{code:'dataset_record_invalid'});
});
test('dataset manifests require unique read-only scoped routes and stable typed primary keys',()=>{
 assert.equal(parseWorkspaceAppMcpManifest(datasetManifest()).datasets.length,1);
 const edits=[m=>m.tools[0].readOnly=false,m=>m.tools[0].method='POST',m=>m.tools[0].requiredScopes=[],m=>m.tools[0].requiresConfirmation=true,m=>m.tools[0].inputSchema.additionalProperties=true,m=>m.datasets[0].keyField='missing',m=>m.datasets[0].fields[0].required=false,m=>m.datasets.push(m.datasets[0]),m=>m.datasets[0].getTool=m.datasets[0].listTool,m=>m.datasets[0].fields[0].key='constructor'];
 for(const edit of edits){const m=datasetManifest();edit(m);assert.throws(()=>parseWorkspaceAppMcpManifest(m));}
 const old=datasetManifest();delete old.datasets;assert.equal(Object.hasOwn(parseWorkspaceAppMcpManifest(old),'datasets'),false);
});
