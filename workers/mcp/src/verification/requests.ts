import {HttpError} from '../../../../functions/api/http.ts';
import {verificationCandidateSchema,verificationSuiteSchema,verificationResultSchema,verificationDigest} from '../../../../src/shared/improvementVerification.ts';
import {runIsolatedVerification} from './isolate.ts';

type Reservation={id:string;taskId:string;signalId:string;authorUserId:string;suiteId:string;candidateId:string;expiresAt:string;mergedInto:string|null};
async function owned(db:D1Database,userId:string,requestId:string){
 const row=await db.prepare(`SELECT r.id,r.task_id AS taskId,r.signal_id AS signalId,r.author_user_id AS authorUserId,r.suite_id AS suiteId,r.candidate_id AS candidateId,r.expires_at AS expiresAt,
  (SELECT target_signal_id FROM improvement_merges WHERE source_signal_id=r.signal_id) AS mergedInto
  FROM improvement_verification_requests r JOIN users u ON u.id=r.author_user_id AND u.status='active'
  WHERE r.id=? AND r.author_user_id=?`).bind(requestId,userId).first<Reservation>();
 if(!row)throw new HttpError(404,'verification_request_not_found');return row;
}

export async function readVerificationResult(db:D1Database,userId:string,requestId:string){
 const request=await owned(db,userId,requestId);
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

/** Only a trusted host with the current, authenticated owner can call this.
 * A client supplies a reservation ID, never code, expected answers or results.
 * A reservation is explicitly confirmed in Portal before it can be executed. */
export async function executeVerificationRequest(db:D1Database,loader:WorkerLoader,userId:string,requestId:string){
 const request=await owned(db,userId,requestId),view=await readVerificationResult(db,userId,requestId);
 if(view.result||view.state==='expired'||view.state==='exhausted')return view;
 if(request.mergedInto)throw new HttpError(409,'improvement_merged');
 const token=crypto.randomUUID(),now=new Date().toISOString(),until=new Date(Date.now()+45000).toISOString();
 const claimed=await db.prepare(`INSERT INTO improvement_verification_leases(request_id,token,lease_until,attempts)
  SELECT r.id,?,?,1 FROM improvement_verification_requests r JOIN users u ON u.id=r.author_user_id
  WHERE r.id=? AND r.author_user_id=? AND u.status='active' AND r.expires_at>?
  AND NOT EXISTS(SELECT 1 FROM improvement_verification_results WHERE request_id=r.id)
  AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=r.signal_id)
  ON CONFLICT(request_id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until,attempts=attempts+1
  WHERE lease_until<=? AND attempts<3`).bind(token,until,requestId,userId,now,now).run();
 if(!claimed.meta.changes)return readVerificationResult(db,userId,requestId);
 const suiteRow=await db.prepare('SELECT input_json AS inputJson,sha256 FROM improvement_verification_suites WHERE id=? AND task_id=? AND author_user_id=?').bind(request.suiteId,request.taskId,userId).first<{inputJson:string;sha256:string}>();
 const candidateRow=await db.prepare('SELECT input_json AS inputJson,sha256 FROM improvement_verification_candidates WHERE id=? AND task_id=? AND author_user_id=?').bind(request.candidateId,request.taskId,userId).first<{inputJson:string;sha256:string}>();
 if(!suiteRow||!candidateRow)throw new HttpError(500,'verification_integrity_failed');
 const suite=verificationSuiteSchema.parse(JSON.parse(suiteRow.inputJson).suite),candidate=verificationCandidateSchema.parse(JSON.parse(candidateRow.inputJson).candidate);
 if(await verificationDigest(suite)!==suiteRow.sha256||await verificationDigest(candidate)!==candidateRow.sha256)throw new HttpError(500,'verification_integrity_failed');
 const result=await runIsolatedVerification(loader,candidate,suite),finished=new Date().toISOString();
 // A late worker cannot overwrite a result from a recovered lease, or append
 // after expiry, account deactivation or loss of its lease token.
 await db.prepare(`INSERT INTO improvement_verification_results(request_id,result_json,outcome,finished_at)
  SELECT r.id,?,?,? FROM improvement_verification_requests r
  JOIN improvement_verification_leases l ON l.request_id=r.id JOIN users u ON u.id=r.author_user_id
  WHERE r.id=? AND r.author_user_id=? AND u.status='active' AND r.expires_at>?
  AND l.token=? AND l.lease_until>?
  AND NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=r.signal_id)
  ON CONFLICT(request_id) DO NOTHING`).bind(JSON.stringify(result),result.outcome,finished,requestId,userId,finished,token,finished).run();
 return readVerificationResult(db,userId,requestId);
}
