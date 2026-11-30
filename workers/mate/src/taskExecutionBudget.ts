import { taskExecutionLimitsSchema, type TaskExecutionLimits, type TaskExecutionReport } from '../../../src/shared/taskExecution.ts';
import { RuntimeHttpError, type RuntimeMode } from './types.ts';

type Scope = { mateId: string; userId: string; mode: RuntimeMode; taskId: string };
export function executionLimits(value: unknown): TaskExecutionLimits | undefined {
  if (value === undefined) return undefined;
  const parsed = taskExecutionLimitsSchema.safeParse(value);
  if (!parsed.success) throw new RuntimeHttpError(400, 'task_execution_limits_invalid');
  return parsed.data;
}

export async function readTaskExecution(db: D1Database, scope: Scope, limits: TaskExecutionLimits): Promise<TaskExecutionReport> {
  const row = await db.prepare(`SELECT
    COALESCE(SUM(type='mate.task.model_admitted'),0) AS modelRequests,
    COALESCE(SUM(type='mate.task.tool_admitted'),0) AS toolCalls
    FROM mate_task_events WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=?`)
    .bind(scope.mateId, scope.userId, scope.mode, scope.taskId).first<{modelRequests:number;toolCalls:number}>();
  return { limits, usage: { modelRequests: Number(row?.modelRequests ?? 0), toolCalls: Number(row?.toolCalls ?? 0) } };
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
    const type = kind === 'model' ? 'mate.task.model_admitted' : 'mate.task.tool_admitted';
    const limit = kind === 'model' ? this.limits.maxModelRequests : this.limits.maxToolCalls;
    const result = await this.db.prepare(`INSERT INTO mate_task_events
      (mate_id,user_id,runtime_mode,task_id,run_id,sequence,type,payload_json,created_at)
      SELECT mate_id,user_id,runtime_mode,id,active_run_id,
        (SELECT COALESCE(MAX(sequence),0)+1 FROM mate_task_events WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=?),
        ?,?,? FROM mate_tasks WHERE mate_id=? AND user_id=? AND runtime_mode=? AND id=? AND active_run_id=? AND status='running'
        AND (SELECT count(*) FROM mate_task_events WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=? AND type=?) < ?`)
      .bind(mateId,userId,mode,taskId,type,JSON.stringify({limit}),new Date().toISOString(),mateId,userId,mode,taskId,this.runId,
        mateId,userId,mode,taskId,type,limit).run();
    if (result.meta.changes !== 1) {
      this.violation = kind === 'model' ? 'task_model_request_limit' : 'task_tool_call_limit';
      throw new RuntimeHttpError(409,this.violation);
    }
  }

  report() { return readTaskExecution(this.db, this.scope, this.limits); }
}
