import { HttpError, requireDb } from '../http.ts';
import type { PagesContext } from '../env.ts';
import { liteLlmAdminManifest } from '../../../packages/admin-litellm/src/plugin.ts';
import { workspaceModulesFromEnv } from '../../../src/shared/workspaceModules.ts';

type Event = {revision:number; enabled:number; pluginVersion:string; baseRevision:number; actorUserId:string; requestKey:string; reason:string; createdAt:string};
const fields='revision, enabled, plugin_version AS pluginVersion, base_revision AS baseRevision, actor_user_id AS actorUserId, request_key AS requestKey, reason, created_at AS createdAt';
const pluginId=liteLlmAdminManifest.id;
export async function readLiteLlmAdmission(db: D1Database | undefined) {
 const event=await requireDb(db).prepare(`SELECT ${fields} FROM admin_plugin_events WHERE plugin_id=? ORDER BY revision DESC LIMIT 1`).bind(pluginId).first<Event>();
 return {enabled:event ? event.enabled===1 : true, revision:event?.revision??0, updatedAt:event?.createdAt??null};
}
export async function requireLiteLlmAdmission(db:D1Database|undefined) {
 if(!(await readLiteLlmAdmission(db)).enabled)throw new HttpError(409,'admin_plugin_disabled');
}
export function liteLlmDependencies(context:PagesContext) {
 return {moduleEnabled:workspaceModulesFromEnv(context.env).includes('models'),configured:Boolean(context.env.LITELLM_URL?.trim()&&context.env.LITELLM_PROVISIONING_KEY?.trim())};
}
export async function readLiteLlmLifecycle(context:PagesContext) {
 const before=new URL(context.request.url).searchParams.get('before');
 if(before!==null&&!/^[1-9][0-9]{0,14}$/.test(before))throw new HttpError(400,'admin_plugin_cursor_invalid');
 const db=requireDb(context.env.DB);
 const events=await db.prepare(`SELECT ${fields} FROM admin_plugin_events WHERE plugin_id=? AND revision<? ORDER BY revision DESC LIMIT 21`)
  .bind(pluginId,before===null?Number.MAX_SAFE_INTEGER:Number(before)).all<Event>();
 const page=(events.results??[]).slice(0,20);
 return {lifecycle:await readLiteLlmAdmission(db),events:page.map(({requestKey,...row})=>({...row,enabled:row.enabled===1})),nextBefore:(events.results??[]).length>20?page.at(-1)!.revision:null};
}
export async function readPluginLifecycleBody(request:Request) {
 if(!request.headers.get('content-type')?.includes('application/json'))throw new HttpError(415,'json_required');
 const reader=request.body?.getReader();if(!reader)throw new HttpError(400,'admin_plugin_input_invalid');
 let size=0;const chunks:Uint8Array[]=[];
 try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096)throw new HttpError(413,'admin_plugin_input_too_large');chunks.push(value);}}
 finally {void reader.cancel().catch(()=>undefined);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 try {const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value as Record<string,unknown>;}
 catch {throw new HttpError(400,'admin_plugin_input_invalid');}
}
export async function updateLiteLlmLifecycle(context:PagesContext,actorUserId:string) {
 const input=await readPluginLifecycleBody(context.request),key=context.request.headers.get('idempotency-key')??'';
 if(!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(key))throw new HttpError(400,'idempotency_key_required');
 if(Object.keys(input).some(k=>!['enabled','baseRevision','pluginVersion','reason'].includes(k))||typeof input.enabled!=='boolean'
  ||!Number.isSafeInteger(input.baseRevision)||Number(input.baseRevision)<0||Number(input.baseRevision)>=Number.MAX_SAFE_INTEGER
  ||typeof input.pluginVersion!=='string'||typeof input.reason!=='string'||!input.reason.trim()||input.reason.trim().length>500
  ||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.reason))throw new HttpError(400,'admin_plugin_input_invalid');
 const db=requireDb(context.env.DB),enabled=input.enabled?1:0,reason=input.reason.trim();
 const previous=()=>db.prepare(`SELECT ${fields} FROM admin_plugin_events WHERE plugin_id=? AND actor_user_id=? AND request_key=?`).bind(pluginId,actorUserId,key).first<Event>();
 const match=(event:Event)=>{if(event.enabled!==enabled||event.baseRevision!==input.baseRevision||event.pluginVersion!==input.pluginVersion||event.reason!==reason)throw new HttpError(409,'idempotency_key_conflict');};
 const existing=await previous();
 if(existing){match(existing);return {...await readLiteLlmLifecycle(context),replayed:true};}
 if(input.pluginVersion!==liteLlmAdminManifest.version)throw new HttpError(409,'admin_plugin_version_changed');
 if(input.enabled){const deps=liteLlmDependencies(context);if(!deps.moduleEnabled||!deps.configured)throw new HttpError(409,'admin_plugin_dependencies_missing');}
 // One statement commits both the state and its immutable audit event. Competing
 // admins can only append against the same expected revision once.
 const result=await db.prepare(`INSERT INTO admin_plugin_events(plugin_id,revision,enabled,plugin_version,base_revision,actor_user_id,request_key,reason,created_at)
  SELECT ?,?,?,?,?,?,?,?,? WHERE
  COALESCE((SELECT MAX(revision) FROM admin_plugin_events WHERE plugin_id=?),0)=?
  AND COALESCE((SELECT enabled FROM admin_plugin_events WHERE plugin_id=? ORDER BY revision DESC LIMIT 1),1)<>?
  ON CONFLICT DO NOTHING`).bind(pluginId,Number(input.baseRevision)+1,enabled,input.pluginVersion,input.baseRevision,actorUserId,key,reason,new Date().toISOString(),pluginId,input.baseRevision,pluginId,enabled).run();
 const event=await previous();
 if(!event)throw new HttpError(409,'admin_plugin_revision_conflict');
 match(event);
 return {...await readLiteLlmLifecycle(context),replayed:!result.meta.changes};
}
