import {HttpError,type Env,type Principal} from '../core/types';
const encoder=new TextEncoder();
async function key(env:Env){const secret=env.APPS_JWT_SECRET?.trim();if(!secret||secret.length<32)throw new HttpError(503,'data_map_cursor_key_missing');return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('matrixland-data-map-cursor-v1:'+secret)),'AES-GCM',false,['encrypt','decrypt']);}
const aad=(principal:Principal,purpose:string)=>encoder.encode(JSON.stringify(['data-map-v1',principal.orgId,principal.sub,purpose]));
export async function encodeMapCursor(env:Env,principal:Principal,purpose:string,after:string,now=Date.now()){
 const iv=crypto.getRandomValues(new Uint8Array(12)),plain=encoder.encode(JSON.stringify({after,expires:now+15*60*1000}));
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(principal,purpose)},await key(env),plain));
 const bytes=new Uint8Array(iv.length+encrypted.length);bytes.set(iv);bytes.set(encrypted,iv.length);return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
export async function decodeMapCursor(env:Env,principal:Principal,purpose:string,value:string,now=Date.now()){
 if(!/^[A-Za-z0-9_-]{40,1000}$/.test(value))throw new HttpError(400,'data_map_cursor_invalid');
 const cryptoKey=await key(env);
 try{const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:aad(principal,purpose)},cryptoKey,bytes.slice(12));const decoded=JSON.parse(new TextDecoder().decode(plain));if(typeof decoded.after!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/.test(decoded.after)||!Number.isFinite(decoded.expires)||decoded.expires<=now)throw new Error();return decoded.after as string;}catch{throw new HttpError(400,'data_map_cursor_invalid');}
}
