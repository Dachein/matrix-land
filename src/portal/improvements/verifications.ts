import type {VerificationCandidate,VerificationCandidateArtifact,VerificationCandidateSummary,VerificationPanel,VerificationReceipt,VerificationSuite,VerificationSuiteArtifact,VerificationSuiteSummary} from '../../shared/improvementVerification.ts';
import {ImprovementError} from './api.ts';
export class VerificationError extends ImprovementError{
 readonly code:string;
 constructor(status:number,code=''){super(status);this.code=code;}
}
export type VerificationQuery={before?:string;candidateBefore?:string;suiteBefore?:number};
async function request<T>(id:string,suffix:string,init:RequestInit={}):Promise<T>{
 const response=await fetch(`/api/improvements/${encodeURIComponent(id)}/verifications${suffix}`,{credentials:'same-origin',...init});
 if(!response.ok){let code='';try{const value=await response.json();if(value&&typeof value==='object'&&'error' in value&&typeof value.error==='string'&&/^[a-z][a-z0-9_]{0,100}$/.test(value.error))code=value.error;}catch{}throw new VerificationError(response.status,code);}
 return response.json() as Promise<T>;
}
function post(input:unknown,key?:string):RequestInit{return{method:'POST',headers:{'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(input)};}
export const verificationsClient={
 read:(id:string,query:VerificationQuery={},signal?:AbortSignal)=>request<VerificationPanel>(id,'?'+new URLSearchParams(Object.entries(query).map(([key,value])=>[key,String(value)])),{signal}),
 suite:(id:string,suiteId:string,signal?:AbortSignal)=>request<VerificationSuiteArtifact>(id,'/suites/'+encodeURIComponent(suiteId),{signal}),
 candidate:(id:string,candidateId:string,signal?:AbortSignal)=>request<VerificationCandidateArtifact>(id,'/candidates/'+encodeURIComponent(candidateId),{signal}),
 result:(id:string,requestId:string,signal?:AbortSignal)=>request<VerificationReceipt>(id,'/requests/'+encodeURIComponent(requestId),{signal}),
 publish:(id:string,baseRevision:number,suite:VerificationSuite,key:string)=>request<{suite:VerificationSuiteSummary;replayed:boolean}>(id,'/suites',post({baseRevision,suite,confirmed:true},key)),
 submit:(id:string,candidate:VerificationCandidate,key:string)=>request<{candidate:VerificationCandidateSummary;replayed:boolean}>(id,'/candidates',post({candidate},key)),
 reserve:(id:string,suiteId:string,candidateId:string,key:string)=>request<{request:{id:string};replayed:boolean}>(id,'/requests',post({suiteId,candidateId,confirmed:true},key)),
 execute:(id:string,requestId:string)=>request<VerificationReceipt>(id,'/requests/'+encodeURIComponent(requestId)+'/run',post({}))
};
