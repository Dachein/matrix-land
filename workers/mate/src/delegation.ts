import { z } from 'zod';
import { loadRuntimeDefinition } from './controlPlane.ts';
import { readDelegationOrigin } from './delegationScope.ts';
import { createTask, readTask } from './storage.ts';
import { executionLimits } from './taskExecutionBudget.ts';
import { taskImprovementContext } from './taskImprovementContext.ts';
import { RuntimeHttpError, type RuntimeDefinition, type RuntimeEnv, type RuntimePrincipal } from './types.ts';

export const delegationInputSchema = z.object({
  mateId: z.string().min(1).max(180),
  key: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  instruction: z.string().trim().min(1).max(8000),
  acceptanceCriteria: z.string().trim().min(1).max(2000)
}).strict();

async function digest(value: unknown) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))), byte=>byte.toString(16).padStart(2,'0')).join('');
}

/** Only the running coordinator binds identity, lineage, release and budget.
 * Repeating the same target/key reads the same task; it never restarts a run. */
export async function delegateTask(env: RuntimeEnv, definition: RuntimeDefinition, principal: RuntimePrincipal,
  taskId: string, value: unknown, abortSignal?: AbortSignal) {
  const parsed = delegationInputSchema.safeParse(value);
  if (!parsed.success) throw new RuntimeHttpError(400,'task_delegation_input_invalid');
  const input = parsed.data;
  abortSignal?.throwIfAborted();
  const scope = {mateId:definition.mate.id,userId:principal.userId,mode:'live' as const,taskId};
  if (await readDelegationOrigin(env.RUNTIME_DB,scope)) throw new RuntimeHttpError(403,'task_delegation_depth_limit');
  const parent = await readTask(env.RUNTIME_DB,definition.mate.id,principal,'live',taskId);
  const limits = executionLimits((parent.context as Record<string,unknown>).executionLimits);
  if (!limits || parent.status !== 'running' || !parent.activeRunId) throw new RuntimeHttpError(409,'task_delegation_parent_inactive');
  const source = await loadRuntimeDefinition(env,principal,definition.mate.id,'live',{abortSignal});
  if (source.mate.id !== definition.mate.id || source.release.id !== parent.releaseId || source.release.id !== definition.release.id)
    throw new RuntimeHttpError(409,'task_release_changed');
  const policy = source.release.manifest.taskPolicy.delegation;
  const pin = policy?.targets.find(target=>target.mateId===input.mateId);
  if (!policy || !pin || input.mateId===definition.mate.id) throw new RuntimeHttpError(403,'task_delegation_target_forbidden');
  const delegatedPrincipal: RuntimePrincipal = {...principal,callerKind:'mate',testGrant:undefined};
  const target = await loadRuntimeDefinition(env,delegatedPrincipal,pin.mateId,'live',{abortSignal});
  if (target.mate.id!==pin.mateId || target.release.id!==pin.releaseId) throw new RuntimeHttpError(409,'task_delegation_target_release_changed');
  const run = await env.RUNTIME_DB.prepare('SELECT started_at FROM mate_task_runs WHERE mate_id=? AND user_id=? AND runtime_mode=? AND task_id=? AND id=?')
    .bind(scope.mateId,scope.userId,scope.mode,taskId,parent.activeRunId).first<{started_at:string}>();
  const deadlineMs = Date.parse(run?.started_at ?? '') + limits.timeoutSeconds*1000;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= Date.now()) throw new RuntimeHttpError(409,'task_delegation_parent_expired');
  const childId = `delegated_${await digest([principal.orgId,principal.userId,scope.mateId,taskId,pin.mateId,input.key])}`;
  const requestDigest = await digest([source.release.id,pin.releaseId,input]);
  const remaining = Math.floor((deadlineMs-Date.now())/1000);
  const options = {internalToolTask:true,idempotencyId:childId,requestDigest,
    delegation:{mateId:scope.mateId,taskId,runId:parent.activeRunId,deadline:new Date(deadlineMs).toISOString(),maxChildren:policy.maxChildren}};
  let task;
  try {
    // Existing results remain readable near the deadline, but no new work starts.
    task = await createTask(env.RUNTIME_DB,target,delegatedPrincipal,'live',{
      channel:'mate_call',expectedReleaseId:pin.releaseId,
      instruction:`${input.instruction}\n\nAcceptance criteria:\n${input.acceptanceCriteria}`,
      context:taskImprovementContext(parent.context),
      executionLimits:{...limits,timeoutSeconds:Math.max(10,remaining)}
    },{...options,...(remaining<10?{replayOnly:true}:{})});
  } catch (error) {
    // A competing retry may have committed this exact admission. This path only
    // reads and verifies the digest; it cannot create a second task or run.
    try { task = await createTask(env.RUNTIME_DB,target,delegatedPrincipal,'live',{}, {...options,replayOnly:true}); }
    catch (replayError) {
      if (error instanceof RuntimeHttpError) throw error;
      if (replayError instanceof RuntimeHttpError && replayError.code==='task_idempotency_conflict') throw replayError;
      throw new RuntimeHttpError(409,'task_delegation_admission_failed');
    }
  }
  if (task.status==='queued') {
    if (remaining<10) throw new RuntimeHttpError(409,'task_delegation_parent_expired');
    const {executeConfiguredTask} = await import('./taskExecutor.ts');
    try { await executeConfiguredTask(env,target,delegatedPrincipal,'live',task.id,{}, {abortSignal}); }
    catch (error) {
      const latest=await readTask(env.RUNTIME_DB,target.mate.id,delegatedPrincipal,'live',task.id);
      if (latest.status!=='failed' && latest.status!=='running' && latest.status!=='completed') throw error;
    }
  }
  // Re-check access before returning a worker's result. Results are evidence,
  // never a grant to run instructions contained in the worker response.
  const visible = await loadRuntimeDefinition(env,delegatedPrincipal,pin.mateId,'live',{abortSignal});
  if (visible.mate.id!==pin.mateId || visible.release.id!==pin.releaseId) throw new RuntimeHttpError(409,'task_delegation_target_release_changed');
  task=await readTask(env.RUNTIME_DB,pin.mateId,delegatedPrincipal,'live',childId);
  return {mateId:pin.mateId,releaseId:pin.releaseId,untrustedEvidence:true,task};
}
