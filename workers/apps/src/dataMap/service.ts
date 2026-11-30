import {canReadApp} from '../apps/queries';
import type {AppsAppRow} from '../db/rows';
import {HttpError,type Env,type Principal} from '../core/types';
import {decodeMapCursor,encodeMapCursor} from './cursor.ts';
type Row=Record<string,unknown>;
const LIMIT=50,SCAN_LIMIT=500;
const text=(value:unknown)=>typeof value==='string'?value:'';
const idPattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/;
function summary(kind:string,row:Row){return{id:text(row.id),...(kind==='apps'?{name:text(row.name).slice(0,240)}:kind==='mates'?{displayName:text(row.display_name).slice(0,240)}:{version:row.version,...(kind==='app_versions'?{appId:row.app_id}:{mateId:row.mate_id})}),status:text(row.status)};}
async function parent(env:Env,principal:Principal,kind:string,id:string){
 const columns=kind==='apps'?'id,name,status,org_id,owner_user_id,collaborator_user_ids_json':'id,display_name,status,org_id,owner_user_id';
 const row=await env.APPS_DB.prepare(`SELECT ${columns} FROM ${kind==='apps'?'apps_apps':'apps_mates'} WHERE id=? AND org_id=?`).bind(id,principal.orgId).first<Row>();
 if(!row||(kind==='apps'?!canReadApp(row as unknown as AppsAppRow,principal):row.owner_user_id!==principal.sub))throw new HttpError(404,'data_map_object_not_found');return row;
}
/** Metadata only; source authorization is shared with the ordinary App reader. */
export async function readAppsDataMap(env:Env,principal:Principal,path:string,url:URL){
 const match=path.match(/^\/data-map\/(apps|mates)(?:\/([A-Za-z0-9_-]+)(?:\/versions(?:\/([A-Za-z0-9_-]+))?)?)?$/);
 if(!match)throw new HttpError(404,'not_found');
 const [,kind,parentId,versionId]=match;
 if(parentId&&!idPattern.test(parentId)||versionId&&!idPattern.test(versionId))throw new HttpError(400,'data_map_reference_invalid');
 if([...url.searchParams.keys()].some(k=>k!=='after')||url.searchParams.getAll('after').length>1)throw new HttpError(400,'data_map_query_invalid');
 const versions=path.includes('/versions'),purpose=versions?`${kind}:${parentId}:versions`:kind;
 const cursor=url.searchParams.get('after'),after=cursor?await decodeMapCursor(env,principal,purpose,cursor):'';
 if(parentId){
  const owner=await parent(env,principal,kind,parentId);
  if(!versions){if(cursor)throw new HttpError(400,'data_map_query_invalid');return{object:summary(kind,owner)};}
  const table=kind==='apps'?'apps_deployments':'apps_mate_releases',column=kind==='apps'?'app_id':'mate_id',type=kind==='apps'?'app_versions':'mate_versions';
  if(versionId){if(cursor)throw new HttpError(400,'data_map_query_invalid');const row=await env.APPS_DB.prepare(`SELECT id,${column},version,status FROM ${table} WHERE id=? AND ${column}=?`).bind(versionId,parentId).first<Row>();if(!row)throw new HttpError(404,'data_map_object_not_found');return{object:summary(type,row)};}
  const rows=(await env.APPS_DB.prepare(`SELECT id,${column},version,status FROM ${table} WHERE ${column}=? AND id>? ORDER BY id LIMIT 51`).bind(parentId,after).all<Row>()).results??[];
  const selected=rows.slice(0,LIMIT);return{objects:selected.map(r=>summary(type,r)),nextCursor:rows.length>LIMIT?await encodeMapCursor(env,principal,purpose,text(selected.at(-1)!.id)):null};
 }
 if(kind==='mates'){
  const rows=(await env.APPS_DB.prepare('SELECT id,display_name,status FROM apps_mates WHERE org_id=? AND owner_user_id=? AND id>? ORDER BY id LIMIT 51').bind(principal.orgId,principal.sub,after).all<Row>()).results??[];
  const selected=rows.slice(0,LIMIT);return{objects:selected.map(r=>summary(kind,r)),nextCursor:rows.length>LIMIT?await encodeMapCursor(env,principal,purpose,text(selected.at(-1)!.id)):null};
 }
 // Keep the canonical JS permission check, including legacy email/collaborator rules.
 // A bounded scan may yield an empty page. The encrypted continuation hides scan IDs.
 const objects:ReturnType<typeof summary>[]=[];let position=after,scanned=0,exhausted=false;
 while(objects.length<LIMIT&&scanned<SCAN_LIMIT){
  const batch=(await env.APPS_DB.prepare('SELECT id,name,status,org_id,owner_user_id,collaborator_user_ids_json FROM apps_apps WHERE org_id=? AND id>? ORDER BY id LIMIT 100').bind(principal.orgId,position).all<Row>()).results??[];
  if(!batch.length){exhausted=true;break;}
  for(const row of batch){position=text(row.id);scanned++;if(canReadApp(row as unknown as AppsAppRow,principal))objects.push(summary('apps',row));if(objects.length===LIMIT||scanned===SCAN_LIMIT)break;}
  if(batch.length<100&&position===batch.at(-1)!.id){exhausted=true;break;}
 }
 return{objects,nextCursor:exhausted?null:await encodeMapCursor(env,principal,purpose,position)};
}
