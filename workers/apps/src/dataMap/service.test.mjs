import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const bundle=await build({stdin:{contents:"export * from './service.ts';export * from './cursor.ts';",resolveDir:fileURLToPath(new URL('.',import.meta.url))},bundle:true,write:false,format:'esm',platform:'neutral',logLevel:'silent'});
const{readAppsDataMap,encodeMapCursor,decodeMapCursor}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());for(const name of ['0001_initial.sql','0002_data_map_indexes.sql'])sql.exec(readFileSync(new URL('../../../../schemas/apps/'+name,import.meta.url),'utf8'));
 const queries=[];const db={prepare(query){queries.push(query);return{bind(...args){return{async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};}};}};}};
 const env={APPS_DB:db,APPS_JWT_SECRET:'test-data-map-cursor-key-at-least-32-characters'},principal={sub:'alice',orgId:'org-one',email:'Alice@example.test',scopes:['apps:apps:read','apps:mates:read']};
 const call=(path,p=principal)=>{const url=new URL('https://apps.test'+path);return readAppsDataMap(env,p,url.pathname,url);};
 const app=(id,owner='alice',collaborators='[]',org='org-one')=>sql.prepare("INSERT INTO apps_apps(id,org_id,org_slug,owner_user_id,collaborator_user_ids_json,name,code,slug,type,status,visibility,data_service_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'web','published','private','data','now','now')").run(id,org,org,owner,collaborators,'App '+id,id,id);
 const mate=(id,owner='alice')=>sql.prepare("INSERT INTO apps_mates(id,org_id,org_slug,owner_user_id,display_name,job_role,draft_manifest_json,created_at,updated_at) VALUES(?,'org-one','org-one',?,?,'reviewer','{\"secret\":\"private\"}','now','now')").run(id,owner,'Agent '+id);
 return{sql,queries,db,env,principal,call,app,mate};
}
test('source pages retain canonical App owner and collaborator rules without hydrating secrets',async t=>{
 const{call,app,queries}=fixture(t);app('app-one');app('app-two',' ALICE@EXAMPLE.TEST ');app('app-three','bob','[" alice@example.test "]');app('app-hidden','bob');app('app-other-org','alice','[]','org-two');
 const page=await call('/data-map/apps');assert.deepEqual(page.objects.map(o=>o.id),['app-one','app-three','app-two']);assert.equal(page.nextCursor,null);assert.deepEqual(Object.keys(page.objects[0]).sort(),['id','name','status']);assert.equal(queries.some(q=>/apps_app_(secrets|env_vars|resources)/.test(q)),false);
 await assert.rejects(()=>call('/data-map/apps/app-hidden'),{status:404});await assert.rejects(()=>call('/data-map/apps/app-other-org'),{status:404});
});
test('bounded scans allow empty continuation pages without exposing hidden IDs, and never skip readable rows',async t=>{
 const{call,app,principal}=fixture(t);for(let i=0;i<510;i++)app('a-'+String(i).padStart(4,'0'),'bob');for(let i=0;i<75;i++)app('z-'+String(i).padStart(4,'0'));
 let page=await call('/data-map/apps');assert.equal(page.objects.length,0);assert.ok(page.nextCursor);assert.equal(page.nextCursor.includes('a-0499'),false);const firstCursor=page.nextCursor;
 const seen=[];let count=0;while(page.nextCursor){page=await call('/data-map/apps?after='+page.nextCursor);seen.push(...page.objects.map(o=>o.id));assert.ok(++count<5);}assert.equal(seen.length,75);assert.equal(new Set(seen).size,75);
 await assert.rejects(()=>call('/data-map/apps?after='+firstCursor,{...principal,sub:'bob'}),{status:400});await assert.rejects(()=>call('/data-map/mates?after='+firstCursor),{status:400});
});
test('cursor encryption binds identity, organization and purpose, rejects tampering and expires',async t=>{
 const{env,principal}=fixture(t);const cursor=await encodeMapCursor(env,principal,'apps','private-coordinate',1000);assert.equal(await decodeMapCursor(env,principal,'apps',cursor,1001),'private-coordinate');
 for(const[p,purpose,value,now]of[[{...principal,orgId:'other'},'apps',cursor,1001],[principal,'mates',cursor,1001],[principal,'apps',cursor.slice(0,-6)+'AAAAAA',1001],[principal,'apps',cursor,901001]])await assert.rejects(()=>decodeMapCursor(env,p,purpose,value,now),{status:400});
});
test('source rechecks revoked access between pages and before version detail',async t=>{
 const{call,app,sql}=fixture(t);for(let i=0;i<51;i++)app('app-'+String(i).padStart(3,'0'));const first=await call('/data-map/apps');assert.equal(first.objects.length,50);
 sql.prepare("UPDATE apps_apps SET owner_user_id='bob' WHERE id='app-050'").run();const next=await call('/data-map/apps?after='+first.nextCursor);assert.equal(next.objects.length,0);assert.equal(next.nextCursor,null);
 await assert.rejects(()=>call('/data-map/apps/app-050/versions'),{status:404});
});
test('version pages are parent-bound, bounded and metadata-only for both Apps and Agents',async t=>{
 const{call,app,mate,sql}=fixture(t);app('app-one');app('app-two');mate('mate-one');mate('mate-hidden','bob');
 for(let i=0;i<52;i++){const id='version-'+String(i).padStart(3,'0');sql.prepare("INSERT INTO apps_deployments(id,app_id,environment,version,status,url,created_by,created_at) VALUES(?,'app-one','production',?,'ready','https://private.test','alice','now')").run(id,String(i));sql.prepare("INSERT INTO apps_mate_releases(id,mate_id,version,status,schema_version,manifest_sha256,manifest_json,created_by,created_at) VALUES(?,'mate-one',?,'published','1','digest','{\"secret\":\"private\"}','alice','now')").run(id,i);}
 for(const kind of ['apps','mates']){const parent=kind==='apps'?'app-one':'mate-one';const first=await call(`/data-map/${kind}/${parent}/versions`);assert.equal(first.objects.length,50);const next=await call(`/data-map/${kind}/${parent}/versions?after=${first.nextCursor}`);assert.equal(next.objects.length,2);assert.equal(next.nextCursor,null);assert.equal(JSON.stringify(first).includes('private'),false);assert.equal((await call(`/data-map/${kind}/${parent}/versions/version-051`)).object.version,kind==='apps'?'51':51);}
 await assert.rejects(()=>call('/data-map/apps/app-two/versions/version-001'),{status:404});await assert.rejects(()=>call('/data-map/mates/mate-hidden/versions'),{status:404});assert.deepEqual((await call('/data-map/mates')).objects.map(o=>o.id),['mate-one']);
});
