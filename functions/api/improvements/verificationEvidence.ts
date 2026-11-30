import {HttpError} from '../http.ts';
import {readVerificationResult,ownedVerificationRequest} from './verificationResults.ts';
import {canonicalVerificationJson,verificationSuiteSchema} from '../../../src/shared/improvementVerification.ts';
export type DeliveryVerificationReference={requestId:string;candidateSha256:string};

/** A passed HTTP suite verifies this immutable candidate only. It does not
 * attest a repository revision, deployment or unrelated delivery artifacts. */
export async function deliveryVerification(db:D1Database,author:string,taskId:string,reference?:DeliveryVerificationReference){
 const currentSuite=await db.prepare('SELECT id FROM improvement_verification_suites WHERE task_id=? ORDER BY revision DESC LIMIT 1').bind(taskId).first<{id:string}>();
 if(!reference)return{currentSuiteId:currentSuite?.id??null,evidence:null,current:false};
 const request=await ownedVerificationRequest(db,author,reference.requestId);
 if(request.taskId!==taskId)throw new HttpError(404,'verification_request_not_found');
 const evidence=await readVerificationResult(db,author,reference.requestId);
 if(evidence.candidate.sha256!==reference.candidateSha256)throw new HttpError(409,'verification_candidate_changed');
 if(!evidence.result)throw new HttpError(409,'verification_incomplete');
 const saved=await db.prepare('SELECT input_json AS inputJson FROM improvement_verification_suites WHERE id=?').bind(evidence.suite.id).first<{inputJson:string}>();
 if(!saved)throw new HttpError(500,'verification_integrity_failed');
 const suite=verificationSuiteSchema.parse(JSON.parse(saved.inputJson).suite),checks=evidence.result.checks;
 if(checks.length!==suite.cases.length||checks.some((check,index)=>check.caseId!==suite.cases[index].id||check.criterion!==suite.cases[index].criterion))throw new HttpError(500,'verification_integrity_failed');
 if(evidence.result.outcome==='passed'&&checks.some((check,index)=>!check.passed||check.reason!=='matched'||check.actualStatus!==suite.cases[index].expected.status||check.actualJson===undefined||canonicalVerificationJson(check.actualJson)!==canonicalVerificationJson(suite.cases[index].expected.json)))throw new HttpError(500,'verification_integrity_failed');
 return{currentSuiteId:currentSuite?.id??null,evidence,current:currentSuite?.id===evidence.suite.id};
}
