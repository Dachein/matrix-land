import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { TestD1 } from '../../../tests/integrations/fixtures.mjs';
import { createImprovementsApi } from './service.ts';
import { createImprovementDeliveriesApi } from './deliveries.ts';
import { createImprovementReleaseObservationsApi } from './releaseObservations.ts';
import { readAppReleaseEvidence } from './releaseSource.ts';
import { dispatchImprovementRoutes } from './routes.ts';
import { HttpError } from '../http.ts';

const bundle = await build({entryPoints:['workers/apps/src/worker.ts'],bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});
const {handleAppsWorkerRequest} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const timestamp='2026-11-30T10:00:00Z';
const digest='a'.repeat(64);
const report={summary:'Fixed the Studio inbox',checks:[{criterion:'Inbox loads',outcome:'passed',evidence:'Dispatcher regression passes'}],artifacts:[]};

async function fixture(t) {
  const core=new TestD1('schemas/core/0004_improvements.sql'), apps=new TestD1('schemas/apps/0001_initial.sql');
  t.after(()=>{core.database.close();apps.database.close();});
  core.database.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active');INSERT INTO users(id) VALUES('alice'),('bob');");
  for(const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0012_improvement_verifications.sql','0016_improvement_release_observations.sql']){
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
  return {core,apps,env,api,ctx,signal,reads,reviews,payload,submitted,beforeRead:callback=>{beforeRead=callback}};
}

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
