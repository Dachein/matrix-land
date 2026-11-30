import {verificationSuiteSchema,type VerificationSuite,type VerificationRequestSummary,type VerificationReceipt} from '../../shared/improvementVerification.ts';
export type VerificationCaseDraft={id:string;criterion:string;method:'GET'|'POST';path:string;input:string;status:string;expected:string};
export const emptyVerificationCase=():VerificationCaseDraft=>({id:'case-'+crypto.randomUUID().slice(0,8),criterion:'',method:'GET',path:'/',input:'',status:'200',expected:'{}'});
export function suiteToDraft(suite:VerificationSuite):VerificationCaseDraft[]{
 return suite.cases.map(item=>({id:item.id,criterion:item.criterion,method:item.request.method,path:item.request.path,input:item.request.json===undefined?'':JSON.stringify(item.request.json,null,2),status:String(item.expected.status),expected:JSON.stringify(item.expected.json,null,2)}));
}
export function draftToSuite(items:VerificationCaseDraft[]):{suite:VerificationSuite;error?:never}|{suite?:never;error:'jsonInvalid'|'suiteInvalid'}{
 let cases:unknown[];
 try{cases=items.map(item=>({id:item.id,criterion:item.criterion,request:{method:item.method,path:item.path,...(item.method==='POST'&&item.input.trim()?{json:JSON.parse(item.input)}:{})},expected:{status:Number(item.status),json:JSON.parse(item.expected)}}));}
 catch{return{error:'jsonInvalid'};}
 const parsed=verificationSuiteSchema.safeParse({cases});return parsed.success?{suite:parsed.data}:{error:'suiteInvalid'};
}
export function verificationRequestState(request:VerificationRequestSummary,now=Date.now()):VerificationReceipt['state']{
 if(request.outcome)return request.outcome;
 if(Date.parse(request.expiresAt)<=now)return'expired';
 if(request.leaseUntil&&Date.parse(request.leaseUntil)>now)return'running';
 return (request.attempts??0)>=3?'exhausted':'pending';
}
export function canUseVerification(receipt:VerificationReceipt|undefined|null,currentSuiteId:string|undefined|null){
 return !!receipt&&receipt.state==='passed'&&receipt.result?.outcome==='passed'&&receipt.suite.id===currentSuiteId;
}
