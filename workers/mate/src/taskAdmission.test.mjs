import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('native workerd serializes admission and D1 atomically resolves start versus cancellation', async () => {
  const bundle = await build({
    stdin: { contents: `
      import { admitTask } from './workers/mate/src/taskAdmission.ts';
      import { cancelQueuedTask, startTask } from './workers/mate/src/storage.ts';
      export { MateTaskRunner } from './workers/mate/src/taskRunner.ts';
      // Test-only transport. Production authentication is covered separately by
      // the signed MCP -> real Runtime integration in index.test.mjs.
      export default { async fetch(request, env) {
        const {definition, input, taskId, mode = 'live'} = await request.json();
        const principal = {userId:'workerd-user',orgId:'org-1',callerKind:'user',scopes:['mate:invoke']};
        try {
          const path = new URL(request.url).pathname;
          if (path === '/start') return Response.json(await startTask(env.RUNTIME_DB,definition.mate.id,principal,mode,taskId,definition.release.id));
          if (path === '/cancel') return Response.json({task:await cancelQueuedTask(env.RUNTIME_DB,definition.mate.id,principal,mode,taskId)});
          return Response.json({task:await admitTask(env,definition,principal,mode,input,request.headers.get('Idempotency-Key'))});
        } catch(error) { return Response.json({error:error.code || error.message},{status:error.status || 500}); }
      }};`, resolveDir: fileURLToPath(new URL('../../../', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'neutral',
    conditions: ['workerd', 'worker', 'browser'], mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'], logLevel: 'silent'
  });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-10-30', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['RUNTIME_DB'], durableObjects: { MATE_TASK_RUNNER: { className: 'MateTaskRunner', useSQLite: true } },
    outboundService() { throw new Error('Admission must not call an external service or model'); }
  }));
  try {
    const db = await mf.getD1Database('RUNTIME_DB');
    const schema = readFileSync(new URL('../../../schemas/mate/0001_initial.sql', import.meta.url), 'utf8');
    for (const statement of schema.replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim())) await db.prepare(statement).run();
    const manifest = JSON.parse(readFileSync(new URL('../../../schemas/workspace.agentruntime/examples/portfolio-banker-mate.candidate.json', import.meta.url), 'utf8'));
    const definition = {mate:{id:'native-mate'},release:{id:'native-release',manifest}};
    const send = (path, input, key, taskId, mode = 'live') => mf.dispatchFetch(`https://runtime.test${path}`, {
      method: 'POST', headers: {'content-type':'application/json', ...(key ? {'Idempotency-Key':key} : {})},
      body: JSON.stringify({definition,input,taskId,mode})
    });
    const input = {channel:'mate_call',instruction:'Review the data map'};
    const admitted = await Promise.all(Array.from({length:6}, () => send('/admit',input,'native-request-001')));
    const tasks = [];
    for (const response of admitted) { assert.equal(response.status,200,await response.clone().text()); tasks.push((await response.json()).task); }
    assert.equal(new Set(tasks.map(task => task.id)).size,1);
    for (const table of ['mate_tasks','mate_sessions','mate_work_threads','mate_task_events']) {
      assert.equal((await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n,1,table);
    }
    // Expected conflicts must not reset the Durable Object or poison its key.
    assert.equal((await send('/admit',{...input,instruction:'Different'},'native-request-001')).status,409);
    assert.equal((await (await send('/admit',input,'native-request-001')).json()).task.id,tasks[0].id);
    const preview = await send('/admit',input,'native-request-001',undefined,'preview');
    assert.equal(preview.status,200,await preview.clone().text());
    assert.notEqual((await preview.json()).task.id,tasks[0].id);
    const taskId = tasks[0].id;
    const race = await Promise.all([send('/start',null,null,taskId),send('/cancel',null,null,taskId)]);
    assert.deepEqual(race.map(response => response.status).sort(),[200,409]);
    const current = await db.prepare('SELECT status,active_run_id FROM mate_tasks WHERE id=?').bind(taskId).first();
    const runs = await db.prepare('SELECT status,id FROM mate_task_runs WHERE task_id=?').bind(taskId).all();
    const events = await db.prepare('SELECT type FROM mate_task_events WHERE task_id=? ORDER BY sequence').bind(taskId).all();
    assert.ok(['running','cancelled'].includes(current.status));
    assert.equal(runs.results.length,current.status === 'running' ? 1 : 0);
    assert.deepEqual(events.results.map(row => row.type), ['mate.task.created', current.status === 'running' ? 'mate.task.started' : 'mate.task.concluded']);
    assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
  } finally { await mf.dispose(); }
});
