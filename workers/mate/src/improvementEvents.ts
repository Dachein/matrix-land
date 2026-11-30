import {runtimeEventJson} from '../../../src/shared/runtimeEventTransport.ts';
import type {RuntimeEnv} from './types.ts';
type Row={id:number;mate_id:string;user_id:string;task_id:string;run_id:string;created_at:string;attempts:number};
const MAX_AGE=7*24*60*60*1000;
async function deliver(env:RuntimeEnv,row:Row){
 const response=await runtimeEventJson(new Request('https://mcp.internal/internal/runtime/events/run-failed',{
  method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+env.MATE_RUNTIME_SERVICE_TOKEN!.trim(),
   'x-workspace-runtime-user-id':row.user_id,'x-workspace-runtime-org-id':env.APPS_ORG_ID!},
  body:JSON.stringify({kind:'agent_run',mateId:row.mate_id,taskId:row.task_id,runId:row.run_id})
 }),request=>env.WORKSPACE_MCP_SERVICE!.fetch(request));
 if(!response.ok||!['recorded','ignored'].includes(String(response.body.outcome)))throw Error('runtime_event_delivery_failed');
 return response.body.outcome as 'recorded'|'ignored';
}
/** Bounded scheduled delivery. Leases survive isolate loss; a lost reply safely retries. */
export async function runImprovementEventTick(env:RuntimeEnv){
 const counts={configured:Boolean(env.WORKSPACE_MCP_SERVICE&&env.MATE_RUNTIME_SERVICE_TOKEN?.trim()&&env.APPS_ORG_ID),recorded:0,ignored:0,retried:0,expired:0};
 if(!counts.configured)return counts;
 const now=Date.now();
 const rows=await env.RUNTIME_DB.prepare(`SELECT id,mate_id,user_id,task_id,run_id,created_at,attempts FROM mate_improvement_outbox
  WHERE state='pending' AND next_attempt_at<=? AND lease_until<=? ORDER BY id LIMIT 10`).bind(now,now).all<Row>();
 for(const row of rows.results??[]){
  const lease=crypto.randomUUID(),claimed=await env.RUNTIME_DB.prepare(`UPDATE mate_improvement_outbox SET lease_token=?,lease_until=?,attempts=attempts+1
   WHERE id=? AND state='pending' AND next_attempt_at<=? AND lease_until<=?`).bind(lease,Date.now()+120000,row.id,Date.now(),Date.now()).run();
  if(!claimed.meta.changes)continue;
  let outcome:'recorded'|'ignored'|'expired';
  try{outcome=Date.now()-Date.parse(row.created_at)>MAX_AGE?'expired':await deliver(env,row);}
  catch{
   const retryAt=Date.now()+Math.min(3600000,60000*2**Math.min(row.attempts,6));
   const retried=await env.RUNTIME_DB.prepare(`UPDATE mate_improvement_outbox SET lease_token=NULL,lease_until=0,next_attempt_at=?,last_error='runtime_event_delivery_failed'
    WHERE id=? AND lease_token=? AND state='pending'`).bind(retryAt,row.id,lease).run();
   if(retried.meta.changes)counts.retried++;continue;
  }
  const settled=await env.RUNTIME_DB.prepare(`UPDATE mate_improvement_outbox SET state=?,settled_at=?,lease_token=NULL,lease_until=0,last_error=NULL
   WHERE id=? AND lease_token=? AND state='pending'`).bind(outcome,new Date().toISOString(),row.id,lease).run();
  if(settled.meta.changes)counts[outcome]++;
 }
 // Event receipts in the core database provide durable deduplication; this queue
 // retains terminal delivery metadata for 30 days, leaving tasks/runs untouched.
 await env.RUNTIME_DB.prepare("DELETE FROM mate_improvement_outbox WHERE state<>'pending' AND settled_at<?").bind(new Date(Date.now()-30*24*60*60*1000).toISOString()).run();
 return counts;
}
