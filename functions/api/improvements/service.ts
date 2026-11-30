import { HttpError, requireDb } from '../http.ts';
import type { PagesContext } from '../env.ts';

type Identity = { id: string };
type SignalInput = { title: string; description: string; subjectType: string; subjectId: string };
type Signal = SignalInput & { id: string; status: string; createdAt: string };
const projection = 'id, title, description, subject_type AS subjectType, subject_id AS subjectId, status, created_at AS createdAt';

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new HttpError(400, 'invalid_improvement_input');
  }
  return value.trim();
}
async function body(request: Request): Promise<Record<string, unknown>> {
  // Bound bytes before JSON parsing, including requests without Content-Length.
  if (!request.headers.get('content-type')?.includes('application/json')) throw new HttpError(415, 'json_required');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'invalid_improvement_input');
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 32768) { await reader.cancel(); throw new HttpError(413, 'improvement_input_too_large'); }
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
function requestKey(request: Request) {
  const key = request.headers.get('idempotency-key') ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(key)) throw new HttpError(400, 'idempotency_key_required');
  return key;
}
async function ownedSignal(db: D1Database, id: string, author: string) {
  const signal = await db.prepare(`SELECT ${projection} FROM improvement_signals WHERE id = ? AND author_user_id = ?`).bind(id, author).first<Signal>();
  if (!signal) throw new HttpError(404, 'improvement_not_found');
  return signal;
}

export function createImprovementsApi(deps: { resolveCurrentUser(context: PagesContext): Promise<Identity> }) {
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
        db.prepare(`INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(id,user.id,key,title,description,subjectType,subjectId,now),
        db.prepare(`INSERT INTO improvement_events(id,signal_id,actor_user_id,kind,created_at) SELECT ?,id,author_user_id,'signal.received',created_at FROM improvement_signals WHERE id = ? ON CONFLICT(signal_id,kind) DO NOTHING`).bind(crypto.randomUUID(),id)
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
      const events = await db.prepare('SELECT kind, created_at AS createdAt FROM improvement_events WHERE signal_id = ? ORDER BY created_at, rowid').bind(id).all();
      return { signal, task, events: events.results ?? [] };
    },
    async propose(context: PagesContext, id: string) {
      const user = await deps.resolveCurrentUser(context); const db = requireDb(context.env.DB);
      await ownedSignal(db,id,user.id);
      const input = await body(context.request);
      if (Object.keys(input).some(k => !['objective','acceptanceCriteria'].includes(k))) throw new HttpError(400, 'invalid_improvement_input');
      const objective = text(input.objective,4000), criteria = text(input.acceptanceCriteria,4000);
      const taskId = crypto.randomUUID(), now = new Date().toISOString();
      await db.batch([
        db.prepare(`INSERT INTO improvement_tasks(id,signal_id,author_user_id,objective,acceptance_criteria,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(signal_id) DO NOTHING`).bind(taskId,id,user.id,objective,criteria,now),
        db.prepare(`UPDATE improvement_signals SET status = 'proposed' WHERE id = ? AND author_user_id = ?`).bind(id,user.id),
        db.prepare(`INSERT INTO improvement_events(id,signal_id,actor_user_id,kind,created_at) SELECT ?,signal_id,author_user_id,'task.proposed',created_at FROM improvement_tasks WHERE id = ? ON CONFLICT(signal_id,kind) DO NOTHING`).bind(crypto.randomUUID(),taskId)
      ]);
      const task = await db.prepare('SELECT id, objective, acceptance_criteria AS acceptanceCriteria, status FROM improvement_tasks WHERE signal_id = ? AND author_user_id = ?').bind(id,user.id).first<{ id:string; objective:string; acceptanceCriteria:string; status:string }>();
      if (!task) throw new HttpError(500, 'improvement_write_failed');
      if (task.objective !== objective || task.acceptanceCriteria !== criteria) throw new HttpError(409, 'improvement_proposal_conflict');
      return { task, replayed: task.id !== taskId };
    }
  };
}
