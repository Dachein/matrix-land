import type {OntologyDefinition,OntologyDetail,OntologyPage,OntologyVersion,RecordIssue,OntologySourceCatalog,OntologyRecordPage,OntologyRecordDetail,OntologyRelationPage,OntologyDependentsPage,OntologyIncomingPage,OntologyReferrerPage} from '../../shared/ontology';
export class OntologyError extends Error {
 readonly status:number;
 readonly code:string;
 constructor(status:number,code:string){super(code);this.status=status;this.code=code;}
}
async function request<T>(path:string,init:RequestInit={}):Promise<T>{const response=await fetch('/api/ontology'+path,{credentials:'same-origin',...init});const body=await response.json();if(!response.ok)throw new OntologyError(response.status,body&&typeof body==='object'&&'error'in body?String(body.error):'ontology_request_failed');return body as T;}
export const ontologyClient={
 incoming:(key:string,version:number,type:string,id:string,after?:string,signal?:AbortSignal)=>request<OntologyIncomingPage>('/'+encodeURIComponent(key)+'/incoming?'+new URLSearchParams({version:String(version),type,id,...after?{after}:{}}),{signal}),
 referrers:(key:string,version:number,type:string,id:string,source:{modelKey:string;version:number;relation:string},after?:string,signal?:AbortSignal)=>request<OntologyReferrerPage>('/'+encodeURIComponent(key)+'/referrers?'+new URLSearchParams({version:String(version),type,id,source:source.modelKey,sourceVersion:String(source.version),relation:source.relation,...after?{after}:{}}),{signal}),
 dependents:(key:string,version:number,after?:string,signal?:AbortSignal)=>request<OntologyDependentsPage>('/'+encodeURIComponent(key)+'/dependents?'+new URLSearchParams({version:String(version),...after?{after}:{}}),{signal}),
 related:(key:string,version:number,relation:string,id:string,after?:string,signal?:AbortSignal)=>request<OntologyRelationPage>('/'+encodeURIComponent(key)+'/related?'+new URLSearchParams({version:String(version),relation,id,...after?{after}:{}}),{signal}),
 catalog:(app:string,signal?:AbortSignal)=>request<OntologySourceCatalog>('/sources/catalog?'+new URLSearchParams({app}),{signal}),
 records:(key:string,version:number,type:string,after?:string,signal?:AbortSignal)=>request<OntologyRecordPage>('/'+encodeURIComponent(key)+'/records?'+new URLSearchParams({version:String(version),type,...after?{after}:{}}),{signal}),
 record:(key:string,version:number,type:string,id:string,signal?:AbortSignal)=>request<OntologyRecordDetail>('/'+encodeURIComponent(key)+'/records?'+new URLSearchParams({version:String(version),type,id}),{signal}),
 list:(after?:string,signal?:AbortSignal)=>request<OntologyPage>(after?'?'+new URLSearchParams({after}):'',{signal}),
 detail:(key:string,version?:number,before?:number,signal?:AbortSignal)=>request<OntologyDetail>('/'+encodeURIComponent(key)+'?'+new URLSearchParams({...version?{version:String(version)}:{},...before?{before:String(before)}:{}}),{signal}),
 publish:(key:string,baseVersion:number,definition:OntologyDefinition,changeNote:string,requestKey:string)=>request<{revision:OntologyVersion;replayed:boolean}>('/'+encodeURIComponent(key)+'/versions',{method:'POST',headers:{'content-type':'application/json','idempotency-key':requestKey},body:JSON.stringify({baseVersion,definition,changeNote})}),
 validate:(key:string,version:number,type:string,record:unknown)=>request<{valid:boolean;issues:RecordIssue[]}>('/'+encodeURIComponent(key)+'/validate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version,type,record})})
};
