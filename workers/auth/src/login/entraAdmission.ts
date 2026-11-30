import {isEntraAuthConfigured} from '../configuration.ts';
import {HttpError,type Env} from '../types.ts';

export async function readEntraAdmission(env:Env){
 const row=await env.AUTH_DB.prepare('SELECT revision,installed,enabled,created_at AS updatedAt FROM auth_identity_plugin_events ORDER BY revision DESC LIMIT 1').first<{revision:number;installed:number;enabled:number;updatedAt:string}>();
 return {installed:row?row.installed===1:true,enabled:row?row.enabled===1:true,revision:row?.revision??0,updatedAt:row?.updatedAt??null};
}
export async function requireEntraAdmission(env:Env,expectedRevision?:number){
 const state=await readEntraAdmission(env);
 if(!state.enabled)throw new HttpError(403,'entra_plugin_disabled');
 if(expectedRevision!==undefined&&expectedRevision!==state.revision)throw new HttpError(409,'entra_authorization_stale');
 return state;
}
export async function isEntraLoginAvailable(env:Env){
 if(!isEntraAuthConfigured(env))return false;
 try{return (await readEntraAdmission(env)).enabled;}catch{return false;}
}
