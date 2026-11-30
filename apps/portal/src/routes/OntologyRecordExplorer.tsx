import {useEffect,useRef,useState} from 'react';
import type {OntologyDetail,OntologyRecordDetail} from '../../../../src/shared/ontology';
import {ontologyClient,OntologyError} from '../../../../src/portal/ontology/api';
import {matchesRecordCoordinate,ontologyRecordErrorKey,type RecordCoordinate} from '../../../../src/portal/ontology/recordGraph';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';
import {OntologyRelatedRecords} from './OntologyRelatedRecords';
import {OntologyIncomingRecords} from './OntologyIncomingRecords';

type RecordLoad = {request:string; detail:OntologyDetail; record:OntologyRecordDetail}
  | {request:string; error:unknown};

export function OntologyRecordExplorer({rootDetail,typeKey,id,onClose,onFailure}:{
  rootDetail:OntologyDetail;typeKey:string;id:string;onClose():void;onFailure():void;
}) {
  const {t,locale} = useI18n();
  const [path,setPath] = useState<RecordCoordinate[]>(() => [{
    modelKey:rootDetail.model.key,version:rootDetail.revision.version,
    digest:rootDetail.revision.digest,typeKey,id
  }]);
  const [revision,setRevision] = useState(0);
  const [load,setLoad] = useState<RecordLoad>();
  const heading = useRef<HTMLHeadingElement>(null);
  const active = path[path.length-1]!;
  const request = JSON.stringify([active,revision]);
  const current = load?.request === request ? load : undefined;
  const failure = useRef(onFailure);
  failure.current = onFailure;

  useEffect(() => {
    const controller = new AbortController();
    const detail = active.modelKey === rootDetail.model.key && active.version === rootDetail.revision.version
      ? Promise.resolve(rootDetail)
      : ontologyClient.detail(active.modelKey,active.version,undefined,controller.signal);
    void Promise.all([
      detail,
      ontologyClient.record(active.modelKey,active.version,active.typeKey,active.id,controller.signal)
    ]).then(([definition,record]) => {
      if (controller.signal.aborted) return;
      if (!matchesRecordCoordinate(definition,record,active)) throw new OntologyError(502,'ontology_record_mismatch');
      setLoad({request,detail:definition,record});
    }).catch(error => {
      if (!controller.signal.aborted) {
        controller.abort();
        setLoad({request,error});
        failure.current();
      }
    });
    return () => controller.abort();
  },[active,request,rootDetail]);

  useEffect(() => {
    if (current) heading.current?.focus();
  },[current]);

  function open(coordinate:RecordCoordinate) {
    setPath(previous => {
      const index = previous.findIndex(item => item.modelKey === coordinate.modelKey
        && item.version === coordinate.version && item.typeKey === coordinate.typeKey && item.id === coordinate.id);
      return index < 0 ? [...previous,coordinate] : previous.slice(0,index+1);
    });
    setRevision(value => value+1);
  }
  function onRelationFailure(error:unknown) {
    setLoad({request,error});
    failure.current();
  }

  const type = current && 'detail' in current
    ? current.detail.revision.definition.types.find(item => item.key === active.typeKey)
    : undefined;
  const format = (value:unknown) => value===undefined ? '—'
    : typeof value==='boolean' ? t(value?'ontology.yes':'ontology.no')
    : Array.isArray(value) ? value.join(', ') : String(value);

  return <section className="ontology-contract ontology-record-explorer" aria-label={t('ontology.graph.explorer')}>
    <div className="data-map-actions">
      {path.length>1&&<Button onClick={()=>setPath(items=>items.slice(0,-1))}>{t('ontology.graph.back')}</Button>}
      <Button onClick={()=>setRevision(value=>value+1)}>{t('map.refresh')}</Button>
      <Button onClick={onClose}>{t('ontology.data.close')}</Button>
    </div>
    <h4 ref={heading} className="ontology-graph-heading" tabIndex={-1}>{t('ontology.data.details')}</h4>
    {!current&&<p role="status">{t('map.loading')}</p>}
    {current&&'error' in current&&<FeedbackNotice tone="error">{t(ontologyRecordErrorKey(current.error))}</FeedbackNotice>}
    {current&&'record' in current&&type&&<>
      <strong>{type.label} · {active.id}</strong>
      <p>{current.detail.revision.definition.label} · {t('ontology.version',{version:active.version})}</p>
      <p>{t('ontology.data.observed')}: {new Date(current.record.observedAt).toLocaleString(locale)}</p>
      <dl>{type.properties.map(property=><div key={property.key}>
        <dt>{property.label}</dt><dd className="ontology-record-value">{format(current.record.record[property.key])}</dd>
      </div>)}</dl>
      <OntologyRelatedRecords key={request} detail={current.detail} source={active} onOpen={open} onFailure={onRelationFailure}/>
      <OntologyIncomingRecords key={'incoming:'+request} anchor={active} onOpen={open} onFailure={onRelationFailure}/>
    </>}
  </section>;
}
