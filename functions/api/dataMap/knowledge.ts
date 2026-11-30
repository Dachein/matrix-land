import { z } from 'zod';
import { mapCoordinate, opaqueMapCursor } from '../../../src/shared/privateMapCursor.ts';
import { objectRef, type MapObject } from '../../../src/shared/dataMap.ts';
import type { PagesContext } from '../env.ts';
import { HttpError } from '../http.ts';

const summary = z.object({id: z.string().regex(mapCoordinate), title: z.string().max(240), kind: z.enum(['folder', 'file']), updatedAt: z.string().max(80)});
const page = z.object({objects: z.array(summary).max(10), nextCursor: z.string().regex(opaqueMapCursor).nullable()});
const detail = z.object({object: summary, parent: summary.nullable(), children: z.array(summary).max(10), incomplete: z.boolean()});
const cursorPrefix = 'mlc:v1:knowledge_object:';
export type KnowledgeMapReader = (context: PagesContext, path: string) => Promise<unknown>;

export function createKnowledgeMapSource(fetchKnowledge: KnowledgeMapReader) {
  const base = '/api/data-map/objects';
  const project = (value: z.infer<typeof summary>): MapObject => ({
    ref: objectRef({kind: 'knowledge_object', id: value.id}), kind: 'knowledge_object',
    title: value.title || value.id, status: value.kind, source: 'knowledge', observedAt: new Date().toISOString()
  });
  return {
    async list(context: PagesContext, parent: string | undefined, cursor: string | null) {
      if (cursor !== null && (!cursor.startsWith(cursorPrefix) || !opaqueMapCursor.test(cursor.slice(cursorPrefix.length)))) {
        throw new HttpError(400, 'data_map_invalid_cursor');
      }
      const path = base + (parent ? `/${parent}/children` : '') + (cursor ? '?after=' + cursor.slice(cursorPrefix.length) : '');
      const result = page.safeParse(await fetchKnowledge(context, path));
      if (!result.success) throw new HttpError(502, 'data_map_knowledge_source_invalid');
      return {schemaVersion: 1 as const, objects: result.data.objects.map(project),
        nextCursor: result.data.nextCursor ? cursorPrefix + result.data.nextCursor : null};
    },
    async read(context: PagesContext, id: string) {
      const result = detail.safeParse(await fetchKnowledge(context, `${base}/${id}`));
      if (!result.success || result.data.object.id !== id || (result.data.parent && result.data.parent.kind !== 'folder')) {
        throw new HttpError(502, 'data_map_knowledge_source_invalid');
      }
      const {object, parent, children, incomplete} = result.data;
      return {node: project(object), parent: parent ? project(parent) : null, children: children.map(project), incomplete};
    }
  };
}

export async function readMapKnowledgeBody(response: Response) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const status = [403,404].includes(response.status) ? 404 : response.status === 400 ? 400 : 502;
    throw new HttpError(status, 'data_map_knowledge_source_unavailable');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, 'data_map_knowledge_source_invalid');
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let buffer = '', bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(buffer + decoder.decode()) as unknown;
      bytes += value.length;
      if (bytes > 32 * 1024) { await reader.cancel(); break; }
      buffer += decoder.decode(value, {stream: true});
    }
  } catch { /* Map callers receive a consistent source error. */ }
  finally { reader.releaseLock(); }
  throw new HttpError(502, 'data_map_knowledge_source_invalid');
}

export async function readPortalKnowledgeMap(context: PagesContext, path: string, fetchImpl = fetch) {
  assertKnowledgeMapPath(path);
  const cookie = context.request.headers.get('cookie');
  if (!cookie) throw new HttpError(401, 'not_authenticated');
  const origin = knowledgeMapOrigin(context.env.KNOWLEDGE_WORKER_URL);
  let response: Response;
  try {
    response = await fetchImpl(new URL(path, origin), {method: 'GET', redirect: 'error',
      signal: AbortSignal.any([context.request.signal, AbortSignal.timeout(8000)]), headers: {cookie, accept: 'application/json'}});
  } catch { throw new HttpError(502, 'data_map_knowledge_source_unavailable'); }
  return readMapKnowledgeBody(response);
}

export function assertKnowledgeMapPath(path: string) {
  if (!/^\/api\/data-map\/objects(?:\/[A-Za-z0-9][A-Za-z0-9_-]{0,179}(?:\/children)?)?(?:\?after=[A-Za-z0-9_-]{40,1000})?$/.test(path)) {
    throw new HttpError(400, 'data_map_invalid_source_path');
  }
}

export function knowledgeMapOrigin(configured: string | undefined) {
  try {
    const url = new URL(configured ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* Invalid endpoint configuration is unavailable. */ }
  throw new HttpError(503, 'data_map_knowledge_source_unavailable');
}
