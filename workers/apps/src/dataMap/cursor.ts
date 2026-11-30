import { privateMapCursor, opaqueMapCursor } from '../../../../src/shared/privateMapCursor.ts';
import { HttpError, type Env, type Principal } from '../core/types';

function cursor(env: Env, principal: Principal, purpose: string) {
  const secret = env.APPS_JWT_SECRET?.trim();
  if (!secret || secret.length < 32) throw new HttpError(503, 'data_map_cursor_key_missing');
  return privateMapCursor(secret, 'matrixland-data-map-cursor-v1', [principal.orgId, principal.sub], purpose);
}

export async function encodeMapCursor(env: Env, principal: Principal, purpose: string, after: string, now = Date.now()) {
  return cursor(env, principal, purpose).encode(after, now);
}

export async function decodeMapCursor(env: Env, principal: Principal, purpose: string, value: string, now = Date.now()) {
  if (!opaqueMapCursor.test(value)) throw new HttpError(400, 'data_map_cursor_invalid');
  const codec = cursor(env, principal, purpose);
  try { return await codec.decode(value, now); }
  catch { throw new HttpError(400, 'data_map_cursor_invalid'); }
}
