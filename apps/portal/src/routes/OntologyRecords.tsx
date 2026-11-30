import {OntologyRelatedRecords} from './OntologyRelatedRecords';
import {useEffect,useState} from 'react';
import type {OntologyDetail,OntologyRecordPage,OntologyRecordDetail} from '../../../../src/shared/ontology';
import {ontologyClient,OntologyError} from '../../../../src/portal/ontology/api';
import {Button} from '../../../../src/portal/components/Button';
import {FormField,SelectInput} from '../../../../src/portal/components/FormField';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';
const errorKey=(e:unknown)=>e instanceof OntologyError&&e.code==='ontology_source_version_changed'?'ontology.data.versionError':e instanceof OntologyError&&[401,403,404].includes(e.status)?'ontology.data.accessError':'ontology.data.readError';
export function OntologyRecords({detail}:{detail:OntologyDetail}){
 const{t}=useI18n(),[type,setType]=useState(detail.revision.definition.types[0].key);
 return <section className="ontology-validation"><h3>{t('ontology.data.title')}</h3>{!detail.revision.definition.sourceBinding?<p>{t('ontology.data.unbound')}</p>:<>
  <p className="data-map-scope">{t('ontology.data.scope')}</p>
  <FormField label={t('ontology.typeKey')}><SelectInput value={type} onChange={e=>setType(e.target.value)}>{detail.revision.definition.types.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</SelectInput></FormField>
  <RecordPage key={type} detail={detail} typeKey={type}/>
 </>}</section>;
}
function RecordPage({detail,typeKey}:{detail:OntologyDetail;typeKey:string}){
 const{t,locale}=useI18n(),[after,setAfter]=useState<string>(),[refresh,setRefresh]=useState(0),[page,setPage]=useState<{request:string;value:OntologyRecordPage}>(),[selected,setSelected]=useState<string>(),[record,setRecord]=useState<{request:string;value:OntologyRecordDetail}>(),[busy,setBusy]=useState(true),[recordBusy,setRecordBusy]=useState(false),[error,setError]=useState<ReturnType<typeof errorKey>|''>(''),[recordError,setRecordError]=useState<ReturnType<typeof errorKey>|''>('');
 const request=JSON.stringify([after,refresh]),recordRequest=JSON.stringify([selected,request]);
 const type=detail.revision.definition.types.find(v=>v.key===typeKey)!;
 useEffect(()=>{
  const c=new AbortController();setPage(undefined);setSelected(undefined);setError('');setBusy(true);
  void ontologyClient.records(detail.model.key,detail.revision.version,typeKey,after,c.signal).then(value=>{if(!c.signal.aborted)setPage({request,value});}).catch(e=>{if(!c.signal.aborted)setError(errorKey(e));}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();
 },[after,refresh,detail.model.key,detail.revision.version,typeKey]);
 useEffect(()=>{
  const c=new AbortController();setRecord(undefined);setRecordError('');setRecordBusy(false);if(selected===undefined)return()=>c.abort();setRecordBusy(true);
  void ontologyClient.record(detail.model.key,detail.revision.version,typeKey,selected,c.signal).then(value=>{if(!c.signal.aborted)setRecord({request:recordRequest,value});}).catch(e=>{if(!c.signal.aborted){setRecordError(errorKey(e));setPage(undefined);}}).finally(()=>{if(!c.signal.aborted)setRecordBusy(false);});return()=>c.abort();
 },[selected,request,detail.model.key,detail.revision.version,typeKey]);
 const current=page?.request===request?page.value:undefined,currentRecord=record?.request===recordRequest?record.value:undefined;
 const format=(value:unknown)=>value===undefined?'—':typeof value==='boolean'?t(value?'ontology.yes':'ontology.no'):Array.isArray(value)?value.join(', '):String(value);
 return <div>
  <div className="data-map-actions"><Button disabled={busy} onClick={()=>{setAfter(undefined);setRefresh(v=>v+1);}}>{t('map.refresh')}</Button>{after&&<Button disabled={busy} onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}</div>
  {busy&&<p role="status">{t('map.loading')}</p>}{error&&<FeedbackNotice tone="error">{t(error)}</FeedbackNotice>}
  {current&&<><p>{t('ontology.data.observed')}: {new Date(current.observedAt).toLocaleString(locale)}</p><p className="data-map-scope">{t('ontology.data.mappingVerified')}</p>
   {current.records.length===0?<p>{t(current.nextCursor?'map.continuePage':'ontology.data.empty')}</p>:<div className="ontology-table-wrap"><table><caption>{type.label}</caption><thead><tr>{type.properties.map(p=><th key={p.key} scope="col">{p.label}</th>)}<th scope="col">{t('ontology.data.details')}</th></tr></thead><tbody>{current.records.map(row=><tr key={String(row[type.keyProperty])}>{type.properties.map(p=><td key={p.key}><span className="ontology-cell-value">{format(row[p.key])}</span></td>)}<td><Button size="compact" onClick={()=>{setSelected(String(row[type.keyProperty]));}}>{t('ontology.data.details')}</Button></td></tr>)}</tbody></table></div>}
   {current.nextCursor&&<Button onClick={()=>setAfter(current.nextCursor!)}>{t('map.nextPage')}</Button>}
  </>}
  {recordBusy&&<p role="status">{t('map.loading')}</p>}{recordError&&<FeedbackNotice tone="error">{t(recordError)}</FeedbackNotice>}
  {currentRecord&&<section className="ontology-contract"><h4>{t('ontology.data.details')}</h4><p>{t('ontology.data.observed')}: {new Date(currentRecord.observedAt).toLocaleString(locale)}</p><dl>{type.properties.map(p=><div key={p.key}><dt>{p.label}</dt><dd className="ontology-record-value">{format(currentRecord.record[p.key])}</dd></div>)}</dl><OntologyRelatedRecords key={recordRequest} detail={detail} typeKey={typeKey} id={selected!} onFailure={e=>{setRecordError(errorKey(e));setRecord(undefined);setPage(undefined);}}/><Button onClick={()=>setSelected(undefined)}>{t('ontology.data.close')}</Button></section>}
 </div>;
}
