import {z} from 'zod';

/** Published, opt-in coordinator policy. Workers cannot recursively delegate. */
export const mateDelegationPolicySchema=z.object({
  targets:z.array(z.object({
    mateId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/),
    releaseId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/)
  }).strict()).min(1).max(8),
  maxChildren:z.number().int().min(1).max(3)
}).strict().refine(value=>new Set(value.targets.map(t=>t.mateId)).size===value.targets.length,'duplicate_delegation_target');
export type MateDelegationPolicy=z.infer<typeof mateDelegationPolicySchema>;
