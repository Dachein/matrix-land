import type {PagesContext} from '../../../../functions/api/env.ts';
import {createImprovementReleaseObservationsApi} from '../../../../functions/api/improvements/releaseObservations.ts';
import {readAppReleaseEvidence} from '../../../../functions/api/improvements/releaseSource.ts';
import {objectRef} from '../../../../src/shared/dataMap.ts';
import type {ReleaseObservation} from '../../../../src/shared/improvementRelease.ts';
import {HttpError, type Env, type Principal} from '../types.ts';
import {createMcpPortalReleaseReader} from './clients/portalRelease.ts';

function releaseMetadata(observation: ReleaseObservation, currentReleaseStatus: ReleaseObservation['release']['status'] | null) {
  const {evidence: _evidence, release, ...metadata} = observation;
  return {...metadata, mapRef:objectRef({kind:'release_observation',id:observation.id}), recordedRelease:release, currentReleaseStatus};
}

export async function readMcpImprovementRelease(request: Request, env: Env, principal: Principal,
  resolveUser: () => Promise<{id: string}>, signalId: string,
  selection: {action:'observations'} | {action:'follow_ups';observationId:string} | {action:'origin'}) {
  if (env.WORKSPACE_ORG_ID && principal.orgId && principal.orgId !== env.WORKSPACE_ORG_ID) {
    throw new HttpError(404, 'release_observation_not_found');
  }
  const context = {request,env:{
    DB:env.DB, APPS_WORKER_URL:env.APPS_WORKER_URL, APPS_JWT_SECRET:env.APPS_JWT_SECRET,
    APPS_ORG_ID:env.APPS_ORG_ID, APPS_ORG_SLUG:env.APPS_ORG_SLUG, PORTAL_ISSUER:env.PORTAL_URL??env.AUTH_ISSUER
  }} as PagesContext;
  const api = createImprovementReleaseObservationsApi({
    resolveCurrentUser:async () => ({
      ...(await resolveUser()), name:principal.name??'', email:principal.email??'', team:principal.team??'',
      role:principal.role==='admin'?'admin':'member', departmentId:principal.departmentId, departmentPath:principal.departmentPath
    }),
    readRelease:readAppReleaseEvidence,
    readPortalRelease:createMcpPortalReleaseReader(env,principal)
  });

  if (selection.action === 'origin') {
    const origin = await api.readRecurrenceOrigin(context,signalId);
    return {origin:origin && {signalId:origin.signalId,observation:releaseMetadata(origin.observation,origin.currentReleaseStatus)}};
  }
  if (selection.action === 'follow_ups') {
    const selected = await api.readObservationFollowUps(context,signalId,selection.observationId);
    return {observation:releaseMetadata(selected.observation,selected.currentReleaseStatus),followUps:selected.followUps};
  }
  const view = await api.read(context,signalId);
  return {
    acceptanceId:view.acceptanceId,
    observations:view.observations.map((entry,index) => releaseMetadata(entry,index===0?view.latestReleaseStatus:null)),
    followUps:view.followUps,
    nextBefore:view.nextBefore
  };
}
