import type { OntologyRecordAnchor, OntologyReferrerPage, OntologyVersion } from '../../../src/shared/ontology.ts';
import type { PagesContext } from '../env.ts';
import { HttpError } from '../http.ts';
import { assertDatasetMapping, mapSourceRecord } from './mapping.ts';
import { decodeRecordCursor, encodeRecordCursor } from './recordCursor.ts';
import type { createOntologySourceClient } from './sourceApp.ts';

type Source = ReturnType<typeof createOntologySourceClient>;
export async function verifyRelationshipAnchor(context: PagesContext, source: Source, revision: OntologyVersion, typeKey: string, id: string): Promise<OntologyRecordAnchor> {
 const definition = revision.definition, type = definition.types.find(item => item.key === typeKey);
 if (!type) throw new HttpError(400, 'ontology_type_not_found');
 if (!definition.sourceBinding) throw new HttpError(409, 'ontology_source_unbound');
 const original = await source.data(context, definition.sourceAppRef, definition.sourceBinding, type.dataset, {id});
 assertDatasetMapping(type, original.dataset);
 mapSourceRecord(definition, type, original.records[0]);
 return {modelKey: revision.modelKey, version: revision.version, digest: revision.digest, type: typeKey, id};
}

export async function readOntologyReferrers(input: {
 context: PagesContext; userId: string; anchor: OntologyRecordAnchor; revision: OntologyVersion;
 relationKey: string; after: string | null; source: Source;
}): Promise<OntologyReferrerPage> {
 const {context, userId, anchor, revision, relationKey, after, source} = input;
 const {definition} = revision;
 const relation = definition.relations.find(item => item.key === relationKey);
 const target = relation?.targetModel ?? {key: revision.modelKey, version: revision.version};
 if (!relation || target.key !== anchor.modelKey || target.version !== anchor.version || relation.toType !== anchor.type) {
  throw new HttpError(400, 'ontology_relation_target_invalid');
 }
 const type = definition.types.find(item => item.key === relation.fromType);
 const property = type?.properties.find(item => item.key === relation.fromProperty);
 if (!type || !property) throw new HttpError(409, 'ontology_mapping_incompatible');
 if (!definition.sourceBinding) throw new HttpError(409, 'ontology_source_unbound');

 const binding = JSON.stringify(['ontology-referrers-v1', userId, anchor, revision.modelKey, revision.version, revision.digest, relationKey, definition.sourceBinding]);
 const cursor = after === null ? undefined : await decodeRecordCursor(context.env.APPS_JWT_SECRET, binding, after);
 // Read one authorized page from the source's existing dataset contract.
 // Only matching records are projected into the response.
 const result = await source.data(context, definition.sourceAppRef, definition.sourceBinding, type.dataset, {after: cursor, limit: 10});
 assertDatasetMapping(type, result.dataset);
 const records = result.records.filter(record => {
  const value = record[property.sourceField];
  return relation.cardinality === 'one' ? value === anchor.id : Array.isArray(value) && value.includes(anchor.id);
 }).map(record => mapSourceRecord(definition, type, record));
 const nextCursor = result.nextCursor === null ? null : await encodeRecordCursor(context.env.APPS_JWT_SECRET, binding, result.nextCursor);
 return {anchor, relationKey, referrer: {modelKey: revision.modelKey, version: revision.version, digest: revision.digest, type, binding: result.binding},
  observedAt: new Date().toISOString(), records, nextCursor, mappingVerified: true, verification: 'returned-referring-records-only', actionsExecutable: false};
}
