import {HttpError} from '../http.ts';
const encoder=new TextEncoder();
async function key(secret:string|undefined){
 if(!secret||secret.length<32)throw new HttpError(503,'ontology_cursor_unavailable');
 return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('ontology-record-cursor-v1:'+secret)),'AES-GCM',false,['encrypt','decrypt']);
}
export async function encodeRecordCursor(secret:string|undefined,binding:string,after:string,now=Date.now()){
 if(!/^[A-Za-z0-9_-]{1,1000}$/.test(after))throw new HttpError(502,'ontology_source_invalid');
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(binding)},await key(secret),encoder.encode(JSON.stringify({after,expires:now+900000}))));
 return btoa(String.fromCharCode(...iv,...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
export async function decodeRecordCursor(secret:string|undefined,binding:string,value:string,now=Date.now()){
 if(!/^[A-Za-z0-9_-]{40,1600}$/.test(value))throw new HttpError(400,'ontology_record_cursor_invalid');
 const cryptoKey=await key(secret);
 try{
  const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),v=>v.charCodeAt(0));
  const decoded=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encoder.encode(binding)},cryptoKey,bytes.slice(12))));
  if(typeof decoded.after!=='string'||!/^[A-Za-z0-9_-]{1,1000}$/.test(decoded.after)||!Number.isFinite(decoded.expires)||decoded.expires<=now)throw Error();
  return decoded.after as string;
 }catch{throw new HttpError(400,'ontology_record_cursor_invalid');}
}
