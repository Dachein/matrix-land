import { deliveryInputSchema, deliveryReviewSchema, type DeliveryReport, type DeliveryRun, type DeliveryState, type DeliveryView } from '../../../src/shared/improvementDelivery.ts';
import type { PagesContext } from '../env.ts';
import { HttpError, requireDb } from '../http.ts';
import { body, requestKey } from './service.ts';
import { requireSourceModule } from './sources.ts';

type Row = { id: string; task_id: string; signal_id: string; revision: number; kind: Exclude<DeliveryState,'draft'>; delivery_id: string; payload_json: string; input_json: string; actor_kind: string; created_at: string };
type Dependencies = {
  resolveCurrentUser(context: PagesContext): Promise<{id:string}>;
  readRun?(context: PagesContext, reference: NonNullable<DeliveryReport['run']>): Promise<Record<string,unknown>>;
  intake?: { kind: 'mcp' | 'runtime'; context: Record<string,string> };
};

export function createImprovementDeliveriesApi(deps: Dependencies) {
  async function owned(context: PagesContext, id: string) {
    const user = await deps.resolveCurrentUser(context), db = requireDb(context.env.DB);
    const task = await db.prepare(`SELECT t.id, EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=t.signal_id) AS merged
      FROM improvement_tasks t WHERE t.signal_id=? AND t.author_user_id=?`).bind(id,user.id).first<{id:string;merged:number}>();
    if (!task) throw new HttpError(404,'improvement_task_not_found');
    return { user, db, task };
  }
  async function head(db: D1Database, taskId: string) {
    return db.prepare('SELECT * FROM improvement_delivery_events WHERE task_id=? ORDER BY revision DESC LIMIT 1').bind(taskId).first<Row>();
  }
  async function run(context: PagesContext, reference: DeliveryReport['run']): Promise<DeliveryRun | null> {
    if (!reference) return null;
    requireSourceModule(context,{kind:'agent_run',...reference});
    if (!deps.readRun) throw new HttpError(503,'delivery_runtime_unavailable');
    const value = await deps.readRun(context,reference);
    if (value.id !== reference.runId || value.taskId !== reference.taskId || typeof value.status !== 'string') throw new HttpError(502,'delivery_runtime_invalid');
    return { id: reference.runId, taskId: reference.taskId, status: value.status,
      ...(typeof value.releaseId === 'string' ? {releaseId:value.releaseId} : {}),
      ...(typeof value.completedAt === 'string' ? {completedAt:value.completedAt} : {}) };
  }
  async function replay(db: D1Database, author: string, key: string, taskId: string, input: string) {
    const row = await db.prepare('SELECT * FROM improvement_delivery_events WHERE author_user_id=? AND request_key=?').bind(author,key).first<Row>();
    if (row && (row.task_id !== taskId || row.input_json !== input)) throw new HttpError(409,'idempotency_key_conflict');
    return row;
  }
  async function append(context: PagesContext, signalId: string, review: boolean) {
    const {user,db,task} = await owned(context,signalId);
    if (review && deps.intake) throw new HttpError(403,'human_review_required');
    const key = requestKey(context.request), raw = await body(context.request);
    const parsed = review ? deliveryReviewSchema.safeParse(raw) : deliveryInputSchema.safeParse(raw);
    if (!parsed.success) throw new HttpError(400,'invalid_delivery_input');
    const data = parsed.data, input = JSON.stringify({operation:review?'review':'submit',...data});
    const previous = await replay(db,user.id,key,task.id,input);
    if (previous) return {eventId:previous.id,revision:previous.revision,replayed:true};
    if (task.merged) throw new HttpError(409,'improvement_merged');
    const latest = await head(db,task.id);
    if ((latest?.revision ?? 0) !== data.baseRevision) throw new HttpError(409,'delivery_revision_conflict');
    const id = crypto.randomUUID(), now = new Date().toISOString();
    let kind: Row['kind'] = 'submitted', deliveryId: string = id, payload: unknown;
    let verifiedRun: DeliveryRun | null = null;
    if ('report' in data) {
      if (latest && !['rejected','reopened'].includes(latest.kind)) throw new HttpError(409,'delivery_review_required');
      payload = {report:data.report,run:await run(context,data.report.run)};
    } else {
      if (!latest || latest.delivery_id !== data.deliveryId) throw new HttpError(409,'delivery_changed');
      if (data.decision === 'reopened' ? latest.kind !== 'accepted' : latest.kind !== 'submitted') throw new HttpError(409,'delivery_state_conflict');
      if (data.decision === 'accepted') {
        const report = (JSON.parse(latest.payload_json) as {report:DeliveryReport}).report;
        if (report.checks.some(check => check.outcome !== 'passed')) throw new HttpError(409,'delivery_checks_incomplete');
        const currentRun = await run(context,report.run);
        if (currentRun && currentRun.status !== 'completed') throw new HttpError(409,'delivery_run_incomplete');
        verifiedRun = currentRun;
      }
      kind = data.decision; deliveryId = data.deliveryId;
      payload = {reason:data.reason,confirmed:true,verifiedRun};
    }
    // The head revision is checked inside the atomic insert as well as above.
    // No external side effect is initiated by a delivery or review record.
    await db.prepare(`INSERT INTO improvement_delivery_events
      (id,signal_id,task_id,author_user_id,revision,kind,delivery_id,payload_json,input_json,request_key,actor_kind,actor_context_json,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?
      WHERE COALESCE((SELECT MAX(revision) FROM improvement_delivery_events WHERE task_id=?),0)=?
      AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
      ON CONFLICT DO NOTHING`).bind(id,signalId,task.id,user.id,data.baseRevision+1,kind,deliveryId,JSON.stringify(payload),input,key,deps.intake?.kind??'portal',JSON.stringify(deps.intake?.context??{}),now,task.id,data.baseRevision,signalId).run();
    const saved = await replay(db,user.id,key,task.id,input);
    if (!saved) throw new HttpError(409,'delivery_revision_conflict');
    return {eventId:saved.id,revision:saved.revision,replayed:saved.id!==id};
  }
  return {
    submit: (context: PagesContext,id: string) => append(context,id,false),
    review: (context: PagesContext,id: string) => append(context,id,true),
    async read(context: PagesContext,id: string): Promise<DeliveryView> {
      const {db,task} = await owned(context,id), latest = await head(db,task.id);
      const query = new URL(context.request.url).searchParams;
      const before = query.has('before') ? Number(query.get('before')) : 1000001;
      if (!Number.isInteger(before) || before < 1 || before > 1000001) throw new HttpError(400,'invalid_delivery_cursor');
      const rows = await db.prepare('SELECT * FROM improvement_delivery_events WHERE task_id=? AND revision<? ORDER BY revision DESC LIMIT 21').bind(task.id,before).all<Row>();
      const selected = query.get('delivery') ?? latest?.delivery_id;
      const row = selected ? await db.prepare("SELECT * FROM improvement_delivery_events WHERE task_id=? AND id=? AND kind='submitted'").bind(task.id,selected).first<Row>() : null;
      if (selected && !row) throw new HttpError(404,'delivery_not_found');
      let delivery: DeliveryView['delivery'] = null;
      if (row) {
        const {report} = JSON.parse(row.payload_json) as {report:DeliveryReport};
        let current: DeliveryRun | null = null, available = true;
        try { current = await run(context,report.run); } catch { available = false; }
        delivery = {id:row.id,report,createdAt:row.created_at,actorKind:row.actor_kind,run:current,runAvailable:available};
      }
      const events = (rows.results??[]).slice(0,20).map(row=>({id:row.id,revision:row.revision,kind:row.kind,deliveryId:row.delivery_id,actorKind:row.actor_kind,createdAt:row.created_at,...(row.kind!=='submitted'?{reason:JSON.parse(row.payload_json).reason as string}:{})}));
      return {revision:latest?.revision??0,state:latest?.kind??'draft',currentDeliveryId:latest?.delivery_id??null,readOnly:Boolean(task.merged),delivery,events,nextBefore:(rows.results??[]).length>20?events.at(-1)!.revision:null};
    }
  };
}
