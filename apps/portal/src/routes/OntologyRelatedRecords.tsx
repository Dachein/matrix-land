import {useEffect,useState} from 'react';
import type {OntologyDetail,OntologyRelationPage} from '../../../../src/shared/ontology';
import {ontologyClient} from '../../../../src/portal/ontology/api';
import {Button} from '../../../../src/portal/components/Button';
import {useI18n} from '../../../../src/portal/i18n';

export function OntologyRelatedRecords({detail,typeKey,id,onFailure}:{detail:OntologyDetail;typeKey:string;id:string;onFailure(error:unknown):void}){
 const {t,locale}=useI18n(),[relation,setRelation]=useState<string>(),[after,setAfter]=useState<string>(),[refresh,setRefresh]=useState(0),[page,setPage]=useState<{request:string;value:OntologyRelationPage}>(),[busy,setBusy]=useState(false);
 const relations=detail.revision.definition.relations.filter(r=>r.fromType===typeKey),request=JSON.stringify([detail.model.key,detail.revision.version,id,relation,after,refresh]);
 useEffect(()=>{
  const c=new AbortController();setPage(undefined);setBusy(false);if(!relation)return()=>c.abort();setBusy(true);
  void ontologyClient.related(detail.model.key,detail.revision.version,relation,id,after,c.signal).then(value=>{if(!c.signal.aborted)setPage({request,value});}).catch(error=>{if(!c.signal.aborted)onFailure(error);}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();
 },[detail.model.key,detail.revision.version,id,relation,after,refresh]);
 const current=page?.request===request?page.value:undefined;
 if(!relations.length)return null;
 return <section className="ontology-validation"><h4>{t('ontology.link.title')}</h4><p className="data-map-scope">{t('ontology.link.scope')}</p>
  <div className="data-map-actions">{relations.map(r=><Button key={r.key} aria-pressed={relation===r.key} onClick={()=>{setRelation(r.key);setAfter(undefined);setRefresh(v=>v+1);}}>{r.label}</Button>)}</div>
  {busy&&<p role="status">{t('map.loading')}</p>}
  {current&&<><p>{current.source.type} → {current.target.modelKey} · {t('ontology.version',{version:current.target.version})} · {current.target.type.label}</p><p>{t('ontology.data.observed')}: {new Date(current.observedAt).toLocaleString(locale)}</p>
   {current.records.length===0?<p>{t(current.nextCursor?'map.continuePage':'ontology.link.empty')}</p>:<div className="ontology-table-wrap"><table><caption>{current.target.type.label}</caption><thead><tr>{current.target.type.properties.map(p=><th key={p.key} scope="col">{p.label}</th>)}</tr></thead><tbody>{current.records.map(row=><tr key={String(row[current.target.type.keyProperty])}>{current.target.type.properties.map(p=><td key={p.key}><span className="ontology-cell-value">{row[p.key]===undefined?'—':Array.isArray(row[p.key])?(row[p.key] as unknown[]).join(', '):typeof row[p.key]==='boolean'?t(row[p.key]?'ontology.yes':'ontology.no'):String(row[p.key])}</span></td>)}</tr>)}</tbody></table></div>}
   <div className="data-map-actions"><Button onClick={()=>{setAfter(undefined);setRefresh(v=>v+1);}}>{t('map.refresh')}</Button>{current.nextCursor&&<Button onClick={()=>setAfter(current.nextCursor!)}>{t('map.nextPage')}</Button>}</div>
  </>}
 </section>;
}
