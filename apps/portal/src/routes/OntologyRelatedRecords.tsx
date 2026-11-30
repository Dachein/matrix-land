import {useEffect,useRef,useState} from 'react';
import type {OntologyDetail,OntologyRelationPage} from '../../../../src/shared/ontology';
import {ontologyClient} from '../../../../src/portal/ontology/api';
import {followRelatedRecord,type RecordCoordinate} from '../../../../src/portal/ontology/recordGraph';
import {Button} from '../../../../src/portal/components/Button';
import {useI18n} from '../../../../src/portal/i18n';

export function OntologyRelatedRecords({detail,source,onOpen,onFailure}:{
  detail:OntologyDetail;source:RecordCoordinate;
  onOpen(target:RecordCoordinate):void;onFailure(error:unknown):void;
}) {
  const {t,locale} = useI18n();
  const [relation,setRelation] = useState<string>();
  const [after,setAfter] = useState<string>();
  const [refresh,setRefresh] = useState(0);
  const [page,setPage] = useState<{request:string;value:OntologyRelationPage}>();
  const [following,setFollowing] = useState(false);
  const pending = useRef<AbortController|null>(null);
  const failure = useRef(onFailure);
  failure.current = onFailure;
  const relations = detail.revision.definition.relations.filter(item => item.fromType===source.typeKey);
  const request = JSON.stringify([relation,after,refresh]);
  const current = page?.request === request ? page.value : undefined;
  const activeRelation = relations.find(item => item.key===relation);

  useEffect(() => {
    const controller = new AbortController();
    if (relation) {
      void ontologyClient.related(source.modelKey,source.version,relation,source.id,after,controller.signal)
        .then(value => { if (!controller.signal.aborted) setPage({request,value}); })
        .catch(error => { if (!controller.signal.aborted) failure.current(error); });
    }
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  },[source,relation,after,refresh,request]);

  async function follow(id:string) {
    if (!current || !relation || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setFollowing(true);
    try {
      // Recheck the original edge and both source permissions before opening
      // a target that was visible on an earlier page.
      const confirmed = await ontologyClient.related(source.modelKey,source.version,relation,source.id,after,controller.signal);
      if (!controller.signal.aborted) onOpen(followRelatedRecord(confirmed,source,relation,current.target,id));
    } catch (error) {
      if (!controller.signal.aborted) failure.current(error);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setFollowing(false);
    }
  }

  return <section className="ontology-validation">
    <h4>{t('ontology.link.title')}</h4>
    {relations.length===0 ? <p>{t('ontology.graph.noEdges')}</p> : <>
      <p className="data-map-scope">{t('ontology.link.scope')}</p>
      <div className="data-map-actions">{relations.map(item=><Button key={item.key} disabled={following}
        aria-pressed={relation===item.key} onClick={()=>{setRelation(item.key);setAfter(undefined);setRefresh(value=>value+1);}}>
        {item.label}
      </Button>)}</div>
      {relation&&(!current||following)&&<p role="status">{t('map.loading')}</p>}
      {current&&!following&&<>
        {current.records.length===0 ? <p>{t(current.nextCursor?'map.continuePage':'ontology.link.empty')}</p>
          : <figure className="ontology-record-graph">
            <figcaption>{t('ontology.graph.title')}</figcaption>
            <div className="ontology-graph-origin">
              <strong>{t('ontology.graph.current')}</strong>
              <span>{detail.revision.definition.types.find(item=>item.key===source.typeKey)?.label} · <code>{source.id}</code></span>
            </div>
            <div className="ontology-graph-edge"><span>{activeRelation?.label}</span></div>
            <p className="ontology-graph-target-label">{current.target.type.label} · {current.target.modelKey} · {t('ontology.version',{version:current.target.version})}</p>
            <ul className="ontology-graph-targets">
              {current.records.map(row=>{
                const id=String(row[current.target.type.keyProperty]);
                return <li key={id}><button type="button" className="data-map-row" onClick={()=>void follow(id)}>
                  <strong>{id}</strong><span>{t('ontology.graph.open')}</span>
                </button></li>;
              })}
            </ul>
          </figure>}
        <p>{t('ontology.data.observed')}: {new Date(current.observedAt).toLocaleString(locale)}</p>
        {current.records.length>0&&<details>
          <summary>{t('ontology.graph.table')}</summary>
          <div className="ontology-table-wrap"><table>
            <caption>{current.target.type.label}</caption>
            <thead><tr>{current.target.type.properties.map(property=><th key={property.key} scope="col">{property.label}</th>)}</tr></thead>
            <tbody>{current.records.map(row=><tr key={String(row[current.target.type.keyProperty])}>
              {current.target.type.properties.map(property=>{
                const value=row[property.key];
                return <td key={property.key}><span className="ontology-cell-value">
                  {value===undefined?'—':Array.isArray(value)?value.join(', '):typeof value==='boolean'?t(value?'ontology.yes':'ontology.no'):String(value)}
                </span></td>;
              })}
            </tr>)}</tbody>
          </table></div>
        </details>}
        <div className="data-map-actions">
          <Button onClick={()=>{setAfter(undefined);setRefresh(value=>value+1);}}>{t('map.refresh')}</Button>
          {current.nextCursor&&<Button onClick={()=>setAfter(current.nextCursor!)}>{t('map.nextPage')}</Button>}
        </div>
      </>}
    </>}
  </section>;
}
