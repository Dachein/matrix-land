import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,SelectInput,TextArea,TextInput} from '../../../../src/portal/components/FormField';
import {useDeliveryI18n} from '../../../../src/portal/i18n/useDeliveryI18n';
import {useI18n} from '../../../../src/portal/i18n';
import {useExecutionI18n} from '../../../../src/portal/i18n/useExecutionI18n';
import {useWorkspaceModules} from '../../../../src/portal/brand/PlatformBrandProvider';
import {deliveriesClient as api} from '../../../../src/portal/improvements/deliveries';
import {ImprovementError} from '../../../../src/portal/improvements/api';
import {deliveryReportSchema,type DeliveryDecision,type DeliveryReport,type DeliveryView} from '../../../../src/shared/improvementDelivery';
import type {VerificationReceipt} from '../../../../src/shared/improvementVerification';
import {useVerificationI18n} from '../../../../src/portal/i18n/useVerificationI18n';
import {canAcceptDelivery} from '../../../../src/portal/improvements/deliveryReview';
import {ImprovementReleaseObservations} from './ImprovementReleaseObservations';
import {VerificationResultView} from './ImprovementVerifications';
import {ImprovementEvidenceLink,useImprovementEvidenceFocus} from './ImprovementEvidenceLink';
import type {SuggestedExecutionRun} from './ImprovementExecutions';

function initialReport(criteria:string): DeliveryReport {
  const lines=[...new Set(criteria.split(/\r\n|\r|\n/).map(line=>line.trim()).filter(Boolean))];
  const checks=lines.length&&lines.length<=12&&lines.every(line=>line.length<=500)?lines:[''];
  return {summary:'',checks:checks.map(criterion=>({criterion,outcome:'not_run',evidence:''})),artifacts:[]};
}
export function ImprovementDeliveries({signalId,acceptanceCriteria,initialDeliveryId,readOnly,releaseScope,suggestedRun,suggestedVerification,verificationRevision=0}:{signalId:string;acceptanceCriteria:string;initialDeliveryId?:string;readOnly:boolean;releaseScope?:'app'|'portal';suggestedRun?:SuggestedExecutionRun;suggestedVerification?:VerificationReceipt;verificationRevision?:number}) {
  const {t,locale} = useDeliveryI18n();
  const {t:portalText}=useI18n();
  const {t:executionText}=useExecutionI18n();
  const {t:verificationText}=useVerificationI18n();
  const runtimeEnabled=useWorkspaceModules().includes('mate');
  const [view,setView] = useState<DeliveryView>(), [revision,setRevision] = useState(0);
  const [query,setQuery] = useState<{before?:number;delivery?:string}>(()=>initialDeliveryId?{delivery:initialDeliveryId}:{});
  const [loading,setLoading] = useState(true), [error,setError] = useState<unknown>(), [busy,setBusy] = useState(false);
  const [editing,setEditing] = useState(false), [report,setReport] = useState<DeliveryReport>(()=>initialReport(acceptanceCriteria));
  const [reason,setReason] = useState(''), [confirmed,setConfirmed] = useState(false);
  const attempt = useRef<{payload:string;key:string} | undefined>(undefined), submitting = useRef(false);
  useEffect(()=>{
    const controller = new AbortController(); setLoading(true); setError(undefined); setConfirmed(false);
    void api.read(signalId,query,controller.signal).then(result=>{if(!controller.signal.aborted)setView(result);})
      .catch(e=>{if(!controller.signal.aborted){setError(e);setView(undefined);}})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[signalId,revision,query,verificationRevision]);
  function retryKey(payload:string) {
    if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID()};
    return attempt.current.key;
  }
  async function mutate(decision?:DeliveryDecision) {
    if(!view || submitting.current)return;
    submitting.current=true;setBusy(true);setError(undefined);
    try {
      if(decision) {
        if(!confirmed || !view.currentDeliveryId)return;
        const key=retryKey(JSON.stringify({decision,reason,revision:view.revision,delivery:view.currentDeliveryId}));
        await api.review(signalId,view.revision,view.currentDeliveryId,decision,reason,key);
        setReason('');setConfirmed(false);
      } else {
        const key=retryKey(JSON.stringify({report,revision:view.revision}));
        await api.submit(signalId,view.revision,report,key);setEditing(false);setReport(initialReport(acceptanceCriteria));
      }
      setQuery({});setRevision(value=>value+1);
    } catch(e) {setError(e);}
    finally{submitting.current=false;setBusy(false);}
  }
  const disabled=busy||loading||readOnly||view?.readOnly;
  const selected=view?.delivery;
  const evidenceTarget=Boolean(initialDeliveryId&&initialDeliveryId===selected?.id);
  const evidenceRef=useImprovementEvidenceFocus(evidenceTarget&&!loading);
  const current=selected?.id===view?.currentDeliveryId;
  const canSubmit=view&&['draft','rejected','reopened'].includes(view.state);
  const canAccept=canAcceptDelivery(view);
  const updateCheck=(index:number,change:Partial<DeliveryReport['checks'][number]>)=>setReport({...report,checks:report.checks.map((check,i)=>i===index?{...check,...change}:check)});
  const updateArtifact=(index:number,change:Partial<DeliveryReport['artifacts'][number]>)=>setReport({...report,artifacts:report.artifacts.map((artifact,i)=>i===index?{...artifact,...change}:artifact)});
  function useRun(suggestion:SuggestedExecutionRun) {
    const summary=suggestion.summary?.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').trim().slice(0,4000) ?? '';
    setReport(current=>({...current, summary:current.summary.trim()?current.summary:summary,
      run:suggestion.run,executionId:suggestion.executionId}));
    setEditing(true);
  }
  return <section className="improvement-deliveries" aria-label={t('title')}>
    <div className="improvements-toolbar"><h3>{t('title')}</h3><Button size="compact" disabled={busy||loading} onClick={()=>{setQuery({});setRevision(v=>v+1);}}>{t('refresh')}</Button></div>
    <p>{t('help')}</p>
    {loading&&<FeedbackNotice tone="loading">{t('loading')}</FeedbackNotice>}
    {error!==undefined&&<FeedbackNotice tone="error">{t(error instanceof ImprovementError&&error.status===409?'conflict':error instanceof ImprovementError&&error.status===404?'missing':'error')}</FeedbackNotice>}
    {view&&<><p><strong>{t(view.state)}</strong> · #{view.revision}</p>
      {view.verificationRequired&&<FeedbackNotice tone="info">{verificationText('deliveryRequired')}</FeedbackNotice>}
      {selected&&!current&&<FeedbackNotice tone="info">{t('historical')}</FeedbackNotice>}
      {selected&&<article className="improvement-delivery-report" ref={evidenceRef} data-evidence-target={evidenceTarget||undefined} tabIndex={evidenceTarget?-1:undefined}><h4>{selected.report.summary}</h4><ImprovementEvidenceLink kind="improvement_delivery" id={selected.id}/><p>{t('actor')}: {t(selected.actorKind==='mcp'?'mcp':selected.actorKind==='runtime'?'runtime':'portal')}</p><p>{t('claims')}</p>
        <ol>{selected.report.checks.map((check,index)=><li key={index}><strong>{check.criterion} · {t(check.outcome)}</strong><p className="improvement-copy">{check.evidence}</p></li>)}</ol>
        {!!selected.report.artifacts.length&&<><h4>{t('artifacts')}</h4><ul>{selected.report.artifacts.map((artifact,index)=><li key={index}><a href={artifact.url} target="_blank" rel="noopener noreferrer">{artifact.label}</a>{artifact.revision&&<> · <code>{artifact.revision}</code></>}</li>)}</ul></>}
        {selected.report.run&&<><p>{t('runNote')}</p>{selected.runAvailable?<p>{t('runStatus')}: {selected.run?.status} · <code>{selected.report.run.runId}</code></p>:<FeedbackNotice tone="error">{t('runUnavailable')}</FeedbackNotice>}</>}
        {selected.report.verification?<><h4>{verificationText('deliveryProof')}</h4>{selected.verificationAvailable&&selected.verification?<VerificationResultView receipt={selected.verification} current={selected.verificationCurrent===true}/>:<FeedbackNotice tone="error">{verificationText('deliveryUnavailable')}</FeedbackNotice>}</>:<p>{verificationText('manual')}</p>}
      </article>}
      {!readOnly&&!view.readOnly&&current&&['submitted','accepted'].includes(view.state)&&<div className="improvement-form">
        <FormField label={t('reason')} required><TextArea value={reason} onChange={e=>setReason(e.target.value)} maxLength={2000} disabled={disabled}/></FormField>
        <label><input type="checkbox" checked={confirmed} disabled={disabled} onChange={e=>setConfirmed(e.target.checked)}/> {t('confirm')}</label>
        <div className="improvements-actions">{view.state==='accepted'?<Button disabled={disabled||!confirmed||!reason.trim()} onClick={()=>void mutate('reopened')}>{t('reopen')}</Button>:<>
          <Button disabled={disabled||!confirmed||!reason.trim()||!canAccept} onClick={()=>void mutate('accepted')}>{t('accept')}</Button>
          <Button disabled={disabled||!confirmed||!reason.trim()} onClick={()=>void mutate('rejected')}>{t('reject')}</Button>
        </>}</div>
      </div>}
      {!editing&&canSubmit&&!readOnly&&!view.readOnly&&<Button disabled={disabled} onClick={()=>setEditing(true)}>{t('new')}</Button>}
      {suggestedRun&&runtimeEnabled&&canSubmit&&!readOnly&&!view.readOnly&&<div><p>{executionText('suggestedHelp')}</p><p><code>{suggestedRun.run.runId}</code></p><Button disabled={disabled} onClick={()=>useRun(suggestedRun)}>{executionText('useSuggested')}</Button></div>}
      {suggestedVerification&&canSubmit&&!readOnly&&!view.readOnly&&<div><p>{verificationText('suggested')}</p><p><code>{suggestedVerification.candidate.sha256}</code></p><Button disabled={disabled} onClick={()=>{setReport(current=>({...current,verification:{requestId:suggestedVerification.requestId,candidateSha256:suggestedVerification.candidate.sha256}}));setEditing(true);}}>{verificationText('attach')}</Button></div>}
    </>}
    {editing&&<form className="improvement-form" onSubmit={(e:FormEvent)=>{e.preventDefault();void mutate();}}>
      <h4>{t('new')}</h4><p>{t('claims')}</p>
      <div><strong>{portalText('improve.criteria')}</strong><p className="improvement-copy">{acceptanceCriteria}</p></div>
      {report.verification&&<div><p>{verificationText('reference')}: <code>{report.verification.requestId}</code></p><p>{verificationText('digest')}: <code>{report.verification.candidateSha256}</code></p><Button disabled={disabled} onClick={()=>setReport({...report,verification:undefined})}>{verificationText('removeProof')}</Button></div>}
      <FormField label={t('summary')} required><TextArea value={report.summary} disabled={disabled} maxLength={4000} onChange={e=>setReport({...report,summary:e.target.value})}/></FormField>
      {report.checks.map((check,index)=><fieldset key={index} disabled={disabled}><legend>{t('criterion')} {index+1}</legend>
        <FormField label={t('criterion')} required><TextInput value={check.criterion} maxLength={500} onChange={e=>updateCheck(index,{criterion:e.target.value})}/></FormField>
        <FormField label={t('outcome')}><SelectInput value={check.outcome} onChange={e=>updateCheck(index,{outcome:e.target.value as typeof check.outcome})}>{(['not_run','passed','failed'] as const).map(value=><option key={value} value={value}>{t(value)}</option>)}</SelectInput></FormField>
        <FormField label={t('evidence')} required><TextArea value={check.evidence} maxLength={1500} onChange={e=>updateCheck(index,{evidence:e.target.value})}/></FormField>
        <Button disabled={report.checks.length===1} onClick={()=>setReport({...report,checks:report.checks.filter((_,i)=>i!==index)})}>{t('remove')}</Button>
      </fieldset>)}
      <Button disabled={disabled||report.checks.length>=12} onClick={()=>setReport({...report,checks:[...report.checks,{criterion:'',outcome:'not_run',evidence:''}]})}>{t('addCheck')}</Button>
      {report.artifacts.map((artifact,index)=><fieldset key={index} disabled={disabled}><legend>{t('artifacts')} {index+1}</legend>
        <FormField label={t('label')} required><TextInput value={artifact.label} maxLength={160} onChange={e=>updateArtifact(index,{label:e.target.value})}/></FormField>
        <FormField label={t('url')} required><TextInput value={artifact.url} type="url" maxLength={2000} onChange={e=>updateArtifact(index,{url:e.target.value})}/></FormField>
        <FormField label={t('version')}><TextInput value={artifact.revision??''} maxLength={128} onChange={e=>updateArtifact(index,{revision:e.target.value||undefined})}/></FormField>
        <Button onClick={()=>setReport({...report,artifacts:report.artifacts.filter((_,i)=>i!==index)})}>{t('remove')}</Button>
      </fieldset>)}
      <Button disabled={disabled||report.artifacts.length>=10} onClick={()=>setReport({...report,artifacts:[...report.artifacts,{label:'',url:''}]})}>{t('addArtifact')}</Button>
      {runtimeEnabled?<label><input type="checkbox" disabled={disabled} checked={Boolean(report.run)} onChange={e=>setReport({...report,executionId:undefined,run:e.target.checked?{mateId:'',taskId:'',runId:''}:undefined})}/> {t('attachRun')}</label>:<p>{t('runDisabled')}</p>}
      {report.run&&(['mateId','taskId','runId'] as const).map(key=><FormField key={key} label={t(key)} required><TextInput disabled={disabled} readOnly={Boolean(report.executionId)} value={report.run![key]} maxLength={180} onChange={e=>setReport({...report,run:{...report.run!,[key]:e.target.value}})}/></FormField>)}
      <div className="improvements-actions"><Button type="submit" disabled={disabled||!canSubmit||!deliveryReportSchema.safeParse(report).success} isLoading={busy}>{t('submit')}</Button><Button disabled={busy} onClick={()=>setEditing(false)}>{t('cancel')}</Button></div>
    </form>}
    {view&&!!view.events.length&&<section><h4>{t('history')}</h4><ol className="improvement-history">{view.events.map(event=><li key={event.id}><strong>#{event.revision} · {t(event.kind)}</strong><time>{new Date(event.createdAt).toLocaleString(locale)}</time>{event.reason&&<p>{event.reason}</p>}{event.kind==='accepted'&&<ImprovementEvidenceLink kind="improvement_acceptance" id={event.id}/>} {event.kind==='submitted'&&<Button disabled={busy||loading} size="compact" onClick={()=>setQuery({...query,delivery:event.deliveryId})}>{t('view')}</Button>}</li>)}</ol>{view.nextBefore&&<Button disabled={busy||loading} onClick={()=>setQuery({...query,before:view.nextBefore!})}>{t('more')}</Button>}{query.delivery&&<Button disabled={busy||loading} onClick={()=>setQuery({})}>{t('latest')}</Button>}</section>}
    {releaseScope && <ImprovementReleaseObservations signalId={signalId} scope={releaseScope} deliveryRevision={view?.revision??0} disabled={Boolean(disabled)}/>}
  </section>;
}
