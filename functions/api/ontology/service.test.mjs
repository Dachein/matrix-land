import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createOntologyApi} from './service.ts';
import {dispatchOntologyRoutes} from './routes.ts';
import {HttpError} from '../http.ts';
import {ontologyDefinitionSchema,validateOntologyRecord} from '../../../src/shared/ontology.ts';
import {decodeOntologyCursor,encodeOntologyCursor} from './cursor.ts';
import {decodeRecordCursor,encodeRecordCursor} from './recordCursor.ts';
import {createOntologySourceClient} from './sourceApp.ts';
import {datasetFixture} from '../../../sdk/auth/datasets.fixture.mjs';
const definition=()=>({schemaVersion:1,label:'Customer orders',description:'Business contract',sourceAppRef:'ml:v1:app:crm',types:[{key:'customer',label:'Customer',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'customer_id',type:'string',required:true},{key:'name',label:'Name',sourceField:'name',type:'string',required:true},{key:'state',label:'State',sourceField:'state',type:'enum',required:false,values:['active','closed']}]},{key:'order',label:'Order',dataset:'orders',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'id',type:'string',required:true},{key:'customer_id',label:'Customer',sourceField:'customer_id',type:'string',required:true},{key:'amount',label:'Amount',sourceField:'total',type:'number',required:true}]}],relations:[{key:'customer',label:'Customer',fromType:'order',fromProperty:'customer_id',toType:'customer',cardinality:'one'}],actions:[{key:'refund',label:'Request refund',targetType:'order',effect:'write',approval:'required',execution:'unbound',inputs:[{key:'reason',label:'Reason',type:'string',required:true}]}]});
function fixture(t,records){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('alice'),('bob');");sql.exec(readFileSync(new URL('../../../schemas/core/0007_ontology_contracts.sql',import.meta.url),'utf8'));
 let fail=false;const db={prepare(query){return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null},async all(){return{results:sql.prepare(query).all(...args)}},exec(){return sql.prepare(query).run(...args)}}}}},async batch(statements){sql.exec('BEGIN');try{for(const s of statements)s.exec();if(fail)throw Error('injected');sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
 const env={DB:db,APPS_JWT_SECRET:'synthetic-cursor-material-at-least-32-characters',WORKSPACE_MODULES_JSON:'["studio"]'};
 const ctx=(input,options={})=>({env:{...env,...options.env},request:new Request('https://portal.test/api/ontology'+(options.query??''),input?{method:'POST',headers:{'content-type':'application/json','idempotency-key':options.requestKey??'request-0001'},body:JSON.stringify(input)}:{}),user:options.user===null?null:{id:options.user??'alice',role:options.role??'admin'}});
 let allowed=true,unavailable=false;const calls=[];
 const api=createOntologyApi({records,resolveCurrentUser:async c=>{if(!c.user)throw new HttpError(401,'not_authenticated');return c.user},resolveSource:async(c,ref)=>{calls.push(ref);if(unavailable)throw new HttpError(502,'source_unavailable');if(!allowed||c.user.id!=='alice'||ref==='ml:v1:app:hidden')throw new HttpError(404,'hidden');return{};}});
 const publish=(d=definition(),baseVersion=0,options={})=>api.publish(ctx({definition:d,baseVersion,changeNote:options.note??'Initial definition'},options),options.key??'commerce');
 return{sql,db,env,ctx,api,publish,calls,revoke:()=>allowed=false,fail:()=>fail=true,unavailable:()=>unavailable=true};
}
test('version publication is immutable, source-bound, idempotent and preserves version history',async t=>{
 const f=fixture(t);const first=await f.publish();assert.equal(first.revision.version,1);assert.match(first.revision.digest,/^[a-f0-9]{64}$/);assert.equal((await f.publish()).replayed,true);
 const changed=definition();changed.types[0].properties[1].required=false;
 await f.publish(changed,1,{requestKey:'request-0002',note:'Name is optional'});
 const latest=await f.api.detail(f.ctx(), 'commerce'),old=await f.api.detail(f.ctx(undefined,{query:'?version=1'}),'commerce');
 assert.equal(latest.revision.version,2);assert.equal(old.revision.definition.types[0].properties[1].required,true);assert.equal(latest.revision.definition.types[0].properties[1].required,false);assert.equal(latest.history.length,2);assert.notEqual(latest.revision.digest,old.revision.digest);
 assert.throws(()=>f.sql.exec("UPDATE ontology_versions SET change_note='rewrite'"),/immutable/);assert.throws(()=>f.sql.exec('DELETE FROM ontology_versions'),/immutable/);
 await assert.rejects(()=>f.publish(changed,1,{requestKey:'request-0003'}),{status:409});await assert.rejects(()=>f.publish(changed,0),{status:409});
 const moved={...changed,sourceAppRef:'ml:v1:app:another'};await assert.rejects(()=>f.publish(moved,2,{requestKey:'request-0004'}),/ontology_source_immutable/);
});
test('concurrent revisions have one winner and transaction failure leaves no partial model',async t=>{
 const f=fixture(t);const result=await Promise.allSettled([f.publish(),f.publish({...definition(),label:'Changed'},0,{requestKey:'request-racer'})]);assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_versions').get().n,1);assert.equal(f.sql.prepare('SELECT current_version n FROM ontology_models').get().n,1);
 f.fail();await assert.rejects(()=>f.publish(definition(),0,{key:'rollback',requestKey:'request-rollback'}),/injected/);assert.equal(f.sql.prepare("SELECT count(*) n FROM ontology_models WHERE key='rollback'").get().n,0);
});
test('same request key racing across model keys leaves no orphan or additional version',async t=>{
 const f=fixture(t);const result=await Promise.allSettled([f.publish(),f.publish(definition(),0,{key:'another'})]);assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_models').get().n,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_versions').get().n,1);
});
test('only admins publish, while reads and validation recheck source permissions and module access',async t=>{
 const f=fixture(t);await assert.rejects(()=>f.publish(definition(),0,{role:'member'}),{status:403});await assert.rejects(()=>f.api.list(f.ctx(undefined,{user:null})),{status:401});await f.publish();
 assert.equal((await f.api.detail(f.ctx(undefined,{role:'member'}),'commerce')).model.key,'commerce');assert.equal((await f.api.list(f.ctx(undefined,{user:'bob'}))).models.length,0);await assert.rejects(()=>f.api.detail(f.ctx(undefined,{user:'bob'}),'commerce'),{status:404});
 f.revoke();await assert.rejects(()=>f.api.validate(f.ctx({version:1,type:'customer',record:{id:'x',name:'Private'}}),'commerce'),{status:404});await assert.rejects(()=>f.api.detail(f.ctx(),'commerce'),{status:404});await assert.rejects(()=>f.api.list(f.ctx(undefined,{env:{WORKSPACE_MODULES_JSON:'[]'}})),{status:404});
});
test('registry pagination hides inaccessible models, supports empty pages and binds encrypted cursors',async t=>{
 const f=fixture(t);for(let n=0;n<23;n++){const key='model_'+String(n).padStart(2,'0');await f.publish(definition(),0,{key,requestKey:'request-'+key});}
 f.sql.prepare("UPDATE ontology_models SET source_app_ref='ml:v1:app:hidden' WHERE key<'model_20'").run();const page=await f.api.list(f.ctx());assert.equal(page.models.length,0);assert.ok(page.nextCursor);assert.equal(f.calls.filter(v=>v==='ml:v1:app:hidden').length,1);
 const next=await f.api.list(f.ctx(undefined,{query:'?after='+page.nextCursor}));assert.equal(next.models.length,3);assert.equal(next.nextCursor,null);await assert.rejects(()=>f.api.list(f.ctx(undefined,{user:'bob',query:'?after='+page.nextCursor})),{status:400});
 const c=await encodeOntologyCursor(f.env.APPS_JWT_SECRET,'alice','model_19',100);assert.equal(await decodeOntologyCursor(f.env.APPS_JWT_SECRET,'alice',c,101),'model_19');await assert.rejects(()=>decodeOntologyCursor(f.env.APPS_JWT_SECRET,'alice',c,900101),{status:400});await assert.rejects(()=>decodeOntologyCursor(f.env.APPS_JWT_SECRET,'alice',c.slice(0,-5)+'AAAAA',101),{status:400});
 f.unavailable();await assert.rejects(()=>f.api.list(f.ctx()),{status:502});
});
test('history pagination covers more than 20 revisions without mutating old versions',async t=>{
 const f=fixture(t);for(let n=0;n<22;n++)await f.publish({...definition(),description:'Revision '+n},n,{requestKey:'request-revision-'+n,note:'Revision '+n});const first=await f.api.detail(f.ctx(),'commerce');assert.equal(first.history.length,20);const next=await f.api.detail(f.ctx(undefined,{query:'?before='+first.historyBefore}),'commerce');assert.deepEqual(next.history.map(r=>r.version),[2,1]);assert.equal(next.historyBefore,null);
});
test('definition validator rejects invalid keys, enum values, relationship endpoints and executable actions',()=>{
 assert.equal(ontologyDefinitionSchema.safeParse(definition()).success,true);
 const mutate=[d=>d.types.push(d.types[0]),d=>d.types[0].properties[0].required=false,d=>d.types[0].properties[1].sourceField='customer_id',d=>d.types[0].properties[2].values=[],d=>d.types[0].key='constructor',d=>d.relations[0].toType='missing',d=>d.relations[0].cardinality='many',d=>d.actions[0].execution='https://evil.invalid',d=>d.actions[0].approval='none',d=>d.actions[0].script='run()',d=>d.sourceAppRef='ml:v1:agent:crm',d=>d.sourceAppRef='https://other.invalid'];
 for(const edit of mutate){const d=definition();edit(d);assert.equal(ontologyDefinitionSchema.safeParse(d).success,false);}
});
test('record validation uses pinned versions, rejects invalid fields, never stores or echoes input data',async t=>{
 const f=fixture(t);await f.publish();const call=(record,version=1)=>f.api.validate(f.ctx({version,type:'customer',record}),'commerce');assert.equal((await call({id:'a',name:'Private Name',state:'active'})).valid,true);const invalid=await call({id:'',name:99,state:'unknown',extra:'private'});assert.equal(invalid.valid,false);assert.equal(invalid.issues.length,4);assert.equal(JSON.stringify(invalid).includes('private'),false);assert.equal(invalid.mappingVerified,false);assert.equal(invalid.actionsExecutable,false);
 const d=definition();d.types[0].properties[1].required=false;await f.publish(d,1,{requestKey:'request-0002'});assert.equal((await call({id:'a'},1)).valid,false);assert.equal((await call({id:'a'},2)).valid,true);assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_versions').get().n,2);
 const dates={...definition(),types:[{...d.types[0],properties:[{key:'id',label:'ID',type:'string',required:true,sourceField:'id'},{key:'date',label:'Date',type:'date',required:true,sourceField:'date'}]}],relations:[],actions:[]};assert.equal(validateOntologyRecord(dates,'customer',{id:'a',date:'2026-02-30'}).valid,false);assert.equal(validateOntologyRecord(dates,'customer',{id:'a',date:'2024-02-29'}).valid,true);
});
test('HTTP routes enforce mutation shape, size, response cache and no action execution route',async t=>{
 const f=fixture(t);const ctx=f.ctx({baseVersion:0,definition:definition(),changeNote:'Initial'}),services={ontologyApi:f.api};const response=await dispatchOntologyRoutes(ctx,services,'ontology/commerce/versions');assert.equal(response.status,201);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal((await dispatchOntologyRoutes(f.ctx({baseVersion:0,definition:definition(),changeNote:'Initial'}),services,'ontology/commerce/versions')).status,200);
 await assert.rejects(()=>f.api.publish(f.ctx({baseVersion:1,definition:definition(),changeNote:'x',actor:'bob'},{requestKey:'request-0002'}),'commerce'),{status:400});await assert.rejects(()=>f.api.publish(f.ctx({definition:'x'.repeat(70000)}),'large'),{status:413});assert.equal(await dispatchOntologyRoutes(f.ctx({}),services,'ontology/commerce/execute'),undefined);
});

function boundDefinition(source){return {schemaVersion:1,label:'Customers',description:'Live source',sourceAppRef:'ml:v1:app:crm',sourceBinding:{...source.binding},types:[{key:'customer',label:'Customer',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'customer_id',type:'string',required:true},{key:'name',label:'Name',sourceField:'display_name',type:'string',required:true}]}],relations:[],actions:[]};}
function recordsFixture(t){
 const source=datasetFixture(t),records=createOntologySourceClient({fetch:source.fetcher,identity:async c=>({id:c.user.id}),signAppsToken:async()=> 'fixture-apps-token'}),f=fixture(t,records);
 Object.assign(f.env,{APPS_ORG_ID:'org',APPS_WORKER_URL:'https://apps.test',AUTH_WORKER_URL:'https://auth.test',PORTAL_AUTH_SERVICE_TOKEN:'fixture-service'});
 return {...f,source};
}
test('bound model publishes against live source and maps real SQLite records via SDK authorization',async t=>{
 const f=recordsFixture(t);await f.publish(boundDefinition(f.source));
 const catalog=await dispatchOntologyRoutes(f.ctx(undefined,{query:'?app=ml:v1:app:crm'}),{ontologyApi:f.api},'ontology/sources/catalog');assert.equal((await catalog.json()).datasets.length,1);
 const response=await dispatchOntologyRoutes(f.ctx(undefined,{query:'?version=1&type=customer&limit=1'}),{ontologyApi:f.api},'ontology/commerce/records');assert.equal(response.headers.get('cache-control'),'private, no-store');
 const first=await response.json();assert.deepEqual(first.records,[{id:'a',name:'Alice customer'}]);assert.equal(first.mappingVerified,true);assert.equal(first.relationshipsVerified,false);assert.equal(first.actionsExecutable,false);
 const second=await f.api.records(f.ctx(undefined,{query:'?version=1&type=customer&limit=1&after='+first.nextCursor}),'commerce');assert.deepEqual(second.records,[]);assert.ok(second.nextCursor);
 const third=await f.api.records(f.ctx(undefined,{query:'?version=1&type=customer&limit=1&after='+second.nextCursor}),'commerce');assert.deepEqual(third.records,[{id:'c',name:'Second Alice customer'}]);assert.equal(third.nextCursor,null);
 const detail=await f.api.records(f.ctx(undefined,{query:'?version=1&type=customer&id=c'}),'commerce');assert.deepEqual(detail.record,{id:'c',name:'Second Alice customer'});assert.equal(Object.hasOwn(detail,'records'),false);
 await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:'?version=1&type=customer&id=b'}),'commerce'),{status:404});
 // Model management access remains granted, but no longer grants business data.
 f.source.denied.add('alice');assert.equal((await f.api.detail(f.ctx(),'commerce')).model.key,'commerce');await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:'?version=1&type=customer'}),'commerce'),{status:404});
});
test('binding publication rejects incompatible fields without writing a partial version',async t=>{
 const f=recordsFixture(t),edits=[d=>d.sourceBinding.deploymentId='old',d=>d.types[0].properties[1].sourceField='secret',d=>d.types[0].properties[1].type='number',d=>{d.types[0].properties[0].sourceField='display_name';d.types[0].properties[1].sourceField='customer_id';}];
 for(const edit of edits){const d=boundDefinition(f.source);edit(d);await assert.rejects(()=>f.publish(d),{status:409});assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_models').get().n,0);}
 const d=boundDefinition(f.source);await f.publish(d);f.source.binding.deploymentId='deploy-new';
 assert.equal((await f.publish(d)).replayed,true); // Historical metadata acknowledgement is still safe.
 await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:'?version=1&type=customer'}),'commerce'),{status:409});
 await assert.rejects(()=>f.publish(d,1,{requestKey:'request-new-binding'}),{status:409});assert.equal(f.sql.prepare('SELECT count(*) n FROM ontology_versions').get().n,1);
});
test('record cursors cannot cross models, revisions, users or expiry; unbound definitions cannot query data',async t=>{
 const f=recordsFixture(t),d=boundDefinition(f.source);await f.publish(d);const first=await f.api.records(f.ctx(undefined,{query:'?version=1&type=customer&limit=1'}),'commerce');
 await f.publish({...d,label:'Updated'},1,{requestKey:'request-version-two'});await f.publish(d,0,{key:'another',requestKey:'request-model-two'});
 for(const [key,version] of [['commerce',2],['another',1]])await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:`?version=${version}&type=customer&after=${first.nextCursor}`}),key),{status:400});
 const secret=f.env.APPS_JWT_SECRET,c=await encodeRecordCursor(secret,'alice-model-v1','source_cursor',100);
 assert.equal(await decodeRecordCursor(secret,'alice-model-v1',c,101),'source_cursor');
 for(const [binding,now] of [['bob-model-v1',101],['alice-model-v1',900101]])await assert.rejects(()=>decodeRecordCursor(secret,binding,c,now),{status:400});
 for(const query of ['?type=customer','?version=1&type=customer&after=','?version=1&type=customer&id=a&limit=1','?version=1&type=customer&limit=0','?version=1&type=customer&type=order','?version=1&type=customer&sql=x'])await assert.rejects(()=>f.api.records(f.ctx(undefined,{query}),'commerce'),{status:400});
 await f.publish(definition(),0,{key:'unbound',requestKey:'request-unbound'});await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:'?version=1&type=customer'}),'unbound'),{status:409});
 f.revoke();await assert.rejects(()=>f.api.records(f.ctx(undefined,{query:'?version=1&type=customer'}),'commerce'),{status:404});
});
