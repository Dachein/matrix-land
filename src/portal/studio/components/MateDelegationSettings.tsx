import {useEffect,useState} from 'react';
import type {PortalCatalog} from '../../../shared/types';
import {selectDelegationTargets,type MateDelegationPolicy,type MateDelegationTarget,type MateDelegationTargetPage} from '../../../shared/mateDelegation';
import {Button} from '../../components/Button';
import {FormField} from '../../components/FormField';
import {WorkspaceListbox} from '../../components/WorkspaceListbox';
import {WorkspaceMultiListbox} from '../../components/WorkspaceMultiListbox';
import {useI18n} from '../../i18n';
import {appsApiFetch} from '../apiClient';

export function MateDelegationSettings({catalog,mateId,value,onChange,disabled=false}:{catalog:PortalCatalog;mateId?:string;value?:MateDelegationPolicy;onChange(value:MateDelegationPolicy|undefined):void;disabled?:boolean}) {
 const {t}=useI18n();
 const [targets,setTargets]=useState<MateDelegationTarget[]>([]),[cursor,setCursor]=useState<string>(),[next,setNext]=useState<string|null>(null);
 const [revision,setRevision]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState(false),[selectionError,setSelectionError]=useState(false);
 const enabled=Boolean(value);
 useEffect(()=>{
   setTargets([]);setCursor(undefined);setNext(null);setError(false);
 },[catalog.currentUser.id,mateId]);
 useEffect(()=>{
   if(!enabled)return;
   const controller=new AbortController();setLoading(true);setError(false);
   if(!cursor)setTargets([]);
   void appsApiFetch<MateDelegationTargetPage>('/mates/delegation-targets'+(cursor?'?'+new URLSearchParams({after:cursor}):''),catalog,{signal:controller.signal})
    .then(page=>{if(!controller.signal.aborted){setTargets(prior=>[...new Map([...(cursor?prior:[]),...page.targets.filter(target=>target.mateId!==mateId)].map(target=>[target.mateId,target])).values()]);setNext(page.nextCursor);}})
    .catch(()=>{if(!controller.signal.aborted){setError(true);setTargets([]);setNext(null);}})
    .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
   return ()=>controller.abort();
 },[catalog,mateId,enabled,cursor,revision]);
 const available=[...targets,...(value?.targets??[]).filter(pin=>!targets.some(target=>target.mateId===pin.mateId)).map(pin=>({...pin,displayName:pin.mateId,jobRole:'',version:0}))];
 return <section className="formField full" aria-label={t('apps.mate.delegation.title')}>
  <FormField full label={t('apps.mate.delegation.title')} description={t('apps.mate.delegation.description')}>
   <WorkspaceListbox ariaLabel={t('apps.mate.delegation.title')} disabled={disabled} value={enabled?'on':'off'} options={[{value:'off',label:t('apps.mate.delegation.off')},{value:'on',label:t('apps.mate.delegation.on')}]}
    onChange={mode=>{setSelectionError(false);onChange(mode==='on'?{targets:[],maxChildren:1}:undefined);}} />
  </FormField>
  {value&&<>
   <FormField full label={t('apps.mate.delegation.targets')} description={t('apps.mate.delegation.pinHelp')} error={selectionError?t('apps.mate.delegation.invalid'):undefined}>
    <WorkspaceMultiListbox ariaLabel={t('apps.mate.delegation.targets')} disabled={disabled||loading} values={value.targets.map(target=>target.mateId)}
     options={available.map(target=>({value:target.mateId,label:target.displayName,description:target.jobRole,meta:target.version?`v${target.version}`:t('apps.mate.delegation.pinned')}))}
     placeholder={t('apps.mate.delegation.select')} searchPlaceholder={t('apps.mate.delegation.search')} noResultsLabel={t('apps.mate.delegation.empty')} selectedCountLabel={count=>t('apps.mate.delegation.selected',{count})}
     onChange={ids=>{try{onChange(selectDelegationTargets(value,ids,targets));setSelectionError(false);}catch{setSelectionError(true);}}} />
   </FormField>
   {loading&&<p role="status">{t('apps.mate.delegation.loading')}</p>}
   {error&&<p className="formMessage error" role="alert">{t('apps.mate.delegation.error')}</p>}
   {!loading&&!error&&!targets.length&&<p>{t('apps.mate.delegation.empty')}</p>}
   <div className="formActions">
    <Button type="button" variant="secondary" disabled={disabled||loading} onClick={()=>{setCursor(undefined);setRevision(n=>n+1);}}>{t('apps.mate.delegation.refresh')}</Button>
    {next&&<Button type="button" variant="secondary" disabled={disabled||loading} onClick={()=>setCursor(next)}>{t('apps.mate.delegation.more')}</Button>}
   </div>
   <ul>{value.targets.map(pin=>{
    const current=targets.find(target=>target.mateId===pin.mateId);
    return <li key={pin.mateId}><strong>{current?.displayName??pin.mateId}</strong> · {t('apps.mate.delegation.pinned')}: <code>{pin.releaseId}</code>
     {current&&current.releaseId!==pin.releaseId&&<Button type="button" variant="secondary" disabled={disabled} onClick={()=>onChange({...value,targets:value.targets.map(target=>target.mateId===pin.mateId?{mateId:pin.mateId,releaseId:current.releaseId}:target)})}>{t('apps.mate.delegation.update',{version:current.version})}</Button>}
    </li>;
   })}</ul>
   <FormField full label={t('apps.mate.delegation.limit')} description={t('apps.mate.delegation.budgetHelp')}>
    <WorkspaceListbox ariaLabel={t('apps.mate.delegation.limit')} disabled={disabled} value={String(value.maxChildren)} options={[1,2,3].map(count=>({value:String(count),label:String(count)}))} onChange={count=>onChange({...value,maxChildren:Number(count)})} />
   </FormField>
  </>}
 </section>;
}
