import {PortalOntology} from './PortalOntology';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {dataMapClient as api,DataMapError} from '../../../../src/portal/dataMap/api';
import {parseObjectRef,type MapPage,type MapDetail} from '../../../../src/shared/dataMap';
import {Button} from '../../../../src/portal/components/Button';
import {PageHeading} from '../../../../src/portal/components/PageHeading';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {EmptyState} from '../../../../src/portal/components/EmptyState';
import {SelectInput,TextInput,FormField} from '../../../../src/portal/components/FormField';
import {useI18n} from '../../../../src/portal/i18n';
import './dataMap.css';

export function PortalDataMap(){
 const{t}=useI18n();const[view,setView]=useState<'objects'|'models'>('objects'),[modelTarget,setModelTarget]=useState<{key:string;version?:number}>();
 return <><nav className="data-map-tabs" aria-label={t('map.title')}><Button aria-pressed={view==='objects'} onClick={()=>setView('objects')}>{t('map.title')}</Button><Button aria-pressed={view==='models'} onClick={()=>setView('models')}>{t('ontology.title')}</Button></nav><div hidden={view!=='objects'}><MapObjects active={view==='objects'} onOpenModel={(key,version)=>{setModelTarget({key,version});setView('models');}}/></div>{view==='models'&&<PortalOntology key={JSON.stringify(modelTarget)} initialModelKey={modelTarget?.key} initialVersion={modelTarget?.version}/>}</>;
}
function MapObjects({active,onOpenModel}:{active:boolean;onOpenModel(key:string,version?:number):void}){
 const{t,locale}=useI18n();
 const[parent,setParent]=useState<string>();
 const[kind,setKind]=useState('app'),[page,setPage]=useState<MapPage>(),[selected,setSelected]=useState<string>(),[detail,setDetail]=useState<MapDetail>();
 const[loading,setLoading]=useState(false),[detailLoading,setDetailLoading]=useState(false),[error,setError]=useState<unknown>(),[detailError,setDetailError]=useState<unknown>();
 const[after,setAfter]=useState<string>(),[revision,setRevision]=useState(0),[input,setInput]=useState(''),[inputError,setInputError]=useState(false);
 const epoch=useRef(0);
 useEffect(()=>{if(active)setRevision(v=>v+1);},[active]);
 const message=(value:unknown)=>t(value instanceof DataMapError&&value.status===401?'map.error.auth':value instanceof DataMapError&&value.status===404?'map.error.missing':'map.error.general');
 useEffect(()=>{const controller=new AbortController();const version=++epoch.current;setLoading(true);setError(undefined);setPage(undefined);void api.list(kind,after,controller.signal,parent).then(data=>{if(version===epoch.current)setPage(data);}).catch(e=>{if(!controller.signal.aborted)setError(e);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[kind,after,revision,parent]);
 useEffect(()=>{setDetail(undefined);setDetailError(undefined);setDetailLoading(false);if(!selected)return;const controller=new AbortController();setDetailLoading(true);void api.detail(selected,controller.signal).then(data=>{if(!controller.signal.aborted)setDetail(data);}).catch(e=>{if(!controller.signal.aborted)setDetailError(e);}).finally(()=>{if(!controller.signal.aborted)setDetailLoading(false);});return()=>controller.abort();},[selected,revision]);
 function openReference(event:FormEvent){event.preventDefault();try{parseObjectRef(input.trim());setInputError(false);setSelected(input.trim());setRevision(v=>v+1);}catch{setInputError(true);}}
 return <section className="portal-data-map" aria-labelledby="data-map-title">
  <PageHeading id="data-map-title" title={t('map.title')} eyebrow={t('map.eyebrow')} subtitle={t('map.subtitle')} actions={<Button onClick={()=>{setAfter(undefined);setRevision(v=>v+1);}}>{t('map.refresh')}</Button>}/>
  <p className="data-map-scope">{t('map.scope')}</p>
  <div className="data-map-layout">
   <aside>
    <FormField label={t('map.type')}><SelectInput value={kind} onChange={e=>{setKind(e.target.value);setParent(undefined);setAfter(undefined);setSelected(undefined);}}>{(['app','ontology_model','agent','feedback','task'] as const).map(value=><option key={value} value={value}>{t(`map.kind.${value}`)}</option>)}{parent&&kind.endsWith('_version')&&<option value={kind}>{t(kind==='app_version'?'map.kind.app_version':kind==='ontology_version'?'map.kind.ontology_version':'map.kind.agent_version')}</option>}</SelectInput></FormField>
    {parent&&<p className="data-map-scope"><code>{parent}</code></p>}
    {loading&&<p role="status">{t('map.loading')}</p>}
    {error!==undefined&&<FeedbackNotice tone="error">{message(error)}</FeedbackNotice>}
    {page&&<><p className="data-map-scope">{t('map.pageCount',{count:page.objects.length})}</p><ul className="data-map-list">{page.objects.map(item=><li key={item.ref}><button type="button" className="data-map-row" aria-pressed={selected===item.ref} onClick={()=>setSelected(item.ref)}><strong>{item.title}</strong><span>{t(`map.kind.${item.kind}`)}</span></button></li>)}</ul>{page.objects.length===0&&<p>{t(page.nextCursor?'map.continuePage':'map.empty')}</p>}<div className="data-map-actions">{after&&<Button onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}{page.nextCursor&&<Button onClick={()=>setAfter(page.nextCursor!)}>{t('map.nextPage')}</Button>}</div></>}
    <form className="data-map-reference" onSubmit={openReference}><FormField label={t('map.openRef')}><TextInput value={input} onChange={e=>setInput(e.target.value)} placeholder="ml:v1:app:…" maxLength={600}/></FormField><Button type="submit">{t('map.open')}</Button>{inputError&&<p role="alert">{t('map.invalidRef')}</p>}</form>
   </aside>
   <div className="data-map-detail" aria-live="polite">
    {!selected&&<EmptyState title={t('map.select')} description={t('map.selectHelp')}/>}
    {detailLoading&&<p role="status">{t('map.loading')}</p>}
    {detailError!==undefined&&<FeedbackNotice tone="error">{message(detailError)}</FeedbackNotice>}
    {detail&&<>
     <h2>{detail.object.title}</h2>
     <details className="data-map-provenance"><summary>{t('map.provenance')}</summary><dl><dt>{t('map.type')}</dt><dd>{t(`map.kind.${detail.object.kind}`)}</dd><dt>{t('map.reference')}</dt><dd><code>{detail.object.ref}</code></dd><dt>{t('map.source')}</dt><dd>{t(`map.source.${detail.object.source}`)}</dd><dt>{t('map.status')}</dt><dd>{detail.object.status||'—'}</dd><dt>{t('map.observed')}</dt><dd>{new Date(detail.object.observedAt).toLocaleString(locale)}</dd></dl></details>
     {detail.incomplete&&<FeedbackNotice tone="warning">{t('map.incomplete')}</FeedbackNotice>}
     {(detail.object.kind==='app'||detail.object.kind==='agent'||detail.object.kind==='ontology_model')&&<Button onClick={()=>{setParent(detail.object.ref);setKind(detail.object.kind==='app'?'app_version':detail.object.kind==='ontology_model'?'ontology_version':'agent_version');setAfter(undefined);setSelected(undefined);}}>{t('map.browseVersions')}</Button>}
     {detail.object.kind==='app'&&<Button onClick={()=>{setParent(detail.object.ref);setKind('ontology_model');setAfter(undefined);setSelected(undefined);}}>{t('map.browseModels')}</Button>}
     {detail.object.kind.startsWith('ontology_')&&<><p className="data-map-scope">{t('map.modelScope')}</p><Button onClick={()=>{const reference=parseObjectRef(detail.object.ref);onOpenModel(reference.kind==='ontology_model'?reference.id:reference.parentId!,reference.kind==='ontology_version'?Number(reference.id):undefined);}}>{t('map.openModel')}</Button></>}
     <h3>{t('map.relations')}</h3>
     {detail.edges.length>0?<>
      <svg className="data-map-graph" viewBox={`0 0 720 ${Math.max(140,detail.neighbors.slice(0,6).length*90)}`} role="group" aria-label={t('map.graphDescription')}>
       {detail.neighbors.slice(0,6).map((neighbor,index)=><g key={neighbor.ref} data-map-node="true" role="button" tabIndex={0} aria-label={neighbor.title} onClick={()=>setSelected(neighbor.ref)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setSelected(neighbor.ref);}}}><path d={`M 230 ${Math.max(140,detail.neighbors.slice(0,6).length*90)/2} C 330 ${Math.max(140,detail.neighbors.slice(0,6).length*90)/2}, 330 ${index*90+45}, 400 ${index*90+45}`}/><rect x="400" y={index*90+15} width="310" height="60"/><line className="data-map-node-focus" x1="400" x2="710" y1={index*90+75} y2={index*90+75}/><text x="414" y={index*90+40}>{neighbor.title.length>26?neighbor.title.slice(0,26)+'…':neighbor.title}</text><text className="data-map-graph-kind" x="414" y={index*90+60}>{t(`map.kind.${neighbor.kind}`)}</text></g>)}
       <rect className="data-map-graph-root" x="0" y={Math.max(140,detail.neighbors.slice(0,6).length*90)/2-35} width="230" height="70"/><text x="14" y={Math.max(140,detail.neighbors.slice(0,6).length*90)/2}>{detail.object.title.length>20?detail.object.title.slice(0,20)+'…':detail.object.title}</text>
      </svg>
      <p className="data-map-scope">{t('map.graphHelp')}</p>
      <ul className="data-map-list">{detail.edges.map((edge,index)=>{const other=detail.neighbors.find(n=>n.ref===(edge.from===detail.object.ref?edge.to:edge.from));return other?<li key={index}><button type="button" className="data-map-row" onClick={()=>setSelected(other.ref)}><span>{edge.from===detail.object.ref?t('map.outgoing'):t('map.incoming')} · {t(`map.relation.${edge.kind}`)}</span><strong>{other.title}</strong><code>{other.ref}</code></button></li>:null;})}</ul>
     </>:<p>{t('map.noRelations')}</p>}
    </>}
   </div>
  </div>
 </section>;
}
