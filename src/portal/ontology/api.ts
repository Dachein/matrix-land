import type {OntologyDefinition,OntologyDetail,OntologyPage,OntologyVersion,RecordIssue} from '../../shared/ontology';
export class OntologyError extends Error{constructor(readonly status:number,readonly code:string){super(code);}}
async function request<T>(path:string,init:RequestInit={}):Promise<T>{const response=await fetch('/api/ontology'+path,{credentials:'same-origin',...init});const body=await response.json();if(!response.ok)throw new OntologyError(response.status,body&&typeof body==='object'&&'error'in body?String(body.error):'ontology_request_failed');return body as T;}
export const ontologyClient={
 list:(after?:string,signal?:AbortSignal)=>request<OntologyPage>(after?'?'+new URLSearchParams({after}):'',{signal}),
 detail:(key:string,version?:number,before?:number,signal?:AbortSignal)=>request<OntologyDetail>('/'+encodeURIComponent(key)+'?'+new URLSearchParams({...version?{version:String(version)}:{},...before?{before:String(before)}:{}}),{signal}),
 publish:(key:string,baseVersion:number,definition:OntologyDefinition,changeNote:string,requestKey:string)=>request<{revision:OntologyVersion;replayed:boolean}>('/'+encodeURIComponent(key)+'/versions',{method:'POST',headers:{'content-type':'application/json','idempotency-key':requestKey},body:JSON.stringify({baseVersion,definition,changeNote})}),
 validate:(key:string,version:number,type:string,record:unknown)=>request<{valid:boolean;issues:RecordIssue[]}>('/'+encodeURIComponent(key)+'/validate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version,type,record})})
};
