import {useRef,useState,type FormEvent} from 'react';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,SelectInput,TextArea} from '../../../../src/portal/components/FormField';
import {useI18n} from '../../../../src/portal/i18n';
import {improvementsClient, type ImprovementDetail,type ImprovementSignal} from '../../../../src/portal/improvements/api';

export function ImprovementMerge({detail,candidates,onNavigate,onMerged}:{detail:ImprovementDetail;candidates:ImprovementSignal[];onNavigate(id:string):void;onMerged(id:string):void}) {
  const {t,locale}=useI18n();
  const [targetId,setTargetId]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
  const pending=useRef(false);
  const targets=candidates.filter(item=>item.id!==detail.signal.id&&!item.mergedInto);
  async function submit(event:FormEvent){
    event.preventDefault();if(pending.current)return;
    pending.current=true;setBusy(true);setFailed(false);
    try{const result=await improvementsClient.merge(detail.signal.id,{targetId,reason});onMerged(result.merge.targetId);}
    catch{setFailed(true);}finally{pending.current=false;setBusy(false);}
  }
  return <section>
    <h3>{t('improve.merge.title')}</h3>
    {detail.merge && <><p className="improvement-copy">{detail.merge.reason}</p><time dateTime={detail.merge.createdAt}>{new Date(detail.merge.createdAt).toLocaleString(locale)}</time></>}
    {detail.mergedReports.length>0 && <ul className="improvement-history">{detail.mergedReports.map(report=><li key={report.id}>
      <Button size="compact" onClick={()=>onNavigate(report.id)}>{report.title}</Button><p className="improvement-copy">{report.reason}</p><time dateTime={report.mergedAt}>{new Date(report.mergedAt).toLocaleString(locale)}</time>
    </li>)}</ul>}
    {!detail.signal.mergedInto && <form className="improvement-form" onSubmit={event=>void submit(event)}>
      <p>{t('improve.merge.help')}</p>
      {failed && <FeedbackNotice tone="error">{t('improve.merge.error')}</FeedbackNotice>}
      <FormField label={t('improve.merge.target')} required><SelectInput value={targetId} disabled={busy} onChange={event=>setTargetId(event.target.value)}>
        <option value="">{t('improve.merge.choose')}</option>{targets.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </SelectInput></FormField>
      {!targets.length && <p>{t('improve.merge.noTargets')}</p>}
      <FormField label={t('improve.merge.reason')} required><TextArea rows={2} value={reason} maxLength={1000} disabled={busy} onChange={event=>setReason(event.target.value)} /></FormField>
      <Button type="submit" isLoading={busy} disabled={!targetId||!reason.trim()}>{t('improve.merge.submit')}</Button>
    </form>}
  </section>;
}
