import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('native workerd serializes admission and D1 atomically resolves start versus cancellation', async () => {
  const bundle = await build({
    stdin: { contents: `
      import { admitTask,cancelTaskAdmission } from './workers/mate/src/taskAdmission.ts';
      import {TaskExecutionBudget} from './workers/mate/src/taskExecutionBudget.ts';
      import { createTask, cancelQueuedTask, startTask } from './workers/mate/src/storage.ts';
      export { MateTaskRunner } from './workers/mate/src/taskRunner.ts';
      // Test-only transport. Production authentication is covered separately by
      // the signed MCP -> real Runtime integration in index.test.mjs.
      export default { async fetch(request, env) {
        const {definition, input, taskId, mode = 'live', options} = await request.json();
        const principal = {userId:'workerd-user',orgId:'org-1',callerKind:'user',scopes:['mate:invoke']};
        try {
          const path = new URL(request.url).pathname;
          if (path === '/delegate') return Response.json({task:await createTask(env.RUNTIME_DB,definition,{...principal,callerKind:'mate'},mode,input,options)});
          if (path === '/cancel-admission') return Response.json(await cancelTaskAdmission(env,definition,principal,mode,input,request.headers.get('Idempotency-Key')));
          if (path === '/tool') {await new TaskExecutionBudget(env.RUNTIME_DB,{mateId:definition.mate.id,userId:principal.userId,mode,taskId},input.runId,input.limits).admit('tool');return Response.json({admitted:true});}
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
    const limits={maxModelRequests:2,maxToolCalls:2,maxOutputTokens:256,timeoutSeconds:10,queueTimeoutSeconds:30};
    const bounded={...input,executionLimits:limits};
    const sealed=await send('/cancel-admission',bounded,'native-cancel-before-create');
    assert.equal(sealed.status,200);assert.deepEqual(await sealed.json(),{task:null,cancelled:true});
    const late=await send('/admit',bounded,'native-cancel-before-create');assert.equal(late.status,410);assert.equal((await late.json()).error,'task_admission_cancelled');
    const cancelledTask=(await (await send('/admit',bounded,'native-cancel-existing')).json()).task;
    assert.equal((await (await send('/cancel-admission',bounded,'native-cancel-existing')).json()).task.status,'cancelled');
    assert.equal((await (await send('/admit',bounded,'native-cancel-existing')).json()).task.id,cancelledTask.id);
    const limited=(await (await send('/admit',bounded,'native-limit-counter')).json()).task;
    const started=await send('/start',null,null,limited.id);assert.equal(started.status,200,await started.clone().text());
    const startedTask=await started.json();
    const claims=await Promise.all(Array.from({length:6},()=>send('/tool',{limits,runId:startedTask.run.id},null,limited.id)));
    assert.deepEqual(claims.map(value=>value.status).sort(),[200,200,409,409,409,409]);
    assert.equal((await db.prepare("SELECT count(*) n FROM mate_task_events WHERE task_id=? AND type='mate.task.tool_admitted'").bind(limited.id).first()).n,2);
    // Cross-Agent admissions must share a single child ceiling and budget,
    // even when different isolates arrive at D1 concurrently.
    const coordinator=(await (await send('/admit',bounded,'native-delegation')).json()).task;
    const rootRun=(await (await send('/start',null,null,coordinator.id)).json()).run;
    const childDefinition={mate:{id:'native-worker'},release:{id:'worker-release',manifest}};
    const before=(await db.prepare('SELECT count(*) n FROM mate_sessions').first()).n;
    const children=await Promise.all(Array.from({length:6},(_,i)=>mf.dispatchFetch('https://runtime.test/delegate',{
      method:'POST',body:JSON.stringify({definition:childDefinition,input:bounded,options:{internalToolTask:true,idempotencyId:'child-'+i,requestDigest:'digest-'+i,
        delegation:{mateId:definition.mate.id,taskId:coordinator.id,runId:rootRun.id,deadline:new Date(Date.now()+60000).toISOString(),maxChildren:2}}})
    })));
    assert.equal(children.filter(response=>response.status===200).length,2);
    assert.equal((await db.prepare('SELECT count(*) n FROM mate_sessions').first()).n,before+2,'failed admissions roll back sessions');
    const participants=[{definition,taskId:coordinator.id,runId:rootRun.id}];
    for(const response of children.filter(response=>response.status===200)){
      const child=(await response.json()).task;
      const started=await mf.dispatchFetch('https://runtime.test/start',{method:'POST',body:JSON.stringify({definition:childDefinition,taskId:child.id})});
      assert.equal(started.status,200,await started.clone().text());
      participants.push({definition:childDefinition,taskId:child.id,runId:(await started.json()).run.id});
    }
    const sharedClaims=await Promise.all(Array.from({length:9},(_,i)=>{
      const p=participants[i%participants.length];
      return mf.dispatchFetch('https://runtime.test/tool',{method:'POST',body:JSON.stringify({definition:p.definition,taskId:p.taskId,input:{limits,runId:p.runId}})});
    }));
    assert.equal(sharedClaims.filter(response=>response.status===200).length,2,'parent and all workers share two calls');
    assert.equal(sharedClaims.filter(response=>response.status===409).length,7);
    assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
  } finally { await mf.dispose(); }
});
