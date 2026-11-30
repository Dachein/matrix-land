import {useEffect,useRef,useState} from 'react';
import {mateCollaborationSchema,type MateCollaboration} from '../../shared/mateCollaboration';
import {Button} from './Button';
import {collaborationEn,collaborationZh} from '../i18n/collaborationCopy';
import './task-collaboration.css';

export function TaskCollaborationPanel({mateId,taskId,identityKey,locale,load}:{mateId:string;taskId:string;identityKey:string;locale:string;load(signal:AbortSignal):Promise<unknown>}) {
 const copy=locale==='en'?collaborationEn:collaborationZh;
 const scope=JSON.stringify([identityKey,mateId,taskId]);
 const [open,setOpen]=useState(false),[revision,setRevision]=useState(0),[state,setState]=useState<{scope:string;data?:MateCollaboration;error?:boolean}>({scope});
 const loader=useRef(load);loader.current=load;
 useEffect(()=>{
   if(!open)return;
   const controller=new AbortController();setState({scope});
   void loader.current(controller.signal).then(value=>{
    const data=mateCollaborationSchema.parse(value);
    if(data.requested.mateId!==mateId||data.requested.taskId!==taskId)throw new Error('collaboration_scope_mismatch');
    if(!controller.signal.aborted)setState({scope,data});
   }).catch(()=>{if(!controller.signal.aborted)setState({scope,error:true});});
   return ()=>controller.abort();
 },[scope,open,revision,mateId,taskId]);
 const current=state.scope===scope?state:undefined;
 function card(node:NonNullable<MateCollaboration['coordinator']>,role:string){
   return <li key={`${node.mateId}:${node.taskId}`} className="task-collaboration-node">
    <header><span>{role}</span><strong>{node.displayName}</strong><span>{copy[node.status]}</span></header>
    <p>{copy.release}: <code>{node.releaseId}</code></p><p>{copy.task}: <code>{node.taskId}</code></p>
    {node.summary&&<details><summary>{copy.evidence}</summary><p className="task-collaboration-evidence">{node.summary}</p></details>}
   </li>;
 }
 const data=current?.data,budget=data?.coordinator?.execution;
 return <section className="task-collaboration" aria-label={copy.title}>
  <Button type="button" variant="secondary" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{copy.title}</Button>
  {open&&<>
   <p>{copy.help}</p>
   <Button type="button" variant="secondary" onClick={()=>{setState({scope});setRevision(value=>value+1);}}>{copy.refresh}</Button>
   {!current?.error&&!data&&<p role="status">{copy.loading}</p>}
   {current?.error&&<p role="alert">{copy.error}</p>}
   {data&&<>
    {data.unavailable&&<p role="status">{copy.unavailable}</p>}
    {budget&&<p>{copy.sharedBudget}: {copy.models} {budget.usage.modelRequests}/{budget.limits.maxModelRequests} · {copy.tools} {budget.usage.toolCalls}/{budget.limits.maxToolCalls}</p>}
    <ol>{data.coordinator&&card(data.coordinator,copy.coordinator)}{data.workers.map(worker=>card(worker,copy.worker))}</ol>
    {!data.workers.length&&!data.unavailable&&<p>{copy.empty}</p>}
   </>}
  </>}
 </section>;
}
