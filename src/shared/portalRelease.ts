import { z } from 'zod';

export const portalReleaseMarkerPath = '/matrixland-release.json';
export const portalReleaseMarkerSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().uuid()
}).strict();

export async function parsePortalReleaseMarkerBody(body: ReadableStream<Uint8Array> | null) {
  if (!body) throw new Error('portal_release_marker_invalid');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let text = '', size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024) {
        throw new Error('portal_release_marker_invalid');
      }
      text += decoder.decode(value, {stream: true});
    }
    return portalReleaseMarkerSchema.parse(JSON.parse(text + decoder.decode()));
  } catch(error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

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
