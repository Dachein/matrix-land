import {PortalOntology} from './PortalOntology';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {dataMapClient as api,DataMapError} from '../../../../src/portal/dataMap/api';
import {isImprovementEvidenceKind,parseObjectRef,type MapPage,type MapDetail,type MapObject} from '../../../../src/shared/dataMap';
import {Button,ButtonLink} from '../../../../src/portal/components/Button';
import {PageHeading} from '../../../../src/portal/components/PageHeading';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {EmptyState} from '../../../../src/portal/components/EmptyState';
import {SelectInput,TextInput,FormField} from '../../../../src/portal/components/FormField';
import {useI18n} from '../../../../src/portal/i18n';
import {useDeliveryI18n} from '../../../../src/portal/i18n/useDeliveryI18n';
import type {ReleaseObservationInput} from '../../../../src/shared/improvementRelease';
import {portalRoutePath} from '../routing/portalRoutes';
import './dataMap.css';

export function PortalDataMap({initialRef,knowledgeEnabled=false}:{initialRef?:string;knowledgeEnabled?:boolean}={}){
 const{t}=useI18n();const[view,setView]=useState<'objects'|'models'>('objects'),[modelTarget,setModelTarget]=useState<{key:string;version?:number}>();
 return <><nav className="data-map-tabs" aria-label={t('map.title')}><Button aria-pressed={view==='objects'} onClick={()=>setView('objects')}>{t('map.title')}</Button><Button aria-pressed={view==='models'} onClick={()=>setView('models')}>{t('ontology.title')}</Button></nav><div hidden={view!=='objects'}><MapObjects active={view==='objects'} initialRef={initialRef} knowledgeEnabled={knowledgeEnabled} onOpenModel={(key,version)=>{setModelTarget({key,version});setView('models');}}/></div>{view==='models'&&<PortalOntology key={JSON.stringify(modelTarget)} initialModelKey={modelTarget?.key} initialVersion={modelTarget?.version}/>}</>;
}
function MapObjects({active,initialRef,knowledgeEnabled,onOpenModel}:{active:boolean;initialRef?:string;knowledgeEnabled:boolean;onOpenModel(key:string,version?:number):void}){
 const{t,locale}=useI18n();
 const{t:deliveryLabel}=useDeliveryI18n();
 const[parent,setParent]=useState<string>();
 const[kind,setKind]=useState(knowledgeEnabled&&initialRef?.startsWith('ml:v1:knowledge_object:')?'knowledge_object':'app'),[page,setPage]=useState<MapPage>(),[selected,setSelected]=useState(initialRef),[detail,setDetail]=useState<MapDetail>();
 const[loading,setLoading]=useState(false),[detailLoading,setDetailLoading]=useState(false),[error,setError]=useState<unknown>(),[detailError,setDetailError]=useState<unknown>();
 const[after,setAfter]=useState<string>(),[revision,setRevision]=useState(0),[input,setInput]=useState(initialRef??''),[inputError,setInputError]=useState(false);
 const epoch=useRef(0);
 const detailPane=useRef<HTMLDivElement>(null),detailHeading=useRef<HTMLHeadingElement>(null),openedInitial=useRef(false);
 const objectList=useRef<HTMLElement>(null);
 const wasActive=useRef(active);
 useEffect(()=>{if(active&&!wasActive.current)setRevision(v=>v+1);wasActive.current=active;},[active]);
 const message=(value:unknown)=>t(value instanceof DataMapError&&value.status===401?'map.error.auth':value instanceof DataMapError&&value.status===404?'map.error.missing':'map.error.general');
 useEffect(()=>{const controller=new AbortController();const version=++epoch.current;setLoading(true);setError(undefined);setPage(undefined);void api.list(kind,after,controller.signal,parent).then(data=>{if(version===epoch.current)setPage(data);}).catch(e=>{if(!controller.signal.aborted)setError(e);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[kind,after,revision,parent]);
 useEffect(()=>{setDetail(undefined);setDetailError(undefined);setDetailLoading(false);if(!selected)return;const controller=new AbortController();setDetailLoading(true);void api.detail(selected,controller.signal).then(data=>{if(!controller.signal.aborted)setDetail(data);}).catch(e=>{if(!controller.signal.aborted)setDetailError(e);}).finally(()=>{if(!controller.signal.aborted)setDetailLoading(false);});return()=>controller.abort();},[selected,revision]);
 useEffect(()=>{
  if(!initialRef||selected!==initialRef||openedInitial.current||loading||detailLoading||(!detail&&detailError===undefined))return;
  openedInitial.current=true;
  detailHeading.current?.focus({preventScroll:true});
  detailPane.current?.scrollIntoView({block:'start'});
 },[initialRef,selected,loading,detailLoading,detail,detailError]);
 function openReference(event:FormEvent){event.preventDefault();try{parseObjectRef(input.trim());setInputError(false);setSelected(input.trim());setRevision(v=>v+1);}catch{setInputError(true);}}
 const feedback=detail?.object.kind==='feedback'?detail.object:detail?.object.kind==='release_observation'?detail.neighbors.find(node=>node.kind==='feedback'):undefined;
 const outcome=(node:MapObject)=>deliveryLabel(node.status as ReleaseObservationInput['outcome']);
 const observationCaption=(node:MapObject)=>`${outcome(node)} · ${new Date(node.observedAt).toLocaleString(locale)}`;
 const kindLabel=(node:MapObject)=>node.kind==='knowledge_object'?t(node.status==='folder'?'map.knowledgeFolder':'map.knowledgeFile'):t(`map.kind.${node.kind}`);
 const nodeTitle=(node:MapObject)=>isImprovementEvidenceKind(node.kind)?`${kindLabel(node)} ${node.title}`:node.title;
 const nodeStatus=(node:MapObject)=>{
  if(node.kind==='release_observation')return outcome(node);
  if(node.kind==='improvement_verification')return t(node.status==='passed'?'map.evidencePassed':'map.evidenceFailed');
  if(node.kind==='improvement_delivery'||node.kind==='improvement_acceptance')return deliveryLabel(node.kind==='improvement_delivery'?'submitted':'accepted');
  return node.status||'—';
 };
 const evidence=detail?.improvementEvidence;
 const deliveryId=evidence&&'deliveryId' in evidence?evidence.deliveryId:undefined;
 const evidencePath=evidence&&detail ? portalRoutePath({page:'improvements',signalId:evidence.signalId,
  evidence:deliveryId?{kind:'deliveries',id:deliveryId}:{kind:'verifications',id:parseObjectRef(detail.object.ref).id}}):undefined;
 return <section className="portal-data-map" aria-labelledby="data-map-title">
  <PageHeading id="data-map-title" title={t('map.title')} eyebrow={t('map.eyebrow')} subtitle={t('map.subtitle')} actions={<Button onClick={()=>{setAfter(undefined);setRevision(v=>v+1);}}>{t('map.refresh')}</Button>}/>
  <p className="data-map-scope">{t('map.scope')}</p>
  <div className="data-map-layout">
   <aside ref={objectList}>
    <FormField label={t('map.type')}><SelectInput value={kind} onChange={e=>{setKind(e.target.value);setParent(undefined);setAfter(undefined);setSelected(undefined);}}>{(['app','ontology_model','agent','feedback','task'] as const).map(value=><option key={value} value={value}>{t(`map.kind.${value}`)}</option>)}{knowledgeEnabled&&<option value="knowledge_object">{t('map.kind.knowledge_object')}</option>}{parent&&kind.endsWith('_version')&&<option value={kind}>{t(kind==='app_version'?'map.kind.app_version':kind==='ontology_version'?'map.kind.ontology_version':'map.kind.agent_version')}</option>}</SelectInput></FormField>
    {parent&&<p className="data-map-scope"><code>{parent}</code></p>}
    {parent&&kind==='knowledge_object'&&<Button onClick={()=>{setParent(undefined);setAfter(undefined);}}>{t('map.knowledgeRoots')}</Button>}
    {loading&&<p role="status">{t('map.loading')}</p>}
    {error!==undefined&&<FeedbackNotice tone="error">{message(error)}</FeedbackNotice>}
    {page&&<><p className="data-map-scope">{t('map.pageCount',{count:page.objects.length})}</p><ul className="data-map-list">{page.objects.map(item=><li key={item.ref}><button type="button" className="data-map-row" aria-pressed={selected===item.ref} onClick={()=>setSelected(item.ref)}><strong>{item.title}</strong><span>{kindLabel(item)}</span></button></li>)}</ul>{page.objects.length===0&&<p>{t(page.nextCursor?'map.continuePage':'map.empty')}</p>}<div className="data-map-actions">{after&&<Button onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}{page.nextCursor&&<Button onClick={()=>setAfter(page.nextCursor!)}>{t('map.nextPage')}</Button>}</div></>}
    <form className="data-map-reference" onSubmit={openReference}><FormField label={t('map.openRef')}><TextInput value={input} onChange={e=>setInput(e.target.value)} placeholder="ml:v1:app:…" maxLength={600}/></FormField><Button type="submit">{t('map.open')}</Button>{inputError&&<p role="alert">{t('map.invalidRef')}</p>}</form>
   </aside>
   <div className="data-map-detail" aria-live="polite" ref={detailPane}>
    {!selected&&<EmptyState title={t('map.select')} description={t('map.selectHelp')}/>}
    {detailLoading&&<p role="status">{t('map.loading')}</p>}
    {detailError!==undefined&&<FeedbackNotice tone="error">{message(detailError)}</FeedbackNotice>}
    {detail&&<>
     <h2 ref={detailHeading} tabIndex={initialRef?-1:undefined}>{nodeTitle(detail.object)}</h2>
     {detail.object.kind==='release_observation'&&<p className="data-map-scope">{t('map.kind.release_observation')} · {observationCaption(detail.object)}</p>}
     <details className="data-map-provenance"><summary>{t('map.provenance')}</summary><dl><dt>{t('map.type')}</dt><dd>{kindLabel(detail.object)}</dd><dt>{t('map.reference')}</dt><dd><code>{detail.object.ref}</code></dd><dt>{t('map.source')}</dt><dd>{t(`map.source.${detail.object.source}`)}</dd>{detail.object.kind!=='knowledge_object'&&<><dt>{t('map.status')}</dt><dd>{nodeStatus(detail.object)}</dd></>}<dt>{t('map.observed')}</dt><dd>{new Date(detail.object.observedAt).toLocaleString(locale)}</dd></dl></details>
     {detail.incomplete&&<FeedbackNotice tone="warning">{t('map.incomplete')}</FeedbackNotice>}
     {(detail.object.kind==='app'||detail.object.kind==='agent'||detail.object.kind==='ontology_model')&&<Button onClick={()=>{setParent(detail.object.ref);setKind(detail.object.kind==='app'?'app_version':detail.object.kind==='ontology_model'?'ontology_version':'agent_version');setAfter(undefined);setSelected(undefined);}}>{t('map.browseVersions')}</Button>}
     {detail.object.kind==='app'&&<Button onClick={()=>{setParent(detail.object.ref);setKind('ontology_model');setAfter(undefined);setSelected(undefined);}}>{t('map.browseModels')}</Button>}
     {feedback&&<ButtonLink href={portalRoutePath({page:'improvements',signalId:parseObjectRef(feedback.ref).id})}>{t('map.openImprovement')}</ButtonLink>}
     {evidencePath&&<ButtonLink href={evidencePath}>{t(deliveryId?'map.openDelivery':'map.openVerification')}</ButtonLink>}
     {detail.object.kind==='improvement_verification'&&<p className="data-map-scope">{t('map.candidateVerificationScope')}</p>}
     {detail.object.kind==='knowledge_object'&&(detail.object.status==='folder'
      ? <Button disabled={parent===detail.object.ref} onClick={()=>{setKind('knowledge_object');setParent(detail.object.ref);setAfter(undefined);objectList.current?.scrollIntoView({block:'start'});}}>{t('map.browseKnowledgeFolder')}</Button>
      : <ButtonLink href={`/k/view/${encodeURIComponent(parseObjectRef(detail.object.ref).id)}`}>{t('map.openKnowledgeFile')}</ButtonLink>)}
     {detail.object.kind.startsWith('ontology_')&&<><p className="data-map-scope">{t('map.modelScope')}</p><Button onClick={()=>{const reference=parseObjectRef(detail.object.ref);onOpenModel(reference.kind==='ontology_model'?reference.id:reference.parentId!,reference.kind==='ontology_version'?Number(reference.id):undefined);}}>{t('map.openModel')}</Button></>}
     <h3>{t('map.relations')}</h3>
     {detail.edges.length>0?<>
      <figure className="data-map-graph" aria-label={t('map.graphDescription')}>
       <strong className="data-map-graph-root">{nodeTitle(detail.object)}</strong>
       <ul className="data-map-graph-neighbors">
        {detail.neighbors.slice(0,6).map(neighbor=><li key={neighbor.ref}>
         <button type="button" className="data-map-row" onClick={()=>setSelected(neighbor.ref)}>
          <strong>{nodeTitle(neighbor)}</strong><span>{isImprovementEvidenceKind(neighbor.kind)?nodeStatus(neighbor):kindLabel(neighbor)}</span>
          {neighbor.kind==='release_observation'&&<span>{observationCaption(neighbor)}</span>}
         </button>
        </li>)}
       </ul>
      </figure>
      <p className="data-map-scope">{t('map.graphHelp')}</p>
      <ul className="data-map-list">{detail.edges.map((edge,index)=>{const other=detail.neighbors.find(n=>n.ref===(edge.from===detail.object.ref?edge.to:edge.from));return other?<li key={index}><button type="button" className="data-map-row" onClick={()=>setSelected(other.ref)}><span>{edge.from===detail.object.ref?t('map.outgoing'):t('map.incoming')} · {t(`map.relation.${edge.kind}`)}</span><strong>{nodeTitle(other)}</strong>{other.kind==='release_observation'&&<span>{observationCaption(other)}</span>}<code>{other.ref}</code></button></li>:null;})}</ul>
     </>:<p>{t('map.noRelations')}</p>}
    </>}
   </div>
  </div>
 </section>;
}
