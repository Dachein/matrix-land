import {readPortalReleaseMarker, readPortalReleaseReceipt} from '../../../../../functions/api/improvements/portalReleaseSource.ts';
import type {PagesContext} from '../../../../../functions/api/env.ts';
import {portalReleaseMarkerPath} from '../../../../../src/shared/portalRelease.ts';
import {HttpError, type Env, type Principal} from '../../types.ts';

export function createMcpPortalReleaseReader(env: Env, principal: Principal) {
  const installationId = env.WORKSPACE_ORG_ID;
  let marker: ReturnType<typeof readMarker> | undefined;

  async function readMarker(signal: AbortSignal) {
    const configured = env.PORTAL_URL;
    if (!configured || !URL.canParse(configured)) throw new HttpError(503, 'portal_release_source_unavailable');
    const origin = new URL(configured);
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) {
      throw new HttpError(503, 'portal_release_source_unavailable');
    }
    let response: Response;
    try {
      response = await fetch(new URL(portalReleaseMarkerPath, origin), {
        headers:{accept:'application/json','cache-control':'no-cache'},
        redirect:'error',
        signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])
      });
    } catch {
      throw new HttpError(502, 'portal_release_source_unavailable');
    }
    if (!response.ok && ![404,410].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw new HttpError(502, 'portal_release_source_unavailable');
    }
    return readPortalReleaseMarker(response);
  }

  return async (context: PagesContext, deploymentId?: string) => {
    if (!installationId) throw new HttpError(503, 'portal_release_source_unavailable');
    if (principal.orgId && principal.orgId !== installationId) throw new HttpError(404, 'portal_release_not_found');
    const {id} = await (marker ??= readMarker(context.request.signal));
    return readPortalReleaseReceipt(env.DB, installationId, id, deploymentId);
  };
}
