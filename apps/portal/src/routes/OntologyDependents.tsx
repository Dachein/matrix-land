import {useEffect,useRef,useState} from 'react';
import type {OntologyDependentsPage} from '../../../../src/shared/ontology';
import {ontologyClient,OntologyError} from '../../../../src/portal/ontology/api';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';

export function OntologyDependents({modelKey,version,onOpen,onAccessLost}:{
  modelKey:string;version:number;onOpen(key:string,version:number):void;onAccessLost():void;
}){
  const {t}=useI18n();
  const [revision,setRevision]=useState(0);
  const [after,setAfter]=useState<string>();
  const [response,setResponse]=useState<{request:string;page:OntologyDependentsPage}|{request:string;error:unknown}>();
  const request=JSON.stringify([modelKey,version,after,revision]);
  const current=response?.request===request?response:undefined;
  const accessLost=useRef(onAccessLost);
  accessLost.current=onAccessLost;

  useEffect(()=>{
    if(revision===0)return;
    const controller=new AbortController();
    void ontologyClient.dependents(modelKey,version,after,controller.signal)
      .then(page=>{
        if(controller.signal.aborted)return;
        if(page.target.modelKey!==modelKey||page.target.version!==version)throw new Error('ontology_dependency_mismatch');
        setResponse({request,page});
      })
      .catch(error=>{
        if(controller.signal.aborted)return;
        if(error instanceof OntologyError&&[401,403,404].includes(error.status))accessLost.current();
        else setResponse({request,error});
      });
    return()=>controller.abort();
  },[modelKey,version,after,revision,request]);

  function firstPage(){setAfter(undefined);setRevision(value=>value+1);}
  const loading=revision>0&&!current;
  const page=current&&'page' in current?current.page:undefined;
  const error=current&&'error' in current?current.error:undefined;
  return <section className="ontology-validation" aria-label={t('ontology.dependents.title')}>
    <h3>{t('ontology.dependents.title')}</h3>
    <p className="data-map-scope">{t('ontology.dependents.help')}</p>
    <div className="data-map-actions">
      <Button disabled={loading} onClick={firstPage}>{t(revision?'map.refresh':'ontology.dependents.load')}</Button>
      {after&&<Button disabled={loading} onClick={firstPage}>{t('map.firstPage')}</Button>}
    </div>
    {loading&&<p role="status">{t('map.loading')}</p>}
    {error!==undefined&&<FeedbackNotice tone="error">{t('ontology.failed')}</FeedbackNotice>}
    {page&&<>
      {page.dependents.length===0&&<p>{t(page.nextCursor?'map.continuePage':'ontology.dependents.empty')}</p>}
      <ul className="data-map-list ontology-dependents">
        {page.dependents.map(item=><li key={item.modelKey+':'+item.version}>
          <button type="button" className="data-map-row" onClick={()=>onOpen(item.modelKey,item.version)}>
            <strong>{item.label} · {t('ontology.version',{version:item.version})}</strong>
            <span>{item.modelKey} · {t(item.isCurrent?'ontology.dependents.current':'ontology.dependents.historical')}</span>
          </button>
          <ul>
            {item.relations.map(relation=><li key={relation.key}>
              {relation.label} · <code>{relation.fromType}.{relation.fromProperty} → {relation.toType}</code>
            </li>)}
          </ul>
        </li>)}
      </ul>
      {page.nextCursor&&<Button onClick={()=>setAfter(page.nextCursor!)}>{t('map.nextPage')}</Button>}
    </>}
  </section>;
}
