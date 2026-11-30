import test from 'node:test';
import assert from 'node:assert/strict';
import {relationshipFixture} from './relationships.fixture.mjs';
import {dispatchOntologyRoutes} from './routes.ts';
import {ontologyDefinitionSchema} from '../../../src/shared/ontology.ts';

test('cross-App relationship traversal pages through inaccessible references using two real SDK/SQLite sources',async t=>{
 const f=await relationshipFixture(t),before=f.accounts.queryCount();
 const first=await f.read();assert.equal(f.accounts.queryCount()-before,5);assert.deepEqual(first.records,[]);assert.ok(first.nextCursor);assert.equal(first.verification,'returned-target-records-only');assert.equal(first.actionsExecutable,false);
 assert.equal(JSON.stringify(first).includes('target_0'),false);
 const second=await f.read({after:first.nextCursor});assert.deepEqual(second.records.map(r=>r.id),['target_5','target_6','target_7']);assert.equal(second.nextCursor,null);assert.equal(second.target.modelKey,'accounts_model');assert.equal(second.target.version,1);
 assert.equal(JSON.stringify(second).includes('hidden field'),false);
 const local=await f.read({relation:'local'});assert.equal(local.target.modelKey,'crm_model');assert.equal(local.records[0].id,'a');assert.equal(local.nextCursor,null);
 const response=await dispatchOntologyRoutes(f.context({version:'1',relation:'accounts',id:'a'}),{ontologyApi:f.api},'ontology/crm_model/related');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('target model versions stay pinned and publication validates remote type, source binding and visibility',async t=>{
 const f=await relationshipFixture(t);const changed=structuredClone(f.target);changed.types[0].properties[1].key='renamed';await f.publish('accounts_model',changed,1);
 const first=await f.read(),second=await f.read({after:first.nextCursor});assert.equal(second.target.version,1);assert.equal(second.records[0].name,'Account 5');assert.equal(second.records[0].renamed,undefined);
 for(const edit of [d=>d.relations[0].toType='missing',d=>d.relations[0].targetModel.version=99,d=>d.relations[0].targetModel.key='missing']){const invalid=structuredClone(f.origin);edit(invalid);await assert.rejects(()=>f.publish('invalid',invalid));assert.equal(f.db.database.prepare("SELECT count(*) n FROM ontology_models WHERE key='invalid'").get().n,0);}
 const unbound=structuredClone(f.target);delete unbound.sourceBinding;await f.publish('unbound_model',unbound);const invalid=structuredClone(f.origin);invalid.relations[0].targetModel.key='unbound_model';await assert.rejects(()=>f.publish('invalid',invalid),{status:409});
 f.deniedModels.add('ml:v1:app:accounts');await assert.rejects(()=>f.publish('denied',f.origin),{status:404});
 const bad=structuredClone(f.origin);bad.relations[0].targetModel.version=0;assert.equal(ontologyDefinitionSchema.safeParse(bad).success,false);
});
test('source and target authorization are checked again for each page, including empty relationships',async t=>{
 const f=await relationshipFixture(t);const first=await f.read();
 f.accounts.denied.add('alice');await assert.rejects(()=>f.read({after:first.nextCursor}),{status:404});f.accounts.denied.clear();
 f.crm.denied.add('alice');await assert.rejects(()=>f.read(),{status:404});f.crm.denied.clear();
 f.deniedModels.add('ml:v1:app:accounts');await assert.rejects(()=>f.read(),{status:404});f.deniedModels.clear();
 await assert.rejects(()=>f.read({},null),{status:401});
 await assert.rejects(()=>f.read({id:'b'}),{status:404});
 f.references.set('a',[]);f.accounts.denied.add('alice');await assert.rejects(()=>f.read(),{status:404});f.accounts.denied.clear();assert.deepEqual((await f.read()).records,[]);
});
test('relationship cursors bind identity, source record, references, relation and model revision',async t=>{
 const f=await relationshipFixture(t),first=await f.read();
 for(const params of [{id:'c'},{relation:'local'}])await assert.rejects(()=>f.read({...params,after:first.nextCursor}),{status:400});
 f.crm.sql.prepare("UPDATE customers SET owner='bob' WHERE customer_id='a'").run();await assert.rejects(()=>f.read({after:first.nextCursor},'bob'),{status:400});f.crm.sql.prepare("UPDATE customers SET owner='alice' WHERE customer_id='a'").run();
 f.references.set('a',['target_5']);await assert.rejects(()=>f.read({after:first.nextCursor}),{status:400});
 f.references.set('a',['target_0','target_1','target_2','target_3','target_4','target_5','target_6','target_7','target_7']);
 const changed=structuredClone(f.origin);changed.label='CRM revision 2';await f.publish('crm_model',changed,1);await assert.rejects(()=>f.read({version:'2',after:first.nextCursor}),{status:400});
 const tampered=first.nextCursor.slice(0,20)+(first.nextCursor[20]==='A'?'B':'A')+first.nextCursor.slice(21);await assert.rejects(()=>f.read({after:tampered}),{status:400});
});
test('relation traversal rejects source drift, invalid references, target outages and caller overrides',async t=>{
 const f=await relationshipFixture(t);f.accounts.binding.deploymentId='changed';await assert.rejects(()=>f.read(),{status:409});f.accounts.binding.deploymentId='deploy-one';
 f.references.set('a',['x'.repeat(257)]);await assert.rejects(()=>f.read(),{status:502});f.references.set('a',['target_5']);
 const get=f.accounts.readers.customers.get;f.accounts.readers.customers.get=async()=>{throw Error('outage');};await assert.rejects(()=>f.read(),{status:502});f.accounts.readers.customers.get=get;
 for(const params of [{targetModel:'another'},{url:'https://other.test'},{id:''},{relation:'missing'},{after:''},{version:'0'}])await assert.rejects(()=>f.read(params),{status:400});
});
