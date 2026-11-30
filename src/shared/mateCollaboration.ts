import {z} from 'zod';
import {taskExecutionLimitsSchema} from './taskExecution.ts';
const coordinate=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/);
const node=z.object({
 mateId:coordinate,taskId:coordinate,releaseId:coordinate,displayName:z.string().max(240),
 status:z.enum(['queued','running','waiting_for_input','waiting_for_approval','completed','failed','cancelled']),
 summary:z.string().max(8000).optional(),
 execution:z.object({limits:taskExecutionLimitsSchema,usage:z.object({modelRequests:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative()})}).optional()
});
export const mateCollaborationSchema=z.object({
 requested:z.object({mateId:coordinate,taskId:coordinate}),
 coordinator:node.nullable(),workers:z.array(node).max(3),unavailable:z.boolean()
});
export type MateCollaboration=z.infer<typeof mateCollaborationSchema>;
