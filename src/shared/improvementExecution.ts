import { z } from 'zod';
import { taskExecutionLimitsSchema } from './taskExecution.ts';

export const executionCoordinate = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,179}$/);
export const improvementExecutionInputSchema = z.object({
  baseAttempt: z.number().int().min(0).max(999),
  mateId: executionCoordinate,
  releaseId: executionCoordinate,
  limits: taskExecutionLimitsSchema,
  locale: z.enum(['en','zh-CN']),
  confirmed: z.literal(true)
}).strict();
export type ImprovementExecutionInput = z.infer<typeof improvementExecutionInputSchema>;

export const improvementRuntimeTaskSchema = z.object({
  id: executionCoordinate, mateId: executionCoordinate, mode: z.literal('live'), releaseId: executionCoordinate,
  status: z.enum(['queued','running','waiting_for_input','waiting_for_approval','completed','failed','cancelled']),
  activeRunId: executionCoordinate.optional(), attemptCount: z.number().int().nonnegative(),
  createdAt: z.string().max(40), updatedAt: z.string().max(40), completedAt: z.string().max(40).optional(),
  execution: z.object({limits:taskExecutionLimitsSchema,usage:z.object({modelRequests:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative()})}),
  conclusion: z.object({
    summary:z.string().max(8000),summaryTruncated:z.boolean().optional(),
    failures:z.array(z.object({code:z.string().max(160)})).max(50),
    pendingApprovals:z.array(z.object({approvalId:z.string().max(180),taskId:z.string().max(180).optional()})).max(50)
  }).optional()
});
export type ImprovementRuntimeTask = z.infer<typeof improvementRuntimeTaskSchema>;
export type ImprovementAgent = { id: string; name: string; releaseId: string; admissionReady: boolean; cancellationReady: boolean };
export type ImprovementExecution = {
  id:string;attempt:number;mateId:string;releaseId:string;createdAt:string;
  limits:ImprovementExecutionInput['limits'];runtimeTaskId:string|null;
  settled:boolean;admissionClosed:boolean;
};
export type ImprovementExecutionView = {
  latestAttempt:number;readOnly:boolean;executions:ImprovementExecution[];nextBefore:number|null;
  selected:ImprovementExecution|null;task:ImprovementRuntimeTask|null;runtimeAvailable:boolean;
};
