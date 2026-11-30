import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { TestD1 } from '../../../tests/integrations/fixtures.mjs';
import authWorker from '../../../workers/auth/src/index.ts';
import knowledgeWorker from '../../../workers/knowledge/src/index.ts';
import { callPublicMcpTool } from '../../../workers/mcp/src/tools.ts';
import { initializeKnowledgeResource } from '../../../packages/installer/src/integrations.mjs';
import { HttpError } from '../http.ts';
import { createDataMapApi } from './service.ts';
import { readPortalKnowledgeMap } from './knowledge.ts';

async function fixture(t) {
  const db = new TestD1('schemas/knowledge/0001_initial.sql');
  db.database.exec(readFileSync('schemas/knowledge/0002_data_map_object_index.sql','utf8'));
  const core = new TestD1('schemas/core/0004_improvements.sql');
  const auth = new TestD1('schemas/auth/0001_initial.sql');
  auth.database.exec("INSERT INTO auth_users(id,email,name,status) VALUES ('alice','alice@example.test','Alice','active'),('bob','bob@example.test','Bob','active')");
  core.database.exec("CREATE TABLE users(id TEXT PRIMARY KEY, status TEXT); INSERT INTO users VALUES('alice','active'),('bob','active')");
  for (const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0018_improvement_knowledge_map_index.sql']) {
    core.database.exec(readFileSync('schemas/core/'+file,'utf8'));
  }
  t.after(()=>{db.database.close();core.database.close();auth.database.close();});
  const environment = {
    DB:core, KNOWLEDGE_DB:db, AUTH_DB:auth, AUTH_JWT_SECRET:'synthetic-knowledge-auth-jwt-key-32-char',
    KNOWLEDGE_WORKER_URL:'https://knowledge.test', KNOWLEDGE_PUBLIC_URL:'https://portal.test/k',
    AUTH_WORKER_URL:'https://auth.test', AUTH_PUBLIC_URL:'https://auth.test', AUTH_ISSUER:'https://auth.test',
    WORKSPACE_ORG_ID:'org', AUTH_SERVICE_TOKEN:'mcp-synthetic-service',
    AUTH_RESOURCE_INTROSPECTION_TOKEN:'knowledge-synthetic-transport-key-32-chars',
    KNOWLEDGE_V2_ROOT_ACL_ENABLED:'1', KNOWLEDGE_ORG_ID:'org', WORKSPACE_MODULES_JSON:'["knowledge"]'
  };
  await initializeKnowledgeResource({query:(_id,sql,args)=>auth.prepare(sql).bind(...args).run()}, 'fixture-auth', environment.KNOWLEDGE_PUBLIC_URL);
  const calls = [];
  const snapshot = id => ({id,name:id,email:id+'@example.test',role:'member',orgId:'org'});
  const fetcher = async (input,init) => {
    const request = new Request(input,init);
    calls.push(request);
    const target = new URL(request.url);
    if (target.origin==='https://knowledge.test') return knowledgeWorker.fetch(request,environment);
    assert.equal(target.origin,'https://auth.test');
    if (target.pathname==='/auth/session') {
      const user = request.headers.get('cookie')?.match(/^session=(alice|bob)$/)?.[1];
      return Response.json(user ? {authenticated:true,user:snapshot(user)} : {authenticated:false});
    }
    if (target.pathname==='/v1/resource-tokens/mint') {
      assert.equal(request.redirect,'error');
      const body=await request.clone().json();
      assert.equal(body.audience,'https://portal.test/k');
      assert.deepEqual(body.scopes,['workspace:knowledge:read']);
      return authWorker.fetch(request,environment);
    }
    if (target.pathname==='/v1/tokens/introspect') {
      const body=await request.clone().json();
      assert.equal(body.audience,'https://portal.test/k');
      return authWorker.fetch(request,environment);
    }
    throw new Error('unexpected auth route');
  };
  t.mock.method(globalThis,'fetch',fetcher);
  const namespace=(id,owner,org='org')=>db.database.prepare('INSERT INTO knowledge_namespaces (id,owner_user_id,org_id) VALUES(?,?,?)').run(id,owner,org);
  const item=(id,ns,path,kind='folder')=>db.database.prepare(`INSERT INTO knowledge_objects
     (id,namespace_id,path,parent_path,file_name,object_kind,title,description,metadata_json) VALUES(?,?,?,?,?,?,?,'hidden body','{"secret":"never send"}')`)
    .run(id,ns,path,path.split('/').slice(0,-1).join('/'),path.split('/').at(-1),kind,'Title '+id);
  const grant=(id,ns,object,user,role='viewer')=>db.database.prepare(`INSERT INTO knowledge_permissions(id,namespace_id,object_id,subject_type,subject_id,role)
    VALUES(?,?,?,'user',?,?)`).run(id,ns,object,user,role);
  const feedback=(id,user,object)=>core.database.prepare(`INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at)
    VALUES(?,?,?,?,'hidden feedback body','knowledge',?,'2026-11-30')`).run(id,user,id,`Feedback ${id}`,object);
  const context=(user='alice',query='kind=knowledge_object',env=environment)=>({env,user,request:new Request('https://portal.test/api/data-map?'+query,
    {headers:user?{cookie:'session='+user,'x-workspace-user-id':'forged'}:{}})});
  const api=createDataMapApi({resolveCurrentUser:async ctx=>{
    if(!ctx.user)throw new HttpError(401,'not_authenticated');return{id:ctx.user};
  },knowledge:readPortalKnowledgeMap,apps:async()=>{throw new Error('unexpected App call');},run:async()=>{throw new Error('unexpected Runtime call');}});
  const upstream=(url,user='alice',headers={})=>knowledgeWorker.fetch(new Request('https://knowledge.test/api/data-map/objects'+url,
    {headers:{...(user?{cookie:'session='+user}:{}),...headers}}),environment);
  const tool=(args,scopes,sub='alice')=>callPublicMcpTool('data_map_read',args,environment,{sub,orgId:'org',scopes,connectionId:'fixture-connection'});
  return {db,api,calls,namespace,item,grant,feedback,context,upstream,tool,environment};
}
const ref=id=>'ml:v1:knowledge_object:'+id;
const base='kind=knowledge_object';

test('knowledge graph projects readable inherited hierarchy and author-private feedback',async t=>{
  const f=await fixture(t);
  f.namespace('owner','alice');f.namespace('shared','bob');f.namespace('foreign','outside-user','different-org');
  f.item('folder-owner','owner','Reports');f.item('file-owner','owner','Reports/Plan.md','file');
  f.grant('owner','owner','folder-owner','alice','owner');
  f.item('shared-root','shared','Collaboration');f.item('private-root','shared','Private');
  f.item('shared-child','shared','Collaboration/Readme.md','file');
  f.grant('shared','shared','shared-root','alice');
  f.item('foreign-item','foreign','Other');f.grant('foreign','foreign','foreign-item','alice');
  f.feedback('report-one','alice','shared-child');f.feedback('report-bob','bob','shared-child');
  assert.deepEqual((await f.api.list(f.context())).objects.map(node=>node.ref),[ref('folder-owner'),ref('shared-root')]);
  const own=await f.api.detail(f.context(),ref('folder-owner'));
  assert.deepEqual(own.edges,[{from:ref('folder-owner'),to:ref('file-owner'),kind:'contains'}]);
  assert.deepEqual((await f.api.list(f.context('alice',base+'&parent='+ref('folder-owner')))).objects.map(node=>node.ref),[ref('file-owner')]);
  const shared=await f.api.detail(f.context(),ref('shared-child'));
  assert.deepEqual(shared.edges,[{from:ref('shared-root'),to:ref('shared-child'),kind:'contains'},
    {from:'ml:v1:feedback:report-one',to:ref('shared-child'),kind:'reports_on'}]);
  assert.equal((await f.api.detail(f.context(),'ml:v1:feedback:report-one')).edges[0].to,ref('shared-child'));
  assert.doesNotMatch(JSON.stringify(shared),/hidden body|hidden feedback body|never send|private-root|report-bob/);
  assert.equal((await f.upstream('/shared-child')).headers.get('cache-control'),'private, no-store');
  assert.ok(f.calls.filter(request=>new URL(request.url).host==='knowledge.test').every(request=>request.redirect==='error'&&!request.headers.has('x-workspace-user-id')));
  f.db.database.exec("UPDATE knowledge_permissions SET revoked_at=CURRENT_TIMESTAMP WHERE id='shared'");
  await assert.rejects(f.api.detail(f.context(),ref('shared-child')),{status:404});
  assert.equal((await f.api.detail(f.context(),'ml:v1:feedback:report-one')).neighbors.length,0);
  await assert.rejects(f.api.detail(f.context(),ref('foreign-item')),{status:404});
});

test('persisted pre-root grants remain discoverable without revealing private ancestors',async t=>{
  const f=await fixture(t);f.namespace('one','bob');
  f.item('private-root','one','Private');f.item('shared-child','one','Private/Handbook.md','file');
  // Simulate old persisted data before the current database write guard.
  f.db.database.exec('DROP TRIGGER trg_knowledge_permissions_root_insert');
  f.grant('legacy','one','shared-child','alice');
  assert.deepEqual((await f.api.list(f.context())).objects.map(node=>node.ref),[ref('shared-child')]);
  assert.deepEqual((await f.api.detail(f.context(),ref('shared-child'))).edges,[]);
  await assert.rejects(f.api.detail(f.context(),ref('private-root')),{status:404});
});

test('knowledge cursors are bounded to principal and parent and recheck grants across pages',async t=>{
  const f=await fixture(t);f.namespace('one','alice');
  for(let i=0;i<12;i++)f.item(`hidden-${i.toString().padStart(2,'0')}`,'one',`Hidden ${i}`);
  f.item('view-root','one','View');f.grant('view','one','view-root','alice');
  for(let i=0;i<12;i++)f.item(`view-${i.toString().padStart(2,'0')}`,'one',`View/File ${i}`,'file');
  const first=await f.api.list(f.context());
  assert.deepEqual(first.objects,[]);assert.ok(first.nextCursor);assert.equal(first.nextCursor.includes('hidden-09'),false);
  assert.deepEqual((await f.api.list(f.context('alice',base+'&after='+first.nextCursor))).objects.map(node=>node.ref),[ref('view-root')]);
  await assert.rejects(f.api.list(f.context('bob',base+'&after='+first.nextCursor)),{status:400});
  const children=base+'&parent='+ref('view-root');
  await assert.rejects(f.api.list(f.context('alice',children+'&after='+first.nextCursor)),{status:400});
  const childPage=await f.api.list(f.context('alice',children));assert.equal(childPage.objects.length,10);
  assert.equal((await f.api.list(f.context('alice',children+'&after='+childPage.nextCursor))).objects.length,2);
  f.db.database.exec("UPDATE knowledge_permissions SET revoked_at=CURRENT_TIMESTAMP WHERE id='view'");
  await assert.rejects(f.api.list(f.context('alice',children+'&after='+childPage.nextCursor)),{status:404});
  assert.equal((await f.upstream('','',{'x-workspace-user-id':'alice'})).status,401);
});

test('the MCP map requires both scopes and uses the existing audience-bound Knowledge resource token',async t=>{
  const f=await fixture(t);f.namespace('one','alice');f.item('folder','one','Folder');f.grant('one','one','folder','alice','owner');
  const args={action:'get',ref:ref('folder')}, map='workspace:data-map:read', knowledge='workspace:knowledge:read';
  await assert.rejects(f.tool(args,[knowledge]),{status:403});
  await assert.rejects(f.tool(args,[map]),{status:403});
  assert.equal(f.calls.length,0);
  assert.equal((await f.tool(args,[map,knowledge])).object.source,'knowledge');
  const source=f.calls.find(request=>new URL(request.url).hostname==='knowledge.test');
  assert.equal(source.redirect,'error');
  const claims=JSON.parse(Buffer.from(source.headers.get('authorization').split('.')[1],'base64url'));
  assert.equal(claims.sub,'alice');assert.deepEqual(claims.scopes,['workspace:knowledge:read']);
  await assert.rejects(f.tool(args,[map,knowledge],'bob'),{status:404});
  await assert.rejects(f.api.list(f.context('alice',base,{...f.environment,WORKSPACE_MODULES_JSON:'[]'})),{status:404});
});

test('the Portal source transport keeps sessions on a fixed origin and bounds the returned metadata',async t=>{
  const f=await fixture(t), context=f.context();
  for(const path of ['https://other.test/api/data-map/objects','//other.test/api/data-map/objects','/api/files/private','/api/data-map/objects/../other']) {
    await assert.rejects(readPortalKnowledgeMap(context,path),{status:400});
  }
  await assert.rejects(readPortalKnowledgeMap({...context,env:{...context.env,KNOWLEDGE_WORKER_URL:'https://knowledge.test/subpath'}},'/api/data-map/objects'),{status:503});
  await assert.rejects(readPortalKnowledgeMap(context,'/api/data-map/objects',async()=>new Response('x'.repeat(32769))),{status:502});
  assert.equal(f.calls.length,0);
});
