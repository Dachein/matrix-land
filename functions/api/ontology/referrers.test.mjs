import test from 'node:test';
import assert from 'node:assert/strict';
import {relationshipFixture} from './relationships.fixture.mjs';
import {dispatchOntologyRoutes} from './routes.ts';
import {followReferringRecord} from '../../../src/portal/ontology/recordGraph.ts';

const target={version:'1',type:'account',id:'target_5'};
const source={source:'crm_model',sourceVersion:'1',relation:'accounts'};
const records=(f,params={},user='alice')=>f.api.referrers(f.context({...target,...source,...params},user),'accounts_model');
const incoming=(f,params={},user='alice')=>f.api.incoming(f.context({...target,...params},user),'accounts_model');

function addNonMatches(f) {
 for(let i=0;i<10;i++)f.crm.sql.prepare('INSERT INTO customers VALUES(?,?,?,?)').run('00'+i,'Non-matching candidate','alice','private');
}

test('reverse lookup matches only exact visible references on one bounded source page',async t=>{
 const f=await relationshipFixture(t);addNonMatches(f);
 f.references.set('b',['target_5']); // Another user owns it.
 const first=await records(f);
 assert.deepEqual(first.records,[]);assert.ok(first.nextCursor);
 const second=await records(f,{after:first.nextCursor});
 assert.equal(second.nextCursor,null);
 assert.deepEqual(second.records.map(row=>row.id),['a']);
 assert.equal(second.anchor.id,'target_5');
 assert.equal(second.referrer.modelKey,'crm_model');
 assert.equal(second.verification,'returned-referring-records-only');assert.equal(second.actionsExecutable,false);
 assert.doesNotMatch(JSON.stringify(second),/Non-matching candidate|private A|Bob customer/);
 assert.equal(f.crm.calls.filter(call=>new URL(call.url).pathname==='/data/customers').length,2);
 assert.ok(f.crm.calls.filter(call=>new URL(call.url).pathname==='/data/customers').every(call=>new URL(call.url).searchParams.get('limit')==='10'));
 const anchor={modelKey:second.anchor.modelKey,version:1,digest:second.anchor.digest,typeKey:'account',id:'target_5'};
 assert.equal(followReferringRecord(second,anchor,'accounts',second.referrer,'a').modelKey,'crm_model');
 f.references.set('a',['target_50']);
 const latest=await records(f,{after:first.nextCursor});
 assert.deepEqual(latest.records,[]);
 assert.throws(()=>followReferringRecord(latest,anchor,'accounts',second.referrer,'a'),{status:409});
});

test('incoming discovery keeps versions fixed and includes same-model relationships',async t=>{
 const f=await relationshipFixture(t);
 const destination=await f.publish('accounts_model',{...f.target,label:'Accounts newest'},1);
 const newOrigin=structuredClone(f.origin);
 newOrigin.relations[0].targetModel.version=2;
 await f.publish('crm_model',newOrigin,1);
 const older=await incoming(f);
 assert.deepEqual(older.dependents.map(row=>[row.modelKey,row.version,row.isCurrent]),[['crm_model',1,false]]);
 const newer=await incoming(f,{version:'2'});
 assert.equal(newer.anchor.digest,destination.revision.digest);
 assert.deepEqual(newer.dependents.map(row=>[row.modelKey,row.version,row.isCurrent]),[['crm_model',2,true]]);
 await assert.rejects(records(f,{sourceVersion:'2'}),{status:400,message:'ontology_relation_target_invalid'});
 await assert.rejects(records(f,{relation:'local'}),{status:400,message:'ontology_relation_target_invalid'});
 const self={version:'1',type:'customer',id:'a'};
 const local=await f.api.incoming(f.context(self),'crm_model');
 assert.deepEqual(local.local.relations.map(row=>row.key),['local']);
 const reference=await f.api.referrers(f.context({...self,...source,relation:'local'}),'crm_model');
 assert.deepEqual(reference.records.map(row=>row.id),['a']);
});

test('reverse reads recheck both endpoints and cursors bind the user, target and relation',async t=>{
 const f=await relationshipFixture(t);addNonMatches(f);
 const first=await records(f);
 const cursor=first.nextCursor;
 await assert.rejects(records(f,{id:'target_6',after:cursor}),{status:400});
 f.accounts.readers.customers.canRead=async()=>true;
 await assert.rejects(records(f,{after:cursor},'bob'),{status:400});
 await assert.rejects(records(f,{after:cursor.slice(0,-8)+'tampered'}),{status:400});
 await assert.rejects(incoming(f,{after:cursor}),{status:400});
 f.deniedModels.add('ml:v1:app:crm');
 assert.deepEqual((await incoming(f)).dependents,[]);
 await assert.rejects(records(f,{after:cursor}),{status:404});
 f.deniedModels.clear();
 f.accounts.readers.customers.canRead=async()=>false;
 const queryCount=f.crm.queryCount();
 await assert.rejects(incoming(f),{status:404});
 await assert.rejects(records(f),{status:404});
 assert.equal(f.crm.queryCount(),queryCount);
});

test('a changed deployment invalidates reverse reads at either endpoint',async t=>{
 const f=await relationshipFixture(t);
 f.crm.binding.deploymentId='different-source';
 await assert.rejects(records(f),{status:409,message:'ontology_source_version_changed'});
 f.accounts.binding.deploymentId='different-target';
 await assert.rejects(incoming(f),{status:409,message:'ontology_source_version_changed'});
});

test('incoming candidate pages use a record-bound cursor separate from model dependencies',async t=>{
 const f=await relationshipFixture(t);
 for(let i=0;i<11;i++)await f.publish('additional_'+String(i).padStart(2,'0'),f.origin);
 const first=await incoming(f);
 assert.equal(first.dependents.length,10);assert.ok(first.nextCursor);
 const second=await incoming(f,{after:first.nextCursor});
 assert.equal(second.dependents.length,2);assert.equal(second.nextCursor,null);
 await assert.rejects(incoming(f,{after:first.nextCursor,id:'target_6'}),{status:400});
 await assert.rejects(f.api.dependents(f.context({version:'1',after:first.nextCursor}),'accounts_model'),{status:400});
});

test('new routes are read-only, private and reject arbitrary filters or source URLs',async t=>{
 const f=await relationshipFixture(t),path='ontology/accounts_model/',services={ontologyApi:f.api};
 const response=await dispatchOntologyRoutes(f.context(target),services,path+'incoming');
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.equal((await response.json()).anchor.id,'target_5');
 await assert.rejects(dispatchOntologyRoutes(f.context(target,''),services,path+'incoming'),{status:401});
 assert.equal(await dispatchOntologyRoutes(f.context({},'alice',{}),services,path+'referrers'),undefined);
 for(const params of [{source:'https://other.invalid'},{version:'1e0'},{sourceVersion:'0'},{targetUrl:'https://other.invalid'},{limit:'50'}]){
  await assert.rejects(records(f,params),{status:400});
 }
});
