import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,SelectInput} from '../../../../src/portal/components/FormField';
import {useI18n} from '../../../../src/portal/i18n';
import {automaticIntakeClient,forumIntakeClient,ImprovementError,type AutomaticIntakeView,type AutomaticIntakeInput} from '../../../../src/portal/improvements/api';

export function AutomaticIntake({source='runtime'}:{source?:'runtime'|'forum'}){
 const {t,locale}=useI18n();
 const forum=source==='forum',api=forum?forumIntakeClient:automaticIntakeClient;
 const [view,setView]=useState<AutomaticIntakeView>(),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true);
 const [enabled,setEnabled]=useState(false),[language,setLanguage]=useState<'en'|'zh-CN'>(locale==='en'?'en':'zh-CN');
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(),[saved,setSaved]=useState(false);
 const initialLocale=useRef<'en'|'zh-CN'>(locale==='en'?'en':'zh-CN'),pending=useRef<AbortController|null>(null),submitting=useRef(false);
 const attempt=useRef<{payload:string;key:string}|undefined>(undefined);
 function apply(value:AutomaticIntakeView){setView(value);setEnabled(value.policy.enabled);setLanguage(value.policy.revision?value.policy.locale:initialLocale.current);setConfirmed(false);}
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError(undefined);setView(undefined);setConfirmed(false);
  void api.read(controller.signal).then(value=>{if(!controller.signal.aborted)apply(value);})
   .catch(cause=>{if(!controller.signal.aborted)setError(cause);})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[api,revision]);
 useEffect(()=>()=>pending.current?.abort(),[]);
 const changed=!!view&&(enabled!==view.policy.enabled||language!==view.policy.locale);
 const available=forum?view?.forumAvailable:view?.runtimeAvailable;
 async function save(event:FormEvent){
  event.preventDefault();if(submitting.current||!view||!confirmed||!changed||loading||(enabled&&!available))return;
  submitting.current=true;setBusy(true);setError(undefined);setSaved(false);
  const input:AutomaticIntakeInput={enabled,locale:language,baseRevision:view.policy.revision,confirmed:true},payload=JSON.stringify(input);
  if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID()};
  const controller=new AbortController();pending.current=controller;
  try{const result=await api.update(input,attempt.current.key,controller.signal);if(!controller.signal.aborted){apply(result);setSaved(true);}}
  catch(cause){if(!controller.signal.aborted){setError(cause);setView(undefined);setConfirmed(false);}}
  finally{submitting.current=false;if(!controller.signal.aborted)setBusy(false);}
 }
 return <details className="improvement-automatic">
  <summary>{t(forum?'improve.auto.forum.title':'improve.auto.title')}{view&&!loading&&<> · {t(view.policy.enabled?'improve.auto.on':'improve.auto.off')}</>}</summary>
  <div className="improvement-form">
   <p>{t(forum?'improve.auto.forum.help':'improve.auto.help')}</p><p>{t(forum?'improve.auto.forum.limits':'improve.auto.limits')}</p>
   {!forum&&<p>{t('improve.auto.delivery')}</p>}
   <div className="improvements-actions"><Button size="compact" disabled={loading||busy} onClick={()=>{setSaved(false);setRevision(v=>v+1);}}>{t('improve.refresh')}</Button></div>
   {loading&&<FeedbackNotice tone="loading">{t('improve.loading')}</FeedbackNotice>}
   {error!==undefined&&<FeedbackNotice tone="error">{t(error instanceof ImprovementError&&error.status===409?'improve.auto.conflict':'improve.auto.error')}</FeedbackNotice>}
   {saved&&<FeedbackNotice tone="info">{t('improve.auto.saved')}</FeedbackNotice>}
   {view&&!loading&&<form className="improvement-form" onSubmit={event=>void save(event)}>
    {forum
     ? !available&&<FeedbackNotice tone="info">{t('improve.auto.forum.disabled')}</FeedbackNotice>
     : <FeedbackNotice tone="info">{t(available?'improve.auto.configured':'improve.auto.disabled')}</FeedbackNotice>}
    {view.policy.enabledSince&&<p>{t('improve.auto.since')}: <time dateTime={view.policy.enabledSince}>{new Date(view.policy.enabledSince).toLocaleString(locale)}</time></p>}
    <FormField label={t('improve.auto.setting')}><SelectInput disabled={busy} value={enabled?'on':'off'} onChange={event=>{setEnabled(event.target.value==='on');setConfirmed(false);setSaved(false);}}>
     <option value="off">{t('improve.auto.off')}</option><option value="on" disabled={!available}>{t('improve.auto.on')}</option>
    </SelectInput></FormField>
    <FormField label={t('improve.auto.language')} description={t('improve.auto.languageHelp')}><SelectInput disabled={busy} value={language} onChange={event=>{setLanguage(event.target.value as 'en'|'zh-CN');setConfirmed(false);setSaved(false);}}>
     <option value="en">{t('improve.auto.english')}</option><option value="zh-CN">{t('improve.auto.chinese')}</option>
    </SelectInput></FormField>
    <label><input type="checkbox" checked={confirmed} disabled={busy||!changed} onChange={event=>setConfirmed(event.target.checked)}/> {t('improve.auto.confirm')}</label>
    <Button type="submit" variant="primary" isLoading={busy} disabled={!confirmed||!changed||(enabled&&!available)}>{t('improve.auto.save')}</Button>
   </form>}
  </div>
 </details>;
}
