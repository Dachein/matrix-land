import {z} from 'zod';
import {verificationCandidateSchema,verificationSuiteSchema,verificationDigest,canonicalVerificationJson,type VerificationJson} from '../../../src/shared/improvementVerification.ts';
import {HttpError,requireDb} from '../http.ts';
import type {PagesContext} from '../env.ts';
import {body,requestKey} from './service.ts';
import {ownedVerificationRequest,readVerificationResult} from './verificationResults.ts';

const suiteInput=z.object({baseRevision:z.number().int().min(0).max(999),suite:verificationSuiteSchema,confirmed:z.literal(true)}).strict();
const candidateInput=z.object({candidate:verificationCandidateSchema}).strict();
const runInput=z.object({suiteId:z.string().uuid(),candidateId:z.string().uuid(),confirmed:z.literal(true)}).strict();
type Task={id:string;mergedInto:string|null};
type Artifact={id:string;inputJson:string;sha256:string;createdAt:string};
type SuiteRow=Artifact&{revision:number};
type CandidateRow=Artifact&{summary:string;actorKind:string;actorContext:string};
type RequestRow={id:string;suiteId:string;candidateId:string;createdAt:string;expiresAt:string};
const suiteProjection='id,revision,input_json AS inputJson,sha256,created_at AS createdAt';
const candidateProjection='id,input_json AS inputJson,sha256,summary,actor_kind AS actorKind,actor_context_json AS actorContext,created_at AS createdAt';
const requestProjection='id,suite_id AS suiteId,candidate_id AS candidateId,created_at AS createdAt,expires_at AS expiresAt';
async function ownedTask(db:D1Database,id:string,user:string):Promise<Task>{
 const task=await db.prepare(`SELECT t.id,(SELECT target_signal_id FROM improvement_merges WHERE source_signal_id=t.signal_id) AS mergedInto
  FROM improvement_tasks t JOIN improvement_signals s ON s.id=t.signal_id JOIN users u ON u.id=t.author_user_id
  WHERE t.signal_id=? AND t.author_user_id=? AND s.author_user_id=t.author_user_id AND u.status='active'`).bind(id,user).first<Task>();
 if(!task)throw new HttpError(404,'improvement_task_not_found');return task;
}
function writable(task:Task){if(task.mergedInto)throw new HttpError(409,'improvement_merged');}
function parse<T>(schema:z.ZodType<T>,input:unknown):T{const valid=schema.safeParse(input);if(!valid.success)throw new HttpError(400,'invalid_verification_input');return valid.data;}
function summary<T extends Artifact>(row:T){const {inputJson,...rest}=row;return rest;}
function serialize(value:unknown){return canonicalVerificationJson(value as VerificationJson);}
function sameOrigin(context:PagesContext){
 const origin=context.request.headers.get('origin');
 if(context.request.headers.get('sec-fetch-site')==='cross-site'||(origin&&origin!==new URL(context.request.url).origin))throw new HttpError(403,'verification_origin_invalid');
}

/** Author-private immutable inputs. Running code is a separate host operation;
 * no method accepts a caller-supplied verification result or an acceptance. */
export function createImprovementVerificationApi(deps:{
 resolveCurrentUser(context:PagesContext):Promise<{id:string}>;
 enabled?(context:PagesContext):boolean;
 intake?:{kind:'mcp'|'runtime';context:Record<string,string>};
}){
 const human=()=>{if(deps.intake)throw new HttpError(403,'human_verification_confirmation_required');};
 return {
  async publishSuite(context:PagesContext,id:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id);human();sameOrigin(context);
   const key=requestKey(context.request),input=parse(suiteInput,await body(context.request,196608));
   const serialized=serialize(input),hash=await verificationDigest(input.suite);
   const previous=await db.prepare(`SELECT ${suiteProjection},task_id AS taskId FROM improvement_verification_suites WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<SuiteRow&{taskId:string}>();
   if(previous){if(previous.taskId!==task.id||previous.inputJson!==serialized)throw new HttpError(409,'idempotency_key_conflict');return{suite:summary(previous),replayed:true};}
   writable(task);
   if(!deps.enabled?.(context))throw new HttpError(503,'verification_not_configured');
   const artifactId=crypto.randomUUID(),now=new Date().toISOString();
   await db.prepare(`INSERT INTO improvement_verification_suites(id,task_id,signal_id,author_user_id,revision,request_key,input_json,sha256,created_at)
    SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
    AND COALESCE((SELECT max(revision) FROM improvement_verification_suites WHERE task_id=?),0)=?
    AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
    ON CONFLICT DO NOTHING`).bind(artifactId,task.id,id,user.id,input.baseRevision+1,key,serialized,hash,now,id,task.id,input.baseRevision,user.id).run();
   const saved=await db.prepare(`SELECT ${suiteProjection},task_id AS taskId FROM improvement_verification_suites WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<SuiteRow&{taskId:string}>();
   if(!saved)throw new HttpError(409,'verification_suite_changed');
   if(saved.taskId!==task.id||saved.inputJson!==serialized)throw new HttpError(409,'idempotency_key_conflict');
   return{suite:summary(saved),replayed:saved.id!==artifactId};
  },
  async submitCandidate(context:PagesContext,id:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id);
   if(!deps.intake)sameOrigin(context);
   // JSON escaping can expand a valid 192 KiB source bundle by up to six times.
   const key=requestKey(context.request),input=parse(candidateInput,await body(context.request,1310720));
   const serialized=serialize(input),hash=await verificationDigest(input.candidate);
   const previous=await db.prepare(`SELECT ${candidateProjection},task_id AS taskId FROM improvement_verification_candidates WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<CandidateRow&{taskId:string}>();
   if(previous){if(previous.taskId!==task.id||previous.inputJson!==serialized)throw new HttpError(409,'idempotency_key_conflict');return{candidate:summary(previous),replayed:true};}
   writable(task);const artifactId=crypto.randomUUID(),now=new Date().toISOString();
   await db.prepare(`INSERT INTO improvement_verification_candidates(id,task_id,signal_id,author_user_id,request_key,input_json,sha256,summary,actor_kind,actor_context_json,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
    AND (SELECT count(*) FROM improvement_verification_candidates WHERE task_id=?)<100
    AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
    ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(artifactId,task.id,id,user.id,key,serialized,hash,input.candidate.summary,deps.intake?.kind??'portal',JSON.stringify(deps.intake?.context??{}),now,id,task.id,user.id).run();
   const saved=await db.prepare(`SELECT ${candidateProjection},task_id AS taskId FROM improvement_verification_candidates WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<CandidateRow&{taskId:string}>();
   if(!saved)throw new HttpError(409,'verification_candidate_limit_or_merged');
   if(saved.taskId!==task.id||saved.inputJson!==serialized)throw new HttpError(409,'idempotency_key_conflict');
   return{candidate:summary(saved),replayed:saved.id!==artifactId};
  },
  async reserve(context:PagesContext,id:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id);human();sameOrigin(context);
   const key=requestKey(context.request),input=parse(runInput,await body(context.request));
   const previous=await db.prepare(`SELECT ${requestProjection},task_id AS taskId FROM improvement_verification_requests WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<RequestRow&{taskId:string}>();
   if(previous){if(previous.taskId!==task.id||previous.suiteId!==input.suiteId||previous.candidateId!==input.candidateId)throw new HttpError(409,'idempotency_key_conflict');return{request:previous,replayed:true};}
   writable(task);if(!deps.enabled?.(context))throw new HttpError(503,'verification_not_configured');
   const artifactId=crypto.randomUUID(),time=Date.now(),now=new Date(time).toISOString(),expires=new Date(time+600000).toISOString(),since=new Date(time-86400000).toISOString();
   await db.prepare(`INSERT INTO improvement_verification_requests(id,task_id,signal_id,author_user_id,suite_id,candidate_id,request_key,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM improvement_merges WHERE source_signal_id=?)
    AND EXISTS(SELECT 1 FROM improvement_verification_suites WHERE id=? AND task_id=? AND author_user_id=? AND revision=(SELECT max(revision) FROM improvement_verification_suites WHERE task_id=?))
    AND EXISTS(SELECT 1 FROM improvement_verification_candidates WHERE id=? AND task_id=? AND author_user_id=?)
    AND (SELECT count(*) FROM improvement_verification_requests WHERE author_user_id=? AND created_at>=?)<10
    AND NOT EXISTS(SELECT 1 FROM improvement_verification_requests r WHERE r.author_user_id=? AND r.expires_at>? AND NOT EXISTS(SELECT 1 FROM improvement_verification_results v WHERE v.request_id=r.id))
    AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
    ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(artifactId,task.id,id,user.id,input.suiteId,input.candidateId,key,now,expires,id,input.suiteId,task.id,user.id,task.id,input.candidateId,task.id,user.id,user.id,since,user.id,now,user.id).run();
   const saved=await db.prepare(`SELECT ${requestProjection},task_id AS taskId FROM improvement_verification_requests WHERE author_user_id=? AND request_key=?`).bind(user.id,key).first<RequestRow&{taskId:string}>();
   if(!saved)throw new HttpError(409,'verification_changed_busy_or_limited');
   if(saved.taskId!==task.id||saved.suiteId!==input.suiteId||saved.candidateId!==input.candidateId)throw new HttpError(409,'idempotency_key_conflict');
   return{request:saved,replayed:saved.id!==artifactId};
  },
  async artifact(context:PagesContext,id:string,kind:'suite'|'candidate',artifactId:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id);
   // Identifiers below come only from this fixed host enum, never URL text.
   if(kind==='suite'){
    const saved=await db.prepare(`SELECT ${suiteProjection} FROM improvement_verification_suites WHERE id=? AND task_id=? AND author_user_id=?`).bind(artifactId,task.id,user.id).first<SuiteRow>();
    if(!saved)throw new HttpError(404,'verification_artifact_not_found');return{...summary(saved),suite:parse(suiteInput,JSON.parse(saved.inputJson)).suite};
   }
   if(kind!=='candidate')throw new HttpError(400,'invalid_verification_input');
   const saved=await db.prepare(`SELECT ${candidateProjection} FROM improvement_verification_candidates WHERE id=? AND task_id=? AND author_user_id=?`).bind(artifactId,task.id,user.id).first<CandidateRow>();
   if(!saved)throw new HttpError(404,'verification_artifact_not_found');return{...summary(saved),candidate:parse(candidateInput,JSON.parse(saved.inputJson)).candidate};
  },
  async result(context:PagesContext,id:string,requestId:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id),request=await ownedVerificationRequest(db,user.id,requestId);
   if(request.taskId!==task.id)throw new HttpError(404,'verification_request_not_found');
   return readVerificationResult(db,user.id,requestId);
  },
  async read(context:PagesContext,id:string){
   const user=await deps.resolveCurrentUser(context),db=requireDb(context.env.DB),task=await ownedTask(db,id,user.id);
   const query=new URL(context.request.url).searchParams;
   const suiteBefore=query.get('suiteBefore');if(suiteBefore!==null&&!/^[1-9]\d{0,3}$/.test(suiteBefore))throw new HttpError(400,'invalid_verification_cursor');
   const boundary=async(table:'improvement_verification_candidates'|'improvement_verification_requests',cursor:string|null)=>{
    if(!cursor)return null;const row=await db.prepare(`SELECT id,created_at AS createdAt FROM ${table} WHERE id=? AND task_id=? AND author_user_id=?`).bind(cursor,task.id,user.id).first<{id:string;createdAt:string}>();
    if(!row)throw new HttpError(400,'invalid_verification_cursor');return row;
   };
   const candidateBoundary=await boundary('improvement_verification_candidates',query.get('candidateBefore')),requestBoundary=await boundary('improvement_verification_requests',query.get('before'));
   const current=await db.prepare(`SELECT ${suiteProjection} FROM improvement_verification_suites WHERE task_id=? ORDER BY revision DESC LIMIT 1`).bind(task.id).first<SuiteRow>();
   const suites=await db.prepare(`SELECT id,revision,sha256,created_at AS createdAt FROM improvement_verification_suites WHERE task_id=? AND revision<? ORDER BY revision DESC LIMIT 21`).bind(task.id,suiteBefore?Number(suiteBefore):1001).all<{id:string;revision:number;sha256:string;createdAt:string}>();
   const candidates=await db.prepare(`SELECT id,summary,sha256,actor_kind AS actorKind,created_at AS createdAt FROM improvement_verification_candidates WHERE task_id=? ${candidateBoundary?'AND (created_at,id)<(?,?)':''} ORDER BY created_at DESC,id DESC LIMIT 21`).bind(task.id,...(candidateBoundary?[candidateBoundary.createdAt,candidateBoundary.id]:[])).all<{id:string;summary:string;sha256:string;actorKind:string;createdAt:string}>();
   const requests=await db.prepare(`SELECT r.id,r.suite_id AS suiteId,r.candidate_id AS candidateId,r.created_at AS createdAt,r.expires_at AS expiresAt,v.outcome,v.finished_at AS finishedAt,l.attempts,l.lease_until AS leaseUntil
    FROM improvement_verification_requests r LEFT JOIN improvement_verification_results v ON v.request_id=r.id LEFT JOIN improvement_verification_leases l ON l.request_id=r.id
    WHERE r.task_id=? ${requestBoundary?'AND (r.created_at,r.id)<(?,?)':''} ORDER BY r.created_at DESC,r.id DESC LIMIT 21`).bind(task.id,...(requestBoundary?[requestBoundary.createdAt,requestBoundary.id]:[])).all<RequestRow&{outcome:'passed'|'failed'|null;finishedAt:string|null;attempts:number|null;leaseUntil:string|null}>();
   return{enabled:deps.enabled?.(context)??false,readOnly:!!task.mergedInto,currentSuite:current?{...summary(current),suite:parse(suiteInput,JSON.parse(current.inputJson)).suite}:null,
    suites:suites.results.slice(0,20),suiteBefore:suites.results.length>20?suites.results[19].revision:null,
    candidates:candidates.results.slice(0,20),candidateBefore:candidates.results.length>20?candidates.results[19].id:null,
    requests:requests.results.slice(0,20),before:requests.results.length>20?requests.results[19].id:null};
  }
 };
}
