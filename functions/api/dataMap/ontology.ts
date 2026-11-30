import {parseObjectRef,type ObjectRef} from '../../../src/shared/dataMap.ts';
import type {OntologyDefinition} from '../../../src/shared/ontology.ts';
import type {PagesContext} from '../env.ts';
import {HttpError,requireDb} from '../http.ts';
import {encodeRecordCursor,decodeRecordCursor} from '../ontology/recordCursor.ts';

type Model={id:string;name:string;currentVersion:number;sourceAppRef:string};
const projection='key AS id,label AS name,current_version AS currentVersion,source_app_ref AS sourceAppRef';
export function createOntologyMapSource(authorizeApp:(context:PagesContext,ref:ObjectRef)=>Promise<unknown>){
 async function authorize(context:PagesContext,model:Model){
  const reference=parseObjectRef(model.sourceAppRef);if(reference.kind!=='app')throw new HttpError(502,'data_map_source_invalid');
  await authorizeApp(context,reference);
 }
 async function model(context:PagesContext,key:string){
  const value=await requireDb(context.env.DB).prepare(`SELECT ${projection} FROM ontology_models WHERE key=? AND current_version>0`).bind(key).first<Model>();
  if(!value)throw new HttpError(404,'data_map_object_not_found');await authorize(context,value);return value;
 }
 function version(value:{version:number;definitionJson:string},parent:Model){
  const definition=JSON.parse(value.definitionJson) as OntologyDefinition;
  return {...parent,id:String(value.version),name:definition.label+' · v'+value.version,status:'published',definition};
 }
 return{
  async read(context:PagesContext,ref:ObjectRef){
   const parent=await model(context,ref.kind==='ontology_model'?ref.id:ref.parentId!);
   if(ref.kind==='ontology_model')return {...parent,status:'published'};
   const value=await requireDb(context.env.DB).prepare('SELECT version,definition_json AS definitionJson FROM ontology_versions WHERE model_key=? AND version=?').bind(parent.id,Number(ref.id)).first<{version:number;definitionJson:string}>();
   if(!value)throw new HttpError(404,'data_map_object_not_found');return version(value,parent);
  },
  async appModels(context:PagesContext,sourceAppRef:string){
   return (await requireDb(context.env.DB).prepare('SELECT key FROM ontology_models WHERE source_app_ref=? AND current_version>0 ORDER BY key LIMIT 11').bind(sourceAppRef).all<{key:string}>()).results??[];
  },
  async list(context:PagesContext,userId:string,kind:'ontology_model'|'ontology_version',parent:string|null,cursor:string|null){
   const db=requireDb(context.env.DB),prefix='mlc:v1:'+kind+':',binding=JSON.stringify(['data-map-ontology',userId,kind,parent]);
   let after:string|undefined;
   if(cursor){if(!cursor.startsWith(prefix))throw new HttpError(400,'data_map_invalid_cursor');after=await decodeRecordCursor(context.env.APPS_JWT_SECRET,binding,cursor.slice(prefix.length));}
   const next=(value:string)=>encodeRecordCursor(context.env.APPS_JWT_SECRET,binding,value).then(cursor=>prefix+cursor);
   if(kind==='ontology_version'){
    const reference=parseObjectRef(parent??'');if(reference.kind!=='ontology_model')throw new HttpError(400,'data_map_parent_invalid');
    const root=await model(context,reference.id),before=after===undefined?100001:Number(after);
    if(!Number.isSafeInteger(before)||before<1||before>100001)throw new HttpError(400,'data_map_invalid_cursor');
    const values=(await db.prepare('SELECT version,definition_json AS definitionJson FROM ontology_versions WHERE model_key=? AND version<? ORDER BY version DESC LIMIT 51').bind(root.id,before).all<{version:number;definitionJson:string}>()).results??[];
    return {values:values.slice(0,50).map(v=>version(v,root)),parentId:root.id,nextCursor:values.length>50?await next(String(values[49].version)):null};
   }
   if(after!==undefined&&!/^[a-z][a-z0-9_]{0,63}$/.test(after))throw new HttpError(400,'data_map_invalid_cursor');
   if(parent){const reference=parseObjectRef(parent);if(reference.kind!=='app')throw new HttpError(400,'data_map_parent_invalid');await authorizeApp(context,reference);}
   const values=(await db.prepare(`SELECT ${projection} FROM ontology_models WHERE key>? AND current_version>0 ${parent?'AND source_app_ref=?':''} ORDER BY key LIMIT 21`).bind(after??'',...(parent?[parent]:[])).all<Model>()).results??[];
   const visible:(Model&{status:string})[]=[],permissions=new Map<string,boolean>();
   for(const value of values.slice(0,20)){
    if(!permissions.has(value.sourceAppRef)){
     try{await authorize(context,value);permissions.set(value.sourceAppRef,true);}catch(error){if(error instanceof HttpError&&[403,404].includes(error.status))permissions.set(value.sourceAppRef,false);else throw error;}
    }
    if(permissions.get(value.sourceAppRef))visible.push({...value,status:'published'});
   }
   return {values:visible,parentId:undefined,nextCursor:values.length>20?await next(values[19].id):null};
  }
 };
}
