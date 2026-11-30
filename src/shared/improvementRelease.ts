import { z } from 'zod';
import {portalReleaseEvidenceSchema} from './portalRelease.ts';

export const releaseCoordinate = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const releaseOutcome = z.enum(['improved', 'unchanged', 'regressed', 'inconclusive']);
export const appReleaseEvidenceSchema = z.object({
  appId: releaseCoordinate,
  deploymentId: releaseCoordinate,
  version: z.string().min(1).max(128),
  status: z.enum(['published', 'superseded']),
  artifactSha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
});

export const releaseObservationInputSchema = z.object({
  acceptanceId: z.string().uuid(),
  deploymentId: releaseCoordinate,
  outcome: releaseOutcome,
  evidence: z.string().trim().min(1).max(2000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/)
}).strict();

export type AppReleaseEvidence = z.infer<typeof appReleaseEvidenceSchema>;
export const releaseEvidenceSchema = z.union([portalReleaseEvidenceSchema, appReleaseEvidenceSchema]);
export type ReleaseEvidence = z.infer<typeof releaseEvidenceSchema>;
export type ReleaseObservationInput = z.infer<typeof releaseObservationInputSchema>;
export type ReleaseObservation = Pick<ReleaseObservationInput, 'acceptanceId' | 'outcome' | 'evidence'> & {
  id: string;
  revision: number;
  deliveryId: string;
  acceptanceRevision: number;
  release: ReleaseEvidence;
  recordedAt: string;
};
export type ReleaseFollowUp = {
  id: string;
  title: string;
  receivedAt: string;
  source: 'forum' | 'portal' | 'mcp' | 'runtime';
};
export type ReleaseFollowUps = {
  through: string | null;
  related: ReleaseFollowUp[];
  sameApp: ReleaseFollowUp[];
  moreRelated: boolean;
  moreSameApp: boolean;
};
export type ReleaseObservationView = {
  acceptanceId: string | null;
  observations: ReleaseObservation[];
  latestReleaseStatus: AppReleaseEvidence['status'] | null;
  followUps: ReleaseFollowUps | null;
  nextBefore: number | null;
};
