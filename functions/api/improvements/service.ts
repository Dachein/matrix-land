import {failedRunSource} from './runtimeFailureSource.ts';
import { HttpError, requireDb } from '../http.ts';
import type { PagesContext } from '../env.ts';
import { sourceReference, sourceSnapshot, requireSourceModule, type SourceResolver } from './sources.ts';

type Identity = { id: string };
type SignalInput = { title: string; description: string; subjectType: string; subjectId: string };
type Signal = SignalInput & { id: string; status: string; createdAt: string; mergedInto?: string | null; intakeKind?: string; intakeContext?: string };
const projection = 'id, title, description, subject_type AS subjectType, subject_id AS subjectId, status, created_at AS createdAt, intake_kind AS intakeKind, intake_context_json AS intakeContext, (SELECT target_signal_id FROM improvement_merges WHERE source_signal_id = improvement_signals.id) AS mergedInto';

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new HttpError(400, 'invalid_improvement_input');
  }
  return value.trim();
}
export async function body(request: Request, maxBytes = 32768): Promise<Record<string, unknown>> {
  // Bound bytes before JSON parsing, including requests without Content-Length.
  if (!request.headers.get('content-type')?.includes('application/json')) throw new HttpError(415, 'json_required');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'invalid_improvement_input');
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, 'improvement_input_too_large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let result: unknown;
  try { result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new HttpError(400, 'invalid_improvement_input'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new HttpError(400, 'invalid_improvement_input');
  return result as Record<string, unknown>;
}
export function requestKey(request: Request) {
  const key = request.headers.get('idempotency-key') ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(key)) throw new HttpError(400, 'idempotency_key_required');
  return key;
}
async function ownedSignal(db: D1Database, id: string, author: string) {
  const signal = await db.prepare(`SELECT ${projection} FROM improvement_signals WHERE id = ? AND author_user_id = ?`).bind(id, author).first<Signal>();
  if (!signal) throw new HttpError(404, 'improvement_not_found');
  return signal;
}

export function createImprovementsApi(deps: { resolveCurrentUser(context: PagesContext): Promise<Identity>; resolveSource?: SourceResolver; intake?: {kind: 'mcp' | 'runtime'; context: Record<string, string>} }) {
  return {
    async list(context: PagesContext) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const cursor = new URL(context.request.url).searchParams.get('before');
      const boundary = cursor ? await ownedSignal(db,cursor,user.id) : undefined;
      const rows = boundary
        ? await db.prepare(`SELECT ${projection} FROM improvement_signals WHERE author_user_id = ? AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 101`).bind(user.id,boundary.createdAt,boundary.id).all<Signal>()
        : await db.prepare(`SELECT ${projection} FROM improvement_signals WHERE author_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 101`).bind(user.id).all<Signal>();
      const signals = (rows.results ?? []).slice(0,100), hasMore = (rows.results ?? []).length > 100;
      return { signals, nextCursor: hasMore ? signals[signals.length - 1].id : null };
    },
    async create(context: PagesContext) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const key = requestKey(context.request); const input = await body(context.request);
      if (Object.keys(input).some(k => !['title','description','subjectType','subjectId'].includes(k))) throw new HttpError(400, 'invalid_improvement_input');
      const title = text(input.title, 160), description = text(input.description, 8000);
      const subjectType = text(input.subjectType ?? 'workspace', 32);
      if (!['workspace','app','knowledge','agent'].includes(subjectType)) throw new HttpError(400, 'invalid_improvement_subject');
      // Subject references are unverified reporter-supplied context. Never dereference them here.
      const subjectId = text(input.subjectId ?? (subjectType === 'workspace' ? 'current' : undefined), 160);
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await db.batch([
        db.prepare(`INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at,intake_kind,intake_context_json) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(id,user.id,key,title,description,subjectType,subjectId,now,deps.intake?.kind ?? 'portal',JSON.stringify(deps.intake?.context ?? {})),
        db.prepare(`INSERT INTO improvement_events(id,signal_id,actor_user_id,kind,created_at,actor_kind,actor_context_json) SELECT ?,id,author_user_id,'signal.received',created_at,intake_kind,intake_context_json FROM improvement_signals WHERE id = ? ON CONFLICT(signal_id,kind) DO NOTHING`).bind(crypto.randomUUID(),id)
      ]);
      const signal = await db.prepare(`SELECT ${projection} FROM improvement_signals WHERE author_user_id = ? AND request_key = ?`).bind(user.id,key).first<Signal>();
      if (!signal) throw new HttpError(500, 'improvement_write_failed');
      if (signal.title !== title || signal.description !== description || signal.subjectType !== subjectType || signal.subjectId !== subjectId) throw new HttpError(409, 'idempotency_key_conflict');
      return { signal, replayed: signal.id !== id };
    },
    async detail(context: PagesContext, id: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const signal = await ownedSignal(db,id,user.id);
      const task = await db.prepare('SELECT id, objective, acceptance_criteria AS acceptanceCriteria, status, created_at AS createdAt FROM improvement_tasks WHERE signal_id = ? AND author_user_id = ?').bind(id,user.id).first();
      const events = await db.prepare('SELECT id, kind, created_at AS createdAt, actor_kind AS actorKind, actor_context_json AS actorContext FROM improvement_events WHERE signal_id = ? ORDER BY created_at, rowid').bind(id).all();
      const sources = await db.prepare('SELECT id, kind, reference_json AS reference, created_at AS createdAt FROM improvement_sources WHERE signal_id = ? AND author_user_id = ? ORDER BY created_at, id').bind(id,user.id).all<{id:string;kind:string;reference:string;createdAt:string}>();
      const references = (sources.results ?? []).map(source => ({ ...source, reference: JSON.parse(source.reference) }));
      const history = [...(events.results ?? []) as {id:string;kind:string;createdAt:string}[], ...references.map(source => ({id:source.id,kind:'source.attached',createdAt:source.createdAt}))];
      history.sort((a,b) => a.createdAt.localeCompare(b.createdAt));
      const mergedReports = await db.prepare(`SELECT s.id, s.title, m.reason, m.actor_kind AS actorKind, m.actor_context_json AS actorContext, m.created_at AS mergedAt, m.original_target_id AS originalTargetId
        FROM improvement_merges m JOIN improvement_signals s ON s.id=m.source_signal_id
        WHERE m.target_signal_id=? AND m.author_user_id=? ORDER BY m.created_at,m.id`).bind(id,user.id).all();
      const merge = await db.prepare('SELECT id, target_signal_id AS targetId, original_target_id AS originalTargetId, reason, actor_kind AS actorKind, actor_context_json AS actorContext, created_at AS createdAt FROM improvement_merges WHERE source_signal_id=? AND author_user_id=?').bind(id,user.id).first();
      return { signal, task, sources: references, events: history, mergedReports: mergedReports.results ?? [], merge };
    },
    async attachSource(context: PagesContext, id: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const signal = await ownedSignal(db,id,user.id);
      if (signal.mergedInto) throw new HttpError(409, 'improvement_merged');
      const reference = sourceReference(await body(context.request));
      requireSourceModule(context, reference);
      if (!deps.resolveSource) throw new HttpError(503, 'improvement_source_unavailable');
      const snapshot = await sourceSnapshot(await deps.resolveSource(context, reference));
      const sourceId = crypto.randomUUID(), now = new Date().toISOString(), key = JSON.stringify(reference);
      // One atomic insert enforces both the source deduplication and per-report cap.
      await db.prepare(`INSERT INTO improvement_sources(id,signal_id,author_user_id,kind,reference_json,snapshot_json,created_at)
        SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM improvement_sources WHERE signal_id = ?) < 20 AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id = ?)
        ON CONFLICT(author_user_id,kind,reference_json) DO NOTHING`).bind(sourceId,id,user.id,reference.kind,key,JSON.stringify(snapshot),now,id,id).run();
      const source = await db.prepare('SELECT id, signal_id AS signalId, created_at AS createdAt FROM improvement_sources WHERE author_user_id = ? AND kind = ? AND reference_json = ?').bind(user.id,reference.kind,key).first<{id:string;signalId:string;createdAt:string}>();
      if (!source) throw new HttpError(409, 'improvement_source_limit');
      if (source.signalId !== id) throw new HttpError(409, 'improvement_source_already_linked');
      return { source: {id:source.id,kind:reference.kind,reference,createdAt:source.createdAt}, replayed: source.id !== sourceId };
    },
    async readSource(context: PagesContext, id: string, sourceId: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      await ownedSignal(db,id,user.id);
      const source = await db.prepare('SELECT reference_json AS reference, snapshot_json AS snapshot, created_at AS createdAt FROM improvement_sources WHERE id = ? AND signal_id = ? AND author_user_id = ?').bind(sourceId,id,user.id).first<{reference:string;snapshot:string;createdAt:string}>();
      if (!source) throw new HttpError(404, 'improvement_source_not_found');
      if (!deps.resolveSource) throw new HttpError(503, 'improvement_source_unavailable');
      const reference = sourceReference(JSON.parse(source.reference));
      requireSourceModule(context, reference);
      // Never return a cached snapshot when the source can no longer be read.
      const snapshot = JSON.parse(source.snapshot) as Awaited<ReturnType<typeof sourceSnapshot>> & {projection?:string};
      if (snapshot.projection==='live_forum_topic' && reference.kind==='forum_topic') {
        const topic = await db.prepare("SELECT id FROM forum_topics WHERE id=? AND author_user_id=? AND is_anonymous=0 AND status='open'")
          .bind(reference.topicId,user.id).first();
        if (!topic) throw new HttpError(404,'improvement_source_unavailable');
        return {reference,snapshot:await sourceSnapshot(await deps.resolveSource(context,reference)),capturedAt:source.createdAt,changed:false,live:true};
      }
      const resolved = await deps.resolveSource(context, reference);
      const current = await sourceSnapshot(snapshot.projection==='failed_run_metadata'&&reference.kind==='agent_run'
        ? failedRunSource(reference,JSON.parse(resolved.content)) : resolved);
      return { reference, snapshot, capturedAt: source.createdAt, changed: current.sha256 !== snapshot.sha256 };
    },
    async merge(context: PagesContext, id: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const input = await body(context.request);
      if (Object.keys(input).some(key => !['targetId','reason'].includes(key))) throw new HttpError(400, 'invalid_improvement_input');
      const targetId = text(input.targetId,36), reason = text(input.reason,1000);
      if (!/^[a-f0-9-]{36}$/.test(targetId) || id === targetId) throw new HttpError(400, 'invalid_improvement_merge');
      await ownedSignal(db,id,user.id); await ownedSignal(db,targetId,user.id);
      const attempt = crypto.randomUUID(), now = new Date().toISOString();
      try { await db.batch([
        db.prepare(`INSERT INTO improvement_merges(id,source_signal_id,target_signal_id,original_target_id,author_user_id,reason,created_at,actor_kind,actor_context_json)
          SELECT ?,?,?,?,?,?,?,?,? WHERE
          NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id IN (?,?))
          AND (SELECT count(*) FROM improvement_merges WHERE target_signal_id IN (?,?)) < 99
          ON CONFLICT(source_signal_id) DO NOTHING`).bind(attempt,id,targetId,targetId,user.id,reason,now,deps.intake?.kind ?? 'portal',JSON.stringify(deps.intake?.context ?? {}),id,targetId,id,targetId),
        db.prepare(`UPDATE improvement_merges SET target_signal_id=? WHERE target_signal_id=? AND author_user_id=?
          AND EXISTS(SELECT 1 FROM improvement_merges WHERE id=?)`).bind(targetId,id,user.id,attempt)
      ]); } catch(error) {
        if(String(error).includes("improvement_execution_active"))throw new HttpError(409,"improvement_execution_active");
        if(String(error).includes("improvement_verification_active"))throw new HttpError(409,"improvement_verification_active");
        throw error;
      }
      const merge = await db.prepare('SELECT id, target_signal_id AS targetId, original_target_id AS originalTargetId, reason FROM improvement_merges WHERE source_signal_id=? AND author_user_id=?').bind(id,user.id).first<{id:string;targetId:string;originalTargetId:string;reason:string}>();
      if (!merge || merge.originalTargetId !== targetId || merge.reason !== reason) throw new HttpError(409, 'improvement_merge_conflict');
      return { merge, replayed: merge.id !== attempt };
    },
    async propose(context: PagesContext, id: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      const signal = await ownedSignal(db,id,user.id);
      if (signal.mergedInto) throw new HttpError(409, 'improvement_merged');
      const input = await body(context.request);
      if (Object.keys(input).some(k => !['objective','acceptanceCriteria'].includes(k))) throw new HttpError(400, 'invalid_improvement_input');
      const objective = text(input.objective,4000), criteria = text(input.acceptanceCriteria,4000);
      const taskId = crypto.randomUUID(), now = new Date().toISOString();
      await db.batch([
        db.prepare(`INSERT INTO improvement_tasks(id,signal_id,author_user_id,objective,acceptance_criteria,created_at) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?) ON CONFLICT(signal_id) DO NOTHING`).bind(taskId,id,user.id,objective,criteria,now,id),
        db.prepare(`UPDATE improvement_signals SET status = 'proposed' WHERE id = ? AND author_user_id = ? AND EXISTS(SELECT 1 FROM improvement_tasks WHERE id=?)`).bind(id,user.id,taskId),
        db.prepare(`INSERT INTO improvement_events(id,signal_id,actor_user_id,kind,created_at,actor_kind,actor_context_json) SELECT ?,signal_id,author_user_id,'task.proposed',created_at,?,? FROM improvement_tasks WHERE id = ? ON CONFLICT(signal_id,kind) DO NOTHING`).bind(crypto.randomUUID(),deps.intake?.kind ?? 'portal',JSON.stringify(deps.intake?.context ?? {}),taskId)
      ]);
      const task = await db.prepare('SELECT id, objective, acceptance_criteria AS acceptanceCriteria, status FROM improvement_tasks WHERE signal_id = ? AND author_user_id = ?').bind(id,user.id).first<{ id:string; objective:string; acceptanceCriteria:string; status:string }>();
      if (!task) throw new HttpError(409, 'improvement_merged_or_changed');
      if (task.objective !== objective || task.acceptanceCriteria !== criteria) throw new HttpError(409, 'improvement_proposal_conflict');
      return { task, replayed: task.id !== taskId };
    }
  };
}
