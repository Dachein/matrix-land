import {HttpError} from '../http.ts';
import {verificationResultSchema,type VerificationReceipt} from '../../../src/shared/improvementVerification.ts';

type Reservation={id:string;taskId:string;signalId:string;authorUserId:string;suiteId:string;candidateId:string;expiresAt:string;mergedInto:string|null};
export async function ownedVerificationRequest(db:D1Database,userId:string,requestId:string){
 const row=await db.prepare(`SELECT r.id,r.task_id AS taskId,r.signal_id AS signalId,r.author_user_id AS authorUserId,r.suite_id AS suiteId,r.candidate_id AS candidateId,r.expires_at AS expiresAt,
  (SELECT target_signal_id FROM improvement_merges WHERE source_signal_id=r.signal_id) AS mergedInto
  FROM improvement_verification_requests r JOIN users u ON u.id=r.author_user_id AND u.status='active'
  WHERE r.id=? AND r.author_user_id=?`).bind(requestId,userId).first<Reservation>();
 if(!row)throw new HttpError(404,'verification_request_not_found');return row;
}

export async function readVerificationResult(db:D1Database,userId:string,requestId:string):Promise<VerificationReceipt>{
 const request=await ownedVerificationRequest(db,userId,requestId);
 const result=await db.prepare('SELECT result_json AS resultJson,finished_at AS finishedAt FROM improvement_verification_results WHERE request_id=?').bind(requestId).first<{resultJson:string;finishedAt:string}>();
 const suite=await db.prepare('SELECT revision,sha256 FROM improvement_verification_suites WHERE id=?').bind(request.suiteId).first<{revision:number;sha256:string}>();
 const candidate=await db.prepare('SELECT sha256 FROM improvement_verification_candidates WHERE id=?').bind(request.candidateId).first<{sha256:string}>();
 if(!suite||!candidate)throw new HttpError(500,'verification_integrity_failed');
 const parsed=result?verificationResultSchema.parse(JSON.parse(result.resultJson)):null;
 const lease=await db.prepare('SELECT attempts,lease_until AS leaseUntil FROM improvement_verification_leases WHERE request_id=?').bind(requestId).first<{attempts:number;leaseUntil:string}>();
 const now=new Date().toISOString();
 const state=parsed?.outcome??(request.expiresAt<=now?'expired':lease&&lease.attempts>=3&&lease.leaseUntil<=now?'exhausted':lease&&lease.leaseUntil>now?'running':'pending');
 return{requestId,state,result:parsed,finishedAt:result?.finishedAt??null,suite:{id:request.suiteId,...suite},candidate:{id:request.candidateId,...candidate},expiresAt:request.expiresAt};
}
