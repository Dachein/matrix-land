import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { TestD1 } from '../../../tests/integrations/fixtures.mjs';
import { dispatchApiRoute } from '../routes.ts';
import { createAppsProxyApi } from './proxy.ts';
import { signAppsToken } from './tokenSigner.ts';
import { HttpError } from '../http.ts';

const bundle = await build({ entryPoints: ['workers/apps/src/worker.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent' });
const { handleAppsWorkerRequest } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

function fixture(t) {
  const db = new TestD1('schemas/apps/0001_initial.sql');
  t.after(() => db.database.close());
  const env = {
    APPS_DB: db, APPS_JWT_SECRET: 'synthetic-ownership-integration-secret',
    APPS_WORKER_URL: 'https://apps.test', APPS_ORG_ID: 'org',
    APPS_BASE_DOMAIN: 'example.invalid', PLATFORM_MCP_URL: 'https://apps.test',
    WORKSPACE_MODULES_JSON: '["studio"]'
  };
  const user = { id: 'recipient', email: 'recipient@example.invalid', name: 'Recipient', role: 'member', identity: { provider: 'email' } };
  const services = {
    appsProxyApi: createAppsProxyApi({
      resolveCurrentUser: async context => { if (!context.user) throw new HttpError(401, 'not_authenticated'); return context.user; },
      currentUserTeamId: async () => 'team', getTtlSeconds: () => 900, signAppsToken
    }),
    readModelsApi: { getApp: async () => { throw new Error('service request reached catalog'); } }
  };
  const upstream = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    upstream.push({ url, headers: init.headers });
    return handleAppsWorkerRequest(new Request(url, init), env, { waitUntil() {} });
  });
  const read = (path = 'apps/owner-transfers', current = user) => dispatchApiRoute({
    env, user: current,
    request: new Request(`https://portal.test/api/${path}`, { headers: { 'x-workspace-user-id': 'intruder', 'x-workspace-org-id': 'other', 'x-workspace-scopes': 'apps:*' } })
  }, services, path);
  const insert = (id, recipient = 'recipient', org = 'org') => db.database.prepare(`INSERT INTO apps_owner_transfers
    (id,org_id,asset_type,asset_id,asset_name,from_user_id,to_user_id,initiated_by_user_id,retain_previous_owner,status,reason,expires_at,created_at,updated_at)
    VALUES(?,?,'app',?,'Synthetic App','owner',?,'owner',1,'pending','','2099-01-01','2026-01-01','2026-01-01')`).run(id, org, id, recipient);
  return { read, insert, upstream, user, env };
}

test('empty Studio inbox and inventory traverse the dispatcher, signed proxy and real Apps Worker', async t => {
  const f = fixture(t);
  const response = await f.read();
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { transfers: [] });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(f.upstream[0].url, 'https://apps.test/owner-transfers');
  const inventory = await f.read('apps/inventory');
  assert.equal(inventory.status, 200);
  const body = await inventory.json();
  assert.deepEqual(body.apps, []);
  assert.deepEqual(body.skills, []);
  assert.deepEqual(body.mates, []);
});

test('inbox reads use verified session identity and exclude other recipients and organizations', async t => {
  const f = fixture(t);
  f.insert('mine'); f.insert('not-mine', 'someone-else'); f.insert('other-org', 'recipient', 'other');
  const response = await f.read();
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).transfers.map(row => row.id), ['mine']);
  assert.equal(f.upstream[0].headers.get('x-workspace-user-id'), f.user.email);
  assert.equal(f.upstream[0].headers.get('x-workspace-scopes'), 'apps:apps:read,apps:skills:read');
});

test('anonymous callers stop before the source and upstream outages stay retriable errors', async t => {
  const f = fixture(t);
  await assert.rejects(() => f.read('apps/owner-transfers', null), { status: 401 });
  assert.equal(f.upstream.length, 0);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const response = await f.read();
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, 'apps_worker_unavailable');
});
