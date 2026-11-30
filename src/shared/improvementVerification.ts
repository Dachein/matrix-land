import {z} from 'zod';

const text=(max:number)=>z.string().trim().min(1).max(max).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/);
export type VerificationJson=null|boolean|number|string|VerificationJson[]|{[key:string]:VerificationJson};
function boundedJson(value:unknown,depth=0,budget={remaining:2000}):value is VerificationJson{
 if(--budget.remaining<0||depth>16)return false;
 if(value===null||typeof value==='boolean')return true;
 if(typeof value==='number')return Number.isFinite(value);
 if(typeof value==='string')return value.length<=4096;
 if(Array.isArray(value))return value.every(item=>boundedJson(item,depth+1,budget));
 return typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)&&Object.values(value as object).every(item=>boundedJson(item,depth+1,budget));
}
export const verificationJsonSchema=z.custom<VerificationJson>(boundedJson).refine(value=>{
 try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=8192;}catch{return false;}
});
const path=z.string().min(1).max(500).refine(value=>{
 if(!value.startsWith('/')||value.startsWith('//')||/[\\#\u0000-\u0020\u007f]/.test(value))return false;
 try{return new URL(value,'https://candidate.invalid').origin==='https://candidate.invalid';}catch{return false;}
});
export const verificationCaseSchema=z.object({
 id:z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),criterion:text(500),
 request:z.object({method:z.enum(['GET','POST']),path,json:verificationJsonSchema.optional()}).strict().refine(value=>value.method!=='GET'||value.json===undefined),
 expected:z.object({status:z.number().int().min(200).max(599),json:verificationJsonSchema}).strict()
}).strict();
export const verificationSuiteSchema=z.object({cases:z.array(verificationCaseSchema).min(1).max(8)}).strict().refine(value=>new Set(value.cases.map(item=>item.id)).size===value.cases.length&&new Set(value.cases.map(item=>item.criterion)).size===value.cases.length);
const moduleName=z.string().max(180).regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.js$/);
export const verificationCandidateSchema=z.object({
 summary:text(2000),entrypoint:moduleName,
 modules:z.array(z.object({name:moduleName,source:z.string().min(1).max(196608)}).strict()).min(1).max(16)
}).strict().refine(value=>new Set(value.modules.map(module=>module.name)).size===value.modules.length&&value.modules.some(module=>module.name===value.entrypoint)&&value.modules.reduce((sum,module)=>sum+new TextEncoder().encode(module.source).byteLength,0)<=196608);
export const verificationLimits={cpuMs:50,subRequests:0,caseTimeoutMs:2000,maxResponseBytes:8192,maxCases:8} as const;
export type VerificationSuite=z.infer<typeof verificationSuiteSchema>;
export type VerificationCandidate=z.infer<typeof verificationCandidateSchema>;
export type VerificationCase=VerificationSuite['cases'][number];
export const verificationReasonSchema=z.enum(['matched','status_mismatch','body_mismatch','invalid_json','response_too_large','execution_failed','deadline_exceeded']);
export const verificationResultSchema=z.object({
 runnerVersion:z.literal('worker-json/v1'),outcome:z.enum(['passed','failed']),
 checks:z.array(z.object({caseId:z.string(),criterion:z.string(),passed:z.boolean(),reason:verificationReasonSchema,actualStatus:z.number().int().optional(),actualJson:verificationJsonSchema.optional()}).strict()).min(1).max(8)
}).strict();
export type VerificationResult=z.infer<typeof verificationResultSchema>;
export type VerificationReceipt={
 requestId:string;state:'pending'|'running'|'passed'|'failed'|'expired'|'exhausted';
 result:VerificationResult|null;finishedAt:string|null;expiresAt:string;
 suite:{id:string;revision:number;sha256:string};candidate:{id:string;sha256:string};
};
export type VerificationSuiteSummary={id:string;revision:number;sha256:string;createdAt:string};
export type VerificationCandidateSummary={id:string;summary:string;sha256:string;actorKind:string;createdAt:string};
export type VerificationSuiteArtifact=VerificationSuiteSummary&{suite:VerificationSuite};
export type VerificationCandidateArtifact=VerificationCandidateSummary&{candidate:VerificationCandidate};
export type VerificationRequestSummary={id:string;suiteId:string;candidateId:string;createdAt:string;expiresAt:string;outcome:'passed'|'failed'|null;finishedAt:string|null;attempts:number|null;leaseUntil:string|null};
export type VerificationPanel={
 enabled:boolean;readOnly:boolean;currentSuite:VerificationSuiteArtifact|null;
 suites:VerificationSuiteSummary[];suiteBefore:number|null;
 candidates:VerificationCandidateSummary[];candidateBefore:string|null;
 requests:VerificationRequestSummary[];before:string|null;
};

/** Stable across JSON key ordering, without evaluating candidate-owned objects. */
export function canonicalVerificationJson(value:VerificationJson):string{
 if(Array.isArray(value))return '['+value.map(canonicalVerificationJson).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalVerificationJson(value[key]!)).join(',')+'}';
 return JSON.stringify(value);
}
export async function verificationDigest(value:unknown){
 const bytes=new TextEncoder().encode(canonicalVerificationJson(value as VerificationJson));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
