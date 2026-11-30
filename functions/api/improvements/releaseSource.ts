import { appReleaseEvidenceSchema } from '../../../src/shared/improvementRelease.ts';
import type { PortalCatalog } from '../../../src/shared/types.ts';
import { appsOrgContext } from '../appsProxy/context.ts';
import { signAppsToken } from '../appsProxy/tokenSigner.ts';
import type { PagesContext } from '../env.ts';
import { HttpError } from '../http.ts';

export type ReleaseReaderUser = Pick<PortalCatalog['currentUser'], 'id' | 'name' | 'email' | 'team' | 'role' | 'departmentId' | 'departmentPath'>;

export async function readAppReleaseEvidence(context: PagesContext, user: ReleaseReaderUser, appId: string, deploymentId?: string) {
  const { env } = context;
  let origin: URL;
  try {
    origin = new URL(env.APPS_WORKER_URL ?? '');
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) throw Error();
  } catch {
    throw new HttpError(503, 'release_source_unavailable');
  }
  const { orgId, orgSlug } = appsOrgContext(env, user);
  const now = Math.floor(Date.now() / 1000);
  const token = await signAppsToken(env, {
    typ: 'apps_access', iss: env.PORTAL_ISSUER ?? 'frontier-workspace',
    sub: user.id, email: user.email, name: user.name, org_id: orgId, org_slug: orgSlug,
    platform_role: user.role, department_id: user.departmentId, department_path: user.departmentPath ?? [],
    scopes: ['apps:apps:read'], iat: now, exp: now + 60
  });
  const url = new URL('/release-evidence/' + encodeURIComponent(appId) + (deploymentId ? '/' + encodeURIComponent(deploymentId) : ''), origin);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET', redirect: 'error',
      signal: AbortSignal.any([context.request.signal, AbortSignal.timeout(8000)]),
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' }
    });
  } catch {
    throw new HttpError(502, 'release_source_unavailable');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError([401, 403, 404].includes(response.status) ? 404 : 502, 'release_source_unavailable');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, 'release_source_invalid');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let json = '', size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        throw Error();
      }
      json += decoder.decode(value, { stream: true });
    }
    const result = appReleaseEvidenceSchema.parse(JSON.parse(json + decoder.decode()));
    if (result.appId !== appId || (deploymentId ? result.deploymentId !== deploymentId : result.status !== 'published')) throw Error();
    return result;
  } catch {
    throw new HttpError(502, 'release_source_invalid');
  } finally {
    reader.releaseLock();
  }
}
