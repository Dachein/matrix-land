import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

test('public Worker SDK routes preserve old pinned bytes and serve the dataset release',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'auth-dataset-release-'));t.after(()=>rm(directory,{recursive:true,force:true}));const outfile=join(directory,'worker.mjs');
 await build({entryPoints:['workers/apps/src/worker.ts'],outfile,bundle:true,platform:'neutral',format:'esm',logLevel:'silent'});
 const{handleAppsWorkerRequest}=await import(pathToFileURL(outfile).href);
 const env={APPS_BASE_DOMAIN:"example.test",PLATFORM_MCP_URL:"https://apps.test/mcp"};
 for(const version of ['0.1.0','0.2.0']){
  const archive=JSON.parse(await readFile(new URL(`../../../../sdk/auth/releases/${version}.json`,import.meta.url),'utf8'));
  const response=await handleAppsWorkerRequest(new Request(`https://apps.test/sdk/workspace-auth/v${version}.tgz`),env,{});
  assert.equal(response.status,200);assert.equal(response.headers.get('content-disposition'),`attachment; filename="workspace-auth-${version}.tgz"`);
  const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.byteLength,archive.sizeBytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),archive.sha256);
 }
 assert.equal((await handleAppsWorkerRequest(new Request('https://apps.test/sdk/workspace-auth/v99.0.0.tgz'),env,{})).status,404);
});
