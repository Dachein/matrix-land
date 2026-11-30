import { useEffect, useRef, useState } from 'react';
import type { OntologyIncomingPage, OntologyReferrerPage } from '../../../../src/shared/ontology';
import { ontologyClient, OntologyError } from '../../../../src/portal/ontology/api';
import { followReferringRecord, matchesRecordAnchor, type RecordCoordinate } from '../../../../src/portal/ontology/recordGraph';
import { Button } from '../../../../src/portal/components/Button';
import { FormField, SelectInput } from '../../../../src/portal/components/FormField';
import { useI18n } from '../../../../src/portal/i18n';

export function OntologyIncomingRecords({anchor,onOpen,onFailure}:{
 anchor:RecordCoordinate;onOpen(coordinate:RecordCoordinate):void;onFailure(error:unknown):void
}) {
 const {t,locale}=useI18n();
 const [opened,setOpened]=useState(false);
 const [after,setAfter]=useState<string>();
 const [incoming,setIncoming]=useState<{after:string|undefined;page:OntologyIncomingPage}>();
 const [choice,setChoice]=useState('');
 const [position,setPosition]=useState<string>();
 const [scan,setScan]=useState<{key:string;page:OntologyReferrerPage}>();
 const [following,setFollowing]=useState(false);
 const followRequest=useRef<AbortController|undefined>(undefined);
 const failure=useRef(onFailure);
 failure.current=onFailure;

 const candidates=incoming?.after===after?incoming?.page:undefined;
 const options=(candidates?[...(candidates.local?[candidates.local]:[]),...candidates.dependents]:[]).flatMap(model=>
  model.relations.map(relation=>({coordinate:{modelKey:model.modelKey,version:model.version,relation:relation.key},
   value:JSON.stringify([model.modelKey,model.version,relation.key]),label:`${relation.label} · ${model.label} · ${t('ontology.version',{version:model.version})}`})));
 const selected=options.find(option=>option.value===choice)?.coordinate;
 const sourceKey=selected?.modelKey,sourceVersion=selected?.version,relation=selected?.relation;
 const scanKey=JSON.stringify([choice,position]);
 const results=scan?.key===scanKey?scan.page:undefined;

 useEffect(()=>{
  if(!opened)return;
  const controller=new AbortController();
  void ontologyClient.incoming(anchor.modelKey,anchor.version,anchor.typeKey,anchor.id,after,controller.signal).then(page=>{
   if(controller.signal.aborted)return;
   if(!matchesRecordAnchor(page.anchor,anchor))throw new OntologyError(409,'ontology_relationship_changed');
   setIncoming({after,page});
  }).catch(error=>{if(!controller.signal.aborted)failure.current(error);});
  return ()=>controller.abort();
 },[opened,anchor,after]);

 useEffect(()=>{
  if(!sourceKey||!sourceVersion||!relation)return;
  const controller=new AbortController();
  void ontologyClient.referrers(anchor.modelKey,anchor.version,anchor.typeKey,anchor.id,{modelKey:sourceKey,version:sourceVersion,relation},position,controller.signal)
   .then(page=>{
    if(controller.signal.aborted)return;
    if(!matchesRecordAnchor(page.anchor,anchor)||page.referrer.modelKey!==sourceKey||page.referrer.version!==sourceVersion||page.relationKey!==relation){
     throw new OntologyError(409,'ontology_relationship_changed');
    }
    setScan({key:scanKey,page});
   }).catch(error=>{if(!controller.signal.aborted)failure.current(error);});
  return ()=>{controller.abort();followRequest.current?.abort();};
 },[anchor,sourceKey,sourceVersion,relation,position,scanKey]);

 function changeCandidatePage(cursor?:string) {
  setAfter(cursor);setChoice('');setPosition(undefined);setScan(undefined);
 }
 async function follow(id:string) {
  if(!results||!selected||followRequest.current)return;
  const controller=new AbortController();
  followRequest.current=controller;
  setFollowing(true);
  try {
   const confirmed=await ontologyClient.referrers(anchor.modelKey,anchor.version,anchor.typeKey,anchor.id,selected,position,controller.signal);
   if(!controller.signal.aborted)onOpen(followReferringRecord(confirmed,anchor,selected.relation,results.referrer,id));
  } catch(error) {
   if(!controller.signal.aborted)failure.current(error);
  } finally {
   followRequest.current=undefined;
   if(!controller.signal.aborted)setFollowing(false);
  }
 }

 return <section className="ontology-validation" aria-label={t('ontology.incoming.title')}>
  <h4>{t('ontology.incoming.title')}</h4>
  {!opened&&<div className="data-map-actions"><Button onClick={()=>setOpened(true)}>{t('ontology.incoming.discover')}</Button></div>}
  {opened&&!candidates&&<p role="status">{t('map.loading')}</p>}
  {candidates&&<>
   <p className="data-map-scope">{t('ontology.incoming.scope')}</p>
   {options.length?<FormField label={t('ontology.incoming.choose')}><SelectInput value={choice} disabled={following}
    onChange={event=>{setChoice(event.target.value);setPosition(undefined);setScan(undefined);}}>
    <option value="">{t('ontology.incoming.chooseOption')}</option>
    {options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
   </SelectInput></FormField>:<p>{t(candidates.nextCursor?'map.continuePage':'ontology.incoming.noOptions')}</p>}
   <div className="data-map-actions">
    {after&&<Button disabled={following} onClick={()=>changeCandidatePage()}>{t('map.firstPage')}</Button>}
    {candidates.nextCursor&&<Button disabled={following} onClick={()=>changeCandidatePage(candidates.nextCursor!)}>{t('ontology.incoming.nextRelations')}</Button>}
   </div>
  </>}
  {selected&&(!results||following)&&<p role="status">{t('map.loading')}</p>}
  {results&&!following&&<>
   {results.records.length>0?<figure className="ontology-record-graph">
    <figcaption>{results.referrer.type.label}</figcaption>
    <ul className="ontology-graph-targets">{results.records.map(row=>{
     const id=String(row[results.referrer.type.keyProperty]);
     return <li key={id}><button type="button" className="data-map-row" onClick={()=>void follow(id)}><strong>{id}</strong><span>{t('ontology.graph.open')}</span></button></li>;
    })}</ul>
   </figure>:<p>{t(results.nextCursor?'ontology.incoming.continueRecords':'ontology.incoming.noMatches')}</p>}
   <p>{t('ontology.data.observed')}: {new Date(results.observedAt).toLocaleString(locale)}</p>
   <div className="data-map-actions">
    {position&&<Button onClick={()=>{setPosition(undefined);setScan(undefined);}}>{t('map.firstPage')}</Button>}
    {results.nextCursor&&<Button onClick={()=>setPosition(results.nextCursor!)}>{t('ontology.incoming.nextRecords')}</Button>}
   </div>
  </>}
 </section>;
}
