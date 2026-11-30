import {portalReleaseEvidenceSchema, portalReleaseMarkerPath, portalReleaseMarkerSchema} from '../../../src/shared/portalRelease.ts';
import type {PagesContext} from '../env.ts';
import {HttpError, requireDb} from '../http.ts';

export async function readPortalReleaseEvidence(context: PagesContext, deploymentId?: string) {
  const {ASSETS, PORTAL_URL, WORKSPACE_ORG_ID} = context.env;
  const origin = new URL(context.request.url).origin;
  if (!ASSETS || !WORKSPACE_ORG_ID || origin !== PORTAL_URL) throw new HttpError(404, 'portal_release_not_found');

  const response = await ASSETS.fetch(new URL(portalReleaseMarkerPath, origin));
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError(404, 'portal_release_not_found');
  }
  const marker = portalReleaseMarkerSchema.safeParse(await response.json().catch(() => undefined));
  if (!marker.success) throw new HttpError(502, 'portal_release_marker_invalid');
  const row = await requireDb(context.env.DB).prepare(`
    SELECT r.deployment_id AS deploymentId, r.version, r.source_sha256 AS sourceSha256,
      r.artifact_sha256 AS artifactSha256, r.deployed_at AS deployedAt,
      CASE WHEN r.deployment_id=live.deployment_id THEN 'published' ELSE 'superseded' END AS status
    FROM portal_release_receipts live JOIN portal_release_receipts r ON r.installation_id=live.installation_id
      AND r.deployment_id=COALESCE(?,live.deployment_id)
    WHERE live.installation_id=? AND live.marker_id=?
  `).bind(deploymentId ?? null, WORKSPACE_ORG_ID, marker.data.id).first<Record<string, unknown>>();
  if (!row) throw new HttpError(404, 'portal_release_not_found');
  const evidence = portalReleaseEvidenceSchema.safeParse({kind:'portal', ...row});
  if (!evidence.success) throw new HttpError(502, 'portal_release_receipt_invalid');
  return evidence.data;
}
