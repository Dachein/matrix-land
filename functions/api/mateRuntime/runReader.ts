import {HttpError} from '../http.ts';
export type RunReference={mateId:string;taskId:string;runId:string};
export async function readRunSummary(origin:string,token:string,reference:RunReference,fetchImpl:typeof fetch=fetch,error:(status:number,code:string)=>Error=(status,code)=>new HttpError(status,code)){
 const valid=/^[A-Za-z0-9][A-Za-z0-9_-]{2,179}$/;
 if(!Object.values(reference).every(value=>valid.test(value)))throw error(400,'invalid_run_reference');
 let response:Response;
 try{response=await fetchImpl(new URL(`/v1/mates/${reference.mateId}/tasks/${reference.taskId}/runs`,origin),{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{accept:'application/json',authorization:`Bearer ${token}`}});}catch{throw error(502,'improvement_runtime_unavailable');}
 if(!response.ok)throw error(response.status===403||response.status===404?404:502,'improvement_runtime_source_unavailable');
 const reader=response.body?.getReader();if(!reader)throw error(502,'improvement_runtime_invalid');
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const{done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144){await reader.cancel();throw error(502,'improvement_runtime_response_too_large');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 let payload:Record<string,unknown>;try{payload=JSON.parse(new TextDecoder().decode(bytes));}catch{throw error(502,'improvement_runtime_invalid');}
 const run=Array.isArray(payload?.runs)?payload.runs.find(candidate=>candidate&&typeof candidate==='object'&&candidate.id===reference.runId&&candidate.taskId===reference.taskId):undefined;
 if(!run)throw error(404,'improvement_runtime_source_unavailable');
 return Object.fromEntries(['id','taskId','attempt','status','releaseId','startedAt','completedAt','errorCode'].map(key=>[key,run[key]]));
}
