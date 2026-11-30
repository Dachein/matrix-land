import {readFileSync} from 'node:fs';
import {TestD1} from '../integrations/fixtures.mjs';
import {testInstallation} from './installation.mjs';
import {createAutomaticIntakeApi} from '../../functions/api/improvements/automatic.ts';
import {createTask,startTask,concludeTask} from '../../workers/mate/src/storage.ts';
import {handleMateRuntimeRequest} from '../../workers/mate/src/index.ts';
import {handleWorkspaceMcpWorkerRequest} from '../../workers/mcp/src/worker.ts';

/** Real storage, Runtime and MCP handlers; synthetic Auth and Apps service bindings. */
export function runtimeFeedbackFixture(){
 const runtime=new TestD1('schemas/mate/0001_initial.sql'),core=new TestD1('schemas/core/0004_improvements.sql');
 runtime.database.exec('PRAGMA foreign_keys=ON;'+readFileSync('schemas/mate/0002_improvement_event_outbox.sql','utf8'));
 core.database.exec("PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,status TEXT);INSERT INTO users VALUES('alice','active'),('bob','active');");
 for(const file of ['0005_improvement_sources.sql','0006_improvement_intake_merges.sql','0008_improvement_deliveries.sql','0009_improvement_executions.sql','0011_automatic_improvement_intake.sql'])core.database.exec(readFileSync('schemas/core/'+file,'utf8'));
 for(const db of [runtime,core]){const batch=db.batch.bind(db);let tail=Promise.resolve();db.batch=statements=>{const result=tail.then(()=>batch(statements));tail=result.catch(()=>{});return result;};}
 const manifest=JSON.parse(readFileSync('schemas/workspace.agentruntime/examples/portfolio-banker-mate.candidate.json','utf8'));
 manifest.mate.mateId='mate-one';manifest.mate.ownerUserId='owner-one';manifest.invocationPolicy.visibility='organization';manifest.release.releaseId='release-one';manifest.release.status='published';
 const definition={mate:{id:'mate-one',orgId:'org-one',ownerUserId:'owner-one',displayName:'Feedback Agent',visibility:'organization'},release:{id:'release-one',mateId:'mate-one',version:1,status:'published',manifestSha256:'sha256:'+'a'.repeat(64),manifest,documents:[{...manifest.release.soul,kind:'soul',content:'Synthetic test soul'},...manifest.release.handbooks.map(doc=>({...doc,kind:'handbook',content:'Synthetic test handbook'}))]}};
 const principal={userId:'alice',orgId:'org-one',callerKind:'user',scopes:['mate:invoke']};
 const state={authActive:true,authStatus:200,authOrg:'org-one',departmentId:'engineering',authCalls:0,appsCalls:0,proofCalls:0,deliveryCalls:0,dropReply:false};
 const env={...testInstallation,RUNTIME_DB:runtime,APPS_ORG_ID:'org-one',MATE_RUNTIME_SERVICE_TOKEN:'synthetic-runtime-token',MATE_AUTH_SERVICE_TOKEN:'synthetic-auth-token',WORKSPACE_MODULES_JSON:'["mate"]',
  AUTH_SERVICE:{async fetch(request){state.authCalls++;const input=await request.json();if(state.authStatus!==200)return Response.json({error:'synthetic'}, {status:state.authStatus});return Response.json({orgId:state.authOrg,user:{id:input.userId,status:state.authActive?'active':'disabled',departmentId:state.departmentId,email:'synthetic@example.invalid'}});}},
  APPS_CONTROL_PLANE:{async fetch(){state.appsCalls++;return Response.json(definition);}}};
 const mcp={...testInstallation,DB:core,APPS_ORG_ID:'org-one',MATE_RUNTIME_SERVICE_TOKEN:env.MATE_RUNTIME_SERVICE_TOKEN,WORKSPACE_MODULES_JSON:'["mate"]',MATE_RUNTIME:{async fetch(request){state.proofCalls++;return handleMateRuntimeRequest(request,env);}}};
 env.WORKSPACE_MCP_SERVICE={async fetch(request){state.deliveryCalls++;const response=await handleWorkspaceMcpWorkerRequest(request,mcp);if(state.dropReply){state.dropReply=false;throw Error('synthetic lost reply');}return response;}};
 const ctx=(input,user='alice')=>({env:{DB:core,WORKSPACE_MODULES_JSON:'["mate"]'},user,request:new Request('https://portal.test/api/improvements/automatic-intake',{method:input?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID(),origin:'https://portal.test'},...(input?{body:JSON.stringify(input)}:{})})});
 const policy=createAutomaticIntakeApi(async context=>({id:context.user}));
 async function enable(change={},user='alice'){return policy.update(ctx({enabled:true,baseRevision:0,locale:'en',confirmed:true,...change},user));}
 async function task({mode='live',outcome='failed',start=true,user='alice'}={}){
  const owner={...principal,userId:user};
  const created=await createTask(runtime,definition,owner,mode,{channel:'mate_call',instruction:'private synthetic task text'});
  const running=start?await startTask(runtime,definition.mate.id,owner,mode,created.id,definition.release.id):undefined;
  if(outcome)await concludeTask(runtime,definition.mate.id,user,mode,created.id,{outcome,summary:'private synthetic model output',errorCode:'private-error'});
  return {task:created,run:running?.run,reference:{kind:'agent_run',mateId:definition.mate.id,taskId:created.id,runId:running?.run.id}};
 }
 return {runtime,core,env,mcp,definition,principal,state,ctx,policy,enable,task,close(){runtime.database.close();core.database.close();}};
}
