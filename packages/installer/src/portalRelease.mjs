import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {portalReleaseEvidenceSchema, portalReleaseMarkerPath, portalReleaseMarkerSchema} from '../../../src/shared/portalRelease.ts';

export function portalReleaseCommitMessage(id) {
  return 'Matrix land Portal release ' + id;
}

export function matchingPortalDeployment(project, id) {
  const deploy = project?.canonical_deployment;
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

export async function recordPortalRelease({cf, fetchImpl, plan, state}) {
  const publication = state.portalPublication;
  if (publication?.planId !== plan.id) throw new Error('portal_release_publication_missing');
  const project = '/pages/projects/' + plan.installationId + '-portal';
  const observed = matchingPortalDeployment(await cf.request(project), publication.id);
  if (!observed) throw new Error('portal_release_deployment_mismatch');

  const url = new URL(portalReleaseMarkerPath, 'https://' + plan.config.domains.portalHostname);
  const response = await fetchImpl(url, {
    headers:{'cache-control':'no-cache'}, redirect:'error', signal:AbortSignal.timeout(15000)
  });
  const marker = response.ok ? portalReleaseMarkerSchema.safeParse(await response.json()) : undefined;
  if (!marker?.success || marker.data.id !== publication.id) throw new Error('portal_release_marker_mismatch');
  const current = matchingPortalDeployment(await cf.request(project), publication.id);
  if (current?.id !== observed.id) throw new Error('portal_release_deployment_mismatch');

  const endedAt = observed.latest_stage.ended_on;
  if (typeof endedAt !== 'string' || !Number.isFinite(Date.parse(endedAt))) throw new Error('portal_release_confirmation_missing');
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
    throw new Error('portal_release_receipt_conflict');
  }
  return receipt;
}
