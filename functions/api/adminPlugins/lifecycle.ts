import { HttpError, requireDb } from '../http.ts';
import type { PagesContext } from '../env.ts';
import { liteLlmAdminManifest } from '../../../packages/admin-litellm/src/plugin.ts';
import { workspaceModulesFromEnv } from '../../../src/shared/workspaceModules.ts';

import {canApplyPluginAction,parsePluginCommand,pluginOperation,requestedPluginState,type PluginOperation} from '../../../src/shared/adminPluginLifecycle.ts';

type Event = {revision:number; installed:number; enabled:number; operation:PluginOperation; pluginVersion:string; baseRevision:number; actorUserId:string; requestKey:string; reason:string; createdAt:string};
const fields='revision, installed, enabled, operation, plugin_version AS pluginVersion, base_revision AS baseRevision, actor_user_id AS actorUserId, request_key AS requestKey, reason, created_at AS createdAt';
const pluginId=liteLlmAdminManifest.id;
export async function readLiteLlmAdmission(db: D1Database | undefined) {
 const event=await requireDb(db).prepare(`SELECT ${fields} FROM admin_plugin_events WHERE plugin_id=? ORDER BY revision DESC LIMIT 1`).bind(pluginId).first<Event>();
 return {installed:event ? event.installed===1 : true, enabled:event ? event.enabled===1 : true, revision:event?.revision??0, updatedAt:event?.createdAt??null};
}
export async function requireLiteLlmAdmission(db:D1Database|undefined) {
 const state=await readLiteLlmAdmission(db);
 if(!state.installed)throw new HttpError(409,'admin_plugin_not_installed');
 if(!state.enabled)throw new HttpError(409,'admin_plugin_disabled');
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
 return {lifecycle:await readLiteLlmAdmission(db),events:page.map(({requestKey,...row})=>({...row,installed:row.installed===1,enabled:row.enabled===1})),nextBefore:(events.results??[]).length>20?page.at(-1)!.revision:null};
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
 const input=parsePluginCommand(await readPluginLifecycleBody(context.request));
 const key=context.request.headers.get('idempotency-key')??'';
 if(!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(key))throw new HttpError(400,'idempotency_key_required');
 if(!input)throw new HttpError(400,'admin_plugin_input_invalid');
 const db=requireDb(context.env.DB),state=requestedPluginState(input.action),operation=pluginOperation(input.action);
 const previous=()=>db.prepare(`SELECT ${fields} FROM admin_plugin_events WHERE plugin_id=? AND actor_user_id=? AND request_key=?`).bind(pluginId,actorUserId,key).first<Event>();
 const reply=async(event:Event,replayed:boolean)=>{
  if(event.installed!==Number(state.installed)||event.enabled!==Number(state.enabled)||event.operation!==operation
    ||event.baseRevision!==input.baseRevision||event.pluginVersion!==input.pluginVersion||event.reason!==input.reason)throw new HttpError(409,'idempotency_key_conflict');
  return {...await readLiteLlmLifecycle(context),replayed};
 };
 const existing=await previous();
 if(existing)return reply(existing,true);
 if(input.pluginVersion!==liteLlmAdminManifest.version)throw new HttpError(409,'admin_plugin_version_changed');
 const current=await readLiteLlmAdmission(db);
 if(current.revision!==input.baseRevision||!canApplyPluginAction(current,input.action)){
  const replay=await previous();
  if(replay)return reply(replay,true);
  if(current.revision===input.baseRevision&&!current.installed&&operation==='toggle')throw new HttpError(409,'admin_plugin_not_installed');
  throw new HttpError(409,'admin_plugin_revision_conflict');
 }
 if(state.enabled){const deps=liteLlmDependencies(context);if(!deps.moduleEnabled||!deps.configured)throw new HttpError(409,'admin_plugin_dependencies_missing');}
 // The expected revision protects the transition validated above. The event is
 // both the new admission state and its immutable audit record.
 const result=await db.prepare(`INSERT INTO admin_plugin_events(plugin_id,revision,installed,enabled,operation,plugin_version,base_revision,actor_user_id,request_key,reason,created_at)
  SELECT ?,?,?,?,?,?,?,?,?,?,?
  WHERE COALESCE((SELECT MAX(revision) FROM admin_plugin_events WHERE plugin_id=?),0)=?
  ON CONFLICT DO NOTHING`).bind(pluginId,input.baseRevision+1,Number(state.installed),Number(state.enabled),operation,input.pluginVersion,input.baseRevision,actorUserId,key,input.reason,new Date().toISOString(),pluginId,input.baseRevision).run();
 const event=await previous();
 if(!event)throw new HttpError(409,'admin_plugin_revision_conflict');
 return reply(event,!result.meta.changes);
}
