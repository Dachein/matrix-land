import {HttpError} from '../http.ts';
import type {PagesContext} from '../env.ts';
export function relationshipContext(context:PagesContext):PagesContext{
 return {...context,request:new Request(context.request,{signal:AbortSignal.any([context.request.signal,AbortSignal.timeout(25000)])}) as PagesContext['request']};
}
export async function ontologyBody(request:Request):Promise<Record<string,unknown>>{
 if(!request.headers.get('content-type')?.includes('application/json'))throw new HttpError(415,'json_required');
 const reader=request.body?.getReader();if(!reader)throw new HttpError(400,'ontology_input_invalid');
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();throw new HttpError(413,'ontology_input_too_large');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!body||typeof body!=='object'||Array.isArray(body))throw Error();return body;}catch{throw new HttpError(400,'ontology_input_invalid');}
}
export function exactKeys(value:Record<string,unknown>,keys:string[]){if(Object.keys(value).some(k=>!keys.includes(k)))throw new HttpError(400,'ontology_input_invalid');}
export function modelKey(value:string){if(!/^[a-z][a-z0-9_]{0,63}$/.test(value)||['constructor','prototype'].includes(value))throw new HttpError(400,'ontology_key_invalid');return value;}
