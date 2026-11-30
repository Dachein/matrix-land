import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {portalReleaseCommitMessage, recordPortalRelease} from '../src/portalRelease.mjs';
import {portalReleaseMarkerPath} from '../../../src/shared/portalRelease.ts';

const markerId = '00000000-0000-4000-8000-000000000001';
const deploymentId = '00000000-0000-4000-8000-000000000002';
const previousMarkerId = '00000000-0000-4000-8000-000000000003';
const previousDeploymentId = '00000000-0000-4000-8000-000000000004';
const healthPath = '/api/public/brand';
const marker = id => Response.json({schemaVersion:1,id});
const health = () => Response.json({brand:{name:'Workspace'}});
const deployment = (id,mark) => ({id,environment:'production',latest_stage:{name:'deploy',status:'success',ended_on:'2026-11-30T13:40:45.000Z'},
  deployment_trigger:{metadata:{commit_message:portalReleaseCommitMessage(mark)}}});
const target = deployment(deploymentId,markerId);
const previous = deployment(previousDeploymentId,previousMarkerId);

function fixture(t, {metadata=()=>({canonical_deployment:target}), readMarker=()=>marker(markerId), readHealth=health}={}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../../schemas/core/0020_portal_release_receipts.sql',import.meta.url),'utf8'));
  t.after(()=>db.close());
  const calls=[], retries=[], waits=[];
  let loseInsertReply=false;
  const plan={id:'approved-plan', installationId:'pilot', release:'0.1.0', fingerprint:'a'.repeat(64),config:{domains:{portalHostname:'portal.test'}}};
  const state={portalPublication:{planId:plan.id,id:markerId,artifactSha256:'b'.repeat(64)},resources:{'d1:core':{id:'local-core'}}};
  const cf={
    async request(path,{signal}){
      assert.equal(path,'/pages/projects/pilot-portal');
      assert(signal instanceof AbortSignal);
      calls.push('metadata');
      return metadata();
    },
    async query(id,sql,params){
      assert.equal(id,'local-core');
      const insertion=sql.trimStart().startsWith('INSERT');
      calls.push(insertion?'insert':'read');
      const results=db.prepare(sql).all(...params);
      if(insertion&&loseInsertReply){loseInsertReply=false;throw Error('lost_receipt_reply');}
      return [{results}];
    }
  };
  async function fetchImpl(url,options){
    assert.equal(url.origin,'https://portal.test');
    assert.equal(url.search,'');
    assert.equal(options.redirect,'manual');
    assert(options.signal instanceof AbortSignal);
    assert.deepEqual(options.headers,{'cache-control':'no-cache'});
    calls.push(url.pathname);
    if(url.pathname===portalReleaseMarkerPath)return readMarker();
    assert.equal(url.pathname,healthPath);
    return readHealth();
  }
  const run=()=>recordPortalRelease({cf,fetchImpl,plan,state,onRetry:event=>retries.push(event),
    wait:async (ms,signal)=>{assert(signal instanceof AbortSignal);waits.push(ms);}});
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM portal_release_receipts').get().n;
  return {run,calls,retries,waits,count,loseNextInsertReply:()=>{loseInsertReply=true;}};
}

test('a known production deployment converges across authority, marker and health before a receipt is written',async t=>{
  let meta=0, probes=0, checks=0;
  const f=fixture(t,{
    metadata:()=>++meta===1?{canonical_deployment:previous,latest_deployment:target}:{canonical_deployment:target},
    readMarker:()=>++probes===1?marker(previousMarkerId):marker(markerId),
    readHealth:()=>++checks===1?new Response(null,{status:503}):health()
  });
  const result=await f.run();
  assert.deepEqual(f.calls,['metadata','metadata',portalReleaseMarkerPath,'metadata',portalReleaseMarkerPath,healthPath,
    'metadata',portalReleaseMarkerPath,healthPath,'metadata','insert','read']);
  assert.deepEqual(f.retries,[{attempt:2,reason:'canonical_pending'},{attempt:3,reason:'marker_pending'},{attempt:4,reason:'portal_health_pending'}]);
  assert.deepEqual(f.waits,[1000,2000,4000]);
  assert.deepEqual(result.portalVerification,{attempts:4});
  assert.equal(result.portalRelease.deploymentId,deploymentId);
  assert.equal(f.count(),1);
});

test('an obsolete or temporarily missing public marker has a finite retry budget',async t=>{
  let probes=0;
  const f=fixture(t,{readMarker:()=>{
    probes++;
    if(probes===1)throw new TypeError('fetch failed');
    if(probes===2)return new Response(null,{status:404});
    if(probes===3)return new Response('<html>old Portal</html>',{headers:{'content-type':'text/html; charset=utf-8'}});
    return marker(previousMarkerId);
  }});
  await assert.rejects(f.run(),{safeCode:'portal_release_visibility_timeout'});
  assert.equal(probes,8);
  assert.equal(f.retries.length,7);
  assert.deepEqual(f.waits,[1000,2000,4000,8000,12000,15000,15000]);
  assert(f.retries.every(event=>event.reason==='marker_pending'));
  assert(!f.calls.includes(healthPath));
  assert.equal(f.count(),0);
});

test('replacement of a canonical deployment blocks a receipt during a retry or after health',async t=>{
  for(const ready of [true,false]){
    let call=0;
    const f=fixture(t,{metadata:()=>({canonical_deployment:++call===1?target:previous,latest_deployment:target}),
      readMarker:()=>marker(ready?markerId:previousMarkerId)});
    await assert.rejects(f.run(),{safeCode:'portal_release_deployment_mismatch'});
    assert.equal(f.calls.includes(healthPath),ready);
    assert.equal(f.calls.filter(item=>item==='metadata').length,2);
    assert.equal(f.count(),0);
  }
});

test('unknown or preview deployments never open the public verification window',async t=>{
  const f=fixture(t,{metadata:()=>({canonical_deployment:previous,latest_deployment:{...target,environment:'preview'}})});
  await assert.rejects(f.run(),{safeCode:'portal_release_deployment_mismatch'});
  assert.deepEqual(f.calls,['metadata']);
  assert.equal(f.count(),0);
});

test('malformed markers, redirects, and denied public responses fail without another probe',async t=>{
  const cases=[
    [()=>Response.json({schemaVersion:1,id:markerId,unexpected:'x'.repeat(1024)}),'portal_release_marker_invalid'],
    [()=>new Response(new Uint8Array([255]),{headers:{'content-type':'application/json'}}),'portal_release_marker_invalid'],
    [()=>new Response('invalid',{headers:{'content-type':'application/json'}}),'portal_release_marker_invalid'],
    [()=>new Response(null,{status:302,headers:{location:'https://unrelated.test/'}}),'portal_release_marker_unavailable'],
    [()=>new Response(null,{status:403}),'portal_release_marker_unavailable']
  ];
  for(const [readMarker,safeCode] of cases){
    const f=fixture(t,{readMarker});
    await assert.rejects(f.run(),{safeCode});
    assert.deepEqual(f.calls,['metadata',portalReleaseMarkerPath]);
    assert.deepEqual(f.retries,[]);
    assert.equal(f.count(),0);
  }
});

test('a malformed health response cannot certify an otherwise matching publication',async t=>{
  const f=fixture(t,{readHealth:()=>Response.json({brand:{name:''}})});
  await assert.rejects(f.run(),{safeCode:'portal_release_health_invalid'});
  assert.deepEqual(f.calls,['metadata',portalReleaseMarkerPath,healthPath]);
  assert.equal(f.count(),0);
});

test('an expired wait boundary blocks the write even when the final metadata matches',async t=>{
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal,'timeout',ms=>ms===75_000?deadline.signal:originalTimeout(ms));
  let calls=0;
  const f=fixture(t,{metadata:()=>{
    if(++calls===2)deadline.abort();
    return {canonical_deployment:target};
  }});
  await assert.rejects(f.run(),{safeCode:'portal_release_visibility_timeout'});
  assert.deepEqual(f.calls,['metadata',portalReleaseMarkerPath,healthPath,'metadata']);
  assert.equal(f.count(),0);
});

test('a lost receipt response can be recovered without recording a duplicate',async t=>{
  const f=fixture(t);
  f.loseNextInsertReply();
  await assert.rejects(f.run(),/lost_receipt_reply/);
  assert.equal(f.count(),1);
  const recovered=await f.run();
  assert.equal(recovered.portalRelease.deploymentId,deploymentId);
  assert.equal(f.count(),1);
});
