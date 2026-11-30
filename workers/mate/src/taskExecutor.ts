import { executeRemoteMcpWriteTask, isRemoteMcpOperation } from './remoteMcpExecutor.ts';
import type { MateScheduledJob } from "../../../src/shared/mate.ts";
import type { StepResult, ToolSet } from "ai";
import type { MateChatCapabilitySelection } from "./chatAgentProtocol.ts";
import { executeAppMcpTask } from "./appMcpExecutor.ts";
import { executeWorkspacePassMcpWriteTask, isWorkspacePassMcpOperation } from "./workspacePassMcpExecutor.ts";
import { createRoleConversationAgent } from "./conversationAgent.ts";
import { workThreadConversation } from "./workThreads.ts";
import { concludeTask, readTask, startTask } from "./storage.ts";
import { executionLimits, TaskExecutionBudget } from "./taskExecutionBudget.ts";
import { readDelegationOrigin } from './delegationScope.ts';
import { executeForumPostTask, isForumPostOperation } from "./forumPostExecutor.ts";
import { executeKnowledgeMaintenanceTask, isKnowledgeMaintenanceOperation } from "./knowledgeMaintenanceExecutor.ts";
import { RuntimeHttpError, type RuntimeDefinition, type RuntimeEnv, type RuntimeMode, type RuntimePrincipal } from "./types.ts";
import { isSelfDefinitionOperation, proposeSelfDefinitionTask } from "./selfDefinitionExecutor.ts";

export async function executeConfiguredTask(
  env: RuntimeEnv,
  definition: RuntimeDefinition,
  principal: RuntimePrincipal,
  mode: RuntimeMode,
  taskId: string,
  input: Record<string, unknown> = {},
  options: {abortSignal?: AbortSignal} = {}
) {
  const origin = await readDelegationOrigin(env.RUNTIME_DB,{mateId:definition.mate.id,userId:principal.userId,mode,taskId});
  if (origin) {
    if (principal.callerKind!=='mate' || mode!=='live') throw new RuntimeHttpError(403,'task_delegation_runtime_only');
    const parent=await readTask(env.RUNTIME_DB,origin.mateId,principal,mode,origin.taskId);
    if (parent.status!=='running' || parent.activeRunId!==origin.runId || Date.now()>=Date.parse(origin.deadline))
      throw new RuntimeHttpError(409,'task_delegation_parent_inactive');
  }
  options.abortSignal?.throwIfAborted();
  if (input.operation !== undefined) {
    const task = await readTask(env.RUNTIME_DB,definition.mate.id,principal,mode,taskId);
    if (task.execution) throw new RuntimeHttpError(400,'task_limited_operation_forbidden');
  }
  if (isSelfDefinitionOperation(input.operation)) {
    const change = (input.operation as { change: import("../../apps/src/mates/service.ts").OwnerMateDefinitionChange }).change;
    return proposeSelfDefinitionTask(env, definition, principal, mode, taskId, change);
  }
  if (isForumPostOperation(input.operation)) {
    return executeForumPostTask(env, definition, principal, mode, taskId, input);
  }
  if (isKnowledgeMaintenanceOperation(input.operation)) {
    return executeKnowledgeMaintenanceTask(env, definition, principal, mode, taskId, input);
  }
  if (isWorkspacePassMcpOperation(input.operation)) {
    return executeWorkspacePassMcpWriteTask(env, definition, principal, mode, taskId, input);
  }
  if (isRemoteMcpOperation(input.operation)) return executeRemoteMcpWriteTask(env, definition, principal, mode, taskId, input);
  // Explicit tool calls retain their authorization/approval adapter. Legacy
  // executor labels never select an Agent or restrict its available tools.
  if (input.operation && typeof input.operation === "object" && "appId" in input.operation) {
    return executeAppMcpTask(env, definition, principal, mode, taskId, input);
  }
  const { task } = await startTask(env.RUNTIME_DB, definition.mate.id, principal, mode, taskId, definition.release.id);
  const steps: StepResult<ToolSet>[] = [];
  let artifacts: unknown[] = [];
  const limits = executionLimits((task.context as Record<string,unknown>)?.executionLimits);
  const budget = limits ? new TaskExecutionBudget(env.RUNTIME_DB,
    {mateId:definition.mate.id,userId:principal.userId,mode,taskId},task.activeRunId!,limits) : undefined;
  const timeout = limits ? limits.timeoutSeconds * 1000 : task.channel === "email" ? 600_000 : 180_000;
  const abortSignal = AbortSignal.any([
    AbortSignal.timeout(origin ? Math.max(0,Math.min(timeout,Date.parse(origin.deadline)-Date.now())) : timeout),
    ...(options.abortSignal?[options.abortSignal]:[])
  ]);
  try {
    return await withinExecutionDeadline(abortSignal,async () => {
    const instruction = String(task.instruction);
    const agent = await createRoleConversationAgent(env, definition, principal, {
      abortSignal,
      executionBudget: budget,
      emailTask: task.channel === "email",
      conversation: await workThreadConversation(env.RUNTIME_DB, {mateId:definition.mate.id,userId:principal.userId,mode},taskId,task.threadId),
      environment: task.context,
      instruction,
      mode,
      selection: (task.context as { capabilitySelection?: MateChatCapabilitySelection })?.capabilitySelection,
      onStepFinish: (step) => { steps.push(step); },
      taskId,
      turnId: taskId,
      userMessage: { id: taskId, role: "user", parts: [{ type: "text", text: instruction }] }
    });
    if (!agent) throw new RuntimeHttpError(503, "mate_model_not_configured");
    artifacts = agent.artifacts;
    // Consume the complete multi-tool loop before recording the conclusion.
    await agent.result.consumeStream({ onError: (error) => { throw error; } });
    if (budget?.violation) throw new RuntimeHttpError(409,budget.violation);
    const summary = (await agent.result.text).trim();
    if (abortSignal.aborted) throw new RuntimeHttpError(504, "mate_task_timeout");
    if (!summary) throw new RuntimeHttpError(502, "mate_model_response_empty");
    if (budget && (await agent.result.finishReason) !== 'stop') throw new RuntimeHttpError(409,'task_output_incomplete');
    const toolResults = steps.flatMap((step) => step.toolResults);
    const failedTools = toolResults.filter((result) => {
      const output = result.output as Record<string, any> | undefined;
      return output?.task?.status === "failed" || result.toolName==='mate_delegate' && output?.task?.status!=='completed';
    });
    const failures = [...steps.flatMap((step) => step.content.filter((part) => part.type === "tool-error")), ...failedTools];
    const pendingApprovals = taskPendingApprovals(steps);
    abortSignal.throwIfAborted();
    return { task: await concludeTask(env.RUNTIME_DB, definition.mate.id, principal.userId, mode, taskId, {
      actions: taskActions(steps),
      artifacts: taskArtifacts(steps,agent.artifacts),
      failures: failures.map(() => ({ code: "task_tool_failed" })),
      followUps: [],
      outcome: failures.length ? "failed" : "completed",
      pendingApprovals,
      summary
    }) };
    });
  } catch (error) {
    const code = abortSignal.aborted ? "mate_task_timeout" : budget?.violation ?? (error instanceof RuntimeHttpError ? error.code : "task_agent_execution_failed");
    await concludeTask(env.RUNTIME_DB, definition.mate.id, principal.userId, mode, taskId, {
      actions: taskActions(steps), artifacts:taskArtifacts(steps,artifacts), failures: [{ code }], followUps: [],
      outcome: "failed", errorCode: code, pendingApprovals: taskPendingApprovals(steps), summary: `Task failed (${code}).`
    });
    if (abortSignal.aborted) throw new RuntimeHttpError(504,'mate_task_timeout');
    if (budget?.violation) throw new RuntimeHttpError(409,budget.violation);
    throw error;
  }
}

function taskPendingApprovals(steps:StepResult<ToolSet>[]) {
  return steps.flatMap(step=>step.toolResults.flatMap(result=>{
    const output=result.output as Record<string,any>|undefined;
    if (output?.approval?.status==='pending') return [{approvalId:output.approval.id,taskId:output.task?.id}];
    if (result.toolName==='mate_delegate' && Array.isArray(output?.task?.conclusion?.pendingApprovals)) {
      return output.task.conclusion.pendingApprovals.map((approval:Record<string,unknown>)=>({...approval,mateId:output.mateId}));
    }
    return [];
  }));
}

/** End the task even when a downstream adapter does not settle on abort. The
 * signal also guards subsequent model/tool admissions; effects already in
 * flight cannot be undone. A late completion cannot replace the terminal row. */
function withinExecutionDeadline<T>(signal:AbortSignal,operation:()=>Promise<T>):Promise<T> {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new RuntimeHttpError(504,'mate_task_timeout'));
    if(signal.aborted){abort();return;}
    signal.addEventListener('abort',abort,{once:true});
    void operation().then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

function taskArtifacts(steps:StepResult<ToolSet>[],recorded:unknown[]) {
  const files=steps.flatMap(step=>step.toolResults.flatMap(result=>{
    const output=result.output as {saved?:boolean;file?:Record<string,unknown>;expiresAt?:string}|undefined;
    if(output?.saved!==true || !output.file || typeof output.file.objectId!=="string") return [];
    return [{...output.file,objectId:output.file.objectId,type:"workspace_file",expiresAt:output.expiresAt}];
  }));
  return [...recorded,...new Map(files.map(file=>[file.objectId,file])).values()];
}

function taskActions(steps: StepResult<ToolSet>[]) {
  return steps.flatMap((step) => step.toolResults.map((result) => {
    const output = result.output as Record<string, any> | undefined;
    return {
      toolName: result.toolName, toolCallId: result.toolCallId,
      ...(output?.id ? { recordId: output.id } : {}),
      ...(output?.task?.id ? { taskId: output.task.id } : {}),
      ...(output?.approval?.id ? { approvalId: output.approval.id } : {}),
      ...(output?.proposed ? { proposed: true, writesApplied: false } : {})
    };
  }));
}

export function scheduledJob(definition: RuntimeDefinition, id: string): MateScheduledJob | undefined {
  const jobs = definition.release.manifest.taskPolicy?.scheduledJobs;
  return Array.isArray(jobs) ? jobs.find((job) => job.id === id) : undefined;
}
