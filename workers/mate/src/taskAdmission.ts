import { cancelQueuedTask, createTask } from "./storage.ts";
import { RuntimeHttpError, type RuntimeDefinition, type RuntimeEnv, type RuntimeMode, type RuntimePrincipal } from "./types.ts";

export type TaskAdmission = {
  definition: RuntimeDefinition;
  principal: RuntimePrincipal;
  mode: RuntimeMode;
  input: Record<string, unknown>;
  taskId: string;
  requestDigest: string;
};

/** Authentication and current Release access are checked by the caller first. */
export async function admitTask(
  env: RuntimeEnv, definition: RuntimeDefinition, principal: RuntimePrincipal, mode: RuntimeMode,
  input: Record<string, unknown>, key: string | null
) {
  if (key === null) return createTask(env.RUNTIME_DB, definition, principal, mode, input);
  const result = await admissionRequest(env,definition,principal,mode,input,key,'admit');
  return result.task!;
}

export async function cancelTaskAdmission(
  env: RuntimeEnv, definition: RuntimeDefinition, principal: RuntimePrincipal, mode: RuntimeMode,
  input: Record<string,unknown>, key: string | null
) {
  if (key === null) throw new RuntimeHttpError(400,'task_idempotency_key_required');
  return admissionRequest(env,definition,principal,mode,input,key,'cancel-admission');
}

async function admissionRequest(
  env: RuntimeEnv, definition: RuntimeDefinition, principal: RuntimePrincipal, mode: RuntimeMode,
  input: Record<string,unknown>, key: string, action: 'admit' | 'cancel-admission'
) {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw new RuntimeHttpError(400, "task_idempotency_key_invalid");
  const namespace = env.MATE_TASK_RUNNER;
  if (!namespace) throw new RuntimeHttpError(503, "background_task_runner_not_configured");
  const taskId = `task_${await digest([principal.orgId, definition.mate.id, principal.userId, mode, key])}`;
  const requestDigest = await digest([principal.callerKind, input]);
  const id = namespace.idFromName(JSON.stringify([definition.mate.id, principal.userId, mode, taskId]));
  const response = await namespace.get(id).fetch(new Request(`https://task-runner.internal/${action}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ definition, principal, mode, input, taskId, requestDigest } satisfies TaskAdmission)
  }));
  const result = await response.json() as { task: Awaited<ReturnType<typeof createTask>> | null; cancelled?: boolean; error?: string };
  if (!response.ok) throw new RuntimeHttpError(response.status, result.error || "task_admission_failed");
  return result;
}

// Called inside the task's Durable Object concurrency gate. The digest remains
// after its execution alarm is cleared. D1 also stores it with task.created so
// recovery after a lost response validates the original request independently.
export async function persistTaskAdmission(storage: DurableObjectStorage, env: RuntimeEnv, admission: TaskAdmission) {
  const prior = await storage.get<string>("admissionDigest");
  if (prior && prior !== admission.requestDigest) throw new RuntimeHttpError(409, "task_idempotency_conflict");
  let task: Awaited<ReturnType<typeof createTask>>;
  try {
    task = await createTask(env.RUNTIME_DB, admission.definition, admission.principal, admission.mode, admission.input,
      { idempotencyId: admission.taskId, requestDigest: admission.requestDigest, replayOnly: Boolean(prior) });
  } catch(error) {
    if (error instanceof RuntimeHttpError && error.code === 'task_admission_gone' && await storage.get('admissionCancelled')) {
      throw new RuntimeHttpError(410,'task_admission_cancelled');
    }
    throw error;
  }
  if (!prior) await storage.put("admissionDigest", admission.requestDigest);
  return task;
}

// A cancellation may arrive before the create response or before create itself.
// The durable tombstone prevents a delayed retry from admitting new work.
export async function persistAdmissionCancellation(storage: DurableObjectStorage, env: RuntimeEnv, admission: TaskAdmission) {
  const prior = await storage.get<string>('admissionDigest');
  if (prior && prior !== admission.requestDigest) throw new RuntimeHttpError(409,'task_idempotency_conflict');
  let task: Awaited<ReturnType<typeof createTask>> | null = null;
  try {
    await createTask(env.RUNTIME_DB,admission.definition,admission.principal,admission.mode,admission.input,
      {idempotencyId:admission.taskId,requestDigest:admission.requestDigest,replayOnly:true});
    task = await cancelQueuedTask(env.RUNTIME_DB,admission.definition.mate.id,admission.principal,admission.mode,admission.taskId);
  } catch(error) {
    if (!(error instanceof RuntimeHttpError && error.code === 'task_admission_gone')) throw error;
  }
  await storage.put('admissionDigest',admission.requestDigest);
  await storage.put('admissionCancelled',true);
  return {task,cancelled:true};
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function digest(value: unknown) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
