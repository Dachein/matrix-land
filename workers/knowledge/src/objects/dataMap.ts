import { mapCoordinate, privateMapCursor } from '../../../../src/shared/privateMapCursor.ts';
import { accessRoleForObject } from '../access/authorization.ts';
import { principalSubjectPairs, roleRank } from '../access/policy.ts';
import { HttpError } from '../http.ts';
import type { Env, ObjectRow, Principal } from '../types.ts';
import { objectByPath, requireNamespaceForPrincipal, requireObject } from './repository.ts';

// Limit ACL evaluation work independently of how many labels are visible.
const pageSize = 10;
function cursorFor(env: Env, principal: Principal, folder?: string) {
  const secret = env.AUTH_RESOURCE_INTROSPECTION_TOKEN?.trim() || env.AUTH_SERVICE_TOKEN?.trim();
  if (!secret || secret.length < 32) throw new HttpError(503, 'knowledge_map_cursor_unavailable');
  return privateMapCursor(secret, 'matrixland-knowledge-map-cursor-v1', [principal.orgId, principal.sub], folder ? `children:${folder}` : 'roots');
}

function summary(object: ObjectRow) {
  return { id: object.id, title: (object.title.trim() || object.file_name).slice(0, 240), kind: object.object_kind, updatedAt: object.updated_at };
}

async function visible(env: Env, principal: Principal, object: ObjectRow) {
  if (!mapCoordinate.test(object.id)) return false;
  try {
    const namespace = await requireNamespaceForPrincipal(env, object.namespace_id, principal);
    return namespace.status === 'ready' && roleRank(await accessRoleForObject(env, namespace, object, principal)) >= roleRank('viewer');
  } catch (error) {
    if (error instanceof HttpError && [403, 404].includes(error.status)) return false;
    throw error;
  }
}

async function page(env: Env, principal: Principal, after: string, folder?: ObjectRow) {
  if (folder) {
    return env.KNOWLEDGE_DB.prepare(`SELECT * FROM knowledge_objects
      WHERE namespace_id=? AND parent_path=? AND id>? AND deleted_at IS NULL ORDER BY id LIMIT ?`)
      .bind(folder.namespace_id, folder.path, after, pageSize + 1).all<ObjectRow>();
  }
  // Include objects shared directly below a private parent as separate entry points.
  const subjects = principalSubjectPairs(principal);
  return env.KNOWLEDGE_DB.prepare(`SELECT object.* FROM knowledge_objects object
    JOIN knowledge_namespaces namespace ON namespace.id=object.namespace_id
    WHERE object.id>? AND object.deleted_at IS NULL AND namespace.org_id=? AND namespace.status='ready'
      AND (object.parent_path='' OR EXISTS (
        SELECT 1 FROM knowledge_permissions permission WHERE permission.object_id=object.id
          AND permission.namespace_id=object.namespace_id AND permission.revoked_at IS NULL
          AND (permission.expires_at IS NULL OR datetime(permission.expires_at)>CURRENT_TIMESTAMP)
          AND (${subjects.map(() => '(permission.subject_type=? AND permission.subject_id=?)').join(' OR ')})))
    ORDER BY object.id LIMIT ?`).bind(after, principal.orgId, ...subjects.flatMap(subject => [subject.type, subject.id]), pageSize + 1).all<ObjectRow>();
}

async function visiblePage(env: Env, principal: Principal, after: string, folder?: ObjectRow) {
  const {results = []} = await page(env, principal, after, folder);
  const candidates = results.slice(0, pageSize);
  const permitted = await Promise.all(candidates.map(object => visible(env, principal, object)));
  return {objects: candidates.filter((_object, index) => permitted[index]).map(summary),
    next: results.length > pageSize ? candidates.at(-1)!.id : null};
}

export async function readKnowledgeDataMap(env: Env, principal: Principal, url: URL, objectId?: string, children = false) {
  if (principal.folderEditOnly || principal.breakGlassReason) throw new HttpError(403, 'knowledge_map_session_scope_invalid');
  for (const key of url.searchParams.keys()) {
    if (key !== 'after' || url.searchParams.getAll(key).length !== 1 || (objectId && !children)) throw new HttpError(400, 'knowledge_map_query_invalid');
  }
  if (objectId && !mapCoordinate.test(objectId)) throw new HttpError(400, 'knowledge_map_reference_invalid');
  const object = objectId ? await requireObject(env, objectId) : undefined;
  if (object && !await visible(env, principal, object)) throw new HttpError(404, 'knowledge_map_object_not_found');

  if (!object || children) {
    if (object && object.object_kind !== 'folder') throw new HttpError(404, 'knowledge_map_folder_not_found');
    const supplied = url.searchParams.get('after');
    const codec = supplied !== null ? cursorFor(env, principal, objectId) : undefined;
    let after = '';
    if (codec) {
      try { after = await codec.decode(supplied!); }
      catch { throw new HttpError(400, 'knowledge_map_cursor_invalid'); }
    }
    const result = await visiblePage(env, principal, after, object);
    return {objects: result.objects, nextCursor: result.next ? await (codec ?? cursorFor(env, principal, objectId)).encode(result.next) : null};
  }

  const folder = object.parent_path ? await objectByPath(env, object.namespace_id, object.parent_path) : null;
  const parent = folder?.object_kind === 'folder' && await visible(env, principal, folder) ? summary(folder) : null;
  const descendants = object.object_kind === 'folder' ? await visiblePage(env, principal, '', object) : null;
  return {object: summary(object), parent, children: descendants?.objects ?? [], incomplete: Boolean(descendants?.next)};
}
