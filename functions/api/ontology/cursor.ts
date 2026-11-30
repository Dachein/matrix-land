import {HttpError} from '../http.ts';
const encoder=new TextEncoder();
async function key(secret:string|undefined){if(!secret||secret.length<32)throw new HttpError(503,'ontology_cursor_unavailable');return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('ontology-cursor-v1:'+secret)),'AES-GCM',false,['encrypt','decrypt']);}
export async function encodeOntologyCursor(secret:string|undefined,user:string,after:string,now=Date.now()){
 const iv=crypto.getRandomValues(new Uint8Array(12));const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(user)},await key(secret),encoder.encode(JSON.stringify({after,expires:now+900000}))));
 return btoa(String.fromCharCode(...iv,...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
export async function decodeOntologyCursor(secret:string|undefined,user:string,value:string,now=Date.now()){
 if(!/^[A-Za-z0-9_-]{40,500}$/.test(value))throw new HttpError(400,'ontology_cursor_invalid');const cryptoKey=await key(secret);
 try{const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),v=>v.charCodeAt(0));const parsed=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encoder.encode(user)},cryptoKey,bytes.slice(12))));if(!/^[a-z][a-z0-9_]{0,63}$/.test(parsed.after)||!Number.isFinite(parsed.expires)||parsed.expires<=now)throw Error();return parsed.after as string;}catch{throw new HttpError(400,'ontology_cursor_invalid');}
}
