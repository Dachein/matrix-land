import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parsePortalReleaseMarkerBody, portalReleaseEvidenceSchema, portalReleaseMarkerPath} from '../../../src/shared/portalRelease.ts';

const visibilityTimeoutMs = 75_000;
const retryDelaysMs = [1000,2000,4000,8000,12000,15000,15000];
const waitForRetry = (ms,signal) => sleep(ms,undefined,{signal});
const failure = code => Object.assign(new Error(code),{safeCode:code});

export function portalReleaseCommitMessage(id) {
  return 'Matrix land Portal release ' + id;
}

export function matchingPortalDeployment(project, id) {
  return matchingProductionDeployment(project?.canonical_deployment,id);
}

function matchingProductionDeployment(deploy, id) {
  if (deploy?.environment === 'production' && deploy.latest_stage?.name === 'deploy' && deploy.latest_stage.status === 'success'
      && deploy.deployment_trigger?.metadata?.commit_message === portalReleaseCommitMessage(id)) return deploy;
  return undefined;
}

export async function preparePortalRelease(artifact, planId) {
  const id = randomUUID();
  await writeFile(join(artifact, portalReleaseMarkerPath.slice(1)), JSON.stringify({schemaVersion:1, id}));
  const files = [];
  async function collect(directory = '') {
    for (const entry of await readdir(join(artifact, directory), {withFileTypes:true})) {
      const relative = directory ? directory + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await collect(relative);
      else if (entry.isFile()) files.push(relative);
      else throw new Error('portal_release_unexpected_artifact_entry');
    }
  }
  await collect();
  const hash = createHash('sha256');
  for (const relative of files.sort()) {
    const sha256 = createHash('sha256').update(await readFile(join(artifact, relative))).digest('hex');
    hash.update(JSON.stringify([relative, sha256]) + '\n');
  }
  return {planId, id, artifactSha256:hash.digest('hex')};
}

async function fetchPortalEvidence(fetchImpl, url, deadline, code) {
  const signal = AbortSignal.any([deadline,AbortSignal.timeout(12000)]);
  let response;
  try {
    response = await fetchImpl(url,{headers:{'cache-control':'no-cache'},redirect:'manual',signal});
  } catch(error) {
    if (signal.aborted || error instanceof TypeError) return null;
    throw error;
  }
  if (response.ok) return {response,signal};
  void response.body?.cancel().catch(() => undefined);
  if ([404,408,425,429].includes(response.status) || response.status >= 500) return null;
  throw failure(code + '_unavailable');
}

async function markerIsVisible(fetchImpl, origin, markerId, deadline) {
  const loaded = await fetchPortalEvidence(fetchImpl,new URL(portalReleaseMarkerPath,origin),deadline,'portal_release_marker');
  if (!loaded) return false;
  const {response,signal} = loaded;
  const mediaType = response.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    void response.body?.cancel().catch(() => undefined);
    if (mediaType === 'text/html') return false; // An earlier SPA can serve its shell at the marker path.
    throw failure('portal_release_marker_invalid');
  }
  try {
    return (await parsePortalReleaseMarkerBody(response.body)).id === markerId;
  } catch {
    if (signal.aborted) return false;
    throw failure('portal_release_marker_invalid');
  }
}

async function portalIsHealthy(fetchImpl, origin, deadline) {
  const loaded = await fetchPortalEvidence(fetchImpl,new URL('/api/public/brand',origin),deadline,'portal_release_health');
  if (!loaded) return false;
  const {response,signal} = loaded;
  let body;
  try {
    body = await response.json();
  } catch {
    if (signal.aborted) return false;
    throw failure('portal_release_health_invalid');
  }
  if (typeof body?.brand?.name !== 'string' || !body.brand.name.trim()) throw failure('portal_release_health_invalid');
  return true;
}

async function verifyPortalDeployment({cf,fetchImpl,project,origin,markerId,wait,onRetry}) {
  const deadline = AbortSignal.timeout(visibilityTimeoutMs);
  let targetId, sawCanonical = false;
  try {
    for (let attempt=1; attempt<=retryDelaysMs.length+1; attempt++) {
      deadline.throwIfAborted();
      const metadata = await cf.request(project,{signal:deadline});
      const observed = matchingPortalDeployment(metadata,markerId);
      const target = observed ?? (sawCanonical ? undefined : matchingProductionDeployment(metadata?.latest_deployment,markerId));
      if (!target?.id || (targetId && targetId !== target.id)) throw failure('portal_release_deployment_mismatch');
      targetId = target.id;
      let reason = 'canonical_pending';
      if (observed) {
        sawCanonical = true;
        reason = 'marker_pending';
        if (await markerIsVisible(fetchImpl,origin,markerId,deadline)) {
          reason = 'portal_health_pending';
          if (await portalIsHealthy(fetchImpl,origin,deadline)) {
            const current = matchingPortalDeployment(await cf.request(project,{signal:deadline}),markerId);
            deadline.throwIfAborted();
            if (current?.id !== observed.id) throw failure('portal_release_deployment_mismatch');
            return {observed,attempts:attempt};
          }
        }
      }
      const delay = retryDelaysMs[attempt-1];
      if (delay === undefined) break;
      deadline.throwIfAborted();
      onRetry({attempt:attempt+1,reason});
      await wait(delay,deadline);
    }
  } catch(error) {
    if (!deadline.aborted) throw error;
  }
  throw failure('portal_release_visibility_timeout');
}

export async function recordPortalRelease({cf, fetchImpl, plan, state, wait=waitForRetry, onRetry=()=>{}}) {
  const publication = state.portalPublication;
  if (publication?.planId !== plan.id) throw failure('portal_release_publication_missing');
  const project = '/pages/projects/' + plan.installationId + '-portal';
  const origin = 'https://' + plan.config.domains.portalHostname;
  const {observed,attempts} = await verifyPortalDeployment({cf,fetchImpl,project,origin,markerId:publication.id,wait,onRetry});

  const endedAt = observed.latest_stage.ended_on;
  if (typeof endedAt !== 'string' || !Number.isFinite(Date.parse(endedAt))) throw failure('portal_release_confirmation_missing');
  const receipt = portalReleaseEvidenceSchema.parse({
    kind:'portal',
    deploymentId:observed.id,
    version:plan.release,
    sourceSha256:plan.fingerprint,
    artifactSha256:publication.artifactSha256,
    deployedAt:new Date(endedAt).toISOString(),
    status:'published'
  });
  const db = state.resources['d1:core'].id;
  const values = [receipt.deploymentId, publication.id, plan.installationId, receipt.version, receipt.sourceSha256,
    receipt.artifactSha256, receipt.deployedAt];
  await cf.query(db, `
    INSERT INTO portal_release_receipts(deployment_id,marker_id,installation_id,version,source_sha256,artifact_sha256,deployed_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(deployment_id) DO NOTHING
  `, values);
  const stored = await cf.query(db, `
    SELECT deployment_id,marker_id,installation_id,version,source_sha256,artifact_sha256,deployed_at
    FROM portal_release_receipts WHERE deployment_id=?
  `, [receipt.deploymentId]);
  const row = stored[0].results[0];
  if (!row || row.marker_id !== publication.id || row.installation_id !== plan.installationId
      || row.version !== receipt.version || row.source_sha256 !== receipt.sourceSha256
      || row.artifact_sha256 !== receipt.artifactSha256 || row.deployed_at !== receipt.deployedAt) {
    throw failure('portal_release_receipt_conflict');
  }
  return {portalRelease:receipt, portalVerification:{attempts}};
}
