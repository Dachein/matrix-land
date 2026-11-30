import { appReleaseEvidenceSchema, releaseCoordinate, releaseObservationInputSchema, type ReleaseObservation, type ReleaseObservationView } from '../../../src/shared/improvementRelease.ts';
import type { PagesContext } from '../env.ts';
import { HttpError, requireDb } from '../http.ts';
import { body, requestKey } from './service.ts';
import type { readAppReleaseEvidence, ReleaseReaderUser } from './releaseSource.ts';

type Dependencies = {
  resolveCurrentUser(context: PagesContext): Promise<ReleaseReaderUser>;
  readRelease: typeof readAppReleaseEvidence;
};

type Row = {
  id: string; task_id: string; acceptance_id: string; delivery_id: string; acceptance_revision: number; revision: number;
  input_json: string; release_json: string; created_at: string;
};

export function createImprovementReleaseObservationsApi(deps: Dependencies) {
  async function owned(context: PagesContext, signalId: string) {
    const user = await deps.resolveCurrentUser(context), db = requireDb(context.env.DB);
    const task = await db.prepare(`
      SELECT t.id, s.subject_id AS appId,
        EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=s.id) AS merged
      FROM improvement_tasks t
      JOIN improvement_signals s ON s.id=t.signal_id AND s.author_user_id=t.author_user_id
      JOIN users u ON u.id=t.author_user_id AND u.status='active'
      WHERE s.id=? AND t.author_user_id=? AND s.subject_type='app'
    `).bind(signalId, user.id).first<{ id: string; appId: string; merged: number }>();
    if (!task || !releaseCoordinate.safeParse(task.appId).success) throw new HttpError(404, 'release_app_improvement_not_found');
    return { user, db, task };
  }

  async function readRelease(context: PagesContext, user: ReleaseReaderUser, appId: string, deploymentId?: string) {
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
      release: appReleaseEvidenceSchema.parse(JSON.parse(row.release_json)),
      outcome: data.outcome, evidence: data.evidence, recordedAt: row.created_at
    };
  }

  return {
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
      const current = latest ? await readRelease(context, user, task.appId, latest.release.deploymentId) : null;
      if (latest && current && (current.version !== latest.release.version || current.artifactSha256 !== latest.release.artifactSha256)) {
        throw new HttpError(502, 'release_source_invalid');
      }
      return {
        acceptanceId: !task.merged && latestAcceptance?.kind === 'accepted' ? latestAcceptance.id : null,
        observations, latestReleaseStatus: current?.status ?? null,
        nextBefore: (rows.results ?? []).length > 20 ? observations.at(-1)!.revision : null
      };
    },

    async submit(context: PagesContext, signalId: string) {
      const { user, db, task } = await owned(context, signalId);
      const origin = context.request.headers.get('origin');
      if ((origin && origin !== new URL(context.request.url).origin) || context.request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new HttpError(403, 'release_origin_invalid');
      }
      if (!context.request.headers.get('content-type')?.toLowerCase().includes('application/json')) throw new HttpError(415, 'release_json_required');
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
