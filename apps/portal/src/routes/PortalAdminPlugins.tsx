import {useEffect,useRef,useState} from 'react';
import {PageHeading} from '../../../../src/portal/components/PageHeading';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,TextArea} from '../../../../src/portal/components/FormField';
import {ModalShell} from '../../../../src/portal/components/ModalShell';
import {useI18n} from '../../../../src/portal/i18n';
import type {TranslationKey} from '../../../../src/portal/i18n/resources';
import type {PluginAction,PluginOperation} from '../../../../src/shared/adminPluginLifecycle';
import type {PortalCatalog} from '../../../../src/shared/types';
import '../styles/admin.css';
import '../styles/admin-operations.css';

type Lifecycle={installed:boolean;enabled:boolean;revision:number;updatedAt:string|null};
type Plugin={id:string;version:string;lifecycle:Lifecycle;dependencies:{moduleEnabled:boolean;configured:boolean};lifecycleActions?:{canEnable:boolean;canDisable:boolean;canInstall:boolean;canRemove:boolean;disableReason:string|null}};
type History={plugin?:Plugin;lifecycle:Lifecycle;events:{revision:number;enabled:boolean;operation:PluginOperation;reason:string;createdAt:string;actorUserId:string;pluginVersion:string}[];nextBefore:number|null};

async function request<T>(url:string,init:RequestInit):Promise<T>{
 const response=await fetch(url,init);const body=await response.json();if(!response.ok)throw new Error(body.error??'admin_plugin_request_failed');return body as T;
}
export function PortalAdminPlugins({catalog}:{catalog:PortalCatalog}) {
 const {t}=useI18n();
 if(catalog.currentUser.role!=='admin')return <FeedbackNotice tone="error">{t('portal.admin.accessDenied')}</FeedbackNotice>;
 return <div className="portal-workspace-inner portal-admin-workspace"><section className="portal-page portal-admin-operations-page">
  <PageHeading id="admin-plugins-title" title={t('admin.plugins.title')}><p>{t('admin.plugins.subtitle')}</p></PageHeading>
  <PluginControls key={catalog.currentUser.id+':litellm'} pluginId="litellm"/>
  <PluginControls key={catalog.currentUser.id+':entra'} pluginId="entra"/>
 </section></div>;
}
function PluginControls({pluginId}:{pluginId:'litellm'|'entra'}){
 const isIdentity=pluginId==='entra',endpoint='/api/admin/plugins/'+pluginId+'/lifecycle';
 const title=isIdentity?'Microsoft Entra ID':'LiteLLM';
 const label=(suffix:'enabled'|'disabled'|'enable'|'disable'|'description'|'impact'|'missingConfig'):TranslationKey=>isIdentity?`admin.plugins.entra.${suffix}`:`admin.plugins.${suffix}`;
 const fallbackLabel=(code:string|null|undefined):TranslationKey=>code==='entra_email_fallback_unavailable'?'admin.plugins.entra.fallbackUnavailable':'admin.plugins.entra.freshEmailRequired';
 const {t}=useI18n(),[plugin,setPlugin]=useState<Plugin>(),[history,setHistory]=useState<History>();
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [reason,setReason]=useState(''),[review,setReview]=useState<PluginAction>();
 const active=useRef<AbortController|undefined>(undefined),generation=useRef(0),pending=useRef<{body:string;key:string}|undefined>(undefined),busy=useRef(false);
 async function load(before?:number){
  active.current?.abort();const controller=new AbortController();active.current=controller;const id=++generation.current;
  setLoading(true);setError('');setNotice('');setReview(undefined);
  try{
   const [registry,next]=await Promise.all([isIdentity?Promise.resolve(undefined):request<{plugins:Plugin[]}>('/api/admin/plugins',{signal:controller.signal}),request<History>(endpoint+(before?'?before='+before:''),{signal:controller.signal})]);
   if(id!==generation.current||controller.signal.aborted)return;
   const found=isIdentity?next.plugin:registry?.plugins.find(p=>p.id===pluginId);if(!found)throw Error('admin_plugin_missing');
   setPlugin({...found,lifecycle:next.lifecycle});setHistory(next);
  }catch(caught){if(!controller.signal.aborted&&id===generation.current){setPlugin(undefined);setHistory(undefined);setError(caught instanceof Error?caught.message:'load_failed');}}
  finally{if(!controller.signal.aborted&&id===generation.current)setLoading(false);}
 }
 useEffect(()=>{void load();return()=>{generation.current++;active.current?.abort();};},[]);
 async function save(){
  if(!plugin||!review||busy.current)return;
  busy.current=true;setSaving(true);setError('');setNotice('');
  const change=review==='install'||review==='remove'?{operation:review}:{enabled:review==='enable'};
  const body=JSON.stringify({...change,baseRevision:plugin.lifecycle.revision,pluginVersion:plugin.version,reason:reason.trim()});
  if(pending.current?.body!==body)pending.current={body,key:crypto.randomUUID()};
  active.current?.abort();const controller=new AbortController();active.current=controller;const id=++generation.current;
  try{
   const result=await request<History>(endpoint,{method:'POST',signal:controller.signal,headers:{'content-type':'application/json','idempotency-key':pending.current.key},body});
   if(controller.signal.aborted||id!==generation.current)return;
   setHistory(result);setPlugin({...result.plugin??plugin,lifecycle:result.lifecycle});setReview(undefined);setReason('');pending.current=undefined;setNotice(t('admin.plugins.saved'));
  }catch(caught){if(!controller.signal.aborted&&id===generation.current){setPlugin(undefined);setHistory(undefined);setReview(undefined);setError(caught instanceof Error?caught.message:'save_failed');}}
  finally{busy.current=false;if(!controller.signal.aborted&&id===generation.current)setSaving(false);}
 }
 const actionLabel=(action:PluginAction):TranslationKey=>action==='install'||action==='remove'?`admin.plugins.${action}`:label(action);
 const status=plugin?.lifecycle.installed?label(plugin.lifecycle.enabled?'enabled':'disabled'):'admin.plugins.notInstalled';
 const toggle=plugin?.lifecycle.enabled?'disable':'enable';
 const canToggle=plugin&&(isIdentity?(toggle==='disable'?plugin.lifecycleActions?.canDisable:plugin.lifecycleActions?.canEnable)
  :(toggle==='disable'||(plugin.dependencies.moduleEnabled&&plugin.dependencies.configured)));
 const registrationAction=plugin?.lifecycle.installed?'remove':'install';
 const canRegister=plugin&&(!isIdentity||(registrationAction==='remove'?plugin.lifecycleActions?.canRemove:plugin.lifecycleActions?.canInstall));
 function reviewAction(action:PluginAction){setNotice('');setReview(action);}
 function historyLabel(event:History['events'][number]):TranslationKey{
  if(event.operation==='install')return 'admin.plugins.installedDisabled';
  if(event.operation==='remove')return 'admin.plugins.notInstalled';
  return label(event.enabled?'enabled':'disabled');
 }
 return <section aria-label={title}>
  <header className="portal-admin-panel-heading"><h2>{title}</h2><Button disabled={loading||saving} onClick={()=>void load()}>{t('admin.plugins.refresh')}</Button></header>
  {error&&<FeedbackNotice tone="error">{t(error.startsWith('entra_')?fallbackLabel(error):error.includes('conflict')||error.includes('version_changed')||error==='admin_plugin_not_installed'?'admin.plugins.conflict':'admin.plugins.error')}</FeedbackNotice>}
  {notice&&<FeedbackNotice tone="success">{notice}</FeedbackNotice>}
  {loading&&<p role="status">{t('admin.plugins.loading')}</p>}
  {plugin&&<section className="portal-admin-panel">
   <header className="portal-admin-panel-heading"><div><p>{t(label('description'))}</p><small>{t('admin.plugins.version',{version:plugin.version})}</small></div><strong>{t(status)}</strong></header>
   <div className="portal-admin-dialog-body">
    <p>{t(!plugin.dependencies.moduleEnabled?'admin.plugins.missingModule':!plugin.dependencies.configured?label('missingConfig'):'admin.plugins.ready')}</p>
    <p>{t(label('impact'))}</p>
    {isIdentity&&plugin.lifecycle.installed&&plugin.lifecycle.enabled&&!plugin.lifecycleActions?.canDisable&&<FeedbackNotice tone="info">{t(fallbackLabel(plugin.lifecycleActions?.disableReason))}</FeedbackNotice>}
    <FormField label={t('admin.plugins.reason')} required><TextArea value={reason} maxLength={500} disabled={saving||loading} onChange={event=>setReason(event.target.value)} /></FormField>
    <div className="portal-admin-dialog-actions end">
     <Button disabled={!canRegister||!reason.trim()||loading||saving} onClick={()=>reviewAction(registrationAction)}>{t(actionLabel(registrationAction))}</Button>
     {plugin.lifecycle.installed&&<Button disabled={!canToggle||!reason.trim()||loading||saving} onClick={()=>reviewAction(toggle)}>{t(actionLabel(toggle))}</Button>}
    </div>
   </div>
  </section>}
  {history&&<section className="portal-admin-panel"><header className="portal-admin-panel-heading"><h3>{t('admin.plugins.history')}</h3></header><div className="portal-admin-dialog-body">
   {history.events.length===0?<p>{t('admin.plugins.empty')}</p>:<ol>{history.events.map(event=><li key={event.revision}><strong>{t('admin.plugins.historyItem',{revision:event.revision,state:t(historyLabel(event)),time:event.createdAt})}</strong><p>{event.reason}</p><small>{t('admin.plugins.actor',{actor:event.actorUserId})} · {t('admin.plugins.version',{version:event.pluginVersion})}</small></li>)}</ol>}
   {history.nextBefore!==null&&<Button disabled={loading||saving} onClick={()=>void load(history.nextBefore!)}>{t('admin.plugins.more')}</Button>}
  </div></section>}
 {review&&plugin&&<ModalShell ariaLabel={t('admin.plugins.review')} header={<h2>{t('admin.plugins.review')}</h2>} onClose={()=>{if(!saving)setReview(undefined);}} modalClassName="portal-admin-dialog compact" overlayClassName="portal-admin-dialog-overlay" headerClassName="portal-admin-dialog-header"><div className="portal-admin-dialog-body"><p>{t(actionLabel(review))}</p><p>{t(review==='install'?'admin.plugins.installImpact':review==='remove'?'admin.plugins.removeImpact':label('impact'))}</p><p>{reason}</p><div className="portal-admin-dialog-actions end"><Button disabled={saving} onClick={()=>setReview(undefined)}>{t('admin.plugins.cancel')}</Button><Button isLoading={saving} onClick={()=>void save()} variant="primary">{t('admin.plugins.confirm')}</Button></div></div></ModalShell>}</section>;
}
