import { taskExecutionLimitsSchema, type TaskExecutionLimits, type TaskExecutionReport } from '../../../src/shared/taskExecution.ts';
import { RuntimeHttpError, type RuntimeMode } from './types.ts';
import {readDelegationOrigin,budgetEventsSql,budgetBindings} from './delegationScope.ts';

type Scope = { mateId: string; userId: string; mode: RuntimeMode; taskId: string };
export function executionLimits(value: unknown): TaskExecutionLimits | undefined {
  if (value === undefined) return undefined;
  const parsed = taskExecutionLimitsSchema.safeParse(value);
  if (!parsed.success) throw new RuntimeHttpError(400, 'task_execution_limits_invalid');
  return parsed.data;
}

export async function readTaskExecution(db: D1Database, scope: Scope, limits: TaskExecutionLimits): Promise<TaskExecutionReport> {
  const origin=await readDelegationOrigin(db,scope);
  const root=origin?{...scope,mateId:origin.mateId,taskId:origin.taskId}:scope;
  const row = await db.prepare(`SELECT
    COALESCE(SUM(type='mate.task.model_admitted'),0) AS modelRequests,
    COALESCE(SUM(type='mate.task.tool_admitted'),0) AS toolCalls
    FROM (${budgetEventsSql})`)
    .bind(...budgetBindings(root)).first<{modelRequests:number;toolCalls:number}>();
  return { limits, usage: { modelRequests: Number(row?.modelRequests ?? 0), toolCalls: Number(row?.toolCalls ?? 0) },...(origin?{budgetScope:{mateId:root.mateId,taskId:root.taskId}}:{}) };
}

/** Persist admission before any model request/tool execution, including retries.
 * Counts survive isolate loss. An admitted request may fail before reaching the
 * provider; these are conservative attempt counts, not billing measurements. */
export class TaskExecutionBudget {
  violation?: string;
  private db: D1Database;
  private scope: Scope;
  private runId: string;
  readonly limits: TaskExecutionLimits;
  constructor(db: D1Database, scope: Scope, runId: string, limits: TaskExecutionLimits) {
    this.db = db; this.scope = scope; this.runId = runId; this.limits = limits;
  }

  async admit(kind: 'model' | 'tool') {
    if (this.violation) throw new RuntimeHttpError(409, this.violation);
    const {mateId,userId,mode,taskId} = this.scope;
    const origin=await readDelegationOrigin(this.db,this.scope);
    const root=origin?{...this.scope,mateId:origin.mateId,taskId:origin.taskId}:this.scope;
    const rootRow=origin?await this.db.prepare('SELECT context_json FROM mate_tasks WHERE mate_id=? AND user_id=? AND runtime_mode=? AND id=?')
      .bind(root.mateId,userId,mode,root.taskId).first<{context_json:string}>():undefined;
    const rootLimits=origin?executionLimits(rootRow?JSON.parse(rootRow.context_json).executionLimits:undefined):this.limits;
    if(!rootLimits)throw new RuntimeHttpError(409,'task_shared_budget_missing');
    const type = kind === 'model' ? 'mate.task.model_admitted' : 'mate.task.tool_admitted';
    const limit = kind === 'model' ? rootLimits.maxModelRequests : rootLimits.maxToolCalls;
    const result = await this.db.prepare(`INSERT INTO mate_task_events
      (mate_id,user_id,runtime_mode,task_id,run_id,sequence,type,payload_json,created_at)
      SELECT mate_id,user_id,runtime_mode,id,active_run_id,
        (SELECT COALESCE(MAX(sequence),0)+1 FROM mate_task_events WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=?),
        ?,?,? FROM mate_tasks WHERE mate_id=? AND user_id=? AND runtime_mode=? AND id=? AND active_run_id=? AND status='running'
        AND (SELECT count(*) FROM (${budgetEventsSql}) WHERE type=?) < ?
        ${origin?`AND EXISTS (SELECT 1 FROM mate_tasks p WHERE p.mate_id=? AND p.user_id=? AND p.runtime_mode=? AND p.id=? AND p.status='running' AND p.active_run_id=? AND ?>?)`:''}`)
      .bind(mateId,userId,mode,taskId,type,JSON.stringify({limit}),new Date().toISOString(),mateId,userId,mode,taskId,this.runId,
        ...budgetBindings(root),type,limit,...(origin?[root.mateId,userId,mode,root.taskId,origin.runId,origin.deadline,new Date().toISOString()]:[])).run();
    if (result.meta.changes !== 1) {
      if (origin) {
        const parent=await this.db.prepare("SELECT status,active_run_id FROM mate_tasks WHERE mate_id=? AND user_id=? AND runtime_mode=? AND id=?")
          .bind(root.mateId,userId,mode,root.taskId).first<{status:string;active_run_id:string}>();
        if (parent?.status!=='running' || parent.active_run_id!==origin.runId || Date.now()>=Date.parse(origin.deadline)) {
          this.violation='task_delegation_parent_inactive';
          throw new RuntimeHttpError(409,this.violation);
        }
      }
      this.violation = kind === 'model' ? 'task_model_request_limit' : 'task_tool_call_limit';
      throw new RuntimeHttpError(409,this.violation);
    }
  }

  report() { return readTaskExecution(this.db, this.scope, this.limits); }
}
