import { objectRef, type MapObject, type ObjectRef } from '../../../src/shared/dataMap.ts';
import { appReleaseEvidenceSchema, releaseOutcome } from '../../../src/shared/improvementRelease.ts';
import {portalReleaseEvidenceSchema} from '../../../src/shared/portalRelease.ts';
import type { PagesContext } from '../env.ts';
import { HttpError, requireDb } from '../http.ts';

type ReleaseReader = (context: PagesContext, appId: string, deploymentId: string) => Promise<unknown>;
type PortalReleaseReader = (context: PagesContext, deploymentId: string) => Promise<unknown>;
type Row = {
  id: string; signalId: string; taskId: string; acceptanceId: string; appId: string | null; createdAt: string;
  outcome: string; releaseJson: string;
};
const pageSize = 5;
export function createReleaseObservationMapSource(readRelease?: ReleaseReader, readPortalRelease?: PortalReleaseReader) {
  const source = `
  SELECT o.id, o.task_id AS taskId, t.signal_id AS signalId, o.acceptance_id AS acceptanceId,
    CASE WHEN s.subject_type='app' THEN s.subject_id END AS appId,
    o.created_at AS createdAt, json_extract(o.input_json, '$.outcome') AS outcome, o.release_json AS releaseJson
  FROM improvement_release_observations o
  JOIN improvement_tasks t ON t.id=o.task_id AND t.author_user_id=o.author_user_id
  JOIN improvement_delivery_events a ON a.id=o.acceptance_id AND a.task_id=t.id AND a.signal_id=t.signal_id
    AND a.author_user_id=o.author_user_id AND a.kind='accepted'
  JOIN improvement_signals s ON s.id=t.signal_id AND s.author_user_id=o.author_user_id
  JOIN users u ON u.id=o.author_user_id AND u.status='active'
  WHERE o.author_user_id=? AND (
    ${readRelease ? "s.subject_type='app'" : '0'} OR ${readPortalRelease ? "(s.subject_type='workspace' AND s.subject_id='current')" : '0'}
  )`;
  function projector(context: PagesContext) {
    const releases = new Map<string, Promise<unknown>>();
    return async (row: Row) => {
      const raw: unknown = JSON.parse(row.releaseJson);
      const outcome = releaseOutcome.safeParse(row.outcome);
      if (row.appId === null) {
        const saved = portalReleaseEvidenceSchema.safeParse(raw);
        if (!readPortalRelease || !saved.success || !outcome.success || saved.data.status !== 'published') {
          throw new HttpError(502, 'data_map_release_observation_invalid');
        }
        const {deploymentId, version, artifactSha256, sourceSha256, deployedAt} = saved.data;
        const key = 'portal:' + deploymentId;
        const read = releases.get(key) ?? readPortalRelease(context, deploymentId);
        releases.set(key, read);
        const current = portalReleaseEvidenceSchema.safeParse(await read);
        if (!current.success || current.data.deploymentId !== deploymentId || current.data.version !== version ||
            current.data.artifactSha256 !== artifactSha256 || current.data.sourceSha256 !== sourceSha256 ||
            current.data.deployedAt !== deployedAt) throw new HttpError(502, 'data_map_release_observation_invalid');
        return {
          node: {ref: objectRef({kind:'release_observation',id:row.id}), kind:'release_observation',
            title:'Portal ' + version, status:outcome.data, source:'core', observedAt:row.createdAt} satisfies MapObject,
          signalId:row.signalId, taskId:row.taskId, acceptanceId:row.acceptanceId
        };
      }
      const snapshot = appReleaseEvidenceSchema.safeParse(raw);
      if (!readRelease || !snapshot.success || !outcome.success || snapshot.data.appId !== row.appId || snapshot.data.status !== 'published') {
        throw new HttpError(502, 'data_map_release_observation_invalid');
      }
      const { appId, deploymentId, version, artifactSha256 } = snapshot.data;
      const releaseRef: ObjectRef = {kind: 'app_version', parentId: appId, id: deploymentId};
      const key = objectRef(releaseRef);
      const currentRead = releases.get(key) ?? readRelease(context, appId, deploymentId);
      releases.set(key, currentRead);
      const current = appReleaseEvidenceSchema.safeParse(await currentRead);
      if (!current.success || current.data.appId !== appId || current.data.deploymentId !== deploymentId
        || current.data.version !== version || current.data.artifactSha256 !== artifactSha256) {
        throw new HttpError(502, 'data_map_release_observation_invalid');
      }
      return {
        node: {ref: objectRef({kind: 'release_observation', id: row.id}), kind: 'release_observation',
          title: version, status: outcome.data, source: 'core', observedAt: row.createdAt} satisfies MapObject,
        releaseRef, signalId: row.signalId, taskId: row.taskId, acceptanceId:row.acceptanceId
      };
    };
  }

  return {
    async read(context: PagesContext, userId: string, id: string) {
      const row = await requireDb(context.env.DB).prepare(`${source} AND o.id=?`).bind(userId, id).first<Row>();
      if (!row) throw new HttpError(404, 'data_map_object_not_found');
      return projector(context)(row);
    },
    async related(context: PagesContext, userId: string, ref: ObjectRef) {
      const db = requireDb(context.env.DB);
      const filter = ref.kind === 'feedback' ? 't.signal_id=?' : ref.kind === 'task' ? 'o.task_id=?'
        : "json_extract(o.release_json, '$.appId')=? AND json_extract(o.release_json, '$.deploymentId')=?";
      const coordinates = ref.kind === 'app_version' ? [ref.parentId!, ref.id] : [ref.id];
      const order = ref.kind === 'app_version' ? 'o.created_at DESC, o.id DESC' : 'o.revision DESC';
      const { results = [] } = await db.prepare(`${source} AND ${filter} ORDER BY ${order} LIMIT ?`)
        .bind(userId, ...coordinates, pageSize + 1).all<Row>();
      const project = projector(context);
      const items = await Promise.allSettled(results.slice(0, pageSize).map(project));
      const nodes: MapObject[] = [];
      let incomplete = false;
      for (const result of items) {
        if (result.status === 'fulfilled') nodes.push(result.value.node);
        else if (!(result.reason instanceof HttpError && [403, 404].includes(result.reason.status))) incomplete = true;
      }
      return {nodes, incomplete: incomplete || (nodes.length > 0 && results.length > pageSize)};
    }
  };
}
