import type {OntologyVersion,OntologyRelationPage} from '../../../src/shared/ontology.ts';
import type {PagesContext} from '../env.ts';
import {HttpError} from '../http.ts';
import {sameBinding,type createOntologySourceClient} from './sourceApp.ts';
import {assertDatasetMapping,mapSourceRecord} from './mapping.ts';
import {decodeRecordCursor,encodeRecordCursor} from './recordCursor.ts';

/** Resolve only the selected edge. Neither a contract nor a source record grants target access. */
export async function readOntologyRelationship(input:{context:PagesContext;userId:string;revision:OntologyVersion;target:OntologyVersion;relationKey:string;id:string;after:string|null;source:ReturnType<typeof createOntologySourceClient>}):Promise<OntologyRelationPage>{
 const {revision,target,relationKey,id,after,source,userId}=input;
 const context:PagesContext={...input.context,request:new Request(input.context.request,{signal:AbortSignal.any([input.context.request.signal,AbortSignal.timeout(25000)])}) as PagesContext['request']};
 const definition=revision.definition,relation=definition.relations.find(r=>r.key===relationKey)!;
 const from=definition.types.find(t=>t.key===relation.fromType)!,to=target.definition.types.find(t=>t.key===relation.toType);
 if(!to)throw new HttpError(409,'ontology_relation_target_invalid');
 if(!definition.sourceBinding||!target.definition.sourceBinding)throw new HttpError(409,'ontology_source_unbound');
 const original=await source.data(context,definition.sourceAppRef,definition.sourceBinding,from.dataset,{id});
 assertDatasetMapping(from,original.dataset);
 const record=mapSourceRecord(definition,from,original.records[0]),reference=record[relation.fromProperty];
 const refs=reference===undefined?[]:relation.cardinality==='many'?reference as string[]:[reference as string];
 if(refs.some(value=>typeof value!=='string'||!value.trim()||value.length>256)||refs.length>100)throw new HttpError(502,'ontology_relation_reference_invalid');
 const ids=[...new Set(refs)];
 const binding=JSON.stringify(['ontology-relation-v1',userId,revision.modelKey,revision.version,revision.digest,relationKey,id,ids,target.modelKey,target.version,target.digest,definition.sourceBinding,target.definition.sourceBinding]);
 const offset=after===null?0:Number(await decodeRecordCursor(context.env.APPS_JWT_SECRET,binding,after));
 if(!Number.isSafeInteger(offset)||offset<0||offset>=ids.length&&offset!==0||offset%5!==0)throw new HttpError(400,'ontology_record_cursor_invalid');
 // Check target discovery even for empty relationships; an inaccessible dataset must not look empty.
 const catalog=await source.catalog(context,target.definition.sourceAppRef);
 if(!sameBinding(catalog.binding,target.definition.sourceBinding))throw new HttpError(409,'ontology_source_version_changed');
 const dataset=catalog.datasets.find(d=>d.key===to.dataset);
 if(!dataset)throw new HttpError(404,'ontology_dataset_unavailable');
 assertDatasetMapping(to,dataset);
 const records:Record<string,unknown>[]=[];
 // At most five lookups, with no recursive traversal or caller-supplied target IDs/URLs.
 for(const targetId of ids.slice(offset,offset+5)){
  try{
   const result=await source.data(context,target.definition.sourceAppRef,target.definition.sourceBinding,to.dataset,{id:targetId});
   assertDatasetMapping(to,result.dataset);
   records.push(mapSourceRecord(target.definition,to,result.records[0]));
  }catch(error){
   // Missing and inaccessible rows are indistinguishable; do not return their IDs or counts.
   if(!(error instanceof HttpError&&error.status===404))throw error;
  }
 }
 return {modelKey:revision.modelKey,version:revision.version,relationKey,source:{type:from.key,id,binding:original.binding},target:{modelKey:target.modelKey,version:target.version,digest:target.digest,type:to,binding:target.definition.sourceBinding},observedAt:new Date().toISOString(),records,nextCursor:offset+5<ids.length?await encodeRecordCursor(context.env.APPS_JWT_SECRET,binding,String(offset+5)):null,mappingVerified:true,verification:'returned-target-records-only',actionsExecutable:false};
}
