import {useEffect,useState} from 'react';
import type {OntologyDefinition,OntologyDetail,OntologyPage} from '../../../../src/shared/ontology';
import {ontologyClient} from '../../../../src/portal/ontology/api';
import {FormField,TextInput,SelectInput} from '../../../../src/portal/components/FormField';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';
type Relation=OntologyDefinition['relations'][number];
export function OntologyRelationTarget({relation,types,onChange}:{relation:Relation;types:OntologyDefinition['types'];onChange(change:Partial<Relation>):void}){
 const external=relation.targetModel!==undefined;
 const {t}=useI18n(),[after,setAfter]=useState<string>(),[page,setPage]=useState<OntologyPage>(),[detail,setDetail]=useState<{request:string;value:OntologyDetail}>(),[error,setError]=useState(false),[listError,setListError]=useState(false);
 const request=JSON.stringify(relation.targetModel??null);
 useEffect(()=>{const c=new AbortController();setPage(undefined);setListError(false);if(external)void ontologyClient.list(after,c.signal).then(v=>{if(!c.signal.aborted)setPage(v);}).catch(()=>{if(!c.signal.aborted)setListError(true);});return()=>c.abort();},[external,after]);
 useEffect(()=>{const c=new AbortController();setDetail(undefined);setError(false);if(external&&relation.targetModel?.key)void ontologyClient.detail(relation.targetModel.key,relation.targetModel.version,undefined,c.signal).then(value=>{if(!c.signal.aborted)setDetail({request,value});}).catch(()=>{if(!c.signal.aborted)setError(true);});return()=>c.abort();},[external,request]);
 const current=detail?.request===request?detail.value:undefined;
 const targetTypes=external?current?.revision.definition.types??[]:types;
 return <>
  <FormField label={t('ontology.link.targetModel')}><SelectInput value={external?'external':'local'} onChange={e=>{const next=e.target.value==='external';onChange({targetModel:next?{key:'',version:1}:undefined,toType:next?'':types[0].key});}}><option value="local">{t('ontology.link.sameModel')}</option><option value="external">{t('ontology.link.otherModel')}</option></SelectInput></FormField>
  {external&&<>
   <FormField label={t('ontology.link.targetModel')}><SelectInput value={relation.targetModel?.key??''} onChange={e=>onChange({targetModel:{key:e.target.value,version:page?.models.find(m=>m.key===e.target.value)?.version??1},toType:''})} required><option value="">{t('ontology.link.chooseModel')}</option>{relation.targetModel?.key&&!page?.models.some(m=>m.key===relation.targetModel!.key)&&<option value={relation.targetModel.key}>{relation.targetModel.key}</option>}{page?.models.map(m=><option key={m.key} value={m.key}>{m.label} · {m.key}</option>)}</SelectInput></FormField>
   <FormField label={t('ontology.link.targetVersion')}><TextInput type="number" min={1} max={100000} value={relation.targetModel?.version??1} onChange={e=>onChange({targetModel:{key:relation.targetModel?.key??'',version:Number(e.target.value)}})} required/></FormField>
   <div className="data-map-actions">{after&&<Button onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}{page?.nextCursor&&<Button onClick={()=>setAfter(page.nextCursor!)}>{t('map.nextPage')}</Button>}</div>
   {(error||listError)&&<FeedbackNotice tone="error">{t('ontology.link.targetError')}</FeedbackNotice>}
   <p className="data-map-scope">{t('ontology.link.pinHelp')}</p>
  </>}
  <FormField label={t('ontology.toType')}><SelectInput value={relation.toType} onChange={e=>onChange({toType:e.target.value})} required disabled={external&&!current}><option value="">{t('ontology.link.chooseType')}</option>{relation.toType&&!targetTypes.some(v=>v.key===relation.toType)&&<option value={relation.toType}>{relation.toType}</option>}{targetTypes.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</SelectInput></FormField>
 </>;
}
