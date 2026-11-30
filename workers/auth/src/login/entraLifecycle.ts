import {entraIdentityManifest} from '../../../../packages/identity-entra/src/index.ts';
import {authPublicUrl,isEntraAuthConfigured} from '../configuration.ts';
import {isEmailOtpConfigured,requireLoginEmailAllowed} from '../emailOtp.ts';
import {requireAuthoritativeSessionUser} from '../identity/users.ts';
import {cookieValue} from '../session/cookies.ts';
import {requireServiceToken} from '../serviceAuthorization.ts';
import {verifyAuthToken} from '../token.ts';
import {json} from '../http.ts';
import {HttpError,type Env,type WorkspaceUser} from '../types.ts';
import {readEntraAdmission} from './entraAdmission.ts';

import {canApplyPluginAction,parsePluginCommand,pluginOperation,requestedPluginState,type PluginOperation} from '../../../../src/shared/adminPluginLifecycle.ts';

type Event={id:string;revision:number;installed:number;enabled:number;operation:PluginOperation;pluginVersion:string;baseRevision:number;actorUserId:string;requestKey:string;reason:string;createdAt:string};
const fields='id,revision,installed,enabled,operation,plugin_version AS pluginVersion,base_revision AS baseRevision,actor_user_id AS actorUserId,request_key AS requestKey,reason,created_at AS createdAt';
async function fallback(request:Request,env:Env,user:WorkspaceUser){
 if(!isEmailOtpConfigured(env))return {canDisable:false,disableReason:'entra_email_fallback_unavailable'};
 const payload=await verifyAuthToken(env,cookieValue(request,'workspace_session')!);
 const now=Math.floor(Date.now()/1000),time=payload.auth_time;
 if(payload.authenticationMethod!=='email_otp'||typeof time!=='number'||!Number.isSafeInteger(time)||time>now||now-time>900
  ||String(payload.email??'').toLowerCase()!==String(user.email??'').toLowerCase())return {canDisable:false,disableReason:'entra_recent_email_login_required'};
 return {canDisable:true,disableReason:null};
}
async function view(request:Request,env:Env,user:WorkspaceUser){
 const before=new URL(request.url).searchParams.get('before');
 if(before!==null&&!/^[1-9][0-9]{0,14}$/.test(before))throw new HttpError(400,'admin_plugin_cursor_invalid');
 const rows=await env.AUTH_DB.prepare(`SELECT ${fields} FROM auth_identity_plugin_events WHERE revision<? ORDER BY revision DESC LIMIT 21`).bind(before===null?Number.MAX_SAFE_INTEGER:Number(before)).all<Event>();
 const page=(rows.results??[]).slice(0,20),lifecycle=await readEntraAdmission(env),configured=isEntraAuthConfigured(env);
 const proof=await fallback(request,env,user);
 const removeNeedsProof=lifecycle.enabled&&configured;
 const lifecycleActions={
  canEnable:lifecycle.installed&&!lifecycle.enabled&&configured,
  canDisable:lifecycle.installed&&lifecycle.enabled&&proof.canDisable,
  disableReason:proof.disableReason,
  canInstall:!lifecycle.installed,
  canRemove:lifecycle.installed&&(!removeNeedsProof||proof.canDisable)
 };
 return {plugin:{...entraIdentityManifest,lifecycle,dependencies:{moduleEnabled:true,configured},lifecycleActions},lifecycle,
  events:page.map(({id,requestKey,...row})=>({...row,installed:row.installed===1,enabled:row.enabled===1})),nextBefore:(rows.results??[]).length>20?page.at(-1)!.revision:null};
}
async function input(request:Request){
 if(!request.headers.get('content-type')?.includes('application/json'))throw new HttpError(415,'json_required');
 const reader=request.body?.getReader();if(!reader)throw new HttpError(400,'admin_plugin_input_invalid');
 const chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4096)throw new HttpError(413,'admin_plugin_input_too_large');chunks.push(part.value);}}
 finally{void reader.cancel().catch(()=>undefined);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 let value:unknown;
 try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new HttpError(400,'admin_plugin_input_invalid');}
 const command=parsePluginCommand(value);
 if(!command)throw new HttpError(400,'admin_plugin_input_invalid');
 return command;
}
export async function handleEntraLifecycle(request:Request,env:Env){
 if(new URL(request.url).pathname!=='/v1/admin/identity-plugins/entra/lifecycle')return undefined;
 requireServiceToken(request,env);
 const user=await requireAuthoritativeSessionUser(request,env);
 if(user.role!=='admin')throw new HttpError(403,'admin_required');
 await requireLoginEmailAllowed(env,user.email);
 const reply=(body:unknown)=>json(body,{headers:{'cache-control':'private, no-store'}});
 if(request.method==='GET')return reply(await view(request,env,user));
 if(request.method!=='POST')throw new HttpError(405,'method_not_allowed');
 const origin=request.headers.get('origin');
 if(request.headers.get('sec-fetch-site')==='cross-site'||(origin&&![new URL(authPublicUrl(env)).origin,new URL(request.url).origin].includes(origin)))throw new HttpError(403,'admin_plugin_origin_invalid');
 const body=await input(request),key=request.headers.get('idempotency-key')??'';
 if(!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(key))throw new HttpError(400,'idempotency_key_required');
 const state=requestedPluginState(body.action),operation=pluginOperation(body.action);
 const previous=()=>env.AUTH_DB.prepare(`SELECT ${fields} FROM auth_identity_plugin_events WHERE actor_user_id=? AND request_key=?`).bind(user.id,key).first<Event>();
 const result=async(event:Event,replayed:boolean)=>{
  if(event.installed!==Number(state.installed)||event.enabled!==Number(state.enabled)||event.operation!==operation
   ||event.baseRevision!==body.baseRevision||event.pluginVersion!==body.pluginVersion||event.reason!==body.reason)throw new HttpError(409,'idempotency_key_conflict');
  return reply({...await view(request,env,user),replayed});
 };
 const existing=await previous();
 if(existing)return result(existing,true);
 if(body.pluginVersion!==entraIdentityManifest.version)throw new HttpError(409,'admin_plugin_version_changed');
 const current=await readEntraAdmission(env),configured=isEntraAuthConfigured(env);
 if(current.revision!==body.baseRevision||!canApplyPluginAction(current,body.action)){
  const replay=await previous();
  if(replay)return result(replay,true);
  if(current.revision===body.baseRevision&&!current.installed&&operation==='toggle')throw new HttpError(409,'admin_plugin_not_installed');
  throw new HttpError(409,'admin_plugin_revision_conflict');
 }
 if(state.enabled&&!configured)throw new HttpError(409,'admin_plugin_dependencies_missing');
 const policy=await env.AUTH_DB.prepare('SELECT mode,allowed_domains_json FROM auth_login_email_policy WHERE id=1').first<{mode:string;allowed_domains_json:string}>();
 if(!policy)throw new HttpError(503,'auth_email_policy_not_configured');
 // Check eligibility against the same policy snapshot used by the conditional write.
 await requireLoginEmailAllowed(env,user.email);
 if(body.action==='disable'||(body.action==='remove'&&current.enabled&&configured)){
  const proof=await fallback(request,env,user);
  if(!proof.canDisable)throw new HttpError(409,proof.disableReason!);
 }
 const id=crypto.randomUUID();
 await env.AUTH_DB.batch([
  env.AUTH_DB.prepare(`INSERT INTO auth_identity_plugin_events(id,revision,installed,enabled,operation,plugin_version,base_revision,actor_user_id,request_key,reason,created_at)
   SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(revision) FROM auth_identity_plugin_events),0)=?
   AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND status='active' AND role='admin' AND lower(email)=lower(?))
   AND EXISTS(SELECT 1 FROM auth_login_email_policy WHERE id=1 AND mode=? AND allowed_domains_json=?)
   ON CONFLICT DO NOTHING`).bind(id,body.baseRevision+1,Number(state.installed),Number(state.enabled),operation,body.pluginVersion,body.baseRevision,user.id,key,body.reason,new Date().toISOString(),body.baseRevision,user.id,user.email,policy.mode,policy.allowed_domains_json),
  env.AUTH_DB.prepare("DELETE FROM auth_oauth_states WHERE EXISTS(SELECT 1 FROM auth_identity_plugin_events WHERE id=? AND enabled=0 AND operation<>'install')").bind(id)
 ]);
 const event=await previous();if(!event)throw new HttpError(409,'admin_plugin_revision_conflict');
 return result(event,event.id!==id);
}
