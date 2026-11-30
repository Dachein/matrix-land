import {useEffect,useRef,useState} from 'react';
import {Button} from '../../../../src/portal/components/Button';
import {TaskCollaborationPanel} from '../../../../src/portal/components/TaskCollaborationPanel';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,SelectInput,TextInput} from '../../../../src/portal/components/FormField';
import {useWorkspaceModules} from '../../../../src/portal/brand/PlatformBrandProvider';
import {useExecutionI18n} from '../../../../src/portal/i18n/useExecutionI18n';
import {executionsClient as api,ExecutionError} from '../../../../src/portal/improvements/executions';
import {dataMapClient} from '../../../../src/portal/dataMap/api';
import {parseObjectRef,type MapObject} from '../../../../src/shared/dataMap';
import {improvementExecutionInputSchema,type ImprovementAgent,type ImprovementExecutionInput,type ImprovementExecutionView} from '../../../../src/shared/improvementExecution';
import {defaultTaskExecutionLimits,type TaskExecutionLimits} from '../../../../src/shared/taskExecution';
import type {DeliveryReport} from '../../../../src/shared/improvementDelivery';

export type SuggestedExecutionRun={
  executionId:string;
  run:NonNullable<DeliveryReport['run']>;
  summary?:string;
};
const ranges:Record<keyof TaskExecutionLimits,[number,number]>={maxModelRequests:[1,12],maxToolCalls:[0,40],maxOutputTokens:[128,4000],timeoutSeconds:[10,180],queueTimeoutSeconds:[30,3600]};
export function ImprovementExecutions({signalId,readOnly,onUseRun}:{signalId:string;readOnly:boolean;onUseRun(run:SuggestedExecutionRun):void}) {
  const {t,locale}=useExecutionI18n(),enabled=useWorkspaceModules().includes('mate');
  const [view,setView]=useState<ImprovementExecutionView>(),[query,setQuery]=useState<{before?:number;execution?:string}>({});
  const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[readError,setReadError]=useState(false);
  const [actionError,setActionError]=useState<unknown>(),[busy,setBusy]=useState(false),[attached,setAttached]=useState(false);
  const submitting=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setReadError(false);setAttached(false);
    void api.read(signalId,query,controller.signal).then(value=>{if(!controller.signal.aborted)setView(value);})
      .catch(()=>{if(!controller.signal.aborted){setReadError(true);setView(undefined);}})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[signalId,query,revision]);
  function refresh(){setQuery({});setRevision(v=>v+1);}
  async function mutate(action:()=>Promise<unknown>) {
    if(submitting.current)return;
    submitting.current=true;setBusy(true);setActionError(undefined);
    try{await action();}catch(error){setActionError(error);}finally{submitting.current=false;setBusy(false);refresh();}
  }
  const selected=view?.selected,task=view?.task,historical=selected&&selected.attempt!==view?.latestAttempt;
  const editable=enabled&&!readOnly&&!view?.readOnly&&!busy&&!loading;
  const mayStart=view&&(!view.latestAttempt||(!historical&&selected?.settled));
  const errorKey=actionError instanceof ExecutionError?(actionError.code==='execution_runtime_upgrade_required'?'upgrade':actionError.status===409?'conflict':actionError.status===404?'missing':'error'):'error';
  return <section className="improvement-deliveries" aria-label={t('title')}>
    <div className="improvements-toolbar"><h3>{t('title')}</h3><Button disabled={busy||loading} size="compact" onClick={()=>{setActionError(undefined);refresh();}}>{t('refresh')}</Button></div>
    <p>{t('help')}</p>
    {!enabled&&<FeedbackNotice tone="info">{t('disabled')}</FeedbackNotice>}
    {loading&&<FeedbackNotice tone="loading">{t('loading')}</FeedbackNotice>}
    {(readError||actionError!==undefined)&&<FeedbackNotice tone="error">{t(errorKey)}</FeedbackNotice>}
    {view&&<>
      {!selected&&<p>{t('noRuns')}</p>}
      {historical&&<FeedbackNotice tone="info">{t('historical')}</FeedbackNotice>}
      {selected&&!loading&&<article className="improvement-delivery-report">
        <h4>{t('attempt')} #{selected.attempt}</h4>
        <p>{t('agent')}: <code>{selected.mateId}</code> · {t('release')}: <code>{selected.releaseId}</code></p>
        <time>{new Date(selected.createdAt).toLocaleString(locale)}</time>
        <dl>{(Object.keys(ranges) as (keyof TaskExecutionLimits)[]).map(key=><div key={key}><dt>{t(key)}</dt><dd>{selected.limits[key]}</dd></div>)}</dl>
        {selected.admissionClosed?<FeedbackNotice tone="info">{t('closed')}</FeedbackNotice>:!view.runtimeAvailable?<FeedbackNotice tone="error">{t('sourceUnavailable')}</FeedbackNotice>:!task?<FeedbackNotice tone="info">{t('unknown')}</FeedbackNotice>:<>
          <p><strong>{t(task.status)}</strong></p>
          <p>{t('modelUsage')}: {task.execution.usage.modelRequests} / {task.execution.limits.maxModelRequests} · {t('toolUsage')}: {task.execution.usage.toolCalls} / {task.execution.limits.maxToolCalls}</p>
          <p>{t('task')}: <code>{task.id}</code></p>
          {task.activeRunId&&<p>{t('run')}: <code>{task.activeRunId}</code></p>}
          <TaskCollaborationPanel key={selected.id} mateId={task.mateId} taskId={task.id} identityKey={`${signalId}:${selected.id}`} locale={locale} load={signal=>api.collaboration(signalId,selected.id,signal)} />
          {task.conclusion&&<><h4>{t('summary')}</h4>{task.conclusion.summaryTruncated&&<p>{t('summaryTruncated')}</p>}<p className="improvement-copy">{task.conclusion.summary}</p>
            {!!task.conclusion.failures.length&&<><h4>{t('failures')}</h4><ul>{task.conclusion.failures.map((failure,i)=><li key={i}><code>{failure.code}</code></li>)}</ul></>}
            {!!task.conclusion.pendingApprovals.length&&<p>{t('approvals')}: {task.conclusion.pendingApprovals.length}</p>}
          </>}
          {selected.settled&&task.activeRunId&&task.status==='completed'&&!readOnly&&!view.readOnly&&<Button disabled={busy||loading} onClick={()=>{onUseRun({executionId:selected.id,
            run:{mateId:task.mateId,taskId:task.id,runId:task.activeRunId!},summary:task.conclusion?.summary});setAttached(true);}}>{t('attach')}</Button>}
          {attached&&<FeedbackNotice tone="info">{t('attached')}</FeedbackNotice>}
        </>}
        {!selected.settled&&(!task||task.status==='queued')&&<><p>{t('cancelHelp')}</p><div className="improvements-actions">
          <Button disabled={!editable} onClick={()=>void mutate(()=>api.resume(signalId,selected.id))}>{t('resume')}</Button>
          <Button disabled={!editable} onClick={()=>void mutate(()=>api.cancel(signalId,selected.id))}>{t('cancel')}</Button>
        </div></>}
      </article>}
      {enabled&&!readOnly&&!view.readOnly&&(mayStart?<details key={`${signalId}:${view.latestAttempt}`} open={!view.latestAttempt}><summary>{t(view.latestAttempt?'newAttempt':'start')}</summary><ExecutionForm signalId={signalId} baseAttempt={view.latestAttempt} busy={busy||loading} submit={input=>mutate(input)} /></details>:!historical&&<p>{t('active')}</p>)}
      {!!view.executions.length&&<section><h4>{t('history')}</h4><ol className="improvement-history">{view.executions.map(item=><li key={item.id}><strong>{t('attempt')} #{item.attempt}</strong><time>{new Date(item.createdAt).toLocaleString(locale)}</time><Button size="compact" disabled={busy||loading} onClick={()=>setQuery({...query,execution:item.id})}>{t('view')}</Button></li>)}</ol>
        {view.nextBefore&&<Button disabled={busy||loading} onClick={()=>setQuery({...query,before:view.nextBefore!})}>{t('more')}</Button>}
        {(query.before||query.execution)&&<Button disabled={busy||loading} onClick={refresh}>{t('latest')}</Button>}
      </section>}
    </>}
  </section>;
}

function ExecutionForm({signalId,baseAttempt,busy,submit}:{signalId:string;baseAttempt:number;busy:boolean;submit(action:()=>Promise<unknown>):Promise<void>}) {
  const {t,locale}=useExecutionI18n();
  const [agents,setAgents]=useState<MapObject[]>([]),[after,setAfter]=useState<string>(),[next,setNext]=useState<string|null>(null),[directoryRevision,setDirectoryRevision]=useState(0);
  const [agentsLoading,setAgentsLoading]=useState(true),[agentsError,setAgentsError]=useState(false);
  const [mateId,setMateId]=useState(''),[agent,setAgent]=useState<ImprovementAgent>(),[checking,setChecking]=useState(false),[inspectError,setInspectError]=useState<unknown>(),[agentRevision,setAgentRevision]=useState(0);
  const [limits,setLimits]=useState<TaskExecutionLimits>({...defaultTaskExecutionLimits}),[language,setLanguage]=useState<'en'|'zh-CN'>(locale==='en'?'en':'zh-CN'),[confirmed,setConfirmed]=useState(false);
  const attempt=useRef<{payload:string;key:string}|undefined>(undefined);
  useEffect(()=>{
    const controller=new AbortController();setAgentsLoading(true);setAgentsError(false);
    void dataMapClient.list('agent',after,controller.signal).then(page=>{if(!controller.signal.aborted){setAgents(previous=>{const values=after?[...previous,...page.objects]:page.objects;return [...new Map(values.filter(item=>item.status==='published').map(item=>[item.ref,item])).values()];});setNext(page.nextCursor);}})
      .catch(()=>{if(!controller.signal.aborted)setAgentsError(true);}).finally(()=>{if(!controller.signal.aborted)setAgentsLoading(false);});
    return ()=>controller.abort();
  },[after,directoryRevision]);
  useEffect(()=>{
    const controller=new AbortController();setAgent(undefined);setInspectError(undefined);setConfirmed(false);setChecking(Boolean(mateId));
    if(mateId)void api.inspect(signalId,mateId,controller.signal).then(value=>{if(!controller.signal.aborted)setAgent(value.agent);})
      .catch(error=>{if(!controller.signal.aborted)setInspectError(error);}).finally(()=>{if(!controller.signal.aborted)setChecking(false);});
    return ()=>controller.abort();
  },[signalId,mateId,agentRevision]);
  const input={baseAttempt,mateId,releaseId:agent?.releaseId??'',limits,locale:language,confirmed} as ImprovementExecutionInput;
  return <form className="improvement-form" onSubmit={event=>{event.preventDefault();if(busy||!agent?.admissionReady||!improvementExecutionInputSchema.safeParse(input).success)return;const payload=JSON.stringify(input);if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID()};const key=attempt.current.key;void submit(()=>api.submit(signalId,input,key));}}>
    <h4>{t(baseAttempt?'newAttempt':'start')}</h4>
    <FormField label={t('agent')} description={t('agentHelp')} required><SelectInput value={mateId} disabled={busy} onChange={event=>{setMateId(event.target.value);setAgent(undefined);setConfirmed(false);}}>
      <option value="">{t('choose')}</option>{agents.map(item=><option key={item.ref} value={parseObjectRef(item.ref).id}>{item.title}</option>)}
    </SelectInput></FormField>
    {agentsLoading&&<FeedbackNotice tone="loading">{t('agentsLoading')}</FeedbackNotice>}
    {agentsError&&<FeedbackNotice tone="error">{t('agentsError')}</FeedbackNotice>}
    {!agentsLoading&&!agentsError&&!agents.length&&<p>{t('agentsEmpty')}</p>}
    {agentsError?<Button disabled={busy||agentsLoading} onClick={()=>{setAfter(undefined);setDirectoryRevision(v=>v+1);}}>{t('retryAgents')}</Button>:next&&<Button disabled={busy||agentsLoading} onClick={()=>setAfter(next)}>{t('moreAgents')}</Button>}
    {checking&&<FeedbackNotice tone="loading">{t('inspectLoading')}</FeedbackNotice>}
    {inspectError!==undefined&&<FeedbackNotice tone="error">{t(inspectError instanceof ExecutionError&&inspectError.code==='execution_runtime_upgrade_required'?'upgrade':'inspectError')}</FeedbackNotice>}
    {mateId&&<Button disabled={busy||checking} onClick={()=>{setConfirmed(false);setAgent(undefined);setAgentRevision(v=>v+1);}}>{t('checkAgent')}</Button>}
    {agent&&<><p>{t('release')}: <code>{agent.releaseId}</code></p>{!agent.admissionReady&&<FeedbackNotice tone="info">{t('unavailable')}</FeedbackNotice>}</>}
    <p>{t('limitsHelp')}</p>
    {(Object.keys(ranges) as (keyof TaskExecutionLimits)[]).map(key=><FormField key={key} label={t(key)} required><TextInput type="number" min={ranges[key][0]} max={ranges[key][1]} step={1} value={Number.isNaN(limits[key])?'':limits[key]} disabled={busy} onChange={event=>{setLimits({...limits,[key]:event.target.valueAsNumber});setConfirmed(false);}}/></FormField>)}
    <FormField label={t('language')}><SelectInput disabled={busy} value={language} onChange={event=>{setLanguage(event.target.value as 'en'|'zh-CN');setConfirmed(false);}}><option value="en">{t('english')}</option><option value="zh-CN">{t('chinese')}</option></SelectInput></FormField>
    <label><input type="checkbox" checked={confirmed} disabled={busy||checking||!agent?.admissionReady} onChange={event=>setConfirmed(event.target.checked)}/> {t('confirm')}</label>
    <Button type="submit" variant="primary" isLoading={busy} disabled={busy||checking||!agent?.admissionReady||!improvementExecutionInputSchema.safeParse(input).success}>{t('start')}</Button>
  </form>;
}
