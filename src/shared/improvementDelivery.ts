import { z } from 'zod';
import type {VerificationReceipt} from './improvementVerification.ts';

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/);
const coordinate = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,179}$/);
const url = text(2000).refine(value => {
  try { const parsed = new URL(value); return parsed.protocol === 'https:' && !parsed.username && !parsed.password; }
  catch { return false; }
});
export const deliveryRunReferenceSchema = z.object({ mateId: coordinate, taskId: coordinate, runId: coordinate }).strict();
export const deliveryReportSchema = z.object({
  summary: text(4000),
  checks: z.array(z.object({ criterion: text(500), outcome: z.enum(['passed','failed','not_run']), evidence: text(1500) }).strict()).min(1).max(12),
  artifacts: z.array(z.object({ label: text(160), url, revision: text(128).optional() }).strict()).max(10),
  run: deliveryRunReferenceSchema.optional(),
  executionId: z.string().uuid().optional(),
  verification: z.object({requestId:z.string().uuid(),candidateSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional()
}).strict()
  .refine(value => !value.executionId || !!value.run)
  .refine(value => new Set(value.checks.map(check => check.criterion)).size === value.checks.length);
export const deliveryInputSchema = z.object({ baseRevision: z.number().int().min(0).max(999999), report: deliveryReportSchema }).strict();
export const deliveryReviewSchema = z.object({
  baseRevision: z.number().int().min(1).max(999999),
  deliveryId: z.string().uuid(),
  decision: z.enum(['accepted','rejected','reopened']),
  reason: text(2000),
  confirmed: z.literal(true)
}).strict();
export type DeliveryReport = z.infer<typeof deliveryReportSchema>;
export type DeliveryDecision = z.infer<typeof deliveryReviewSchema>['decision'];
export type DeliveryState = 'draft' | 'submitted' | DeliveryDecision;
export type DeliveryRun = { id: string; taskId: string; status: string; releaseId?: string; completedAt?: string };
export type DeliveryEvent = { id: string; revision: number; kind: Exclude<DeliveryState,'draft'>; deliveryId: string; actorKind: string; createdAt: string; reason?: string };
export type DeliveryView = {
  revision: number; state: DeliveryState; currentDeliveryId: string | null; readOnly: boolean;
  verificationRequired?: boolean;
  delivery: null | { id: string; report: DeliveryReport; createdAt: string; actorKind: string; run: DeliveryRun | null; runAvailable: boolean;
    verification?: VerificationReceipt|null;
    verificationAvailable?:boolean;verificationCurrent?:boolean };
  events: DeliveryEvent[]; nextBefore: number | null;
};
