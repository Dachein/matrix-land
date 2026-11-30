import {canonicalVerificationJson,verificationCandidateSchema,verificationSuiteSchema,verificationJsonSchema,verificationLimits,type VerificationCandidate,type VerificationSuite,type VerificationResult} from '../../../../src/shared/improvementVerification.ts';

type Reason=VerificationResult['checks'][number]['reason'];
class VerificationFailure extends Error{
 readonly reason:Reason;
 constructor(reason:Reason){super(reason);this.reason=reason;}
}
async function responseJson(response:Response,signal:AbortSignal){
 const reader=response.body?.getReader();if(!reader)throw new VerificationFailure('invalid_json');
 const cancel=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener('abort',cancel,{once:true});
 const chunks:Uint8Array[]=[];let size=0;
 try{
  for(;;){if(signal.aborted)throw new VerificationFailure('deadline_exceeded');const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>verificationLimits.maxResponseBytes)throw new VerificationFailure('response_too_large');chunks.push(part.value);}
 }finally{signal.removeEventListener('abort',cancel);cancel();}
 if(signal.aborted)throw new VerificationFailure('deadline_exceeded');
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));const valid=verificationJsonSchema.safeParse(parsed);if(valid.success)return valid.data;}catch{}
 throw new VerificationFailure('invalid_json');
}

/** The host checks HTTP observations; a candidate cannot report its own pass/fail. */
export async function runIsolatedVerification(loader:WorkerLoader,candidateInput:VerificationCandidate,suiteInput:VerificationSuite):Promise<VerificationResult>{
 const candidate=verificationCandidateSchema.parse(candidateInput),suite=verificationSuiteSchema.parse(suiteInput);
 const checks:VerificationResult['checks']=[];
 for(const test of suite.cases){
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new VerificationFailure('deadline_exceeded'));},verificationLimits.caseTimeoutMs);});
  const observed:Pick<VerificationResult['checks'][number],'actualStatus'|'actualJson'>={};
  try{
   const operation=async()=>{
    // Every case receives a fresh isolate with no persistence, credentials, host
    // bindings or network. Neither expected results nor user identity cross in.
    const worker=loader.load({compatibilityDate:'2026-10-01',mainModule:candidate.entrypoint,
     modules:Object.fromEntries(candidate.modules.map(module=>[module.name,{js:module.source}])),
     env:{},globalOutbound:null,limits:{cpuMs:verificationLimits.cpuMs,subRequests:verificationLimits.subRequests}});
    const request=new Request('https://candidate.invalid'+test.request.path,{method:test.request.method,redirect:'manual',signal:controller.signal,
     headers:test.request.json===undefined?{}:{'content-type':'application/json'},...(test.request.json===undefined?{}:{body:JSON.stringify(test.request.json)})});
    const response=await worker.getEntrypoint().fetch(request);
    if(controller.signal.aborted)throw new VerificationFailure('deadline_exceeded');
    observed.actualStatus=response.status;
    observed.actualJson=await responseJson(response,controller.signal);
    return response.status!==test.expected.status?'status_mismatch' as const:canonicalVerificationJson(observed.actualJson)!==canonicalVerificationJson(test.expected.json)?'body_mismatch' as const:'matched' as const;
   };
   const reason=await Promise.race([operation(),deadline]);checks.push({caseId:test.id,criterion:test.criterion,passed:reason==='matched',reason,...observed});
  }catch(error){checks.push({caseId:test.id,criterion:test.criterion,passed:false,reason:error instanceof VerificationFailure?error.reason:'execution_failed',...(observed.actualStatus===undefined?{}:{actualStatus:observed.actualStatus})});}
  finally{clearTimeout(timer);controller.abort();}
 }
 return {runnerVersion:'worker-json/v1',outcome:checks.every(check=>check.passed)?'passed':'failed',checks};
}
