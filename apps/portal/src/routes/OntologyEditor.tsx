import {OntologyRelationTarget} from './OntologyRelationTarget';
import {updateOntologyType} from '../../../../src/portal/ontology/editor';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ontologyDefinitionSchema,type OntologyDefinition,type OntologyField} from '../../../../src/shared/ontology';
import {ontologyClient,OntologyError} from '../../../../src/portal/ontology/api';
import {dataMapClient} from '../../../../src/portal/dataMap/api';
import type {MapPage} from '../../../../src/shared/dataMap';
import {Button} from '../../../../src/portal/components/Button';
import {FormField,TextInput,TextArea,SelectInput} from '../../../../src/portal/components/FormField';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {useI18n} from '../../../../src/portal/i18n';
import {OntologySourceEditor} from './OntologySourceEditor';
type Props={modelKey:string;baseVersion:number;definition?:OntologyDefinition;onSaved(key:string):void;onCancel():void};
export function OntologyEditor({modelKey,baseVersion,definition,onSaved,onCancel}:Props){
 const{t}=useI18n();
 const [key,setKey]=useState(modelKey),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const[draft,setDraft]=useState<OntologyDefinition>(()=>definition?structuredClone(definition):{schemaVersion:1,label:'',description:'',sourceAppRef:'',types:[{key:'record',label:t('ontology.record'),dataset:'records',keyProperty:'id',properties:[{key:'id',label:t('ontology.identifier'),type:'string',required:true,sourceField:'id'}]}],relations:[],actions:[]});
 const[apps,setApps]=useState<MapPage>(),[after,setAfter]=useState<string>(),[appError,setAppError]=useState(false);
 const attempt=useRef({fingerprint:'',key:''});
 useEffect(()=>{const controller=new AbortController();setApps(undefined);setAppError(false);void dataMapClient.list('app',after,controller.signal).then(value=>{if(!controller.signal.aborted)setApps(value);}).catch(()=>{if(!controller.signal.aborted)setAppError(true);});return()=>controller.abort();},[after]);
 const change=(value:Partial<OntologyDefinition>)=>setDraft(d=>({...d,...value}));
 const typeChange=(i:number,value:Partial<OntologyDefinition['types'][number]>)=>setDraft(current=>updateOntologyType(current,i,value));
 async function save(e:FormEvent){e.preventDefault();const parsed=ontologyDefinitionSchema.safeParse(draft);if(!parsed.success){setError(t('ontology.invalid')+' '+parsed.error.issues.map(i=>i.path.join('.')).slice(0,4).join(', '));return;}
  setBusy(true);setError('');const fingerprint=JSON.stringify({key,baseVersion,definition:parsed.data,note});if(attempt.current.fingerprint!==fingerprint)attempt.current={fingerprint,key:crypto.randomUUID()};
  try{await ontologyClient.publish(key,baseVersion,parsed.data,note,attempt.current.key);onSaved(key);}catch(e){setError(t(e instanceof OntologyError&&['ontology_relation_target_invalid','ontology_source_unbound'].includes(e.code)?'ontology.link.targetError':e instanceof OntologyError&&e.code==='ontology_mapping_incompatible'?'ontology.data.mappingError':e instanceof OntologyError&&e.code==='ontology_source_version_changed'?'ontology.data.versionError':e instanceof OntologyError&&e.status===409?'ontology.conflict':'ontology.failed'));}finally{setBusy(false);}
 }
 return <form className="ontology-editor" onSubmit={save}>
  <h2>{t(baseVersion?'ontology.newRevision':'ontology.create')}</h2><p className="data-map-scope">{t('ontology.publishHelp')}</p>
  <fieldset disabled={busy}>
   <div className="ontology-fields"><FormField label={t('ontology.key')}><TextInput value={key} onChange={e=>setKey(e.target.value)} pattern="[a-z][a-z0-9_]{0,63}" maxLength={64} required readOnly={Boolean(baseVersion)}/></FormField><FormField label={t('ontology.name')}><TextInput value={draft.label} onChange={e=>change({label:e.target.value})} maxLength={160} required/></FormField></div>
   <FormField label={t('ontology.description')}><TextArea value={draft.description} onChange={e=>change({description:e.target.value})} maxLength={2000}/></FormField>
   <FormField label={t('ontology.sourceApp')}><SelectInput value={draft.sourceAppRef} disabled={Boolean(baseVersion)} onChange={e=>change({sourceAppRef:e.target.value,sourceBinding:undefined})} required><option value="">{t('ontology.chooseApp')}</option>{draft.sourceAppRef&&!apps?.objects.some(a=>a.ref===draft.sourceAppRef)&&<option value={draft.sourceAppRef}>{draft.sourceAppRef}</option>}{apps?.objects.map(a=><option key={a.ref} value={a.ref}>{a.title}</option>)}</SelectInput></FormField>
   {!baseVersion&&<div className="data-map-actions">{after&&<Button onClick={()=>setAfter(undefined)}>{t('map.firstPage')}</Button>}{apps?.nextCursor&&<Button onClick={()=>setAfter(apps.nextCursor!)}>{t('map.nextPage')}</Button>}{appError&&<FeedbackNotice tone="error">{t('ontology.failed')}</FeedbackNotice>}</div>}
   {draft.sourceAppRef&&<OntologySourceEditor key={draft.sourceAppRef} draft={draft} onChange={change}/>}
   <h3>{t('ontology.types')}</h3>
   {draft.types.map((type,i)=><section className="ontology-contract" key={i}>
    <div className="ontology-fields"><FormField label={t('ontology.typeKey')}><TextInput value={type.key} onChange={e=>typeChange(i,{key:e.target.value})} required/></FormField><FormField label={t('ontology.name')}><TextInput value={type.label} onChange={e=>typeChange(i,{label:e.target.value})} required/></FormField><FormField label={t('ontology.dataset')}><TextInput value={type.dataset} onChange={e=>typeChange(i,{dataset:e.target.value})} required/></FormField><FormField label={t('ontology.keyProperty')}><SelectInput value={type.keyProperty} onChange={e=>typeChange(i,{keyProperty:e.target.value})}>{type.properties.map((p,n)=><option key={n} value={p.key}>{p.key}</option>)}</SelectInput></FormField></div>
    <FieldEditor fields={type.properties} mapping onChange={properties=>typeChange(i,{properties:properties as typeof type.properties})}/>
    <Button disabled={draft.types.length===1} onClick={()=>change({types:draft.types.filter((_,n)=>n!==i)})}>{t('ontology.removeType')}</Button>
   </section>)}
   <Button disabled={draft.types.length>=12} onClick={()=>change({types:[...draft.types,{key:'type_'+(draft.types.length+1),label:t('ontology.record'),dataset:'records',keyProperty:'id',properties:[{key:'id',label:t('ontology.identifier'),type:'string',required:true,sourceField:'id'}]}]})}>{t('ontology.addType')}</Button>
   <h3>{t('ontology.relations')}</h3>
   {draft.relations.map((r,i)=>{const update=(v:Partial<typeof r>)=>change({relations:draft.relations.map((a,n)=>n===i?{...a,...v}:a)});return <section className="ontology-contract ontology-fields" key={i}>
    <FormField label={t('ontology.key')}><TextInput value={r.key} onChange={e=>update({key:e.target.value})} required/></FormField><FormField label={t('ontology.name')}><TextInput value={r.label} onChange={e=>update({label:e.target.value})} required/></FormField>
    <FormField label={t('ontology.fromType')}><SelectInput value={r.fromType} onChange={e=>update({fromType:e.target.value,fromProperty:draft.types.find(v=>v.key===e.target.value)?.keyProperty??''})}>{draft.types.map((v,n)=><option key={n} value={v.key}>{v.label}</option>)}</SelectInput></FormField>
    <FormField label={t('ontology.fromProperty')}><SelectInput value={r.fromProperty} onChange={e=>update({fromProperty:e.target.value})}>{draft.types.find(v=>v.key===r.fromType)?.properties.map((p,n)=><option key={n} value={p.key}>{p.key}</option>)}</SelectInput></FormField>
    <OntologyRelationTarget relation={r} types={draft.types} onChange={update}/>
    <FormField label={t('ontology.cardinality')}><SelectInput value={r.cardinality} onChange={e=>update({cardinality:e.target.value as 'one'|'many'})}><option value="one">{t('ontology.one')}</option><option value="many">{t('ontology.many')}</option></SelectInput></FormField>
    <Button onClick={()=>change({relations:draft.relations.filter((_,n)=>n!==i)})}>{t('ontology.remove')}</Button>
   </section>;})}
   <Button disabled={draft.relations.length>=30} onClick={()=>change({relations:[...draft.relations,{key:'relation_'+(draft.relations.length+1),label:t('ontology.relation'),fromType:draft.types[0].key,fromProperty:draft.types[0].keyProperty,toType:draft.types[0].key,cardinality:'one'}]})}>{t('ontology.addRelation')}</Button>
   <h3>{t('ontology.actions')}</h3><p className="data-map-scope">{t('ontology.unbound')}</p>
   {draft.actions.map((a,i)=><ActionEditor key={i} action={a} types={draft.types} onChange={value=>change({actions:draft.actions.map((v,n)=>n===i?value:v)})} onRemove={()=>change({actions:draft.actions.filter((_,n)=>n!==i)})}/>)}
   <Button disabled={draft.actions.length>=20} onClick={()=>change({actions:[...draft.actions,{key:'action_'+(draft.actions.length+1),label:t('ontology.action'),targetType:draft.types[0].key,effect:'read',approval:'required',execution:'unbound',inputs:[]}]})}>{t('ontology.addAction')}</Button>
   <FormField label={t('ontology.changeNote')}><TextArea value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} required/></FormField>
  </fieldset>
  {error&&<FeedbackNotice tone="error">{error}</FeedbackNotice>}
  <div className="data-map-actions"><Button type="submit" isLoading={busy}>{t('ontology.publish')}</Button><Button disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button></div>
 </form>;
}
function FieldEditor({fields,mapping=false,onChange}:{fields:(OntologyField&{sourceField?:string})[];mapping?:boolean;onChange(fields:(OntologyField&{sourceField?:string})[]):void}){
 const{t}=useI18n();return <div>{fields.map((f,i)=>{const update=(value:Partial<typeof f>)=>onChange(fields.map((v,n)=>n===i?{...v,...value}:v));return <div className="ontology-field-row" key={i}>
  <FormField label={t('ontology.fieldKey')}><TextInput value={f.key} onChange={e=>update({key:e.target.value})} required/></FormField><FormField label={t('ontology.name')}><TextInput value={f.label} onChange={e=>update({label:e.target.value})} required/></FormField>
  <FormField label={t('ontology.fieldType')}><SelectInput value={f.type} onChange={e=>{const type=e.target.value as OntologyField['type'];const{values,...rest}=f;onChange(fields.map((v,n)=>n===i?{...rest,type,...type==='enum'?{values:['value']}: {}}:v));}}>{(['string','number','boolean','date','enum','string[]'] as const).map(value=><option key={value} value={value}>{t(`ontology.value.${value}`)}</option>)}</SelectInput></FormField>
  {mapping&&<FormField label={t('ontology.sourceField')}><TextInput value={f.sourceField??''} onChange={e=>update({sourceField:e.target.value})} required/></FormField>}
  {f.type==='enum'&&<FormField label={t('ontology.values')}><TextInput value={f.values?.join(', ')??''} onChange={e=>update({values:e.target.value.split(',').map(v=>v.trim())})} required/></FormField>}
  <label><input type="checkbox" checked={f.required} onChange={e=>update({required:e.target.checked})}/>{t('ontology.required')}</label><Button onClick={()=>onChange(fields.filter((_,n)=>n!==i))}>{t('ontology.remove')}</Button>
 </div>;})}<Button disabled={fields.length>= (mapping?30:20)} onClick={()=>onChange([...fields,{key:'field_'+(fields.length+1),label:t('ontology.field'),type:'string',required:false,...mapping?{sourceField:'field_'+(fields.length+1)}:{}}])}>{t('ontology.addField')}</Button></div>;
}
function ActionEditor({action,types,onChange,onRemove}:{action:OntologyDefinition['actions'][number];types:OntologyDefinition['types'];onChange(value:OntologyDefinition['actions'][number]):void;onRemove():void}){
 const{t}=useI18n();return <section className="ontology-contract"><div className="ontology-fields"><FormField label={t('ontology.key')}><TextInput value={action.key} onChange={e=>onChange({...action,key:e.target.value})} required/></FormField><FormField label={t('ontology.name')}><TextInput value={action.label} onChange={e=>onChange({...action,label:e.target.value})} required/></FormField><FormField label={t('ontology.targetType')}><SelectInput value={action.targetType} onChange={e=>onChange({...action,targetType:e.target.value})}>{types.map((v,n)=><option key={n} value={v.key}>{v.label}</option>)}</SelectInput></FormField><FormField label={t('ontology.effect')}><SelectInput value={action.effect} onChange={e=>onChange({...action,effect:e.target.value as 'read'|'write'})}><option value="read">{t('ontology.read')}</option><option value="write">{t('ontology.write')}</option></SelectInput></FormField></div><h4>{t('ontology.inputs')}</h4><FieldEditor fields={action.inputs} onChange={inputs=>onChange({...action,inputs})}/><Button onClick={onRemove}>{t('ontology.remove')}</Button></section>;
}
