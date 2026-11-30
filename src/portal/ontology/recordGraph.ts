import type {OntologyDetail,OntologyRecordDetail,OntologyRelationPage,OntologyRecordAnchor,OntologyReferrerPage} from '../../shared/ontology';
import {OntologyError} from './api.ts';

export type RecordCoordinate = {
  modelKey: string;
  version: number;
  typeKey: string;
  id: string;
  digest: string;
};

export function matchesRecordAnchor(anchor:OntologyRecordAnchor,selected:RecordCoordinate) {
 return anchor.modelKey===selected.modelKey&&anchor.version===selected.version&&anchor.digest===selected.digest
  &&anchor.id===selected.id&&anchor.type===selected.typeKey;
}

export function followReferringRecord(page:OntologyReferrerPage,anchor:RecordCoordinate,relation:string,expected:OntologyReferrerPage['referrer'],id:string):RecordCoordinate {
 const {referrer}=page;
 if(!matchesRecordAnchor(page.anchor,anchor)||page.relationKey!==relation||referrer.modelKey!==expected.modelKey
  ||referrer.version!==expected.version||referrer.digest!==expected.digest||referrer.type.key!==expected.type.key
  ||!page.records.some(record=>record[referrer.type.keyProperty]===id))throw new OntologyError(409,'ontology_relationship_changed');
 return {modelKey:referrer.modelKey,version:referrer.version,digest:referrer.digest,typeKey:referrer.type.key,id};
}

export function matchesRecordCoordinate(
  detail: OntologyDetail, record: OntologyRecordDetail, coordinate: RecordCoordinate
) {
  const type = detail.revision.definition.types.find(item => item.key === coordinate.typeKey);
  return type !== undefined
    && detail.model.key === coordinate.modelKey
    && detail.revision.version === coordinate.version
    && detail.revision.digest === coordinate.digest
    && record.modelKey === coordinate.modelKey
    && record.version === coordinate.version
    && record.digest === coordinate.digest
    && record.type === coordinate.typeKey
    && record.record[type.keyProperty] === coordinate.id;
}

export function followRelatedRecord(
  page: OntologyRelationPage, source: RecordCoordinate, relationKey: string,
  expected: OntologyRelationPage['target'], id: string
): RecordCoordinate {
  const {target} = page;
  if (page.modelKey !== source.modelKey || page.version !== source.version
    || page.source.type !== source.typeKey || page.source.id !== source.id
    || page.relationKey !== relationKey || target.modelKey !== expected.modelKey
    || target.version !== expected.version || target.digest !== expected.digest
    || target.type.key !== expected.type.key
    || !page.records.some(record => record[target.type.keyProperty] === id)) {
    throw new OntologyError(409,'ontology_relationship_changed');
  }
  return {modelKey:target.modelKey,version:target.version,digest:target.digest,typeKey:target.type.key,id};
}

export const ontologyRecordErrorKey = (error: unknown) => (
  error instanceof OntologyError && error.code === 'ontology_source_version_changed' ? 'ontology.data.versionError'
    : error instanceof OntologyError && error.code === 'ontology_relationship_changed' ? 'ontology.graph.changed'
    : error instanceof OntologyError && [401,403,404].includes(error.status) ? 'ontology.data.accessError'
    : 'ontology.data.readError'
);
