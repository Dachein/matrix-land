import type {OntologyDefinition,OntologySourceCatalog} from '../../../src/shared/ontology.ts';
import {validateOntologyRecord} from '../../../src/shared/ontology.ts';
import type {WorkspaceAppDataset} from '../../../sdk/auth/manifest.ts';
import {HttpError} from '../http.ts';
import {sameBinding} from './sourceApp.ts';

export function assertDatasetMapping(type:OntologyDefinition['types'][number],dataset:WorkspaceAppDataset){
 if(type.dataset!==dataset.key||type.properties.find(p=>p.key===type.keyProperty)?.sourceField!==dataset.keyField)throw new HttpError(409,'ontology_mapping_incompatible');
 for(const property of type.properties){
  const field=dataset.fields.find(f=>f.key===property.sourceField);
  if(!field||field.type!==property.type||property.required&&!field.required||property.type==='enum'&&field.values?.some(value=>!property.values?.includes(value)))throw new HttpError(409,'ontology_mapping_incompatible');
 }
}
export function assertSourceMapping(definition:OntologyDefinition,catalog:OntologySourceCatalog){
 if(!definition.sourceBinding||!sameBinding(definition.sourceBinding,catalog.binding))throw new HttpError(409,'ontology_source_version_changed');
 for(const type of definition.types){
  const dataset=catalog.datasets.find(d=>d.key===type.dataset);
  if(!dataset)throw new HttpError(404,'ontology_dataset_unavailable');
  assertDatasetMapping(type,dataset);
 }
}
export function mapSourceRecord(definition:OntologyDefinition,type:OntologyDefinition['types'][number],source:Record<string,unknown>){
 const record:Record<string,unknown>={};
 for(const property of type.properties)if(Object.hasOwn(source,property.sourceField))record[property.key]=source[property.sourceField];
 if(!validateOntologyRecord(definition,type.key,record).valid)throw new HttpError(502,'ontology_record_invalid');
 return record;
}
