import {deliveryRunReferenceSchema} from '../../../src/shared/improvementDelivery.ts';
import {HttpError} from '../http.ts';

export async function completedExecutionEvidence(db: D1Database, author: string, taskId: string, executionId: string, reference: unknown) {
  const run = deliveryRunReferenceSchema.safeParse(reference);
  if (!run.success) throw new HttpError(409, 'delivery_execution_changed');
  const {mateId,taskId:runtimeTaskId,runId} = run.data;
  const proof = await db.prepare(`
    SELECT r.release_id AS releaseId FROM improvement_execution_requests r
    JOIN improvement_execution_dispatch d ON d.execution_id=r.id AND d.terminal_status='completed'
    JOIN improvement_execution_events e ON e.execution_id=r.id AND e.kind='settled'
    WHERE r.id=? AND r.author_user_id=? AND r.task_id=? AND r.mate_id=? AND d.runtime_task_id=?
      AND json_extract(e.payload_json,'$.status')='completed'
      AND json_extract(e.payload_json,'$.taskId')=d.runtime_task_id
      AND json_extract(e.payload_json,'$.runId')=?`)
    .bind(executionId,author,taskId,mateId,runtimeTaskId,runId).first<{releaseId:string}>();
  if (!proof) throw new HttpError(409, 'delivery_execution_changed');
  return {run:run.data,releaseId:proof.releaseId};
}
