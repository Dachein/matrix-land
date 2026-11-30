import { z } from 'zod';

/** Hard admission limits shared by a coordinator and its delegated workers;
 * these count attempts, not monetary cost. */
export const taskExecutionLimitsSchema = z.object({
  maxModelRequests: z.number().int().min(1).max(12),
  maxToolCalls: z.number().int().min(0).max(40),
  maxOutputTokens: z.number().int().min(128).max(4000),
  timeoutSeconds: z.number().int().min(10).max(180),
  queueTimeoutSeconds: z.number().int().min(30).max(3600)
}).strict();
export type TaskExecutionLimits = z.infer<typeof taskExecutionLimitsSchema>;
export const defaultTaskExecutionLimits: TaskExecutionLimits = {
  maxModelRequests: 6, maxToolCalls: 12, maxOutputTokens: 2000, timeoutSeconds: 120, queueTimeoutSeconds: 300
};
export type TaskExecutionUsage = { modelRequests: number; toolCalls: number };
export type TaskExecutionReport = { limits: TaskExecutionLimits; usage: TaskExecutionUsage; budgetScope?:{mateId:string;taskId:string} };
