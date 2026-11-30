import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { TestD1 } from '../../../tests/integrations/fixtures.mjs';
import { createImprovementsApi } from './service.ts';
import { createImprovementDeliveriesApi } from './deliveries.ts';
import { createImprovementVerificationApi } from './verification.ts';
import { executeVerificationRequest } from '../../../workers/mcp/src/verification/requests.ts';
import { createImprovementReleaseObservationsApi } from './releaseObservations.ts';
import { readAppReleaseEvidence } from './releaseSource.ts';
import { readPortalReleaseEvidence } from './portalReleaseSource.ts';
import { portalReleaseMarkerPath } from '../../../src/shared/portalRelease.ts';
import { dispatchImprovementRoutes } from './routes.ts';
import { HttpError } from '../http.ts';
import { createDataMapApi } from '../dataMap/service.ts';
import { readMapApps } from '../dataMap/api.ts';
import { dispatchDataMapRoutes } from '../dataMap/routes.ts';
import { objectRef } from '../../../src/shared/dataMap.ts';
import { signAppsToken } from '../appsProxy/tokenSigner.ts';
import { callPublicMcpTool } from '../../../workers/mcp/src/tools.ts';
import { handleWorkspaceMcpWorkerRequest } from '../../../workers/mcp/src/worker.ts';
import { signMcpAccessToken } from '../../../workers/auth/src/token.ts';
import {recurrenceIndex} from './releaseRecurrences.ts';
import {createImprovementExecutionsApi} from './executions.ts';
import {defaultTaskExecutionLimits} from '../../../src/shared/taskExecution.ts';
import {createTask, readTask} from '../../../workers/mate/src/storage.ts';
import {executeConfiguredTask} from '../../../workers/mate/src/taskExecutor.ts';
import {taskModelStream} from '../../../workers/mate/src/taskAgentTestModel.mjs';
import {executeConversationWorkspacePassRead} from '../../../workers/mate/src/workspacePassMcpExecutor.ts';
import {listRuntimeWorkspacePassTools} from '../../../workers/mate/src/workspacePassMcpClient.ts';

const bundle = await build({entryPoints:['workers/apps/src/worker.ts'],bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});
const {handleAppsWorkerRequest} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const timestamp='2026-11-30T10:00:00Z';
const digest='a'.repeat(64);
const report={summary:'Fixed the Studio inbox',checks:[{criterion:'Inbox loads',outcome:'passed',evidence:'Dispatcher regression passes'}],artifacts:[]};

async function fixture(t) {
  const core=new TestD1('schemas/core/0004_improvements.sql'), apps=new TestD1('schemas/apps/0001_initial.sql');
  t.after(()=>{core.database.close();apps.database.close();});
  core.database.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active');INSERT INTO users(id) VALUES('alice'),('bob');");
  for(const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0012_improvement_verifications.sql','0016_improvement_release_observations.sql','0017_release_observation_map_index.sql','0019_improvement_release_follow_ups.sql','0020_portal_release_receipts.sql','0021_improvement_release_recurrences.sql']){
    core.database.exec(readFileSync('schemas/core/'+file,'utf8'));
  }
  for(const appId of ['studio','other']){
    apps.database.prepare(`INSERT INTO apps_apps(id,org_id,org_slug,owner_user_id,name,code,slug,type,status,visibility,data_service_id,created_at,updated_at)
     VALUES(?,'org','org','alice',?,?,?,'web','published','private',?,?,?)`).run(appId,appId,appId,appId,appId,timestamp,timestamp);
  }
  const deployment=(id, app='studio', status='published', version='1.2.0')=>apps.database.prepare(`
    INSERT INTO apps_deployments(id,app_id,environment,version,status,url,release_notes,created_by,created_at)
    VALUES(?,?,'production',?,?,'https://internal.example.test/private','never-return','alice',?)`).run(id,app,version,status,timestamp);
  deployment('dp-live');deployment('dp-preview','studio','ready','1.3.0');deployment('dp-other','other');
  apps.database.prepare(`INSERT INTO apps_app_source_versions(id,app_id,environment,version,deployment_id,artifact_key,artifact_sha256,created_by,created_at)
    VALUES('source','studio','production','1.2.0','dp-live','never-return-secret',?,'alice',?)`).run(digest,timestamp);
  const env={DB:core,APPS_DB:apps,APPS_WORKER_URL:'https://apps.test',APPS_ORG_ID:'org',APPS_BASE_DOMAIN:'example.invalid',PLATFORM_MCP_URL:'https://apps.test',APPS_JWT_SECRET:'synthetic-apps-release-evidence-secret',WORKSPACE_MODULES_JSON:'["studio"]'};
  const resolveCurrentUser=async context=>{
    if(!context.user)throw new HttpError(401,'not_authenticated');
    return {id:context.user,role:'member',team:'org',name:context.user,email:context.user+'@test.invalid'};
  };
  const improvements=createImprovementsApi({resolveCurrentUser});
  const deliveries=createImprovementDeliveriesApi({resolveCurrentUser});
  const api=createImprovementReleaseObservationsApi({resolveCurrentUser,readRelease:readAppReleaseEvidence});
  const dataMapApi=createDataMapApi({resolveCurrentUser,
    apps:(context,path)=>readMapApps(context,path,fetch,{resolveCurrentUser,signAppsToken}),
    allowImprovementEvidence:true,
    readRelease:readAppReleaseEvidence,
    readPortalRelease:readPortalReleaseEvidence,
    run:async()=>{throw new Error('unexpected runtime read');}
  });
  const ctx=(input,{key=crypto.randomUUID(),user='alice',query='',headers={}}={})=>({
    env,user,request:new Request('https://portal.test/api/improvements'+query,{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':key,...headers},...(input?{body:JSON.stringify(input)}:{})})
  });
  const signal=(await improvements.create(ctx({title:'Studio inbox',description:'After the release verify the empty state.',subjectType:'app',subjectId:'studio'}))).signal;
  await improvements.propose(ctx({objective:'Restore inbox',acceptanceCriteria:'Empty inbox loads'}), signal.id);
  const submitted=await deliveries.submit(ctx({baseRevision:0,report}),signal.id);
  const reviews=(decision,baseRevision)=>deliveries.review(ctx({decision,baseRevision,deliveryId:submitted.eventId,reason:'Reviewed evidence',confirmed:true}),signal.id);
  const reads=[];
  let beforeRead;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const request=new Request(url,init);
    reads.push(request);
    assert.equal(request.method,'GET');assert.equal(request.redirect,'error');
    await beforeRead?.();
    return handleAppsWorkerRequest(request,env,{waitUntil(){}});
  });
  const payload=acceptanceId=>({acceptanceId,deploymentId:'dp-live',outcome:'improved',evidence:'Empty inbox opened twice after the release.'});
  return {core,apps,env,api,dataMapApi,improvements,deliveries,resolveCurrentUser,ctx,signal,reads,reviews,payload,submitted,beforeRead:callback=>{beforeRead=callback}};
}

test('the map traces accepted feedback and the task in both directions to the exact released deployment',async t=>{
  const f=await fixture(t),acceptance=await f.reviews('accepted',1);
  const receipt=await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const observation=objectRef({kind:'release_observation',id:receipt.id});
  const feedback=objectRef({kind:'feedback',id:f.signal.id});
  const release=objectRef({kind:'app_version',parentId:'studio',id:'dp-live'});
  const replacement=objectRef({kind:'app_version',parentId:'studio',id:'dp-preview'});
  f.apps.database.exec("UPDATE apps_deployments SET status='superseded' WHERE id='dp-live'; UPDATE apps_deployments SET status='published' WHERE id='dp-preview'");
  const detail=async (ref,user='alice')=>{
    const requestContext=f.ctx(undefined,{user,query:'?'+new URLSearchParams({ref})});
    const response=await dispatchDataMapRoutes(requestContext,f,'data-map/object');
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    return response.json();
  };
  const record=await detail(observation);
  const task=record.neighbors.find(item=>item.kind==='task').ref;
  const observationEdge={from:observation,to:release,kind:'observes_release'};
  assert.deepEqual(record.edges,[{from:feedback,to:observation,kind:'has_observation'},{from:task,to:observation,kind:'has_observation'},observationEdge,
    {from:observation,to:objectRef({kind:'improvement_acceptance',id:acceptance.eventId}),kind:'uses_acceptance'}]);
  assert.deepEqual(Object.keys(record.object).sort(),['kind','observedAt','ref','source','status','title']);
  assert.equal(record.object.status,'improved');
  assert.equal(record.object.title,'1.2.0');
  assert.equal(record.neighbors.find(item=>item.ref===release).status,'superseded');
  assert.equal((await detail(feedback)).edges.some(edge=>edge.to===observation),true);
  assert.equal((await detail(task)).edges.some(edge=>edge.to===observation),true);
  assert.deepEqual((await detail(release)).edges.find(edge=>edge.kind==='observes_release'),observationEdge);
  assert.equal((await detail(replacement)).neighbors.some(node=>node.kind==='release_observation'),false);
  assert.doesNotMatch(JSON.stringify(record),/Empty inbox opened|never-return|release_notes|artifactSha256|private\//);

  const calls=f.reads.length;
  await assert.rejects(detail(observation,'bob'),{status:404});
  assert.equal(f.reads.length,calls);
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='bob' WHERE id='studio'");
  assert.equal((await detail(feedback)).neighbors.some(node=>node.kind==='release_observation'),false);
  assert.equal((await detail(release,'bob')).neighbors.some(node=>node.kind==='release_observation'),false);
  await assert.rejects(detail(observation),{status:404});
});

test('release evidence traces the original accepted delivery and verified candidate after the task changes',async t=>{
  const f=await fixture(t), api=createImprovementVerificationApi({resolveCurrentUser:f.resolveCurrentUser,enabled:()=>true});
  const oldAcceptance=await f.reviews('accepted',1);
  await f.reviews('reopened',2);
  const suiteInput={cases:[{id:'inbox',criterion:'Inbox renders',request:{method:'GET',path:'/inbox'},expected:{status:200,json:{secret:'test-only-check-value'}}}]};
  const {suite}=await api.publishSuite(f.ctx({baseRevision:0,suite:suiteInput,confirmed:true}),f.signal.id);
  const {candidate}=await api.submitCandidate(f.ctx({candidate:{summary:'Private candidate',entrypoint:'index.js',modules:[{name:'index.js',source:'export default { fetch() { return Response.json({secret:"test-only-check-value"}); } };'}]}}),f.signal.id);
  const {request}=await api.reserve(f.ctx({suiteId:suite.id,candidateId:candidate.id,confirmed:true}),f.signal.id);
  const verify=objectRef({kind:'improvement_verification',id:request.id});
  const detail=(ref,options={})=>f.dataMapApi.detail(f.ctx(undefined,options),ref);
  await assert.rejects(detail(verify),{status:404});
  const loader={load:()=>({getEntrypoint:()=>({fetch:async()=>Response.json({secret:'test-only-check-value'})})})};
  assert.equal((await executeVerificationRequest(f.core,loader,'alice',request.id)).state,'passed');
  const submitted=await f.deliveries.submit(f.ctx({baseRevision:3,report:{...report,verification:{requestId:request.id,candidateSha256:candidate.sha256}}}),f.signal.id);
  const review=(decision,baseRevision)=>f.deliveries.review(f.ctx({decision,baseRevision,deliveryId:submitted.eventId,reason:'Private decision text',confirmed:true}),f.signal.id);
  const accepted=await review('accepted',4);
  const {id}=await f.api.submit(f.ctx(f.payload(accepted.eventId)),f.signal.id);
  const observation=objectRef({kind:'release_observation',id});
  const acceptance=objectRef({kind:'improvement_acceptance',id:accepted.eventId});
  const delivery=objectRef({kind:'improvement_delivery',id:submitted.eventId});
  const task=(await detail(observation)).neighbors.find(item=>item.kind==='task').ref;
  assert.deepEqual((await detail(task)).edges.find(edge=>edge.kind==='has_acceptance'),{from:task,to:acceptance,kind:'has_acceptance'});
  await review('reopened',5);
  await api.publishSuite(f.ctx({baseRevision:1,suite:suiteInput,confirmed:true}),f.signal.id);
  const newDelivery=await f.deliveries.submit(f.ctx({baseRevision:6,report}),f.signal.id);

  const graph=[await detail(observation),await detail(acceptance),await detail(delivery),await detail(verify)];
  assert.deepEqual(graph[0].edges.find(edge=>edge.kind==='uses_acceptance'),{from:observation,to:acceptance,kind:'uses_acceptance'});
  assert.deepEqual(graph[1].edges.find(edge=>edge.kind==='accepts_delivery'),{from:acceptance,to:delivery,kind:'accepts_delivery'});
  assert.deepEqual(graph[1].edges.find(edge=>edge.kind==='checks_candidate'),{from:acceptance,to:verify,kind:'checks_candidate'});
  assert.deepEqual(graph[2].edges.find(edge=>edge.kind==='checks_candidate'),{from:delivery,to:verify,kind:'checks_candidate'});
  assert.deepEqual(graph[3].improvementEvidence,{signalId:f.signal.id,suiteId:suite.id,suiteRevision:1,candidateSha256:candidate.sha256});
  assert.equal(graph[3].object.status,'passed');
  assert.doesNotMatch(JSON.stringify(graph),/test-only-check-value|Private decision text|Private candidate|Dispatcher regression passes|Empty inbox opened/);
  const head=await detail(task);
  assert.equal(head.edges.find(edge=>edge.kind==='has_delivery').to,objectRef({kind:'improvement_delivery',id:newDelivery.eventId}));
  assert.equal(head.edges.some(edge=>edge.kind==='has_acceptance'),false);
  assert.equal((await detail(objectRef({kind:'improvement_acceptance',id:oldAcceptance.eventId}))).edges.some(edge=>edge.kind==='checks_candidate'),false);
  assert.equal(graph.some(item=>item.incomplete),false);

  const scope='workspace:data-map:read', both=[scope,'workspace:improvements:read'];
  const get=(ref,scopes,principal={})=>callPublicMcpTool('data_map_read',{action:'get',ref},f.env,{sub:'alice',scopes,...principal});
  f.env.WORKSPACE_ORG_ID='org';
  const agentResult=await get(verify,both,{orgId:'org'});
  assert.deepEqual(agentResult.object,graph[3].object);
  assert.deepEqual(agentResult.improvementEvidence,graph[3].improvementEvidence);
  assert.deepEqual(agentResult.edges,graph[3].edges);
  assert.equal((await get(task,[scope])).neighbors.some(item=>item.kind.startsWith('improvement_')),false);
  await assert.rejects(get(verify,[scope]),{status:403});
  await assert.rejects(get(verify,both,{orgId:'another-org'}),{status:403});
  for(const ref of [delivery,acceptance,verify])await assert.rejects(detail(ref,{user:'bob'}),{status:404});

  // A synthetically corrupted historical row pointing into another private task cannot build an edge.
  const {signal:other}=await f.improvements.create(f.ctx({title:'Separate issue',description:'Different task'}));
  await f.improvements.propose(f.ctx({objective:'Fix other issue',acceptanceCriteria:'Other issue resolved'}),other.id);
  const otherTask=f.core.database.prepare('SELECT id FROM improvement_tasks WHERE signal_id=?').get(other.id).id;
  const invalid=crypto.randomUUID();
  f.core.database.prepare(`INSERT INTO improvement_delivery_events VALUES(?,?,?,'alice',1,'submitted',?,?,'{}',?,'portal','{}',?)`)
    .run(invalid,other.id,otherTask,invalid,JSON.stringify({report:{verification:{requestId:request.id,candidateSha256:candidate.sha256}}}),crypto.randomUUID(),timestamp);
  const corrupted=await detail(objectRef({kind:'improvement_delivery',id:invalid}));
  assert.deepEqual(corrupted.edges.map(edge=>edge.kind),['has_delivery']);
  assert.equal(corrupted.incomplete,true);
  f.core.database.exec("UPDATE users SET status='inactive' WHERE id='alice'");
  for(const ref of [delivery,acceptance,verify])await assert.rejects(detail(ref),{status:404});
});

test('the map limits release relationships, deduplicates live permission checks and fails closed on a digest change',async t=>{
  const f=await fixture(t),acceptance=await f.reviews('accepted',1);
  for(let i=0;i<6;i++)await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const ref=objectRef({kind:'feedback',id:f.signal.id});
  f.reads.length=0;
  let detail=await f.dataMapApi.detail(f.ctx(),ref);
  assert.equal(detail.neighbors.filter(node=>node.kind==='release_observation').length,5);
  assert.equal(detail.incomplete,true);
  assert.equal(f.reads.filter(request=>new URL(request.url).pathname==='/release-evidence/studio/dp-live').length,1);
  const id=detail.neighbors.find(node=>node.kind==='release_observation').ref;
  f.apps.database.prepare('UPDATE apps_app_source_versions SET artifact_sha256=?').run('b'.repeat(64));
  detail=await f.dataMapApi.detail(f.ctx(),ref);
  assert.equal(detail.neighbors.some(node=>node.kind==='release_observation'),false);
  assert.equal(detail.incomplete,true);
  await assert.rejects(f.dataMapApi.detail(f.ctx(),id),{status:502});
  f.env.WORKSPACE_MODULES_JSON='[]';
  f.reads.length=0;
  await assert.rejects(f.dataMapApi.detail(f.ctx(),id),{status:404});
  assert.equal((await f.dataMapApi.detail(f.ctx(),ref)).neighbors.some(node=>node.kind==='release_observation'),false);
  assert.equal(f.reads.length,0);
});

test('MCP observation references and edges require both scopes and remain author-private',async t=>{
  const f=await fixture(t),acceptance=await f.reviews('accepted',1);
  const receipt=await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const observation=objectRef({kind:'release_observation',id:receipt.id});
  const feedback=objectRef({kind:'feedback',id:f.signal.id});
  const mapScope='workspace:data-map:read', improvementScope='workspace:improvements:read';
  const get=(ref,scopes,user='alice')=>callPublicMcpTool('data_map_read',{action:'get',ref},f.env,{sub:user,email:user+'@test.invalid',scopes});
  const start=f.reads.length;
  await assert.rejects(get(observation,[improvementScope]),{status:403});
  await assert.rejects(get(observation,[mapScope]),{status:403});
  assert.equal(f.reads.length,start);
  assert.equal((await get(feedback,[mapScope])).neighbors.some(n=>n.ref===observation),false);
  const scopes=[mapScope,improvementScope];
  assert.equal((await get(feedback,scopes)).neighbors.some(n=>n.ref===observation),true);
  const result=await get(observation,scopes);
  assert.equal(result.object.status,'improved');
  assert.doesNotMatch(JSON.stringify(result),/Empty inbox opened/);
  await assert.rejects(get(observation,scopes,'bob'),{status:404});
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='bob' WHERE id='studio'");
  await assert.rejects(get(observation,scopes),{status:404});
});

test('a private observation links a human decision to the app release and retains its version after supersession',async t=>{
  const f=await fixture(t), path='improvements/'+f.signal.id+'/release-observations',services={improvementReleaseObservationsApi:f.api};
  await assert.rejects(f.api.currentRelease(f.ctx(),f.signal.id),{status:409});
  assert.equal(f.reads.length,0);
  const acceptance=await f.reviews('accepted',1);
  const current=await dispatchImprovementRoutes(f.ctx(),services,path+'/current');
  assert.equal(current.headers.get('cache-control'),'private, no-store');
  const checked=await current.json();
  assert.deepEqual(checked,{acceptanceId:acceptance.eventId,release:{appId:'studio',deploymentId:'dp-live',version:'1.2.0',artifactSha256:digest,status:'published'}});
  const claims=JSON.parse(Buffer.from(f.reads[0].headers.get('authorization').split('.')[1],'base64url'));
  assert.equal(claims.sub,'alice');assert.equal(claims.org_id,'org');assert.deepEqual(claims.scopes,['apps:apps:read']);assert.equal(claims.exp-claims.iat,60);
  const input=f.payload(acceptance.eventId);
  const response=await dispatchImprovementRoutes(f.ctx(input,{key:'release-test-key'}),services,path);
  const record=await response.json();
  assert.equal(response.status,201);
  assert.equal((await dispatchImprovementRoutes(f.ctx(input,{key:'release-test-key'}),services,path)).status,200);
  await assert.rejects(f.api.submit(f.ctx({...input,evidence:'different'},{key:'release-test-key'}),f.signal.id),{status:409,message:'idempotency_key_conflict'});
  f.apps.database.exec("UPDATE apps_deployments SET status='superseded' WHERE id='dp-live'; UPDATE apps_deployments SET status='published' WHERE id='dp-preview'");
  const history=await f.api.read(f.ctx(),f.signal.id);
  assert.equal(history.latestReleaseStatus,'superseded');
  assert.equal(history.observations[0].deliveryId,f.submitted.eventId);
  assert.equal(history.observations[0].acceptanceId,acceptance.eventId);
  assert.equal(history.observations[0].acceptanceRevision,acceptance.revision);
  assert.equal(history.observations[0].id,record.id);
  assert.equal(history.observations[0].release.version,'1.2.0');
  assert.equal(history.observations[0].release.status,'published');
  assert.doesNotMatch(JSON.stringify(history),/never-return|private|idempotency-key/);
  await assert.rejects(f.api.submit(f.ctx(input),f.signal.id),{status:409,message:'release_not_current'});
  const next=await f.api.currentRelease(f.ctx(),f.signal.id);
  assert.equal(next.release.deploymentId,'dp-preview');
  assert.equal((await f.api.submit(f.ctx({...input,deploymentId:next.release.deploymentId}),f.signal.id)).revision,2);
  assert.throws(()=>f.core.database.exec('DELETE FROM improvement_release_observations'),/immutable/);
  assert.throws(()=>f.core.database.exec("UPDATE improvement_release_observations SET release_json='{}'"),/immutable/);
});

test('stale acceptance, cross-site writes and inaccessible deployments cannot create observations',async t=>{
  const f=await fixture(t),acceptance=await f.reviews('accepted',1),input=f.payload(acceptance.eventId);
  await assert.rejects(f.api.read(f.ctx(undefined,{user:''}),f.signal.id),{status:401});
  await assert.rejects(f.api.currentRelease(f.ctx(undefined,{user:'bob'}),f.signal.id),{status:404});
  assert.equal(f.reads.length,0);
  await assert.rejects(f.api.submit(f.ctx(input,{headers:{origin:'https://cross.test'}}),f.signal.id),{status:403});
  await assert.rejects(f.api.submit(f.ctx({...input,version:'forged'}),f.signal.id),{status:400});
  await assert.rejects(f.api.submit(f.ctx({...input,deploymentId:'dp-other'}),f.signal.id),{status:404});
  await assert.rejects(f.api.submit(f.ctx({...input,deploymentId:'dp-preview'}),f.signal.id),{status:404});
  f.beforeRead(async()=>{f.beforeRead(undefined);await f.reviews('reopened',2)});
  await assert.rejects(f.api.submit(f.ctx(input),f.signal.id),{status:409,message:'release_acceptance_changed'});
  assert.equal(f.core.database.prepare('SELECT COUNT(*) AS count FROM improvement_release_observations').get().count,0);
  assert.equal((await f.api.read(f.ctx(),f.signal.id)).acceptanceId,null);
});

test('a revoked app cannot disclose saved observations, including on a retry',async t=>{
  const f=await fixture(t),acceptance=await f.reviews('accepted',1),input=f.payload(acceptance.eventId);
  await f.api.submit(f.ctx(input,{key:'retry-test-key'}),f.signal.id);
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='another-user' WHERE id='studio'");
  await assert.rejects(f.api.read(f.ctx(),f.signal.id),{status:404});
  await assert.rejects(f.api.submit(f.ctx(input,{key:'retry-test-key'}),f.signal.id),{status:404});
  const response=await handleAppsWorkerRequest(new Request('https://apps.test/release-evidence/studio'),f.env,{waitUntil(){}});
  assert.equal(response.status,401);
});

test('observation pages are bounded and reject conflicting deployment metadata',async t=>{
  const f=await fixture(t), acceptance=await f.reviews('accepted',1), input=f.payload(acceptance.eventId);
  for(let index=0;index<22;index++){
    await f.api.submit(f.ctx({...input,evidence:'Observation '+index}),f.signal.id);
  }
  const first=await f.api.read(f.ctx(),f.signal.id);
  assert.equal(first.observations.length,20);assert.equal(first.nextBefore,3);
  const page=await f.api.read(f.ctx(undefined,{query:'?before='+first.nextBefore}),f.signal.id);
  assert.deepEqual(page.observations.map(row=>row.revision),[2,1]);assert.equal(page.nextBefore,null);
  f.apps.database.exec("UPDATE apps_app_source_versions SET artifact_sha256='" + 'b'.repeat(64) + "'");
  await assert.rejects(f.api.read(f.ctx(),f.signal.id),{status:502,message:'release_source_invalid'});
});

test('a reported recurrence starts a new private round and remains anchored outside the original time window',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(timestamp)});
  const f=await fixture(t), accepted=await f.reviews('accepted',1);
  const first=await f.api.submit(f.ctx(f.payload(accepted.eventId)),f.signal.id);
  t.mock.timers.tick(1000);
  const second=await f.api.submit(f.ctx(f.payload(accepted.eventId)),f.signal.id);
  t.mock.timers.tick(1000);
  const data={title:'Inbox returned to the error state',description:'Private reproduction notes.'};
  const route='improvements/'+f.signal.id+'/release-observations/'+first.id+'/follow-ups';
  const services={improvementReleaseObservationsApi:f.api};
  const write=()=>f.ctx(data,{key:'recurrence-test-1'});
  const created=await dispatchImprovementRoutes(write(),services,route);
  assert.equal(created.status,201);
  assert.match(created.headers.get('cache-control'),/private, no-store/);
  const {id}=await created.json();
  assert.deepEqual(await (await dispatchImprovementRoutes(write(),services,route)).json(),{id,replayed:true});
  await assert.rejects(()=>f.api.reportRecurrence(write(),f.signal.id,second.id),{status:409});
  const detail=await f.improvements.detail(f.ctx(),id);
  assert.equal(detail.signal.subjectType,'app');
  assert.equal(detail.signal.subjectId,'studio');
  assert.equal(detail.signal.description,data.description);
  assert.equal(detail.task,null);
  assert.equal(detail.events.length,1);
  assert.equal((await f.deliveries.read(f.ctx(),f.signal.id)).state,'accepted');
  await f.improvements.propose(f.ctx({objective:'Fix recurring inbox error',acceptanceCriteria:'Retry after opening twice'}),id);
  assert.equal((await f.improvements.detail(f.ctx(),id)).task.status,'draft');
  const earlier=await f.api.followUps(f.ctx(),f.signal.id,first.id);
  assert.equal(earlier.recurrences[0].id,id);
  assert(earlier.recurrences[0].receivedAt>earlier.through);
  assert.doesNotMatch(JSON.stringify(earlier),/Private reproduction/);
  const later=await f.api.followUps(f.ctx(),f.signal.id,second.id);
  assert.deepEqual(later.recurrences,[]);
  assert.deepEqual(later.sameApp,[]);

  const from=objectRef({kind:'feedback',id}),to=objectRef({kind:'release_observation',id:first.id});
  for(const ref of [from,to])assert.deepEqual((await f.dataMapApi.detail(f.ctx(),ref)).edges.find(edge=>edge.kind==='recurs_after'),{from,to,kind:'recurs_after'});
  const agent=await callPublicMcpTool('improvement_read',{action:'release_follow_ups',id:f.signal.id,observationId:first.id},f.env,
    {sub:'alice',scopes:['workspace:improvements:read']});
  assert.equal(agent.followUps.recurrences[0].id,id);
  assert.doesNotMatch(JSON.stringify(agent),/Private reproduction/);
  const owner={sub:'alice',scopes:['workspace:improvements:read']};
  const originArgs={action:'release_origin',id};
  const origin=(args=originArgs,principal=owner)=>callPublicMcpTool('improvement_read',args,f.env,principal);
  const linked=await origin();
  assert.equal(linked.origin.signalId,f.signal.id);
  assert.deepEqual(linked.origin.observation.mapRef,to);
  assert.equal(linked.origin.observation.id,first.id);
  assert.equal(linked.origin.observation.acceptanceId,accepted.eventId);
  assert.equal(linked.origin.observation.currentReleaseStatus,'published');
  assert.equal('evidence' in linked.origin.observation,false);
  assert.deepEqual(await origin({...originArgs,id:f.signal.id}),{origin:null});
  await assert.rejects(origin({...originArgs,observationId:second.id}),{status:400});
  await assert.rejects(origin(originArgs,{...owner,sub:'bob'}),{status:404});
  await assert.rejects(origin(originArgs,{...owner,scopes:['workspace:data-map:read']}),{status:403});

  const explain=f.core.database.prepare(`EXPLAIN QUERY PLAN SELECT id FROM improvement_signals
    WHERE author_user_id=? AND intake_kind='portal' AND (${recurrenceIndex})=? ORDER BY created_at DESC,id DESC LIMIT 6`).all('alice',first.id);
  assert(explain.some(row=>row.detail.includes('improvement_signals_release_recurrences')));
  assert(!explain.some(row=>row.detail.includes('TEMP B-TREE')));
  await assert.rejects(()=>f.improvements.detail(f.ctx(undefined,{user:'bob'}),id),{status:404});
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='bob' WHERE id='studio'");
  assert(!(await f.dataMapApi.detail(f.ctx(),from)).edges.some(edge=>edge.kind==='recurs_after'));
  await assert.rejects(origin(),{status:404});
  await assert.rejects(()=>f.api.reportRecurrence(write(),f.signal.id,first.id),{status:404});
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='alice' WHERE id='studio'");
  await f.improvements.merge(f.ctx({targetId:id,reason:'Track the new recurrence'}),f.signal.id);
  assert.deepEqual(await origin(),linked);
});

test('a confirmed recurrence task hands the private draft and exact observation to an authorized worker',async t=>{
  const f=await fixture(t), accepted=await f.reviews('accepted',1);
  f.core.database.exec(readFileSync('schemas/core/0009_improvement_executions.sql','utf8'));
  const first=await f.api.submit(f.ctx(f.payload(accepted.eventId)),f.signal.id);
  await f.api.submit(f.ctx({...f.payload(accepted.eventId),evidence:'Newer observation'}),f.signal.id);
  const {id}=await f.api.reportRecurrence(f.ctx({title:'Inbox failed again',description:'Private check context'}),f.signal.id,first.id);
  const criteria='共同验收：连续两次打开收件箱';
  await f.improvements.propose(f.ctx({objective:'核对复发版本',acceptanceCriteria:criteria}),id);

  const runtimeDb=new TestD1('schemas/mate/0001_initial.sql');
  t.after(()=>runtimeDb.database.close());
  const definitions=new Map(['coordinator','worker'].map(mateId=>{
    const manifest=JSON.parse(readFileSync('schemas/workspace.agentruntime/examples/portfolio-banker-mate.candidate.json','utf8'));
    const releaseId=mateId+'-r1';
    Object.assign(manifest.mate,{mateId,ownerUserId:'agent-owner'});
    Object.assign(manifest.release,{releaseId,status:'published'});
    manifest.resources={appMcpBindings:[],knowledgeServiceBindings:[],builtInToolBindings:[],
      mcpCapacity:{ai_capacity:{mode:'none'},forum_hub:{mode:'none'},business_data:{mode:'none'},improvements:{mode:'all'}}};
    manifest.modelPolicy={defaultModel:'test',allowedModels:['test'],allowUserSelection:false};
    return [mateId,{mate:{id:mateId,orgId:'org',ownerUserId:'agent-owner',displayName:mateId,visibility:'organization'},
      release:{id:releaseId,mateId,version:1,status:'published',manifestSha256:'sha256:'+'a'.repeat(64),manifest,documents:[]}}];
  }));
  const coordinator=definitions.get('coordinator'), worker=definitions.get('worker');
  coordinator.release.manifest.taskPolicy.delegation={targets:[{mateId:'worker',releaseId:'worker-r1'}],maxChildren:1};
  Object.assign(f.env,{MATE_RUNTIME_SERVICE_TOKEN:'local-runtime-bridge',WORKSPACE_ORG_ID:'org',
    AUTH_ISSUER:'https://auth.test',MCP_RESOURCE_URL:'https://mcp.test',PORTAL_URL:'https://portal.test'});
  const principal={callerKind:'user',userId:'alice',orgId:'org',scopes:['mate:invoke']};
  const modelCalls=[], reads=[];
  const env={RUNTIME_DB:runtimeDb,MATE_RUNTIME_SERVICE_TOKEN:f.env.MATE_RUNTIME_SERVICE_TOKEN,
    APPS_CONTROL_PLANE_URL:'https://apps.test',MATE_LLM_KEY:'local-model',LITELLM_URL:'https://llm.test',
    APPS_CONTROL_PLANE:{fetch:async request=>Response.json(definitions.get(new URL(request.url).pathname.split('/').at(-1)))},
    WORKSPACE_MCP_SERVICE:{fetch:async request=>{
      if(request.method==='POST')reads.push({mate:request.headers.get('x-workspace-runtime-mate-id'),
        user:request.headers.get('x-workspace-runtime-user-id'),args:await request.clone().json()});
      return handleWorkspaceMcpWorkerRequest(request,f.env,{waitUntil(){}});
    }},
    LITELLM_SERVICE:{fetch:async request=>{
      const mate=request.headers.get('x-workspace-agent-app-id'), payload=await request.json();
      const messages=JSON.stringify(payload.messages), tools=payload.tools.map(tool=>tool.function.name);
      modelCalls.push(mate);
      const step=modelCalls.filter(call=>call===mate).length;
      assert(messages.includes(`Feedback ID for this task: ${id}`));
      assert(messages.includes('Respond in Simplified Chinese.'));
      assert(tools.includes('improvement_read'));
      assert(!tools.includes('data_map_read') && !tools.includes('improvement_deliver'));
      if(mate==='coordinator'){
        assert(messages.includes(criteria));
        if(step===1)return taskModelStream({tool:'mate_delegate',args:{mateId:'worker',key:'recurrence',
          instruction:'核对来源版本',acceptanceCriteria:'提供历史观察标识'}},'delegate');
        assert(messages.includes(first.id));
        return taskModelStream({text:`已核对历史观察 ${first.id}`},'coordinator-done');
      }
      assert(!tools.includes('mate_delegate'));
      if(step===1){
        assert(!messages.includes(criteria) && !messages.includes('Private check context'));
        return taskModelStream({tool:'improvement_read',args:{action:'get',id}},'read-report');
      }
      assert(messages.includes(criteria));
      if(step===2)return taskModelStream({tool:'improvement_read',args:{action:'release_origin',id}},'read-origin');
      assert(messages.includes(first.id));
      assert(!messages.includes('Newer observation'));
      return taskModelStream({text:`来源为历史观察 ${first.id}`},'worker-done');
    }}
  };
  const api=createImprovementExecutionsApi({resolveCurrentUser:f.resolveCurrentUser,runtime:async(_context,reference,action,input)=>{
    if(action==='inspect')return {mate:coordinator.mate,release:{id:coordinator.release.id},
      surface:{channels:['mate_call']},taskExecution:{schemaVersion:'workspace.task-execution/v1',admissionReady:true}};
    if(action==='create')return {task:await createTask(runtimeDb,coordinator,principal,'live',input.body,
      {idempotencyId:input.key.replace(':','_'),internalToolTask:true})};
    if(action==='run')return executeConfiguredTask(env,coordinator,principal,'live',reference.taskId);
    assert.equal(action,'read');
    return {task:await readTask(runtimeDb,coordinator.mate.id,principal,'live',reference.taskId)};
  }});
  const submit=()=>api.submit({...f.ctx({baseAttempt:0,mateId:'coordinator',releaseId:'coordinator-r1',locale:'zh-CN',
    limits:defaultTaskExecutionLimits,confirmed:true},{key:'recurrence-execution'}),
    env:{...f.env,WORKSPACE_MODULES_JSON:'["studio","mate"]'}},id);
  const execution=await submit();
  assert.equal(execution.task.status,'completed');
  assert(execution.task.conclusion.summary.includes(first.id));
  assert.deepEqual(execution.task.execution.usage,{modelRequests:5,toolCalls:3});
  assert.deepEqual(reads,[
    {mate:'worker',user:'alice',args:{action:'get',id}},
    {mate:'worker',user:'alice',args:{action:'release_origin',id}}
  ]);
  assert.equal((await submit()).task.id,execution.task.id);
  assert.equal(modelCalls.length,5);
  const tool=(await listRuntimeWorkspacePassTools(env,principal)).tools.find(tool=>tool.name==='improvement_read');
  await assert.rejects(executeConversationWorkspacePassRead(env,worker,principal,tool,{action:'get',id},'preview'),{status:403});
  delete worker.release.manifest.resources.mcpCapacity.improvements;
  worker.release.manifest.resources.mcpCapacity.business_data={mode:'all'};
  await assert.rejects(executeConversationWorkspacePassRead(env,worker,principal,tool,{action:'get',id},'live'),{status:403});
  assert.equal(reads.length,2);
});

test('recurrence intake rejects authority spoofing and rolls back a failed event write',async t=>{
  const f=await fixture(t), accepted=await f.reviews('accepted',1);
  const {id}=await f.api.submit(f.ctx(f.payload(accepted.eventId)),f.signal.id);
  const input={title:'Issue returned',description:'The same action broke.'};
  const submit=(data=input,options={})=>f.api.reportRecurrence(f.ctx(data,options),f.signal.id,id);
  await assert.rejects(submit(input,{user:'bob'}),{status:404});
  await assert.rejects(submit(input,{user:''}),{status:401});
  await assert.rejects(submit({...input,subjectId:'other'}),{status:400});
  await assert.rejects(submit(input,{headers:{origin:'https://unrelated.test'}}),{status:403});
  f.core.database.exec("CREATE TRIGGER recurrence_failed_event BEFORE INSERT ON improvement_events BEGIN SELECT RAISE(ABORT,'event_failed'); END");
  await assert.rejects(submit(),/event_failed/);
  assert.equal(f.core.database.prepare("SELECT COUNT(*) AS n FROM improvement_signals WHERE request_key LIKE 'recurrence:%'").get().n,0);
  f.core.database.exec('DROP TRIGGER recurrence_failed_event');
  const {signal:target}=await f.improvements.create(f.ctx({title:'Canonical report',description:'Same issue.'}));
  f.beforeRead(async()=>{
    f.beforeRead(undefined);
    await f.improvements.merge(f.ctx({targetId:target.id,reason:'Canonical duplicate'}),f.signal.id);
  });
  await assert.rejects(submit(),{status:409});
  assert.equal(f.core.database.prepare("SELECT COUNT(*) AS n FROM improvement_signals WHERE request_key LIKE 'recurrence:%'").get().n,0);
});

test('follow-ups track receipt windows and move an App report into the related list when merged', async t => {
  t.mock.timers.enable({apis: ['Date'], now: new Date(timestamp)});
  const f = await fixture(t);
  const create = async (title, subjectType='app', subjectId='studio', options={}) =>
    (await f.improvements.create(f.ctx({title, description:'Private feedback body', subjectType, subjectId}, options))).signal;
  const merge = (id, targetId=f.signal.id) => f.improvements.merge(f.ctx({targetId, reason:'Private merge rationale'}),id);
  const old = await create('Received before observation');
  const acceptance = await f.reviews('accepted',1);
  t.mock.timers.tick(1000);
  const first = await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const sameInstant = await create('Same instant as observation');
  t.mock.timers.tick(1000);
  const candidate = await create('Inbox reload still fails');
  const forum = await create('Forum help request','workspace','current');
  f.core.database.prepare('UPDATE improvement_signals SET intake_context_json=? WHERE id=?')
    .run(JSON.stringify({eventKind:'forum.feedback.created',topicId:'private-forum-id'}),forum.id);
  const runtime = createImprovementsApi({resolveCurrentUser:f.resolveCurrentUser, intake:{kind:'runtime', context:{eventKind:'runtime.run.failed',runId:'private-run-id'}}});
  const {signal: failure} = await runtime.create(f.ctx({title:'Agent run failed',description:'Private run body',subjectType:'agent',subjectId:'private-agent-id'}));
  const otherApp = await create('Other App issue','app','other');
  const otherUser = await create('Other user issue','app','studio',{user:'bob'});
  for (const id of [old.id, sameInstant.id, forum.id, failure.id, otherApp.id]) await merge(id);
  const alreadyGrouped = await create('Feedback already merged elsewhere');
  const otherGroup = await create('Separate group','workspace','current');
  await merge(alreadyGrouped.id, otherGroup.id);

  const latest = await f.api.read(f.ctx(),f.signal.id);
  assert.equal(latest.followUps.through,null);
  assert.deepEqual(latest.followUps.sameApp,[{id:candidate.id,title:candidate.title,receivedAt:candidate.createdAt,source:'portal'}]);
  assert.deepEqual(new Set(latest.followUps.related.map(item => item.source)),new Set(['forum','runtime']));
  assert.doesNotMatch(JSON.stringify(latest.followUps),/Private|private-|Other App|Other user|Same instant|Received before|already merged/);
  assert.equal(latest.followUps.sameApp.some(item => item.id === otherUser.id),false);
  await merge(candidate.id);
  const updated=await f.api.followUps(f.ctx(),f.signal.id,first.id);
  assert.deepEqual(updated.sameApp,[]);
  assert.equal(updated.related.some(item=>item.id===candidate.id),true);

  t.mock.timers.tick(1000);
  await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const onBoundary = await create('Received as the window closed');
  t.mock.timers.tick(1000);
  const after = await create('Received in next window');
  const path = 'improvements/'+f.signal.id+'/release-observations/'+first.id+'/follow-ups';
  const response = await dispatchImprovementRoutes(f.ctx(),{improvementReleaseObservationsApi:f.api},path);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const historical = await response.json();
  assert.equal(historical.through,onBoundary.createdAt);
  assert.deepEqual(historical.sameApp.map(item=>item.id),[onBoundary.id]);
  const current = (await f.api.read(f.ctx(),f.signal.id)).followUps;
  assert.deepEqual(current.sameApp.map(item=>item.id),[after.id]);
  assert.deepEqual(current.related,[]);
});

test('follow-up lists are bounded and reject inaccessible or changed release evidence', async t => {
  t.mock.timers.enable({apis: ['Date'], now: new Date(timestamp)});
  const f = await fixture(t), acceptance = await f.reviews('accepted',1);
  const receipt = await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const read = (context=f.ctx(), observationId=receipt.id) => f.api.followUps(context,f.signal.id,observationId);
  assert.deepEqual(await read(),{through:null,related:[],sameApp:[],moreRelated:false,moreSameApp:false,recurrences:[],moreRecurrences:false});
  for (let index=0; index<7; index++) {
    t.mock.timers.tick(1000);
    await f.improvements.create(f.ctx({title:'App '+index,description:'Body',subjectType:'app',subjectId:'studio'}));
    const {signal} = await f.improvements.create(f.ctx({title:'Linked '+index,description:'Body'}));
    await f.improvements.merge(f.ctx({targetId:f.signal.id,reason:'Same issue'}),signal.id);
  }
  const result = await read();
  assert.deepEqual(result.related.map(item=>item.title),['Linked 6','Linked 5','Linked 4','Linked 3','Linked 2']);
  assert.deepEqual(result.sameApp.map(item=>item.title),['App 6','App 5','App 4','App 3','App 2']);
  assert.equal(result.moreRelated,true);assert.equal(result.moreSameApp,true);

  const calls=f.reads.length;
  await assert.rejects(read(f.ctx(undefined,{user:''})),{status:401});
  await assert.rejects(read(f.ctx(undefined,{user:'bob'})),{status:404});
  await assert.rejects(read(f.ctx(),crypto.randomUUID()),{status:404});
  assert.equal(f.reads.length,calls);
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='bob' WHERE id='studio'");
  await assert.rejects(read(),{status:404});
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='alice' WHERE id='studio'");
  f.apps.database.prepare("UPDATE apps_app_source_versions SET artifact_sha256=?").run('b'.repeat(64));
  await assert.rejects(read(),{status:502,message:'release_source_invalid'});
  f.apps.database.prepare("UPDATE apps_app_source_versions SET artifact_sha256=?").run(digest);

  const {signal: target} = await f.improvements.create(f.ctx({title:'Canonical',description:'Body'}));
  await f.improvements.merge(f.ctx({targetId:target.id,reason:'Consolidate'}),f.signal.id);
  assert.equal((await f.api.read(f.ctx(),f.signal.id)).followUps,null);
  await assert.rejects(read(),{status:404});
});

test('workspace feedback can observe the verified Portal build and trace it privately in the data map', async t => {
  const f = await fixture(t);
  f.env.WORKSPACE_MODULES_JSON='[]';
  f.env.WORKSPACE_ORG_ID='org';
  f.env.PORTAL_URL='https://portal.test';
  let marker;
  let assetReads=0;
  f.env.ASSETS={fetch:async input=>{
    assert.equal(String(input),'https://portal.test'+portalReleaseMarkerPath);
    assetReads++;
    return marker ? Response.json(marker) : new Response('<html>Old installation</html>',{headers:{'content-type':'text/html'}});
  }};
  const observe = (version, publishedAt='2026-11-30T10:00:01.000Z') => {
    const deploymentId=crypto.randomUUID(), id=crypto.randomUUID();
    f.core.database.prepare('INSERT INTO portal_release_receipts VALUES(?,?,?,?,?,?,?)')
      .run(deploymentId,id,'org',version,'b'.repeat(64),digest,publishedAt);
    marker={schemaVersion:1,id};
    return deploymentId;
  };
  const {signal} = await f.improvements.create(f.ctx({title:'Studio ownership inbox',description:'Restore the workspace inbox.'}));
  await f.improvements.propose(f.ctx({objective:'Restore inbox',acceptanceCriteria:'Inbox loads'}),signal.id);
  const taskDelivery=await f.deliveries.submit(f.ctx({baseRevision:0,report}),signal.id);
  await assert.rejects(f.api.currentRelease(f.ctx(),signal.id),{status:409});
  const acceptance=await f.deliveries.review(f.ctx({decision:'accepted',baseRevision:1,deliveryId:taskDelivery.eventId,reason:'Reviewed',confirmed:true}),signal.id);
  await assert.rejects(f.api.currentRelease(f.ctx(),signal.id),{status:404});
  marker={schemaVersion:1,id:'forged'};
  await assert.rejects(f.api.currentRelease(f.ctx(),signal.id),{status:502});
  marker={schemaVersion:1,id:crypto.randomUUID()};
  await assert.rejects(f.api.currentRelease(f.ctx(),signal.id),{status:404});

  const first=observe('0.1.0');
  const withAlias={...f.ctx(),request:new Request('https://pages-alias.test/api/improvements')};
  await assert.rejects(f.api.currentRelease(withAlias,signal.id),{status:404});
  const preview=await f.api.currentRelease(f.ctx(),signal.id);
  assert.deepEqual(preview,{acceptanceId:acceptance.eventId,release:{
    kind:'portal',deploymentId:first,version:'0.1.0',sourceSha256:'b'.repeat(64),
    artifactSha256:digest,deployedAt:'2026-11-30T10:00:01.000Z',status:'published'
  }});
  const receipt=await f.api.submit(f.ctx({...f.payload(acceptance.eventId),deploymentId:first}),signal.id);
  const reference=objectRef({kind:'release_observation',id:receipt.id});
  const feedback=objectRef({kind:'feedback',id:signal.id});
  const detail=await f.dataMapApi.detail(f.ctx(),reference);
  assert.equal(detail.object.title,'Portal 0.1.0');
  assert.equal(detail.edges.length,3);
  assert.equal(detail.edges.some(edge => edge.from===feedback && edge.to===reference),true);
  assert.equal((await f.dataMapApi.detail(f.ctx(),feedback)).neighbors.some(item => item.ref===reference),true);
  assert.doesNotMatch(JSON.stringify(detail),/Empty inbox opened|artifactSha256/);

  const next=observe('0.2.0');
  assert.equal((await f.api.currentRelease(f.ctx(),signal.id)).release.deploymentId,next);
  assert.equal((await f.api.read(f.ctx(),signal.id)).latestReleaseStatus,'superseded');
  await assert.rejects(f.api.submit(f.ctx({...f.payload(acceptance.eventId),deploymentId:first}),signal.id),{status:409,message:'release_not_current'});
  assert.equal(f.reads.length,0);
  const before=assetReads;
  await assert.rejects(f.api.read(f.ctx(undefined,{user:'bob'}),signal.id),{status:404});
  await assert.rejects(f.dataMapApi.detail(f.ctx(undefined,{user:'bob'}),reference),{status:404});
  assert.equal(assetReads,before);
  f.env.WORKSPACE_ORG_ID='another-org';
  await assert.rejects(f.api.read(f.ctx(),signal.id),{status:404});
  await assert.rejects(f.dataMapApi.detail(f.ctx(),reference),{status:404});
});

test('Agents trace workspace observations and verify historical feedback windows through the installed Portal marker', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date(timestamp)});
  const f = await fixture(t);
  Object.assign(f.env,{PORTAL_URL:'https://portal.test',WORKSPACE_ORG_ID:'org',WORKSPACE_MODULES_JSON:'[]',
    MATE_RUNTIME_SERVICE_TOKEN:'synthetic-runtime-release-context-token',AUTH_ISSUER:'https://auth.test',
    AUTH_WORKER_URL:'https://auth.test',MCP_RESOURCE_URL:'https://mcp.test',MCP_INTROSPECTION_TOKEN:'test-introspection',
    MCP_ACCESS_JWT_SECRET:'synthetic-release-context-jwt-secret'});
  const activityTable=readFileSync('schemas/core/0001_initial.sql','utf8').match(/CREATE TABLE activity_events \([\s\S]*?\n\);/)[0];
  f.core.database.exec(activityTable);
  let marker;
  const receipt = version => {
    const deploymentId=crypto.randomUUID();
    marker={schemaVersion:1,id:crypto.randomUUID()};
    f.core.database.prepare('INSERT INTO portal_release_receipts VALUES(?,?,?,?,?,?,?)')
      .run(deploymentId,marker.id,'org',version,'b'.repeat(64),digest,new Date().toISOString());
    return deploymentId;
  };
  f.env.ASSETS={fetch:async()=>Response.json(marker)};
  const {signal}=await f.improvements.create(f.ctx({title:'Studio ownership inbox',description:'Workspace issue'}));
  await f.improvements.propose(f.ctx({objective:'Fix inbox',acceptanceCriteria:'Empty inbox loads'}),signal.id);
  const delivery=await f.deliveries.submit(f.ctx({baseRevision:0,report}),signal.id);
  const acceptance=await f.deliveries.review(f.ctx({decision:'accepted',baseRevision:1,deliveryId:delivery.eventId,reason:'Reviewed',confirmed:true}),signal.id);
  const submit=async deploymentId => f.api.submit(f.ctx({...f.payload(acceptance.eventId),deploymentId}),signal.id);
  const first=await submit(receipt('0.1.0'));
  t.mock.timers.tick(1000);
  const {signal:followUp}=await f.improvements.create(f.ctx({title:'Inbox failed to refresh',description:'Private follow-up body'}));
  await f.improvements.merge(f.ctx({targetId:signal.id,reason:'Same inbox behavior'}),followUp.id);
  t.mock.timers.tick(1000);
  const second=await submit(receipt('0.2.0'));
  const recurrence=await f.api.reportRecurrence(f.ctx({title:'Inbox failed again',description:'Private reproduction instructions'}, {key:'portal-recurrence'}),signal.id,first.id);

  const reads=[];
  let publicMarker=()=>Response.json(marker);
  let currentToken, connectionActive=true;
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const request=new Request(input,init);
    if (request.url==='https://auth.test/v1/mcp/tokens/introspect') {
      assert.equal(request.method,'POST');
      assert.equal(request.headers.get('authorization'),'Bearer test-introspection');
      assert.deepEqual(await request.json(),{token:currentToken});
      return Response.json({active:connectionActive,clientId:'workspace-ai-mcp',connectionId:'release-connection',principal:{sub:'alice',role:'member'}});
    }
    assert.equal(request.url,'https://portal.test'+portalReleaseMarkerPath);
    assert.equal(request.method,'GET');
    assert.equal(request.redirect,'error');
    assert.equal(request.headers.has('authorization'),false);
    assert.equal(request.headers.has('cookie'),false);
    reads.push(request);
    return publicMarker();
  });
  const improvementScope='workspace:improvements:read', mapScope='workspace:data-map:read';
  const principal={sub:'alice',orgId:'org',scopes:[improvementScope,mapScope]};
  const tool=(name,args,p=principal)=>callPublicMcpTool(name,args,f.env,p);
  const list=(args={},p=principal)=>tool('improvement_read',{action:'release_observations',id:signal.id,...args},p);
  const select=(observationId,p=principal)=>tool('improvement_read',{action:'release_follow_ups',id:signal.id,observationId},p);
  const feedback=objectRef({kind:'feedback',id:signal.id});
  const map=(ref,p=principal)=>tool('data_map_read',{action:'get',ref},p);
  await assert.rejects(list({}, {...principal,scopes:[mapScope]}),{status:403});
  await assert.rejects(list({}, {...principal,sub:'bob'}),{status:404});
  await assert.rejects(list({}, {...principal,orgId:'another-org'}),{status:404});
  await assert.rejects(list({url:'https://attacker.test/'}),{status:400});
  await assert.rejects(list({before:0}),{status:400});
  await assert.rejects(select(crypto.randomUUID()),{status:404});
  assert.equal((await map(feedback,{...principal,scopes:[mapScope]})).neighbors.some(n=>n.kind==='release_observation'),false);
  assert.equal(reads.length,0);

  const page=await list({}, {...principal,scopes:[improvementScope]});
  assert.deepEqual(page.observations.map(o=>[o.id,o.recordedRelease.version,o.currentReleaseStatus]),
    [[second.id,'0.2.0','published'],[first.id,'0.1.0',null]]);
  assert.deepEqual(page.followUps.related,[]);
  assert.doesNotMatch(JSON.stringify(page),/Empty inbox opened|Private follow-up body/);
  const earlier=await select(first.id);
  assert.equal(earlier.observation.currentReleaseStatus,'superseded');
  assert.equal(earlier.followUps.related[0].id,followUp.id);
  assert.equal(earlier.followUps.through,page.observations[0].recordedAt);
  assert.doesNotMatch(JSON.stringify(earlier),/Empty inbox opened|Private follow-up body/);
  assert.equal((await list({before:2})).observations[0].id,first.id);
  const beforeMap=reads.length;
  assert.equal((await map(feedback)).neighbors.filter(n=>n.kind==='release_observation').length,2);
  assert.equal(reads.length-beforeMap,1);
  const node=await map(earlier.observation.mapRef);
  assert.equal(node.object.title,'Portal 0.1.0');
  assert.equal(node.edges.some(edge=>edge.from===feedback && edge.to===earlier.observation.mapRef),true);
  const acceptanceRef=objectRef({kind:'improvement_acceptance',id:acceptance.eventId});
  assert.equal(node.edges.find(edge=>edge.kind==='uses_acceptance').to,acceptanceRef);
  assert.doesNotMatch(JSON.stringify(node),/artifactSha256|Empty inbox opened/);

  const runtime=await handleWorkspaceMcpWorkerRequest(new Request('https://mcp.test/internal/runtime/workspace-pass/tools/improvement_read',{
    method:'POST', headers:{authorization:'Bearer '+f.env.MATE_RUNTIME_SERVICE_TOKEN,'content-type':'application/json',
      'x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org','x-workspace-runtime-mate-id':'coordinator'},
    body:JSON.stringify({action:'release_follow_ups',id:signal.id,observationId:first.id})
  }),f.env,{waitUntil(){}});
  assert.equal(runtime.status,200,await runtime.clone().text());
  assert.deepEqual(await runtime.json(),JSON.parse(JSON.stringify(earlier)));
  const runtimeEvidence=await handleWorkspaceMcpWorkerRequest(new Request('https://mcp.test/internal/runtime/workspace-pass/tools/data_map_read',{
    method:'POST',headers:{authorization:'Bearer '+f.env.MATE_RUNTIME_SERVICE_TOKEN,'content-type':'application/json',
      'x-workspace-runtime-user-id':'alice','x-workspace-runtime-org-id':'org','x-workspace-runtime-mate-id':'coordinator'},
    body:JSON.stringify({action:'get',ref:acceptanceRef})
  }),f.env,{waitUntil(){}});
  assert.equal(runtimeEvidence.status,200,await runtimeEvidence.clone().text());
  assert.equal((await runtimeEvidence.json()).improvementEvidence.deliveryId,delivery.eventId);
  assert.equal(f.core.database.prepare('SELECT count(*) AS n FROM improvement_release_observations').get().n,2);

  currentToken=await signMcpAccessToken(f.env,{typ:'mcp_access',iss:'https://auth.test',aud:'workspace-mcp',resource:'https://mcp.test',
    org_id:'org',sub:'alice',client_id:'workspace-ai-mcp',connection_id:'release-connection',agent_type:'codex',
    scopes:[improvementScope,mapScope],exp:Math.floor(Date.now()/1000)+120});
  const rpc=(method,params)=>handleWorkspaceMcpWorkerRequest(new Request('https://mcp.test/mcp',{
    method:'POST',headers:{authorization:'Bearer '+currentToken,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
  }),f.env,{waitUntil(){}});
  const toolsResponse=await (await rpc('tools/list')).json();
  const releaseTool=toolsResponse.result.tools.find(item=>item.name==='improvement_read');
  assert.match(JSON.stringify(releaseTool.inputSchema),/release_follow_ups/);
  assert.match(JSON.stringify(releaseTool.inputSchema),/release_origin/);
  const rpcArgs={name:'improvement_read',arguments:{action:'release_follow_ups',id:signal.id,observationId:first.id}};
  const overHttp=await (await rpc('tools/call',rpcArgs)).json();
  assert.equal(overHttp.result.isError,false,JSON.stringify(overHttp));
  assert.deepEqual(JSON.parse(overHttp.result.content[0].text),JSON.parse(JSON.stringify(earlier)));
  const originArgs={name:'improvement_read',arguments:{action:'release_origin',id:recurrence.id}};
  const overHttpOrigin=(await (await rpc('tools/call',originArgs)).json()).result;
  assert.equal(overHttpOrigin.isError,false,JSON.stringify(overHttpOrigin));
  assert.deepEqual(JSON.parse(overHttpOrigin.content[0].text),{origin:{signalId:signal.id,observation:earlier.observation}});
  const mapArgs={name:'data_map_read',arguments:{action:'get',ref:acceptanceRef}};
  const authorizedMap=await (await rpc('tools/call',mapArgs)).json();
  const acceptedNode=JSON.parse(authorizedMap.result.content[0].text);
  assert.equal(acceptedNode.edges.find(edge=>edge.kind==='accepts_delivery').to,objectRef({kind:'improvement_delivery',id:delivery.eventId}));
  connectionActive=false;
  const readsBeforeRevocation=reads.length;
  assert.equal((await rpc('tools/call',rpcArgs)).status,401);
  assert.equal((await rpc('tools/call',originArgs)).status,401);
  assert.equal((await rpc('tools/call',mapArgs)).status,401);
  assert.equal(reads.length,readsBeforeRevocation);

  publicMarker=()=>new Response('<html>untracked build</html>',{headers:{'content-type':'text/html'}});
  await assert.rejects(select(first.id),{status:404});
  assert.equal((await map(feedback)).neighbors.some(n=>n.kind==='release_observation'),false);
  publicMarker=()=>Response.json({...marker,id:'x'.repeat(4096)});
  await assert.rejects(list(),{status:502,message:'portal_release_marker_invalid'});
  const degraded=await map(feedback);
  assert.equal(degraded.incomplete,true);
  assert.equal(degraded.neighbors.some(n=>n.kind==='release_observation'),false);
  f.env.PORTAL_URL='https://portal.test/another-path';
  const beforeBadOrigin=reads.length;
  await assert.rejects(list(),{status:503,message:'portal_release_source_unavailable'});
  assert.equal(reads.length,beforeBadOrigin);
});

test('Agent release context rechecks current Apps access and keeps evidence text private', async t => {
  const f=await fixture(t),acceptance=await f.reviews('accepted',1);
  const saved=await f.api.submit(f.ctx(f.payload(acceptance.eventId)),f.signal.id);
  const principal={sub:'alice',email:'alice@test.invalid',scopes:['workspace:improvements:read']};
  const get=(action,extra={})=>callPublicMcpTool('improvement_read',{action,id:f.signal.id,...extra},f.env,principal);
  const page=await get('release_observations');
  assert.equal(page.observations[0].recordedRelease.artifactSha256,digest);
  assert.equal(page.observations[0].currentReleaseStatus,'published');
  assert.doesNotMatch(JSON.stringify(page),/Empty inbox opened|never-return/);
  f.apps.database.exec("UPDATE apps_apps SET owner_user_id='bob' WHERE id='studio'");
  await assert.rejects(get('release_observations'),{status:404});
  await assert.rejects(get('release_follow_ups',{observationId:saved.id}),{status:404});
});
