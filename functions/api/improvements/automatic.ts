import {failedRunSource} from './runtimeFailureSource.ts';
import {z} from 'zod';
import {workspaceModulesFromEnv} from '../../../src/shared/workspaceModules.ts';
import type {PagesContext} from '../env.ts';
import {HttpError,requireDb} from '../http.ts';
import {body,requestKey} from './service.ts';
import {sourceSnapshot,type ImprovementSourceRef} from './sources.ts';

type PolicyRow={revision:number;enabled:number;locale:'en'|'zh-CN';baseRevision:number;requestKey:string;createdAt:string};
const policySources={
 runtime:{table:'improvement_intake_policy_events',module:'mate',unavailable:'improvement_runtime_not_enabled'},
 forum:{table:'improvement_forum_intake_policy_events',module:'discussions',unavailable:'improvement_forum_not_enabled'}
} as const;
const policyFields='revision,enabled,locale,base_revision AS baseRevision,request_key AS requestKey,created_at AS createdAt';
export async function readAutomaticPolicy(db:D1Database,userId:string,source:keyof typeof policySources='runtime'){
 const row=await db.prepare(`SELECT ${policyFields} FROM ${policySources[source].table} WHERE user_id=? ORDER BY revision DESC LIMIT 1`).bind(userId).first<PolicyRow>();
 return {revision:row?.revision??0,enabled:row?.enabled===1,locale:row?.locale??'en',enabledSince:row?.enabled===1?row.createdAt:null};
}
export function createAutomaticIntakeApi(resolveCurrentUser:(context:PagesContext)=>Promise<{id:string}>,source:keyof typeof policySources='runtime'){
 const {table,module,unavailable}=policySources[source];
 const available=(context:PagesContext)=>workspaceModulesFromEnv(context.env).includes(module);
 const view=async(context:PagesContext,id:string)=>({
  policy:await readAutomaticPolicy(requireDb(context.env.DB),id,source),
  ...(source==='runtime'?{runtimeAvailable:available(context)}:{forumAvailable:available(context)})
 });
 return {
  async read(context:PagesContext){return view(context,(await resolveCurrentUser(context)).id);},
  async update(context:PagesContext){
   const user=await resolveCurrentUser(context),db=requireDb(context.env.DB),origin=context.request.headers.get('origin');
   if(context.request.headers.get('sec-fetch-site')==='cross-site'||(origin&&origin!==new URL(context.request.url).origin))throw new HttpError(403,'improvement_intake_origin_invalid');
   const parsed=z.object({enabled:z.boolean(),locale:z.enum(['en','zh-CN']),baseRevision:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER-1),confirmed:z.literal(true)}).strict().safeParse(await body(context.request));
   if(!parsed.success)throw new HttpError(400,'invalid_improvement_intake_policy');
   const input=parsed.data,key=requestKey(context.request);
   const prior=()=>db.prepare(`SELECT ${policyFields} FROM ${table} WHERE user_id=? AND request_key=?`).bind(user.id,key).first<PolicyRow>();
   const match=(row:PolicyRow)=>{if(row.enabled!==Number(input.enabled)||row.locale!==input.locale||row.baseRevision!==input.baseRevision)throw new HttpError(409,'idempotency_key_conflict');};
   const existing=await prior();if(existing){match(existing);return {...await view(context,user.id),replayed:true};}
   if(input.enabled&&!available(context))throw new HttpError(409,unavailable);
   const result=await db.prepare(`INSERT INTO ${table}(user_id,revision,enabled,locale,request_key,base_revision,created_at)
    SELECT ?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(revision) FROM ${table} WHERE user_id=?),0)=?
    AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active') ON CONFLICT DO NOTHING`)
    .bind(user.id,input.baseRevision+1,Number(input.enabled),input.locale,key,input.baseRevision,new Date().toISOString(),user.id,input.baseRevision,user.id).run();
   const saved=await prior();if(!saved)throw new HttpError(409,'improvement_intake_policy_conflict');match(saved);
   return {...await view(context,user.id),replayed:!result.meta.changes};
  }
 };
}
export async function receiveRuntimeFailure(db:D1Database,userId:string,reference:Extract<ImprovementSourceRef,{kind:'agent_run'}>,readRun:()=>Promise<unknown>){
 const user=await db.prepare('SELECT id FROM users WHERE id=? AND status=\'active\'').bind(userId).first();
 if(!user)return {outcome:'ignored' as const};
 const previous=()=>db.prepare('SELECT signal_id FROM improvement_runtime_receipts WHERE user_id=? AND mate_id=? AND task_id=? AND run_id=?').bind(userId,reference.mateId,reference.taskId,reference.runId).first();
 if(await previous())return {outcome:'recorded' as const};
 const policy=await readAutomaticPolicy(db,userId);if(!policy.enabled)return {outcome:'ignored' as const};
 const content=failedRunSource(reference,await readRun()),run=JSON.parse(content.content) as {completedAt:string};
 const completed=Date.parse(run.completedAt);
 if(completed<Date.parse(policy.enabledSince!)||completed>Date.now()+60000)return {outcome:'ignored' as const};
 const id=crypto.randomUUID(),sourceId=crypto.randomUUID(),now=new Date().toISOString();
 const namespace=JSON.stringify([userId,reference.mateId,reference.taskId,reference.runId]);
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(namespace))),b=>b.toString(16).padStart(2,'0')).join('');
 const context=JSON.stringify({eventKind:'runtime.run.failed',mateId:reference.mateId,taskId:reference.taskId,runId:reference.runId,policyRevision:policy.revision});
 const title=policy.locale==='zh-CN'?'Agent 运行失败':'Agent run failed';
 const description=policy.locale==='zh-CN'?'一次 Agent 运行以失败状态结束。请查看关联运行记录，确认原因后再制定改进提案。此事项由自动采集生成，尚未执行修复或完成验收。':'An Agent run ended with a failed status. Review the linked run before proposing an improvement. This report was collected automatically; no repair or acceptance has been performed.';
 const snapshot=JSON.stringify({...await sourceSnapshot(content),projection:'failed_run_metadata'});
 await db.batch([
  db.prepare(`INSERT INTO improvement_signals(id,author_user_id,request_key,title,description,subject_type,subject_id,created_at,intake_kind,intake_context_json)
   SELECT ?,?,?,?,?,'agent',?,?,'runtime',? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
   AND (SELECT MAX(revision) FROM improvement_intake_policy_events WHERE user_id=?)=?
   AND EXISTS(SELECT 1 FROM improvement_intake_policy_events WHERE user_id=? AND revision=? AND enabled=1)
   AND NOT EXISTS(SELECT 1 FROM improvement_sources WHERE author_user_id=? AND kind='agent_run' AND reference_json=?)
   ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(id,userId,'runtime-event.'+digest,title,description,reference.mateId,now,context,userId,userId,policy.revision,userId,policy.revision,userId,JSON.stringify(reference)),
  db.prepare(`INSERT INTO improvement_events(id,signal_id,actor_user_id,kind,created_at,actor_kind,actor_context_json)
   SELECT ?,id,author_user_id,'signal.received',created_at,'runtime',intake_context_json FROM improvement_signals WHERE id=?`).bind(crypto.randomUUID(),id),
  db.prepare(`INSERT INTO improvement_sources(id,signal_id,author_user_id,kind,reference_json,snapshot_json,created_at)
   SELECT ?,id,author_user_id,'agent_run',?,?,created_at FROM improvement_signals WHERE id=?`).bind(sourceId,JSON.stringify(reference),snapshot,id),
  db.prepare(`INSERT INTO improvement_runtime_receipts(user_id,mate_id,task_id,run_id,signal_id,policy_revision,received_at)
   SELECT author_user_id,?,?,?,id,?,created_at FROM improvement_signals WHERE id=?`).bind(reference.mateId,reference.taskId,reference.runId,policy.revision,id)
 ]);
 return {outcome:await previous()?'recorded' as const:'ignored' as const};
}
