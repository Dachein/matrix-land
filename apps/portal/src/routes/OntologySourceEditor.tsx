import {useEffect,useState} from 'react';
import type {OntologyDefinition,OntologySourceCatalog} from '../../../../src/shared/ontology';
import {ontologyClient} from '../../../../src/portal/ontology/api';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';

export function OntologySourceEditor({draft,onChange}:{draft:OntologyDefinition;onChange(value:Partial<OntologyDefinition>):void}){
 const{t}=useI18n(),[refresh,setRefresh]=useState(0),[catalog,setCatalog]=useState<OntologySourceCatalog>(),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 useEffect(()=>{
  const c=new AbortController();setCatalog(undefined);setError(false);if(!refresh)return()=>c.abort();
  setBusy(true);void ontologyClient.catalog(draft.sourceAppRef,c.signal).then(value=>{if(!c.signal.aborted)setCatalog(value);}).catch(()=>{if(!c.signal.aborted)setError(true);}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();
 },[draft.sourceAppRef,refresh]);
 return <section className="ontology-contract">
  <h3>{t('ontology.data.sourceTitle')}</h3><p>{t('ontology.data.sourceHelp')}</p>
  {draft.sourceBinding&&<p>{t('ontology.data.boundVersion')}: <code>{draft.sourceBinding.deploymentId}</code></p>}
  <div className="data-map-actions"><Button isLoading={busy} onClick={()=>setRefresh(v=>v+1)}>{t('ontology.data.loadSource')}</Button>{draft.sourceBinding&&<Button onClick={()=>onChange({sourceBinding:undefined})}>{t('ontology.data.unbind')}</Button>}</div>
  {error&&<FeedbackNotice tone="error">{t('ontology.data.sourceError')}</FeedbackNotice>}
  {!busy&&catalog&&<>{catalog.datasets.length===0?<p>{t('ontology.data.noDatasets')}</p>:<>
   <p>{t('ontology.data.availableSource')}: {catalog.label} · <code>{catalog.binding.deploymentId}</code></p>
   <ul>{catalog.datasets.map(dataset=><li key={dataset.key}><strong>{dataset.label}</strong> <code>{dataset.key}</code><p>{dataset.fields.map(f=>`${f.label} (${f.key})`).join(', ')}</p></li>)}</ul>
   <div className="data-map-actions"><Button onClick={()=>onChange({sourceBinding:catalog.binding})}>{t('ontology.data.bind')}</Button><Button onClick={()=>onChange({sourceBinding:catalog.binding,types:catalog.datasets.map(dataset=>({key:dataset.key,label:dataset.label,dataset:dataset.key,keyProperty:dataset.keyField,properties:dataset.fields.map(field=>({...field,sourceField:field.key}))})),relations:[],actions:[]})}>{t('ontology.data.import')}</Button></div>
   <p className="data-map-scope">{t('ontology.data.importHelp')}</p>
  </>}</>}
 </section>;
}
