import {ontologyDefinitionSchema,validateOntologyRecord,type OntologyModel,type OntologyVersion,type OntologyDetail,type OntologyIncomingPage} from '../../../src/shared/ontology.ts';
import {workspaceModulesFromEnv} from '../../../src/shared/workspaceModules.ts';
import {HttpError,requireDb} from '../http.ts';
import type {PagesContext} from '../env.ts';
import {ontologyBody,exactKeys,modelKey,relationshipContext} from './input.ts';
import {encodeOntologyCursor,decodeOntologyCursor} from './cursor.ts';
import type {createOntologySourceClient} from './sourceApp.ts';
import {assertDatasetMapping,assertSourceMapping,mapSourceRecord} from './mapping.ts';
import {encodeRecordCursor,decodeRecordCursor} from './recordCursor.ts';
import {readOntologyRelationship} from './relationships.ts';
import {readOntologyDependents} from './dependents.ts';
import {readOntologyReferrers,verifyRelationshipAnchor} from './referrers.ts';

type Identity={id:string;role:string};
type VersionRow={modelKey:string;version:number;definitionJson:string;changeNote:string;createdAt:string;digest:string;createdBy:string};
const modelProjection='key,source_app_ref AS sourceAppRef,current_version AS version,label,updated_at AS updatedAt';
const versionProjection='model_key AS modelKey,version,definition_json AS definitionJson,change_note AS changeNote,created_at AS createdAt,digest,actor_user_id AS createdBy';
const version=(row:VersionRow):OntologyVersion=>({modelKey:row.modelKey,version:row.version,definition:JSON.parse(row.definitionJson),changeNote:row.changeNote,createdAt:row.createdAt,digest:row.digest,createdBy:row.createdBy});
export function createOntologyApi(deps:{resolveCurrentUser(context:PagesContext):Promise<Identity>;resolveSource(context:PagesContext,appRef:string):Promise<unknown>;records?:ReturnType<typeof createOntologySourceClient>}){
 async function identity(context:PagesContext){const user=await deps.resolveCurrentUser(context);if(!workspaceModulesFromEnv(context.env).includes('studio'))throw new HttpError(404,'ontology_module_disabled');return user;}
 async function readableModel(context:PagesContext,key:string){
  const row=await requireDb(context.env.DB).prepare(`SELECT ${modelProjection} FROM ontology_models WHERE key=? AND current_version>0`).bind(modelKey(key)).first<OntologyModel>();
  if(!row)throw new HttpError(404,'ontology_not_found');await deps.resolveSource(context,row.sourceAppRef);return row;
 }
 async function readVersion(context:PagesContext,key:string,number:number){const row=await requireDb(context.env.DB).prepare(`SELECT ${versionProjection} FROM ontology_versions WHERE model_key=? AND version=?`).bind(key,number).first<VersionRow>();if(!row)throw new HttpError(404,'ontology_version_not_found');return version(row);}
 function positiveVersion(value:string|null){
  if(!value||!(/^[1-9]\d{0,5}$/).test(value)||Number(value)>100000)throw new HttpError(400,'ontology_version_invalid');
  return Number(value);
 }
 async function incomingAnchor(context:PagesContext,key:string,params:URLSearchParams,extra:string[]=[]){
  const user=await identity(context);
  for(const name of params.keys())if(!['version','type','id','after',...extra].includes(name)||params.getAll(name).length!==1)throw new HttpError(400,'ontology_input_invalid');
  const selected=positiveVersion(params.get('version')),type=params.get('type'),id=params.get('id');
  if(!type||!id?.trim()||id.length>256)throw new HttpError(400,'ontology_input_invalid');
  const model=await readableModel(context,key),revision=await readVersion(context,key,selected);
  if(!deps.records)throw new HttpError(503,'ontology_source_unavailable');
  const anchor=await verifyRelationshipAnchor(context,deps.records,revision,type,id);
  return {userId:user.id,model,revision,anchor,reader:deps.records};
 }
 return{
  async incoming(input:PagesContext,key:string):Promise<OntologyIncomingPage>{
   const context=relationshipContext(input),params=new URL(context.request.url).searchParams;
   const {userId,model,revision,anchor}=await incomingAnchor(context,key,params);
   const relations=revision.definition.relations.filter(item=>!item.targetModel&&item.toType===anchor.type)
    .map(({key,label,fromType,fromProperty,toType})=>({key,label,fromType,fromProperty,toType}));
   const local=relations.length?{modelKey:key,version:revision.version,label:revision.definition.label,isCurrent:model.version===revision.version,relations}:null;
   const {dependents,nextCursor}=await readOntologyDependents(context,userId,anchor,params.get('after'),app=>deps.resolveSource(context,app),anchor);
   return {anchor,local,dependents,nextCursor};
  },
  async referrers(input:PagesContext,key:string){
   const context=relationshipContext(input),params=new URL(context.request.url).searchParams;
   const {userId,revision,anchor,reader}=await incomingAnchor(context,key,params,['source','sourceVersion','relation']);
   const sourceKey=modelKey(params.get('source')??''),sourceVersion=positiveVersion(params.get('sourceVersion'));
   const relationKey=modelKey(params.get('relation')??'');
   if(sourceKey!==key)await readableModel(context,sourceKey);
   const sourceRevision=sourceKey===key&&sourceVersion===anchor.version?revision:await readVersion(context,sourceKey,sourceVersion);
   return readOntologyReferrers({context,userId,anchor,revision:sourceRevision,relationKey,after:params.get('after'),source:reader});
  },
  async dependents(context:PagesContext,key:string){
   const user=await identity(context);
   const params=new URL(context.request.url).searchParams;
   for(const name of params.keys())if(!['version','after'].includes(name)||params.getAll(name).length!==1)throw new HttpError(400,'ontology_input_invalid');
   const rawVersion=params.get('version')??'',number=Number(rawVersion);
   if(!/^[1-9]\d{0,5}$/.test(rawVersion)||number>100000)throw new HttpError(400,'ontology_version_invalid');
   await readableModel(context,key);
   await readVersion(context,key,number);
   return readOntologyDependents(context,user.id,{modelKey:key,version:number},params.get('after'),
    app=>deps.resolveSource(context,app));
  },
  async related(context:PagesContext,key:string){
   const user=await identity(context);await readableModel(context,key);
   const params=new URL(context.request.url).searchParams;
   for(const name of params.keys())if(!['version','relation','id','after'].includes(name)||params.getAll(name).length!==1)throw new HttpError(400,'ontology_input_invalid');
   const number=Number(params.get('version')),relationKey=params.get('relation'),id=params.get('id');
   if(!Number.isSafeInteger(number)||number<1||!relationKey||!id?.trim()||id.length>256)throw new HttpError(400,'ontology_input_invalid');
   const revision=await readVersion(context,key,number),relation=revision.definition.relations.find(r=>r.key===relationKey);
   if(!relation)throw new HttpError(400,'ontology_relation_not_found');
   let target=revision;
   if(relation.targetModel){await readableModel(context,relation.targetModel.key);target=await readVersion(context,relation.targetModel.key,relation.targetModel.version);}
   if(!deps.records)throw new HttpError(503,'ontology_source_unavailable');
   return readOntologyRelationship({context,userId:user.id,revision,target,relationKey,id,after:params.get('after'),source:deps.records});
  },
  async sourceCatalog(context:PagesContext){
   await identity(context);
   const url=new URL(context.request.url);for(const name of url.searchParams.keys())if(name!=='app'||url.searchParams.getAll(name).length!==1)throw new HttpError(400,'ontology_input_invalid');
   const ref=url.searchParams.get('app');if(!ref||ref.length>240)throw new HttpError(400,'ontology_source_invalid');
   await deps.resolveSource(context,ref);
   if(!deps.records)throw new HttpError(503,'ontology_source_unavailable');
   return deps.records.catalog(context,ref);
  },
  async records(context:PagesContext,key:string){
   const user=await identity(context),model=await readableModel(context,key),url=new URL(context.request.url);
   for(const name of url.searchParams.keys())if(!['version','type','after','limit','id'].includes(name)||url.searchParams.getAll(name).length!==1)throw new HttpError(400,'ontology_input_invalid');
   const number=Number(url.searchParams.get('version')),typeKey=url.searchParams.get('type');
   if(!Number.isSafeInteger(number)||number<1||!typeKey)throw new HttpError(400,'ontology_input_invalid');
   const revision=await readVersion(context,key,number),definition=revision.definition,type=definition.types.find(t=>t.key===typeKey);
   if(!type)throw new HttpError(400,'ontology_type_not_found');
   if(!definition.sourceBinding)throw new HttpError(409,'ontology_source_unbound');
   if(!deps.records)throw new HttpError(503,'ontology_source_unavailable');
   const id=url.searchParams.get('id'),cursor=url.searchParams.get('after'),limit=Number(url.searchParams.get('limit')??20);
   if(id!==null&&(!id.trim()||id.length>256||cursor!==null||url.searchParams.has('limit'))||!Number.isInteger(limit)||limit<1||limit>50)throw new HttpError(400,'ontology_input_invalid');
   const binding=JSON.stringify([user.id,key,revision.version,revision.digest,type.key,definition.sourceBinding]);
   const after=cursor===null?undefined:await decodeRecordCursor(context.env.APPS_JWT_SECRET,binding,cursor);
   const result=await deps.records.data(context,model.sourceAppRef,definition.sourceBinding,type.dataset,id===null?{after,limit}:{id});
   assertDatasetMapping(type,result.dataset);
   const records=result.records.map(record=>mapSourceRecord(definition,type,record));
   const common={modelKey:key,version:revision.version,type:type.key,digest:revision.digest,binding:result.binding,observedAt:new Date().toISOString(),mappingVerified:true as const,relationshipsVerified:false as const,actionsExecutable:false as const};
   if(id!==null)return {...common,record:records[0]};
   return {...common,records,nextCursor:result.nextCursor===null?null:await encodeRecordCursor(context.env.APPS_JWT_SECRET,binding,result.nextCursor)};
  },
  async list(context:PagesContext){
   const user=await identity(context),url=new URL(context.request.url),cursor=url.searchParams.get('after');
   const after=cursor?await decodeOntologyCursor(context.env.APPS_JWT_SECRET,user.id,cursor):'';
   const rows=(await requireDb(context.env.DB).prepare(`SELECT ${modelProjection} FROM ontology_models WHERE key>? AND current_version>0 ORDER BY key LIMIT 21`).bind(after).all<OntologyModel>()).results??[];
   const models:OntologyModel[]=[],permissions=new Map<string,boolean>();
   for(const row of rows.slice(0,20)){
    if(!permissions.has(row.sourceAppRef)){try{await deps.resolveSource(context,row.sourceAppRef);permissions.set(row.sourceAppRef,true);}catch(error){if(error instanceof HttpError&&[403,404].includes(error.status))permissions.set(row.sourceAppRef,false);else throw error;}}
    if(permissions.get(row.sourceAppRef))models.push(row);
   }
   return{models,nextCursor:rows.length>20?await encodeOntologyCursor(context.env.APPS_JWT_SECRET,user.id,rows[19].key):null,canPublish:user.role==='admin'};
  },
  async detail(context:PagesContext,key:string):Promise<OntologyDetail>{
   await identity(context);const model=await readableModel(context,key),url=new URL(context.request.url);
   const requested=url.searchParams.get('version'),number=requested===null?model.version:Number(requested);
   const beforeParam=url.searchParams.get('before'),before=beforeParam===null?model.version+1:Number(beforeParam);
   if(!Number.isSafeInteger(number)||number<1||!Number.isSafeInteger(before)||before<1)throw new HttpError(400,'ontology_version_invalid');
   const revision=await readVersion(context,key,number);
   const history=(await requireDb(context.env.DB).prepare('SELECT version,change_note AS changeNote,created_at AS createdAt FROM ontology_versions WHERE model_key=? AND version<? ORDER BY version DESC LIMIT 21').bind(key,before).all<{version:number;changeNote:string;createdAt:string}>()).results??[];
   return{model,revision,mappingVerified:false,actionsExecutable:false,history:history.slice(0,20),historyBefore:history.length>20?history[19].version:null};
  },
  async publish(context:PagesContext,key:string){
   const user=await identity(context);if(user.role!=='admin')throw new HttpError(403,'admin_required');modelKey(key);
   const db=requireDb(context.env.DB),input=await ontologyBody(context.request);exactKeys(input,['baseVersion','definition','changeNote']);
   const parsed=ontologyDefinitionSchema.safeParse(input.definition),base=input.baseVersion;
   if(!parsed.success||typeof base!=='number'||!Number.isSafeInteger(base)||base<0||base>=100000||typeof input.changeNote!=='string'||!input.changeNote.trim()||input.changeNote.trim().length>1000)throw new HttpError(400,'ontology_definition_invalid');
   const requestKey=context.request.headers.get('idempotency-key')??'';if(!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(requestKey))throw new HttpError(400,'idempotency_key_required');
   const definition=parsed.data,changeNote=input.changeNote.trim(),json=JSON.stringify(definition);
   const existing=await db.prepare(`SELECT ${modelProjection} FROM ontology_models WHERE key=?`).bind(key).first<OntologyModel>();
   if(existing){await deps.resolveSource(context,existing.sourceAppRef);if(existing.sourceAppRef!==definition.sourceAppRef)throw new HttpError(409,'ontology_source_immutable');}
   await deps.resolveSource(context,definition.sourceAppRef);
   const id=crypto.randomUUID(),now=new Date().toISOString(),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json)))).map(v=>v.toString(16).padStart(2,'0')).join('');
   const replay=await db.prepare('SELECT model_key AS modelKey,version,definition_json AS definitionJson,change_note AS changeNote FROM ontology_versions WHERE actor_user_id=? AND request_key=?').bind(user.id,requestKey).first<{modelKey:string;version:number;definitionJson:string;changeNote:string}>();
   if(replay){if(replay.modelKey!==key||replay.version!==base+1||replay.definitionJson!==json||replay.changeNote!==changeNote)throw new HttpError(409,'idempotency_key_conflict');return{revision:await readVersion(context,key,replay.version),replayed:true};}
   if((existing?.version??0)!==base)throw new HttpError(409,'ontology_version_conflict');
   for(const relation of definition.relations){
    if(!relation.targetModel)continue;
    await readableModel(context,relation.targetModel.key);
    const target=await readVersion(context,relation.targetModel.key,relation.targetModel.version);
    if(!target.definition.types.some(t=>t.key===relation.toType))throw new HttpError(409,'ontology_relation_target_invalid');
    if(!target.definition.sourceBinding)throw new HttpError(409,'ontology_source_unbound');
   }
   if(definition.sourceBinding){if(!deps.records)throw new HttpError(503,'ontology_source_unavailable');assertSourceMapping(definition,await deps.records.catalog(context,definition.sourceAppRef));}
   await db.batch([
    db.prepare('INSERT INTO ontology_models(key,source_app_ref,current_version,label,updated_at) VALUES(?,?,0,?,?) ON CONFLICT(key) DO NOTHING').bind(key,definition.sourceAppRef,definition.label,now),
    db.prepare(`INSERT INTO ontology_versions(id,model_key,version,definition_json,digest,change_note,actor_user_id,request_key,created_at)
     SELECT ?,key,?,?,?,?,?,?,? FROM ontology_models WHERE key=? AND current_version=? AND source_app_ref=?
     ON CONFLICT DO NOTHING`).bind(id,base+1,json,digest,changeNote,user.id,requestKey,now,key,base,definition.sourceAppRef),
    db.prepare('UPDATE ontology_models SET current_version=?,label=?,updated_at=? WHERE key=? AND current_version=? AND EXISTS(SELECT 1 FROM ontology_versions WHERE id=?)').bind(base+1,definition.label,now,key,base,id),
    db.prepare('DELETE FROM ontology_models WHERE key=? AND current_version=0 AND NOT EXISTS(SELECT 1 FROM ontology_versions WHERE model_key=?)').bind(key,key)
   ]);
   const stored=await db.prepare('SELECT id,model_key AS modelKey,version,definition_json AS definitionJson,change_note AS changeNote FROM ontology_versions WHERE actor_user_id=? AND request_key=?').bind(user.id,requestKey).first<{id:string;modelKey:string;version:number;definitionJson:string;changeNote:string}>();
   if(!stored)throw new HttpError(409,'ontology_version_conflict');
   if(stored.modelKey!==key||stored.version!==base+1||stored.definitionJson!==json||stored.changeNote!==changeNote)throw new HttpError(409,'idempotency_key_conflict');
   return{revision:await readVersion(context,key,stored.version),replayed:stored.id!==id};
  },
  async validate(context:PagesContext,key:string){
   await identity(context);await readableModel(context,key);const input=await ontologyBody(context.request);exactKeys(input,['version','type','record']);
   if(typeof input.version!=='number'||!Number.isSafeInteger(input.version)||input.version<1||typeof input.type!=='string')throw new HttpError(400,'ontology_input_invalid');
   const revision=await readVersion(context,key,input.version);
   if(!revision.definition.types.some(t=>t.key===input.type))throw new HttpError(400,'ontology_type_not_found');
   return{modelKey:key,version:revision.version,digest:revision.digest,...validateOntologyRecord(revision.definition,input.type,input.record),mappingVerified:false,relationshipsVerified:false,actionsExecutable:false};
  }
 };
}
