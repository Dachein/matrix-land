import {z} from 'zod';
import {parseObjectRef} from './dataMap.ts';

const key=z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).refine(v=>!['__proto__','constructor','prototype'].includes(v));
const label=z.string().trim().min(1).max(160);
const fieldShape={key,label,type:z.enum(['string','number','boolean','date','enum','string[]']),required:z.boolean(),values:z.array(z.string().min(1).max(160)).max(50).optional()};
export const ontologyFieldSchema=z.object(fieldShape).strict().superRefine((v,c)=>{
 if(v.type==='enum'&&(!v.values?.length||new Set(v.values).size!==v.values.length))c.addIssue({code:'custom',message:'enum_values_required'});
 if(v.type!=='enum'&&v.values)c.addIssue({code:'custom',message:'enum_values_not_allowed'});
});
const propertySchema=z.object({...fieldShape,sourceField:key}).strict();
const typeSchema=z.object({key,label,dataset:key,keyProperty:key,properties:z.array(propertySchema).min(1).max(30)}).strict();
const relationSchema=z.object({key,label,fromType:key,fromProperty:key,toType:key,targetModel:z.object({key,version:z.number().int().min(1).max(100000)}).strict().optional(),cardinality:z.enum(['one','many'])}).strict();
const actionSchema=z.object({key,label,targetType:key,effect:z.enum(['read','write']),approval:z.literal('required'),execution:z.literal('unbound'),inputs:z.array(ontologyFieldSchema).max(20)}).strict();
export const ontologySourceBindingSchema=z.object({kind:z.literal('app-mcp'),manifestSha256:z.string().regex(/^[a-f0-9]{64}$/),toolDefinitionVersion:z.string().min(1).max(160),deploymentId:z.string().min(1).max(180)}).strict();
export const ontologyDefinitionSchema=z.object({schemaVersion:z.literal(1),label,description:z.string().trim().max(2000),sourceAppRef:z.string().max(240).refine(value=>{try{return parseObjectRef(value).kind==='app';}catch{return false;}}),sourceBinding:ontologySourceBindingSchema.optional(),types:z.array(typeSchema).min(1).max(12),relations:z.array(relationSchema).max(30),actions:z.array(actionSchema).max(20)}).strict().superRefine((definition,ctx)=>{
 const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:'custom',path,message});
 const unique=(items:{key:string}[],path:(string|number)[])=>{const seen=new Set<string>();items.forEach((v,i)=>{if(seen.has(v.key))issue([...path,i,'key'],'duplicate_key');seen.add(v.key);});};
 unique(definition.types,['types']);unique(definition.relations,['relations']);unique(definition.actions,['actions']);
 definition.types.forEach((type,i)=>{
  unique(type.properties,['types',i,'properties']);
  const id=type.properties.find(p=>p.key===type.keyProperty);
  if(!id||id.type!=='string'||!id.required)issue(['types',i,'keyProperty'],'required_string_key_property');
  if(new Set(type.properties.map(p=>p.sourceField)).size!==type.properties.length)issue(['types',i,'properties'],'duplicate_source_field');
  type.properties.forEach((p,j)=>{if(!ontologyFieldSchema.safeParse(Object.fromEntries(Object.entries(p).filter(([k])=>k!=='sourceField'))).success)issue(['types',i,'properties',j],'invalid_property');});
 });
 definition.relations.forEach((r,i)=>{
  const from=definition.types.find(t=>t.key===r.fromType),to=definition.types.find(t=>t.key===r.toType),property=from?.properties.find(p=>p.key===r.fromProperty);
  if(!r.targetModel&&!to||!property||property.type!==(r.cardinality==='many'?'string[]':'string'))issue(['relations',i],'invalid_relation_endpoint');
 });
 definition.actions.forEach((a,i)=>{if(!definition.types.some(t=>t.key===a.targetType))issue(['actions',i,'targetType'],'unknown_type');unique(a.inputs,['actions',i,'inputs']);});
});
export type OntologyField=z.infer<typeof ontologyFieldSchema>;
export type OntologyDefinition=z.infer<typeof ontologyDefinitionSchema>;
export type OntologySourceBinding=z.infer<typeof ontologySourceBindingSchema>;
export type OntologySourceCatalog={appId:string;label:string;binding:OntologySourceBinding;datasets:import('../../sdk/auth/manifest.ts').WorkspaceAppDataset[]};
export type OntologyRecordPage={modelKey:string;version:number;type:string;digest:string;binding:OntologySourceBinding;observedAt:string;records:Record<string,unknown>[];nextCursor:string|null;mappingVerified:true;relationshipsVerified:false;actionsExecutable:false};
export type OntologyRecordDetail=Omit<OntologyRecordPage,'records'|'nextCursor'>&{record:Record<string,unknown>};
export type OntologyRelationPage={modelKey:string;version:number;relationKey:string;source:{type:string;id:string;binding:OntologySourceBinding};target:{modelKey:string;version:number;digest:string;type:OntologyDefinition['types'][number];binding:OntologySourceBinding};observedAt:string;records:Record<string,unknown>[];nextCursor:string|null;mappingVerified:true;verification:'returned-target-records-only';actionsExecutable:false};
export type OntologyRecordAnchor={modelKey:string;version:number;digest:string;type:string;id:string};
export type OntologyIncomingPage={anchor:OntologyRecordAnchor;local:OntologyDependentVersion|null;dependents:OntologyDependentVersion[];nextCursor:string|null};
export type OntologyReferrerPage={
 anchor:OntologyRecordAnchor;relationKey:string;
 referrer:{modelKey:string;version:number;digest:string;type:OntologyDefinition['types'][number];binding:OntologySourceBinding};
 observedAt:string;records:Record<string,unknown>[];nextCursor:string|null;
 mappingVerified:true;verification:'returned-referring-records-only';actionsExecutable:false;
};
export type OntologyModel={key:string;label:string;sourceAppRef:string;version:number;updatedAt:string};
export type OntologyVersion={modelKey:string;version:number;definition:OntologyDefinition;changeNote:string;createdAt:string;digest:string;createdBy:string};
export type OntologyPage={models:OntologyModel[];nextCursor:string|null;canPublish:boolean};
export type OntologyDetail={model:OntologyModel;revision:OntologyVersion;history:{version:number;changeNote:string;createdAt:string}[];historyBefore:number|null;mappingVerified:false;actionsExecutable:false};
export type OntologyDependentVersion={
 modelKey:string;version:number;label:string;isCurrent:boolean;
 relations:Pick<OntologyDefinition['relations'][number],'key'|'label'|'fromType'|'fromProperty'|'toType'>[];
};
export type OntologyDependentsPage={target:{modelKey:string;version:number};dependents:OntologyDependentVersion[];nextCursor:string|null};
export type RecordIssue={path:string;code:'required'|'unknown_field'|'invalid_type'|'invalid_value'};
/** Validates a supplied logical record. Does not fetch, store, or authorize source data. */
export function validateOntologyRecord(definition:OntologyDefinition,typeKey:string,value:unknown){
 const type=definition.types.find(t=>t.key===typeKey);if(!type)throw new Error('ontology_type_not_found');
 const issues:RecordIssue[]=[];
 if(!value||typeof value!=='object'||Array.isArray(value))return{valid:false,issues:[{path:'',code:'invalid_type'} as RecordIssue],scope:'record-shape-only' as const};
 const record=value as Record<string,unknown>;
 for(const name of Object.keys(record))if(!type.properties.some(p=>p.key===name))issues.push({path:name,code:'unknown_field'});
 for(const p of type.properties){
  if(!Object.hasOwn(record,p.key)){if(p.required)issues.push({path:p.key,code:'required'});continue;}
  const v=record[p.key];let valid=false;
  if(p.type==='string')valid=typeof v==='string'&&v.length<=8000&&(p.key!==type.keyProperty||v.trim().length>0);
  if(p.type==='number')valid=typeof v==='number'&&Number.isFinite(v);
  if(p.type==='boolean')valid=typeof v==='boolean';
  if(p.type==='enum')valid=typeof v==='string'&&Boolean(p.values?.includes(v));
  if(p.type==='string[]')valid=Array.isArray(v)&&v.length<=100&&v.every(item=>typeof item==='string'&&item.length<=1000);
  if(p.type==='date')valid=typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
  if(!valid)issues.push({path:p.key,code:p.type==='enum'||p.type==='date'?'invalid_value':'invalid_type'});
 }
 return{valid:issues.length===0,issues,scope:'record-shape-only' as const};
}
