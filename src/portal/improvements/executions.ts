import type {ImprovementAgent,ImprovementExecutionInput,ImprovementExecutionView} from '../../shared/improvementExecution';
import type {MateCollaboration} from '../../shared/mateCollaboration';
import {ImprovementError} from './api';

export class ExecutionError extends ImprovementError {
  readonly code:string;
  constructor(status:number,code:string){super(status);this.code=code;}
}
async function request<T>(id:string,suffix:string,init:RequestInit={}):Promise<T> {
  const response=await fetch(`/api/improvements/${encodeURIComponent(id)}/executions${suffix}`,{credentials:'same-origin',...init});
  if(!response.ok){
    const data=await response.json().catch(()=>({})) as {error?:string};
    throw new ExecutionError(response.status,typeof data.error==='string'?data.error:'execution_failed');
  }
  return response.json() as Promise<T>;
}
const post=(body:unknown,key?:string):RequestInit=>({method:'POST',headers:{'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(body)});
export const executionsClient={
  collaboration:(id:string,execution:string,signal?:AbortSignal)=>request<MateCollaboration>(id,`/${encodeURIComponent(execution)}/collaboration`,{signal}),
  read:(id:string,query:{before?:number;execution?:string}={},signal?:AbortSignal)=>request<ImprovementExecutionView>(id,'?'+new URLSearchParams(Object.entries(query).map(([k,v])=>[k,String(v)])),{signal}),
  inspect:(id:string,mateId:string,signal?:AbortSignal)=>request<{agent:ImprovementAgent}>(id,'/agent?'+new URLSearchParams({mateId}),{signal}),
  submit:(id:string,input:ImprovementExecutionInput,key:string)=>request(id,'',post(input,key)),
  resume:(id:string,execution:string)=>request(id,`/${encodeURIComponent(execution)}/resume`,post({})),
  cancel:(id:string,execution:string)=>request(id,`/${encodeURIComponent(execution)}/cancel`,post({}))
};
