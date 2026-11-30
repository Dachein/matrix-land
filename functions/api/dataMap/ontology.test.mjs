import test from 'node:test';import assert from 'node:assert/strict';
import {ontologyMapFixture} from './ontology.fixture.mjs';
import {objectRef,parseObjectRef} from '../../../src/shared/dataMap.ts';

test('business model coordinates are canonical and cannot alias versions or malformed model keys',()=>{
 for(const reference of [{kind:'ontology_model',id:'crm_model'},{kind:'ontology_version',parentId:'crm_model',id:'1'}])assert.deepEqual(parseObjectRef(objectRef(reference)),reference);
 for(const reference of ['ml:v1:ontology_model:constructor','ml:v1:ontology_model:Upper','ml:v1:ontology_version:crm_model:0','ml:v1:ontology_version:crm_model:01','ml:v1:ontology_version:crm_model:100001','ml:v1:ontology_version:crm_model:1:extra'])assert.throws(()=>parseObjectRef(reference));
});
test('map connects Apps, models and pinned cross-model versions without returning contracts or business rows',async t=>{
 const f=await ontologyMapFixture(t),before=[f.crm.queryCount(),f.accounts.queryCount()];
 await f.publish('accounts_model',{...f.target,label:'Accounts latest'},1);
 const app=await f.map.detail(f.ctx(),'ml:v1:app:crm');assert.ok(app.edges.some(e=>e.from==='ml:v1:ontology_model:crm_model'&&e.kind==='sourced_from'));assert.equal(app.incomplete,false);
 const model=await f.map.detail(f.ctx(),'ml:v1:ontology_model:crm_model');assert.ok(model.edges.some(e=>e.kind==='current_version'&&e.to==='ml:v1:ontology_version:crm_model:1'));
 const version=await f.map.detail(f.ctx(),'ml:v1:ontology_version:crm_model:1');const pinned=version.neighbors.find(n=>n.ref==='ml:v1:ontology_version:accounts_model:1');assert.equal(pinned.title,'Accounts model · v1');assert.equal(pinned.source,'core');assert.ok(version.edges.some(e=>e.kind==='references_model'&&e.to===pinned.ref));
 assert.equal(JSON.stringify(version).includes('definition'),false);assert.equal(JSON.stringify(version).includes('related_ids'),false);assert.equal(JSON.stringify(version).includes('Account 5'),false);assert.deepEqual([f.crm.queryCount(),f.accounts.queryCount()],before);
 const target=await f.map.detail(f.ctx(),pinned.ref);assert.ok(target.neighbors.some(n=>n.ref==='ml:v1:app:accounts'));assert.equal((await f.map.list(f.ctx({kind:'ontology_model',parent:'ml:v1:app:crm'}))).objects[0].ref,'ml:v1:ontology_model:crm_model');
});
test('model catalog continues through hidden pages and binds cursors to user, parent and kind',async t=>{
 const f=await ontologyMapFixture(t);for(let i=0;i<25;i++)f.seed('a_hidden_'+String(i).padStart(2,'0'),f.target);
 f.deniedModels.add('ml:v1:app:accounts');const first=await f.map.list(f.ctx({kind:'ontology_model'}));assert.deepEqual(first.objects,[]);assert.ok(first.nextCursor);assert.equal(first.nextCursor.includes('a_hidden'),false);
 const second=await f.map.list(f.ctx({kind:'ontology_model',after:first.nextCursor}));assert.deepEqual(second.objects.map(n=>n.ref),['ml:v1:ontology_model:crm_model']);assert.equal(second.nextCursor,null);
 for(const params of [{kind:'ontology_model',parent:'ml:v1:app:crm'},{kind:'ontology_version',parent:'ml:v1:ontology_model:crm_model'}])await assert.rejects(()=>f.map.list(f.ctx({...params,after:first.nextCursor})),{status:400});
 await assert.rejects(()=>f.map.list(f.ctx({kind:'ontology_model',after:first.nextCursor},'bob')),{status:400});
});
test('model history paginates beyond fifty revisions and every page rechecks source access',async t=>{
 const f=await ontologyMapFixture(t);for(let version=2;version<=52;version++)f.seed('crm_model',{...f.origin,label:'CRM revision '+version},version);
 const params={kind:'ontology_version',parent:'ml:v1:ontology_model:crm_model'},first=await f.map.list(f.ctx(params));assert.equal(first.objects.length,50);assert.equal(first.objects[0].ref,'ml:v1:ontology_version:crm_model:52');
 const second=await f.map.list(f.ctx({...params,after:first.nextCursor}));assert.deepEqual(second.objects.map(n=>n.ref),['ml:v1:ontology_version:crm_model:2','ml:v1:ontology_version:crm_model:1']);assert.equal(second.nextCursor,null);
 f.deniedModels.add('ml:v1:app:crm');await assert.rejects(()=>f.map.list(f.ctx({...params,after:first.nextCursor})),{status:404});await assert.rejects(()=>f.map.detail(f.ctx(),'ml:v1:ontology_version:crm_model:1'),{status:404});
});
test('revoked target models disappear and map-only authorization never expands into model metadata',async t=>{
 const f=await ontologyMapFixture(t);f.deniedModels.add('ml:v1:app:accounts');const detail=await f.map.detail(f.ctx(),'ml:v1:ontology_version:crm_model:1');assert.equal(detail.neighbors.some(n=>n.ref.includes('accounts')),false);assert.equal(detail.incomplete,false);
 assert.deepEqual((await f.metadataOnly.detail(f.ctx(),'ml:v1:app:crm')).neighbors,[]);
 for(const query of [{kind:'ontology_model'},{kind:'ontology_version',parent:'ml:v1:ontology_model:crm_model'}])await assert.rejects(()=>f.metadataOnly.list(f.ctx(query)),{status:403});await assert.rejects(()=>f.metadataOnly.detail(f.ctx(),'ml:v1:ontology_model:crm_model'),{status:403});
 await assert.rejects(()=>f.map.list(f.ctx({kind:'ontology_model'},null)),{status:401});const disabled=f.ctx({kind:'ontology_model'});disabled.env={...disabled.env,WORKSPACE_MODULES_JSON:'[]'};await assert.rejects(()=>f.map.list(disabled),{status:404});
});
test('model graph fanout is bounded and invalid parents or duplicate inputs are rejected',async t=>{
 const f=await ontologyMapFixture(t),relations=[];for(let i=0;i<12;i++){const key='target_'+i;f.seed(key,f.target);relations.push({...f.origin.relations[0],key:'edge_'+i,targetModel:{key,version:1}});}
 f.seed('fanout',{...f.origin,relations});const result=await f.map.detail(f.ctx(),'ml:v1:ontology_version:fanout:1');assert.equal(result.edges.filter(e=>e.kind==='references_model').length,10);assert.equal(result.incomplete,true);
 for(const params of [{kind:'ontology_version'},{kind:'ontology_version',parent:'ml:v1:app:crm'},{kind:'ontology_model',parent:'ml:v1:agent:agent'},{kind:'ontology_model',url:'https://other.test'}])await assert.rejects(()=>f.map.list(f.ctx(params)),{status:400});
 const duplicate=f.ctx();duplicate.request=new Request('https://portal.test/api/data-map?kind=ontology_model&kind=app');await assert.rejects(()=>f.map.list(duplicate),{status:400});
});

test('model version graph shows incoming pins only from authorized sources',async t=>{
 const f=await ontologyMapFixture(t);
 const target='ml:v1:ontology_version:accounts_model:1';
 const source='ml:v1:ontology_version:crm_model:1';
 const view=await f.map.detail(f.ctx(),target);
 assert.ok(view.edges.some(edge=>edge.kind==='references_model'&&edge.from===source&&edge.to===target));
 f.deniedModels.add('ml:v1:app:crm');
 const revoked=await f.map.detail(f.ctx(),target);
 assert.equal(revoked.neighbors.some(node=>node.ref===source),false);
 assert.equal(revoked.edges.some(edge=>edge.from===source),false);
});
