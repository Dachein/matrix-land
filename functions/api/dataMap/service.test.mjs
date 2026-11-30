import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDataMapApi} from './service.ts';
import {HttpError} from '../http.ts';
import {objectRef,parseObjectRef,dataMapSchema} from '../../../src/shared/dataMap.ts';
import {dispatchDataMapRoutes} from './routes.ts';
import {readMapApps} from './api.ts';
function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('alice'),('bob');");
 for(const name of ['0004_improvements.sql','0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0007_ontology_contracts.sql'])sql.exec(readFileSync(new URL('../../../schemas/core/'+name,import.meta.url),'utf8'));
 const db={prepare(query){return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};}};}};}};
 const ctx=(user='alice',query='kind=feedback',modules=['studio','mate'])=>({request:new Request('https://portal.test/api/data-map?'+query),env:{DB:db,WORKSPACE_MODULES_JSON:JSON.stringify(modules)},user});
 const sources=new Map(),calls=[];
 const resolveCurrentUser=async c=>{if(!c.user)throw new HttpError(401,'not_authenticated');return{id:c.user};};
 const api=createDataMapApi({resolveCurrentUser,apps:async(c,path)=>{calls.push(path);const value=sources.get(path);if(value instanceof Error)throw value;if(!value)throw new HttpError(404,'hidden');return value;},run:async(c,ref)=>{calls.push(ref);const value=sources.get('run:'+ref.runId);if(!value)throw new HttpError(404,'hidden');return value;}});
 const signal=(id='signal-one',user='alice',kind='workspace',subject='current')=>sql.prepare('INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,user,id,'Visible feedback '+id,'private body',kind,subject,'2026-11-30');
 const task=(id='task-one',signalId='signal-one',user='alice')=>sql.prepare('INSERT INTO improvement_tasks(id,signal_id,author_user_id,objective,acceptance_criteria,created_at) VALUES(?,?,?,?,?,?)').run(id,signalId,user,'Verify outcome','private criteria','2026-11-30');
 return{sql,db,ctx,sources,calls,api,signal,task,resolveCurrentUser};
}
test('references round-trip all kinds and reject ambiguous or injectable coordinates',()=>{
 for(const value of [{kind:'app',id:'app-a'},{kind:'agent',id:'agent-a'},{kind:'feedback',id:'feedback-a'},{kind:'task',id:'task-a'},{kind:'app_version',parentId:'app-a',id:'v1'},{kind:'agent_version',parentId:'agent-a',id:'v1'},{kind:'run',agentId:'agent-a',parentId:'task-a',id:'run-a'}])assert.deepEqual(parseObjectRef(objectRef(value)),value);
 for(const value of ['ml:v1:app:../secret','ml:v1:app:a:b','ml:v1:run:a:b','ml:v2:app:a','ml:v1:app:a%2fb','https://other.test','ml:v1:unknown:a'])assert.throws(()=>parseObjectRef(value));
 assert.deepEqual(dataMapSchema.actions,['read']);
});
test('feedback and draft discovery is private and does not expose report body or criteria',async t=>{
 const{api,ctx,signal,task}=fixture(t);signal();signal('other','bob');task();const list=await api.list(ctx());assert.equal(list.objects.length,1);assert.equal(list.objects[0].ref,'ml:v1:feedback:signal-one');assert.equal(JSON.stringify(list).includes('private body'),false);
 const tasks=await api.list(ctx('alice','kind=task'));assert.equal(tasks.objects.length,1);assert.equal(JSON.stringify(tasks).includes('private criteria'),false);
 await assert.rejects(()=>api.detail(ctx('bob'),'ml:v1:feedback:signal-one'),{status:404});await assert.rejects(()=>api.list(ctx('')),{status:401});
});
test('core pagination validates cursor ownership and retains deterministic ordering',async t=>{
 const{api,ctx,signal}=fixture(t);for(let n=0;n<53;n++)signal('s-'+String(n).padStart(3,'0'));signal('other','bob');
 const first=await api.list(ctx());assert.equal(first.objects.length,50);const next=await api.list(ctx('alice','kind=feedback&after='+first.nextCursor));assert.equal(next.objects.length,3);assert.equal(next.nextCursor,null);assert.equal(new Set([...first.objects,...next.objects].map(n=>n.ref)).size,53);
 await assert.rejects(()=>api.list(ctx('alice','kind=feedback&after=ml:v1:feedback:other')),{status:404});await assert.rejects(()=>api.list(ctx('alice','kind=feedback&after=ml:v1:app:s-000')),{status:400});
});
test('draft relations resolve in both directions and object modules are checked before source calls',async t=>{
 const{api,ctx,signal,task,calls}=fixture(t);signal();task();const detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.equal(detail.edges[0].kind,'proposes');assert.equal((await api.detail(ctx(),'ml:v1:task:task-one')).neighbors[0].kind,'feedback');
 await assert.rejects(()=>api.list(ctx('alice','kind=app',[])),{status:404});await assert.rejects(()=>api.detail(ctx('alice','',[]),'ml:v1:run:mate-a:task-a:run-a'),{status:404});assert.equal(calls.length,0);
});
test('reporter subject references become edges only after current source authorization',async t=>{
 const{api,ctx,signal,sources}=fixture(t);signal('signal-one','alice','app','app-one');let detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.deepEqual(detail.neighbors,[]);assert.equal(detail.incomplete,false);
 sources.set('/data-map/apps/app-one',{object:{id:'app-one',name:'Visible app',status:'published',secret:'never-return',deployments:[]}});detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.equal(detail.edges[0].kind,'reports_on');assert.equal(JSON.stringify(detail).includes('never-return'),false);
 sources.set('/data-map/apps/app-one',new HttpError(503,'down'));detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.equal(detail.incomplete,true);assert.equal(detail.neighbors.length,0);
 sources.delete('/data-map/apps/app-one');assert.equal((await api.detail(ctx(),'ml:v1:feedback:signal-one')).neighbors.length,0);
});
test('app versions retain parent identity; unrelated deployment coordinates cannot resolve',async t=>{
 const{api,ctx,sources}=fixture(t);const deployment={id:'deploy-one',appId:'app-one',version:'v1',status:'published',secret:'never-return'};
 sources.set('/data-map/apps/app-one',{object:{id:'app-one',name:'App',status:'published'}});sources.set('/data-map/apps/app-one/versions',{objects:[deployment],nextCursor:null});sources.set('/data-map/apps/app-one/versions/deploy-one',{object:deployment});
 const detail=await api.detail(ctx(),'ml:v1:app:app-one');assert.equal(detail.neighbors[0].ref,'ml:v1:app_version:app-one:deploy-one');assert.equal(detail.edges[0].to,detail.object.ref);assert.equal(JSON.stringify(detail).includes('never-return'),false);
 assert.equal((await api.detail(ctx(),detail.neighbors[0].ref)).neighbors[0].kind,'app');await assert.rejects(()=>api.detail(ctx(),'ml:v1:app_version:app-one:other'),{status:404});
 deployment.appId='different-app';await assert.rejects(()=>api.detail(ctx(),'ml:v1:app_version:app-one:deploy-one'),{status:502});
});
test('Agent release projection omits manifests and documents, enforces parent identity and bounds neighbors',async t=>{
 const{api,ctx,sources}=fixture(t);sources.set('/data-map/mates/mate-one',{object:{id:'mate-one',displayName:'Agent',status:'published',draftDocuments:['secret']}});
 const releases=Array.from({length:25},(_,i)=>({id:'release-'+i,mateId:'mate-one',version:i,status:'published',documents:['secret']}));sources.set('/data-map/mates/mate-one/versions',{objects:releases,nextCursor:null});sources.set('/data-map/mates/mate-one/versions/release-0',{object:releases[0]});
 const detail=await api.detail(ctx(),'ml:v1:agent:mate-one');assert.equal(detail.neighbors.length,20);assert.equal(detail.incomplete,true);assert.equal(JSON.stringify(detail).includes('secret'),false);assert.equal((await api.detail(ctx(),'ml:v1:agent_version:mate-one:release-0')).neighbors.length,1);
 releases[0].mateId='other';await assert.rejects(()=>api.detail(ctx(),'ml:v1:agent_version:mate-one:release-0'),{status:502});
});
test('run references recheck Runtime access and connect only currently readable Agents and releases',async t=>{
 const{api,ctx,sources,calls}=fixture(t);sources.set('run:run-one',{id:'run-one',taskId:'task-one',status:'done',releaseId:'release-one',token:'secret'});
 let detail=await api.detail(ctx(),'ml:v1:run:mate-one:task-one:run-one');assert.equal(detail.neighbors.length,0);assert.deepEqual(calls[0],{mateId:'mate-one',taskId:'task-one',runId:'run-one'});assert.equal(JSON.stringify(detail).includes('secret'),false);
 sources.set('/data-map/mates/mate-one',{object:{id:'mate-one',displayName:'Agent'}});detail=await api.detail(ctx(),'ml:v1:run:mate-one:task-one:run-one');assert.equal(detail.edges[0].kind,'executed_by');sources.delete('run:run-one');await assert.rejects(()=>api.detail(ctx(),'ml:v1:run:mate-one:task-one:run-one'),{status:404});
});
test('Agent source association and merge relations preserve permission checks and bounded fanout',async t=>{
 const{api,ctx,signal,sql,sources}=fixture(t);signal();signal('duplicate');sql.prepare('INSERT INTO improvement_merges(id,source_signal_id,target_signal_id,original_target_id,author_user_id,reason,created_at) VALUES(?,?,?,?,?,?,?)').run('merge-one','duplicate','signal-one','signal-one','alice','same issue','2026-11-30');
 sql.prepare('INSERT INTO improvement_sources VALUES(?,?,?,?,?,?,?)').run('source-one','signal-one','alice','agent_run',JSON.stringify({kind:'agent_run',mateId:'mate-one',taskId:'task-one',runId:'run-one'}),'{}','2026-11-30');
 sources.set('run:run-one',{id:'run-one',taskId:'task-one',status:'failed'});let detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.deepEqual(new Set(detail.edges.map(e=>e.kind)),new Set(['merged_into','reports_on']));sources.delete('run:run-one');detail=await api.detail(ctx(),'ml:v1:feedback:signal-one');assert.equal(detail.neighbors.some(n=>n.kind==='run'),false);
});
test('routes require authentication, are read-only and never cache private projections',async t=>{
 const{api,ctx,signal,resolveCurrentUser}=fixture(t);signal();const services={dataMapApi:api,resolveCurrentUser};
 const response=await dispatchDataMapRoutes(ctx(),services,'data-map');assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal((await response.json()).objects.length,1);
 await assert.rejects(()=>dispatchDataMapRoutes(ctx(''),services,'data-map/schema'),{status:401});const post=ctx();post.request=new Request(post.request,{method:'POST'});assert.equal(await dispatchDataMapRoutes(post,services,'data-map'),undefined);
});
test('source transport uses a short-lived read scope, rejects redirects, excessive payloads and upstream errors',async()=>{
 const context={env:{APPS_WORKER_URL:'https://apps.test',APPS_ORG_ID:'org-one',APPS_ORG_SLUG:'org-one'},request:new Request('https://portal.test')};let claims,request;
 const identity={resolveCurrentUser:async()=>({id:'alice',team:'one',role:'member',departmentPath:[]}),signAppsToken:async(env,payload)=>{claims=payload;return 'server-only-token';}};
 const fetcher=async(url,init)=>{request={url:String(url),...init};return Response.json({apps:[]});};
 await readMapApps(context,'/data-map/apps',fetcher,identity);assert.deepEqual(claims.scopes,['apps:apps:read']);assert.equal(claims.sub,'alice');assert.equal(claims.exp-claims.iat,60);assert.equal(request.method,'GET');assert.equal(request.redirect,'error');assert.equal(request.url,'https://apps.test/data-map/apps');
 await readMapApps(context,'/data-map/mates',fetcher,identity);assert.deepEqual(claims.scopes,['apps:mates:read']);
 await assert.rejects(()=>readMapApps(context,'https://evil.test',fetcher,identity),{status:400});await assert.rejects(()=>readMapApps(context,'https://data-map.internal/data-map/apps',fetcher,identity),{status:400});await assert.rejects(()=>readMapApps(context,'/data-map/apps',async()=>{throw Error('redirect');},identity),{status:502});await assert.rejects(()=>readMapApps(context,'/data-map/apps',async()=>new Response('',{status:403}),identity),{status:404});await assert.rejects(()=>readMapApps(context,'/data-map/apps',async()=>new Response('x'.repeat(2*1024*1024+1)),identity),{status:502});
});

test('opaque source cursors pass through and version pagination requires the correct parent',async t=>{
 const{api,ctx,sources,calls}=fixture(t);const token='a'.repeat(64);
 sources.set('/data-map/apps',{objects:[],nextCursor:token});const page=await api.list(ctx('alice','kind=app'));assert.equal(page.objects.length,0);assert.equal(page.nextCursor,'mlc:v1:app:'+token);
 sources.set('/data-map/apps?after='+token,{objects:[{id:'app-one',name:'Application'}],nextCursor:null});assert.equal((await api.list(ctx('alice','kind=app&after='+page.nextCursor))).objects.length,1);
 sources.set('/data-map/apps/app-one/versions',{objects:[{id:'version-one',appId:'app-one',version:'1'}],nextCursor:null});const versions=await api.list(ctx('alice','kind=app_version&parent=ml:v1:app:app-one'));assert.equal(versions.objects[0].ref,'ml:v1:app_version:app-one:version-one');
 await assert.rejects(()=>api.list(ctx('alice','kind=app_version&parent=ml:v1:agent:agent-one')),{status:400});await assert.rejects(()=>api.list(ctx('alice','kind=app&after=mlc:v1:agent:'+token)),{status:400});
});
