import {RuntimeHttpError,type RuntimeMode} from './types.ts';

export type DelegationOrigin={mateId:string;taskId:string;runId:string;deadline:string;maxChildren:number};
export type TaskScope={mateId:string;userId:string;mode:RuntimeMode;taskId:string};

/** Authority comes from the server-authored creation event, never user context. */
export async function readDelegationOrigin(db:D1Database,scope:TaskScope):Promise<DelegationOrigin|undefined>{
 const row=await db.prepare(`SELECT json_extract(payload_json,'$.delegation') AS origin FROM mate_task_events
  WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=? AND sequence=1 AND type='mate.task.created'`)
  .bind(scope.mateId,scope.userId,scope.mode,scope.taskId).first<{origin:string|null}>();
 if(!row?.origin)return undefined;
 const value=JSON.parse(row.origin) as DelegationOrigin;
 if(!value.mateId||!value.taskId||!value.runId||!Number.isFinite(Date.parse(value.deadline)))throw new RuntimeHttpError(409,'task_delegation_invalid');
 return value;
}

export const budgetEventsSql=`SELECT e.type FROM mate_task_events e
 LEFT JOIN mate_task_events c ON c.mate_id=e.mate_id AND c.user_id=e.user_id AND c.runtime_mode=e.runtime_mode AND c.task_id=e.task_id AND c.sequence=1 AND c.type='mate.task.created'
 WHERE e.user_id=? AND e.runtime_mode=? AND
 ((e.mate_id=? AND e.task_id=?) OR (json_extract(c.payload_json,'$.delegation.mateId')=? AND json_extract(c.payload_json,'$.delegation.taskId')=?))`;
export const budgetBindings=(scope:TaskScope)=>[scope.userId,scope.mode,scope.mateId,scope.taskId,scope.mateId,scope.taskId];

/** Include in the coordinator's conclusion transaction. A watchdog conclusion
 * also closes unfinished workers after isolate loss. In-flight effects may
 * already have occurred; this records interruption, never successful rollback. */
export function delegationClosureStatements(db:D1Database,scope:TaskScope,parentReceipt:string,now:string) {
 const conclusion=JSON.stringify({outcome:'failed',summary:'Coordinator ended before this worker finished. In-flight effects require verification.',
  actions:[],artifacts:[],failures:[{code:'task_delegation_parent_ended'}],followUps:[],pendingApprovals:[],transitionId:crypto.randomUUID()});
 const receipt=`EXISTS (SELECT 1 FROM mate_task_events e WHERE e.mate_id=t.mate_id AND e.user_id=t.user_id AND e.runtime_mode=t.runtime_mode AND e.task_id=t.id AND e.type='mate.task.concluded' AND e.payload_json=?)`;
 return [
  db.prepare(`INSERT INTO mate_task_events (mate_id,user_id,runtime_mode,task_id,run_id,sequence,type,payload_json,created_at)
   SELECT t.mate_id,t.user_id,t.runtime_mode,t.id,t.active_run_id,
    (SELECT COALESCE(MAX(e.sequence),0)+1 FROM mate_task_events e WHERE e.mate_id=t.mate_id AND e.user_id=t.user_id AND e.runtime_mode=t.runtime_mode AND e.task_id=t.id),
    'mate.task.concluded',?,? FROM mate_tasks t JOIN mate_task_events c ON c.mate_id=t.mate_id AND c.user_id=t.user_id AND c.runtime_mode=t.runtime_mode AND c.task_id=t.id AND c.sequence=1 AND c.type='mate.task.created'
   WHERE t.user_id=? AND t.runtime_mode=? AND t.status IN ('queued','running')
    AND json_extract(c.payload_json,'$.delegation.mateId')=? AND json_extract(c.payload_json,'$.delegation.taskId')=?
    AND EXISTS (SELECT 1 FROM mate_task_events p WHERE p.mate_id=? AND p.user_id=? AND p.runtime_mode=? AND p.task_id=? AND p.type='mate.task.concluded' AND p.payload_json=?)`)
   .bind(conclusion,now,scope.userId,scope.mode,scope.mateId,scope.taskId,scope.mateId,scope.userId,scope.mode,scope.taskId,parentReceipt),
  db.prepare(`UPDATE mate_task_runs AS r SET status='failed',completed_at=?,error_code='task_delegation_parent_ended'
   WHERE EXISTS (SELECT 1 FROM mate_tasks t WHERE t.mate_id=r.mate_id AND t.user_id=r.user_id AND t.runtime_mode=r.runtime_mode AND t.id=r.task_id AND t.active_run_id=r.id AND ${receipt})`).bind(now,conclusion),
  db.prepare(`UPDATE mate_sessions AS s SET status='closed',closed_at=?
   WHERE EXISTS (SELECT 1 FROM mate_tasks t WHERE t.mate_id=s.mate_id AND t.user_id=s.user_id AND t.runtime_mode=s.runtime_mode AND t.session_id=s.id AND ${receipt})`).bind(now,conclusion),
  db.prepare(`UPDATE mate_tasks AS t SET status='failed',conclusion_json=?,updated_at=?,completed_at=? WHERE ${receipt}`).bind(conclusion,now,now,conclusion)
 ];
}
