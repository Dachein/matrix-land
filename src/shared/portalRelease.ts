import { z } from 'zod';

export const portalReleaseMarkerPath = '/matrixland-release.json';
export const portalReleaseMarkerSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().uuid()
}).strict();

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const portalReleaseEvidenceSchema = z.object({
  kind: z.literal('portal'),
  deploymentId: z.string().uuid(),
  version: z.string().min(1).max(128),
  sourceSha256: sha256,
  artifactSha256: sha256,
  deployedAt: z.iso.datetime(),
  status: z.enum(['published', 'superseded'])
});
