import {OntologyRecordExplorer} from './OntologyRecordExplorer';
import {useEffect,useState} from 'react';
import type {OntologyDetail,OntologyRecordPage} from '../../../../src/shared/ontology';
import {ontologyClient} from '../../../../src/portal/ontology/api';
import {ontologyRecordErrorKey} from '../../../../src/portal/ontology/recordGraph';
import {Button} from '../../../../src/portal/components/Button';
import {FormField,SelectInput} from '../../../../src/portal/components/FormField';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';
export function OntologyRecords({detail}:{detail:OntologyDetail}){
 const{t}=useI18n(),[type,setType]=useState(detail.revision.definition.types[0].key);
 return <section className="ontology-validation"><h3>{t('ontology.data.title')}</h3>{!detail.revision.definition.sourceBinding?<p>{t('ontology.data.unbound')}</p>:<>
  <p className="data-map-scope">{t('ontology.data.scope')}</p>
  <FormField label={t('ontology.typeKey')}><SelectInput value={type} onChange={e=>setType(e.target.value)}>{detail.revision.definition.types.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</SelectInput></FormField>
  <RecordPage key={type} detail={detail} typeKey={type}/>
 </>}</section>;
}
function RecordPage({detail,typeKey}:{detail:OntologyDetail;typeKey:string}){
 const{t,locale}=useI18n(),[after,setAfter]=useState<string>(),[refresh,setRefresh]=useState(0),[page,setPage]=useState<{request:string;value:OntologyRecordPage}>(),[selected,setSelected]=useState<string>(),[busy,setBusy]=useState(true),[error,setError]=useState<ReturnType<typeof ontologyRecordErrorKey>|''>('');
 const request=JSON.stringify([after,refresh]);
 const type=detail.revision.definition.types.find(v=>v.key===typeKey)!;
 useEffect(()=>{
  const c=new AbortController();setPage(undefined);setSelected(undefined);setError('');setBusy(true);
  void ontologyClient.records(detail.model.key,detail.revision.version,typeKey,after,c.signal).then(value=>{if(!c.signal.aborted)setPage({request,value});}).catch(e=>{if(!c.signal.aborted)setError(ontologyRecordErrorKey(e));}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();
 },[after,refresh,detail.model.key,detail.revision.version,typeKey]);
 const current=page?.request===request?page.value:undefined;
 const format=(value:unknown)=>value===undefined?'—':typeof value==='boolean'?t(value?'ontology.yes':'ontology.no'):Array.isArray(value)?value.join(', '):String(value);
 return <div>
  <div className="data-map-actions"><Button disabled={busy} onClick={()=>{setAfter(undefined);setRefresh(v=>v+1);}}>{t('map.refresh')}</Button>{after&&<Button disabled={busy} onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}</div>
  {busy&&<p role="status">{t('map.loading')}</p>}{error&&<FeedbackNotice tone="error">{t(error)}</FeedbackNotice>}
  {current&&<><p>{t('ontology.data.observed')}: {new Date(current.observedAt).toLocaleString(locale)}</p><p className="data-map-scope">{t('ontology.data.mappingVerified')}</p>
   {current.records.length===0?<p>{t(current.nextCursor?'map.continuePage':'ontology.data.empty')}</p>:<div className="ontology-table-wrap"><table><caption>{type.label}</caption><thead><tr>{type.properties.map(p=><th key={p.key} scope="col">{p.label}</th>)}<th scope="col">{t('ontology.data.details')}</th></tr></thead><tbody>{current.records.map(row=><tr key={String(row[type.keyProperty])}>{type.properties.map(p=><td key={p.key}><span className="ontology-cell-value">{format(row[p.key])}</span></td>)}<td><Button size="compact" onClick={()=>{setSelected(String(row[type.keyProperty]));}}>{t('ontology.data.details')}</Button></td></tr>)}</tbody></table></div>}
   {current.nextCursor&&<Button onClick={()=>setAfter(current.nextCursor!)}>{t('map.nextPage')}</Button>}
  </>}
  {selected!==undefined&&<OntologyRecordExplorer key={JSON.stringify([selected,request])} rootDetail={detail}
    typeKey={typeKey} id={selected} onClose={()=>setSelected(undefined)} onFailure={()=>setPage(undefined)}/>}
 </div>;
}
