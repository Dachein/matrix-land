import {useEffect,useRef,useState} from 'react';
import {PageHeading} from '../../../../src/portal/components/PageHeading';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,TextArea} from '../../../../src/portal/components/FormField';
import {ModalShell} from '../../../../src/portal/components/ModalShell';
import {useI18n} from '../../../../src/portal/i18n';
import type {PortalCatalog} from '../../../../src/shared/types';
import '../styles/admin.css';
import '../styles/admin-operations.css';

type Lifecycle={enabled:boolean;revision:number;updatedAt:string|null};
type Plugin={id:string;version:string;lifecycle:Lifecycle;dependencies:{moduleEnabled:boolean;configured:boolean}};
type History={lifecycle:Lifecycle;events:{revision:number;enabled:boolean;reason:string;createdAt:string;actorUserId:string;pluginVersion:string}[];nextBefore:number|null};
const endpoint='/api/admin/plugins/litellm/lifecycle';
async function request<T>(url:string,init:RequestInit):Promise<T>{
 const response=await fetch(url,init);const body=await response.json();if(!response.ok)throw new Error(body.error??'admin_plugin_request_failed');return body as T;
}
export function PortalAdminPlugins({catalog}:{catalog:PortalCatalog}) {
 const {t}=useI18n();
 if(catalog.currentUser.role!=='admin')return <FeedbackNotice tone="error">{t('portal.admin.accessDenied')}</FeedbackNotice>;
 return <PluginControls key={catalog.currentUser.id+catalog.currentUser.role}/>;
}
function PluginControls(){
 const {t}=useI18n(),[plugin,setPlugin]=useState<Plugin>(),[history,setHistory]=useState<History>();
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [reason,setReason]=useState(''),[review,setReview]=useState(false);
 const active=useRef<AbortController|undefined>(undefined),generation=useRef(0),pending=useRef<{body:string;key:string}|undefined>(undefined),busy=useRef(false);
 async function load(before?:number){
  active.current?.abort();const controller=new AbortController();active.current=controller;const id=++generation.current;
  setLoading(true);setError('');setNotice('');setReview(false);
  try{
   const [registry,next]=await Promise.all([request<{plugins:Plugin[]}>('/api/admin/plugins',{signal:controller.signal}),request<History>(endpoint+(before?'?before='+before:''),{signal:controller.signal})]);
   if(id!==generation.current||controller.signal.aborted)return;
   const found=registry.plugins.find(p=>p.id==='litellm');if(!found)throw Error('admin_plugin_missing');
   setPlugin({...found,lifecycle:next.lifecycle});setHistory(next);
  }catch(caught){if(!controller.signal.aborted&&id===generation.current){setPlugin(undefined);setHistory(undefined);setError(caught instanceof Error?caught.message:'load_failed');}}
  finally{if(!controller.signal.aborted&&id===generation.current)setLoading(false);}
 }
 useEffect(()=>{void load();return()=>{generation.current++;active.current?.abort();};},[]);
 async function save(){
  if(!plugin||busy.current)return;
  busy.current=true;setSaving(true);setError('');setNotice('');
  const body=JSON.stringify({enabled:!plugin.lifecycle.enabled,baseRevision:plugin.lifecycle.revision,pluginVersion:plugin.version,reason:reason.trim()});
  if(pending.current?.body!==body)pending.current={body,key:crypto.randomUUID()};
  active.current?.abort();const controller=new AbortController();active.current=controller;const id=++generation.current;
  try{
   const result=await request<History>(endpoint,{method:'POST',signal:controller.signal,headers:{'content-type':'application/json','idempotency-key':pending.current.key},body});
   if(controller.signal.aborted||id!==generation.current)return;
   setHistory(result);setPlugin({...plugin,lifecycle:result.lifecycle});setReview(false);setReason('');pending.current=undefined;setNotice(t('admin.plugins.saved'));
  }catch(caught){if(!controller.signal.aborted&&id===generation.current){setPlugin(undefined);setHistory(undefined);setReview(false);setError(caught instanceof Error?caught.message:'save_failed');}}
  finally{busy.current=false;if(!controller.signal.aborted&&id===generation.current)setSaving(false);}
 }
 const status=plugin?.lifecycle.enabled?'admin.plugins.enabled':'admin.plugins.disabled';
 const canChange=plugin&&(plugin.lifecycle.enabled||(plugin.dependencies.moduleEnabled&&plugin.dependencies.configured));
 return <div className="portal-workspace-inner portal-admin-workspace"><section className="portal-page portal-admin-operations-page">
  <PageHeading id="admin-plugins-title" title={t('admin.plugins.title')} actions={<Button disabled={loading||saving} onClick={()=>void load()}>{t('admin.plugins.refresh')}</Button>}><p>{t('admin.plugins.subtitle')}</p></PageHeading>
  {error&&<FeedbackNotice tone="error">{t(error.includes('conflict')||error.includes('version_changed')?'admin.plugins.conflict':'admin.plugins.error')}</FeedbackNotice>}
  {notice&&<FeedbackNotice tone="success">{notice}</FeedbackNotice>}
  {loading&&<p role="status">{t('admin.plugins.loading')}</p>}
  {plugin&&<section className="portal-admin-panel">
   <header className="portal-admin-panel-heading"><div><h2>LiteLLM</h2><p>{t('admin.plugins.description')}</p><small>{t('admin.plugins.version',{version:plugin.version})}</small></div><strong>{t(status)}</strong></header>
   <div className="portal-admin-dialog-body">
    <p>{t(!plugin.dependencies.moduleEnabled?'admin.plugins.missingModule':!plugin.dependencies.configured?'admin.plugins.missingConfig':'admin.plugins.ready')}</p>
    <p>{t('admin.plugins.impact')}</p>
    <FormField label={t('admin.plugins.reason')} required><TextArea value={reason} maxLength={500} disabled={saving||loading} onChange={event=>setReason(event.target.value)} /></FormField>
    <div className="portal-admin-dialog-actions end"><Button disabled={!canChange||!reason.trim()||loading||saving} onClick={()=>{setNotice('');setReview(true);}}>{t(plugin.lifecycle.enabled?'admin.plugins.disable':'admin.plugins.enable')}</Button></div>
   </div>
  </section>}
  {history&&<section className="portal-admin-panel"><header className="portal-admin-panel-heading"><h2>{t('admin.plugins.history')}</h2></header><div className="portal-admin-dialog-body">
   {history.events.length===0?<p>{t('admin.plugins.empty')}</p>:<ol>{history.events.map(event=><li key={event.revision}><strong>{t('admin.plugins.historyItem',{revision:event.revision,state:t(event.enabled?'admin.plugins.enabled':'admin.plugins.disabled'),time:event.createdAt})}</strong><p>{event.reason}</p><small>{t('admin.plugins.actor',{actor:event.actorUserId})} · {t('admin.plugins.version',{version:event.pluginVersion})}</small></li>)}</ol>}
   {history.nextBefore!==null&&<Button disabled={loading||saving} onClick={()=>void load(history.nextBefore!)}>{t('admin.plugins.more')}</Button>}
  </div></section>}
 </section>{review&&plugin&&<ModalShell ariaLabel={t('admin.plugins.review')} header={<h2>{t('admin.plugins.review')}</h2>} onClose={()=>{if(!saving)setReview(false);}} modalClassName="portal-admin-dialog compact" overlayClassName="portal-admin-dialog-overlay" headerClassName="portal-admin-dialog-header"><div className="portal-admin-dialog-body"><p>{t(plugin.lifecycle.enabled?'admin.plugins.disable':'admin.plugins.enable')}</p><p>{t('admin.plugins.impact')}</p><p>{reason}</p><div className="portal-admin-dialog-actions end"><Button disabled={saving} onClick={()=>setReview(false)}>{t('admin.plugins.cancel')}</Button><Button isLoading={saving} onClick={()=>void save()} variant="primary">{t('admin.plugins.confirm')}</Button></div></div></ModalShell>}</div>;
}
