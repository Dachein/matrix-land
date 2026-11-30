import { appReleaseEvidenceSchema, readReleaseRecurrence, releaseCoordinate, releaseEvidenceSchema, releaseObservationInputSchema, releaseRecurrenceEvent, releaseRecurrenceInput, type ReleaseFollowUp, type ReleaseFollowUps, type ReleaseObservation, type ReleaseObservationView } from '../../../src/shared/improvementRelease.ts';
import type { PagesContext } from '../env.ts';
import { HttpError, requireDb } from '../http.ts';
import { body, requestKey } from './service.ts';
import type { readAppReleaseEvidence, ReleaseReaderUser } from './releaseSource.ts';
import {readPortalReleaseEvidence} from './portalReleaseSource.ts';
import {readReleaseRecurrences, recurrenceIndex} from './releaseRecurrences.ts';

type Dependencies = {
  resolveCurrentUser(context: PagesContext): Promise<ReleaseReaderUser>;
  readRelease: typeof readAppReleaseEvidence;
  readPortalRelease?: typeof readPortalReleaseEvidence;
};

type Row = {
  id: string; task_id: string; acceptance_id: string; delivery_id: string; acceptance_revision: number; revision: number;
  input_json: string; release_json: string; created_at: string;
};

const followUpLimit = 5;
const followUpSource = `CASE
  WHEN NOT json_valid(s.intake_context_json) THEN s.intake_kind
  WHEN json_extract(s.intake_context_json,'$.eventKind')='forum.feedback.created' THEN 'forum'
  ELSE s.intake_kind END`;
const followUpJson = "json_group_array(json_object('id',id,'title',title,'receivedAt',created_at,'source',source))";

function releasePost(request: Request) {
  const origin = request.headers.get('origin');
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new HttpError(403, 'release_origin_invalid');
  }
  if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) throw new HttpError(415, 'release_json_required');
}

async function readFollowUps(db: D1Database, userId: string, signalId: string, taskId: string, entry: ReleaseObservation): Promise<ReleaseFollowUps | null> {
  // Use the time each report was received as the feedback window boundary.
  // Both lists use one snapshot so a report moving between them appears once.
  const appId = 'appId' in entry.release ? entry.release.appId : null;
  const row = await db.prepare(`
    WITH boundary AS (
      SELECT (
        SELECT created_at FROM improvement_release_observations
        WHERE task_id=? AND author_user_id=? AND revision>? ORDER BY revision LIMIT 1
      ) AS through
      WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
        AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
    )
    SELECT through,
      (SELECT ${followUpJson} FROM (
        SELECT s.id, s.title, s.created_at, ${followUpSource} AS source
        FROM improvement_merges m JOIN improvement_signals s ON s.id=m.source_signal_id
        WHERE m.target_signal_id=? AND m.author_user_id=? AND s.author_user_id=?
          AND (${recurrenceIndex}) IS NULL
          AND (s.subject_type IN ('workspace','agent') OR (s.subject_type='app' AND s.subject_id=?))
          AND s.created_at>? AND s.created_at<=COALESCE(boundary.through,'9999-12-31T23:59:59.999Z')
        ORDER BY s.created_at DESC, s.id DESC LIMIT ?
      )) AS related,
      (SELECT ${followUpJson} FROM (
        SELECT s.id, s.title, s.created_at, ${followUpSource} AS source FROM improvement_signals s
        WHERE s.subject_type='app' AND s.author_user_id=? AND s.subject_id=? AND s.id<>?
          AND (${recurrenceIndex}) IS NULL
          AND s.created_at>? AND s.created_at<=COALESCE(boundary.through,'9999-12-31T23:59:59.999Z')
          AND NOT EXISTS(SELECT 1 FROM improvement_merges m WHERE m.source_signal_id=s.id)
        ORDER BY s.created_at DESC, s.id DESC LIMIT ?
      )) AS sameApp
    FROM boundary
  `).bind(taskId, userId, entry.revision, userId, signalId,
    signalId, userId, userId, appId, entry.recordedAt, followUpLimit + 1,
    userId, appId, signalId, entry.recordedAt, followUpLimit + 1
  ).first<{through: string | null; related: string; sameApp: string}>();
  if (!row) return null;
  const related = JSON.parse(row.related) as ReleaseFollowUp[], sameApp = JSON.parse(row.sameApp) as ReleaseFollowUp[];
  return {
    through: row.through, related: related.slice(0, followUpLimit), sameApp: sameApp.slice(0, followUpLimit),
    moreRelated: related.length > followUpLimit, moreSameApp: sameApp.length > followUpLimit,
    ...await readReleaseRecurrences(db,userId,entry.id)
  };
}

export function createImprovementReleaseObservationsApi(deps: Dependencies) {
  async function owned(context: PagesContext, signalId: string) {
    const user = await deps.resolveCurrentUser(context), db = requireDb(context.env.DB);
    const task = await db.prepare(`
      SELECT t.id, CASE WHEN s.subject_type='app' THEN s.subject_id END AS appId,
        EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=s.id) AS merged
      FROM improvement_tasks t
      JOIN improvement_signals s ON s.id=t.signal_id AND s.author_user_id=t.author_user_id
      JOIN users u ON u.id=t.author_user_id AND u.status='active'
      WHERE s.id=? AND t.author_user_id=? AND (s.subject_type='app' OR (s.subject_type='workspace' AND s.subject_id='current'))
    `).bind(signalId, user.id).first<{ id: string; appId: string | null; merged: number }>();
    if (!task || (task.appId !== null && !releaseCoordinate.safeParse(task.appId).success)) throw new HttpError(404, 'release_app_improvement_not_found');
    return { user, db, task };
  }

  async function readRelease(context: PagesContext, user: ReleaseReaderUser, appId: string | null, deploymentId?: string) {
    if (appId === null) return (deps.readPortalRelease ?? readPortalReleaseEvidence)(context, deploymentId);
    const parsed = appReleaseEvidenceSchema.safeParse(await deps.readRelease(context, user, appId, deploymentId));
    if (!parsed.success || parsed.data.appId !== appId || (deploymentId ? parsed.data.deploymentId !== deploymentId : parsed.data.status !== 'published')) throw new HttpError(502, 'release_source_invalid');
    return parsed.data;
  }

  function head(db: D1Database, taskId: string) {
    return db.prepare('SELECT id, kind FROM improvement_delivery_events WHERE task_id=? ORDER BY revision DESC LIMIT 1')
      .bind(taskId).first<{ id: string; kind: string }>();
  }

  function observation(row: Row): ReleaseObservation {
    const data = releaseObservationInputSchema.parse(JSON.parse(row.input_json));
    return {
      id: row.id, revision: row.revision, acceptanceId: row.acceptance_id, deliveryId: row.delivery_id, acceptanceRevision: row.acceptance_revision,
      release: releaseEvidenceSchema.parse(JSON.parse(row.release_json)),
      outcome: data.outcome, evidence: data.evidence, recordedAt: row.created_at
    };
  }

  async function verifyObservedRelease(context: PagesContext, user: ReleaseReaderUser, appId: string | null, entry: ReleaseObservation) {
    const saved = entry.release;
    if (('appId' in saved ? saved.appId : null) !== appId) throw new HttpError(502, 'release_source_invalid');
    const current = await readRelease(context, user, appId, saved.deploymentId);
    if (current.version !== saved.version || current.artifactSha256 !== saved.artifactSha256 ||
      ('kind' in saved && (!('kind' in current) || current.sourceSha256 !== saved.sourceSha256 || current.deployedAt !== saved.deployedAt))) {
      throw new HttpError(502, 'release_source_invalid');
    }
    return current;
  }

  async function checkedObservation(context: PagesContext, observationId: string, {user,db,task}: Awaited<ReturnType<typeof owned>>) {
    const row = await db.prepare(`
      SELECT r.*, a.delivery_id, a.revision AS acceptance_revision FROM improvement_release_observations r
      JOIN improvement_delivery_events a ON a.id=r.acceptance_id AND a.task_id=r.task_id AND a.kind='accepted'
      WHERE r.id=? AND r.task_id=? AND r.author_user_id=?
    `).bind(observationId, task.id, user.id).first<Row>();
    if (!row) throw new HttpError(404, 'release_follow_ups_not_found');
    const entry = observation(row);
    const current = await verifyObservedRelease(context, user, task.appId, entry);
    return {user,db,task,entry,current};
  }

  async function readObservationFollowUps(context: PagesContext, signalId: string, observationId: string) {
    const source = await owned(context, signalId);
    if (source.task.merged) throw new HttpError(404, 'release_follow_ups_not_found');
    const {user,db,task,entry,current}=await checkedObservation(context,observationId,source);
    const followUps = await readFollowUps(db, user.id, signalId, task.id, entry);
    if (!followUps) throw new HttpError(404, 'release_follow_ups_not_found');
    return {observation:entry, currentReleaseStatus:current.status, followUps};
  }

  return {
    readObservationFollowUps,
    async readRecurrenceOrigin(context: PagesContext, signalId: string) {
      const user = await deps.resolveCurrentUser(context), db = requireDb(context.env.DB);
      const report = await db.prepare(`SELECT s.intake_kind AS kind, s.intake_context_json AS intake
        FROM improvement_signals s JOIN users u ON u.id=s.author_user_id AND u.status='active'
        WHERE s.id=? AND s.author_user_id=?`).bind(signalId,user.id).first<{kind:string;intake:string}>();
      if (!report) throw new HttpError(404, 'improvement_not_found');
      const recurrence = readReleaseRecurrence(report.kind, report.intake);
      if (!recurrence) return null;
      const origin = await db.prepare(`SELECT t.signal_id AS signalId FROM improvement_release_observations o
        JOIN improvement_tasks t ON t.id=o.task_id AND t.author_user_id=o.author_user_id
        WHERE o.id=? AND o.author_user_id=?`).bind(recurrence.observationId,user.id).first<{signalId:string}>();
      if (!origin) throw new HttpError(404, 'release_observation_not_found');
      const {entry,current} = await checkedObservation(context, recurrence.observationId, await owned(context, origin.signalId));
      return {signalId:origin.signalId, observation:entry, currentReleaseStatus:current.status};
    },
    async currentRelease(context: PagesContext, signalId: string) {
      const {user, db, task} = await owned(context, signalId);
      const acceptance = await head(db, task.id);
      if (task.merged || acceptance?.kind !== 'accepted') throw new HttpError(409, 'release_acceptance_changed');
      const release = await readRelease(context, user, task.appId);
      return {acceptanceId: acceptance.id, release};
    },

    async read(context: PagesContext, signalId: string): Promise<ReleaseObservationView> {
      const { user, db, task } = await owned(context, signalId);
      const rawBefore = new URL(context.request.url).searchParams.get('before');
      const before = rawBefore === null ? Number.MAX_SAFE_INTEGER : Number(rawBefore);
      if (!Number.isSafeInteger(before) || before < 1) throw new HttpError(400, 'release_history_cursor_invalid');
      const latestAcceptance = await head(db, task.id);
      const rows = await db.prepare(`
        SELECT r.*, a.delivery_id, a.revision AS acceptance_revision FROM improvement_release_observations r
        JOIN improvement_delivery_events a ON a.id=r.acceptance_id AND a.task_id=r.task_id AND a.kind='accepted'
        WHERE r.task_id=? AND r.author_user_id=? AND r.revision<? ORDER BY r.revision DESC LIMIT 21
      `).bind(task.id, user.id, before).all<Row>();
      const observations = (rows.results ?? []).slice(0, 20).map(observation);
      const latest = observations[0];
      const current = latest ? await verifyObservedRelease(context, user, task.appId, latest) : null;
      return {
        acceptanceId: !task.merged && latestAcceptance?.kind === 'accepted' ? latestAcceptance.id : null,
        observations, latestReleaseStatus: current?.status ?? null,
        followUps: latest && !task.merged ? await readFollowUps(db, user.id, signalId, task.id, latest) : null,
        nextBefore: (rows.results ?? []).length > 20 ? observations.at(-1)!.revision : null
      };
    },

    async followUps(context: PagesContext, signalId: string, observationId: string) {
      return (await readObservationFollowUps(context, signalId, observationId)).followUps;
    },

    async reportRecurrence(context: PagesContext, signalId: string, observationId: string) {
      const source=await owned(context,signalId);
      releasePost(context.request);
      const key = 'recurrence:' + requestKey(context.request);
      const parsed = releaseRecurrenceInput.safeParse(await body(context.request));
      if (!parsed.success) throw new HttpError(400,'invalid_improvement_input');
      if (source.task.merged) throw new HttpError(404, 'release_follow_ups_not_found');
      const {user,db,task}=await checkedObservation(context,observationId,source);
      const {title,description}=parsed.data;
      const intake=JSON.stringify({eventKind:releaseRecurrenceEvent,observationId});
      const id=crypto.randomUUID(), now=new Date().toISOString();
      await db.batch([
        db.prepare(`INSERT INTO improvement_signals
          (id,author_user_id,request_key,title,description,subject_type,subject_id,created_at,intake_kind,intake_context_json)
          SELECT ?,s.author_user_id,?,?,?,s.subject_type,s.subject_id,?,'portal',?
          FROM improvement_release_observations r JOIN improvement_tasks t ON t.id=r.task_id AND t.author_user_id=r.author_user_id
          JOIN improvement_signals s ON s.id=t.signal_id AND s.author_user_id=r.author_user_id
          JOIN users u ON u.id=s.author_user_id AND u.status='active'
          WHERE r.id=? AND t.id=? AND s.id=? AND s.author_user_id=?
            AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=s.id)
          ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(id,key,title,description,now,intake,observationId,task.id,signalId,user.id),
        db.prepare(`INSERT INTO improvement_events
          (id,signal_id,actor_user_id,kind,created_at,actor_kind,actor_context_json)
          SELECT ?,id,author_user_id,'signal.received',created_at,intake_kind,intake_context_json
          FROM improvement_signals WHERE id=?`).bind(crypto.randomUUID(),id)
      ]);
      const saved=await db.prepare(`SELECT id,title,description,intake_context_json AS intake FROM improvement_signals
        WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<{id:string;title:string;description:string;intake:string}>();
      if (!saved) throw new HttpError(409,'release_recurrence_changed');
      if (saved.title!==title || saved.description!==description || saved.intake!==intake) throw new HttpError(409,'idempotency_key_conflict');
      return {id:saved.id,replayed:saved.id!==id};
    },

    async submit(context: PagesContext, signalId: string) {
      const { user, db, task } = await owned(context, signalId);
      releasePost(context.request);
      const key = requestKey(context.request), input = releaseObservationInputSchema.safeParse(await body(context.request));
      if (!input.success) throw new HttpError(400, 'release_input_invalid');
      const data = input.data, inputJson = JSON.stringify(data);

      async function replay() {
        const prior = await db.prepare('SELECT id, task_id, revision, input_json FROM improvement_release_observations WHERE author_user_id=? AND request_key=?')
          .bind(user.id, key).first<Pick<Row, 'id' | 'task_id' | 'revision' | 'input_json'>>();
        if (prior && (prior.task_id !== task.id || prior.input_json !== inputJson)) throw new HttpError(409, 'idempotency_key_conflict');
        return prior;
      }

      const existing = await replay();
      if (existing) {
        await readRelease(context, user, task.appId, data.deploymentId);
        return { id: existing.id, revision: existing.revision, replayed: true };
      }
      const acceptance = await head(db, task.id);
      if (task.merged || acceptance?.kind !== 'accepted' || acceptance.id !== data.acceptanceId) {
        throw new HttpError(409, 'release_acceptance_changed');
      }
      const release = await readRelease(context, user, task.appId, data.deploymentId);
      if (release.status !== 'published') throw new HttpError(409, 'release_not_current');
      const id = crypto.randomUUID();
      await db.prepare(`
        INSERT INTO improvement_release_observations
          (id,task_id,acceptance_id,author_user_id,revision,request_key,input_json,release_json,created_at)
        SELECT ?,?,?,?,COALESCE((SELECT MAX(revision) FROM improvement_release_observations WHERE task_id=?),0)+1,?,?,?,?
        WHERE (
          SELECT id FROM improvement_delivery_events
          WHERE task_id=? AND author_user_id=? ORDER BY revision DESC LIMIT 1
        )=?
        AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
        ON CONFLICT DO NOTHING
      `).bind(id, task.id, data.acceptanceId, user.id, task.id, key, inputJson, JSON.stringify(release), new Date().toISOString(),
        task.id, user.id, data.acceptanceId, signalId, user.id).run();
      const saved = await replay();
      if (!saved) throw new HttpError(409, 'release_acceptance_changed');
      return { id: saved.id, revision: saved.revision, replayed: saved.id !== id };
    }
  };
}
