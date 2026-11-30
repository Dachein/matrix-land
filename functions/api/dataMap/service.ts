import {isImprovementEvidenceKind,objectRef,parseObjectRef, type ObjectRef,type MapObject,type MapDetail,type MapPage} from '../../../src/shared/dataMap.ts';
import {HttpError,requireDb} from '../http.ts';
import type {PagesContext} from '../env.ts';
import {workspaceModulesFromEnv} from '../../../src/shared/workspaceModules.ts';
import {createOntologyMapSource} from './ontology.ts';
import type {OntologyDefinition} from '../../../src/shared/ontology.ts';
import {readOntologyDependents} from '../ontology/dependents.ts';
import {createReleaseObservationMapSource} from './releaseObservations.ts';
import {createKnowledgeMapSource,type KnowledgeMapReader} from './knowledge.ts';
import {improvementEvidenceSource} from './improvementEvidence.ts';
import {readReleaseRecurrence} from '../../../src/shared/improvementRelease.ts';
import {readReleaseRecurrences} from '../improvements/releaseRecurrences.ts';
import {completedExecutionEvidence} from '../improvements/executionEvidence.ts';

type Row=Record<string,unknown>;
type Deps<User extends {id:string}>={resolveCurrentUser(context:PagesContext):Promise<User>; apps(context:PagesContext,path:string):Promise<Row>; run(context:PagesContext,ref:{mateId:string;taskId:string;runId:string}):Promise<Row>;allowOntology?:boolean;allowImprovementEvidence?:boolean;readRelease?(context:PagesContext,user:User,appId:string,deploymentId:string):Promise<unknown>;readPortalRelease?(context:PagesContext,deploymentId:string):Promise<unknown>;knowledge?:KnowledgeMapReader};
type KnowledgeDetail=Awaited<ReturnType<ReturnType<typeof createKnowledgeMapSource>['read']>>;
type EvidenceSource=ReturnType<typeof improvementEvidenceSource>;
type EvidenceDetail=Awaited<ReturnType<EvidenceSource['event'|'verification']>>;
const str=(value:unknown)=>typeof value==='string'?value:'';
function rows(value:unknown):Row[]{if(!Array.isArray(value)||value.some(v=>!v||typeof v!=='object'||Array.isArray(v)))throw new HttpError(502,'data_map_source_invalid');return value;}
function row(value:unknown):Row {if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(502,'data_map_source_invalid');return value as Row;}
function ref(value:string){try{return parseObjectRef(value);}catch{throw new HttpError(400,'invalid_object_reference');}}
export function createDataMapApi<User extends {id:string}>(deps:Deps<User>){
 const {readRelease}=deps;
 const knowledge=deps.knowledge&&createKnowledgeMapSource(deps.knowledge);
 function requireModule(context:PagesContext,kind:string){if(kind.startsWith('ontology_')&&deps.allowOntology===false)throw new HttpError(403,'ontology_metadata_scope_required');if(kind==='knowledge_object'&&!knowledge)throw new HttpError(403,'knowledge_metadata_scope_required');const needed=kind==='knowledge_object'?'knowledge':kind==='run'?'mate':['app','agent','app_version','agent_version','ontology_model','ontology_version'].includes(kind)?'studio':undefined;if(needed&&!workspaceModulesFromEnv(context.env).includes(needed))throw new HttpError(404,'data_map_module_disabled');}
 const ontology=(userId:string)=>createOntologyMapSource((context,reference)=>read(context,userId,reference));
 function project(reference:ObjectRef,value:Row):MapObject{
  if(str(value.id)!==reference.id)throw new HttpError(502,'data_map_source_invalid');
  return {ref:objectRef(reference),kind:reference.kind,title:(str(value.title)||str(value.name)||str(value.displayName)||str(value.objective)||String(value.version??reference.id)).slice(0,240),status:str(value.status).slice(0,80),source:reference.kind==='run'?'runtime':['feedback','task','ontology_model','ontology_version'].includes(reference.kind)?'core':'apps',observedAt:new Date().toISOString()};
 }
 async function read(context:PagesContext,userId:string,reference:ObjectRef):Promise<{node:MapObject;raw:Row;knowledgeDetail?:KnowledgeDetail;evidenceDetail?:EvidenceDetail}>{
  requireModule(context,reference.kind);let value:Row;
  if(reference.kind==='knowledge_object'){
   const knowledgeDetail=await knowledge!.read(context,reference.id);
   return {node:knowledgeDetail.node,raw:{},knowledgeDetail};
  }
  const db=requireDb(context.env.DB);
  if(isImprovementEvidenceKind(reference.kind)){
   if(!deps.allowImprovementEvidence)throw new HttpError(403,'improvement_evidence_scope_required');
   const source=improvementEvidenceSource(db,userId);
   const evidenceDetail=reference.kind==='improvement_verification' ? await source.verification(reference.id) : await source.event(reference.kind,reference.id);
   return {node:evidenceDetail.node,raw:{},evidenceDetail};
  }
  if(reference.kind==='feedback'||reference.kind==='task'){
   const table=reference.kind==='feedback'?'improvement_signals':'improvement_tasks';
   const result=await db.prepare(`SELECT * FROM ${table} WHERE id=? AND author_user_id=?`).bind(reference.id,userId).first<Row>();
   if(!result)throw new HttpError(404,'data_map_object_not_found');value=result;
  }else if(reference.kind.startsWith('ontology_'))value=await ontology(userId).read(context,reference);
  else if(reference.kind==='run')value=await deps.run(context,{mateId:reference.agentId!,taskId:reference.parentId!,runId:reference.id});
  else{
   const root=reference.kind==='app'||reference.kind==='app_version'?'apps':'mates';
   const path=reference.kind.endsWith('_version')?`/data-map/${root}/${reference.parentId}/versions/${reference.id}`:`/data-map/${root}/${reference.id}`;
   value=row((await deps.apps(context,path)).object);
   if(reference.kind==='agent_version'&&value.mateId!==reference.parentId||reference.kind==='app_version'&&value.appId!==reference.parentId)throw new HttpError(502,'data_map_source_invalid');
  }
  return{node:project(reference,value),raw:value};
 }
 return{
  async list(context:PagesContext):Promise<MapPage>{
   const user=await deps.resolveCurrentUser(context),url=new URL(context.request.url),kind=url.searchParams.get('kind')??'feedback',cursor=url.searchParams.get('after');
   if(!['app','agent','feedback','task','app_version','agent_version','ontology_model','ontology_version','knowledge_object'].includes(kind))throw new HttpError(400,'data_map_kind_requires_reference');
   requireModule(context,kind);const typed=kind as ObjectRef['kind'];
   if(kind==='knowledge_object'){
    for(const name of url.searchParams.keys())if(!['kind','parent','after'].includes(name)||url.searchParams.getAll(name).length!==1)throw new HttpError(400,'data_map_invalid_query');
    const parent=url.searchParams.get('parent'), anchor=parent===null?undefined:ref(parent);
    if(anchor&&anchor.kind!=='knowledge_object')throw new HttpError(400,'data_map_parent_invalid');
    return knowledge!.list(context,anchor?.id,cursor);
   }
   if(kind==='ontology_model'||kind==='ontology_version'){
    for(const name of url.searchParams.keys())if(!['kind','parent','after'].includes(name)||url.searchParams.getAll(name).length!==1)throw new HttpError(400,'data_map_invalid_query');
    const parent=url.searchParams.get('parent');if(parent!==null)ref(parent);
    if(kind==='ontology_version'&&!parent)throw new HttpError(400,'data_map_parent_invalid');
    const result=await ontology(user.id).list(context,user.id,kind,parent,cursor);
    return{schemaVersion:1,objects:result.values.map(value=>project({kind,id:value.id,...result.parentId?{parentId:result.parentId}:{}},value)),nextCursor:result.nextCursor};
   }
   if(kind==='feedback'||kind==='task'){
    if(url.searchParams.has('parent'))throw new HttpError(400,'data_map_parent_invalid');
    let after='';if(cursor){const parsed=ref(cursor);if(parsed.kind!==kind)throw new HttpError(400,'data_map_invalid_cursor');await read(context,user.id,parsed);after=parsed.id;}
    const table=kind==='feedback'?'improvement_signals':'improvement_tasks';
    const values=(await requireDb(context.env.DB).prepare(`SELECT * FROM ${table} WHERE author_user_id=? AND id>? ORDER BY id LIMIT 51`).bind(user.id,after).all<Row>()).results??[];
    const selected=values.slice(0,50).map(v=>project({kind:typed,id:str(v.id)},v));
    return{schemaVersion:1,objects:selected,nextCursor:values.length>50?selected.at(-1)!.ref:null};
   }
   let parentId:string|undefined;
   if(kind.endsWith('_version')){const parent=ref(url.searchParams.get('parent')??'');if(parent.kind!==(kind==='app_version'?'app':'agent'))throw new HttpError(400,'data_map_parent_invalid');parentId=parent.id;}
   else if(url.searchParams.has('parent'))throw new HttpError(400,'data_map_parent_invalid');
   const prefix=`mlc:v1:${kind}:`;let continuation='';
   if(cursor){if(!cursor.startsWith(prefix)||!/^[-_A-Za-z0-9]{40,1000}$/.test(cursor.slice(prefix.length)))throw new HttpError(400,'data_map_invalid_cursor');continuation='?after='+encodeURIComponent(cursor.slice(prefix.length));}
   const root=kind==='app'||kind==='app_version'?'apps':'mates';
   const payload=await deps.apps(context,`/data-map/${root}${parentId?`/${parentId}/versions`:''}${continuation}`);
   const values=rows(payload.objects);if(values.length>50||payload.nextCursor!==null&&(typeof payload.nextCursor!=='string'||!/^[-_A-Za-z0-9]{40,1000}$/.test(payload.nextCursor)))throw new HttpError(502,'data_map_source_invalid');
   const objects=values.map(v=>{if(parentId&&(root==='apps'?v.appId:v.mateId)!==parentId)throw new HttpError(502,'data_map_source_invalid');return project({kind:typed,id:str(v.id),...(parentId?{parentId}:{})},v);});
   return{schemaVersion:1,objects,nextCursor:payload.nextCursor?prefix+payload.nextCursor:null};
  },
  async detail(context:PagesContext,value:string):Promise<MapDetail>{
   const user=await deps.resolveCurrentUser(context),reference=ref(value);
   const appRelease=readRelease&&workspaceModulesFromEnv(context.env).includes('studio') ? readRelease : undefined;
   const observationSource=appRelease||deps.readPortalRelease
    ?createReleaseObservationMapSource(appRelease ? (ctx,appId,id)=>appRelease(ctx,user,appId,id) : undefined,deps.readPortalRelease):undefined;
   if(reference.kind==='release_observation'&&!observationSource)throw new HttpError(readRelease?404:403,'data_map_release_observation_unavailable');
   const observation=reference.kind==='release_observation'?await observationSource!.read(context,user.id,reference.id):undefined;
   const {node,raw,knowledgeDetail,evidenceDetail}=observation?{node:observation.node,raw:{} as Row,knowledgeDetail:undefined,evidenceDetail:undefined}:await read(context,user.id,reference);
   const result:MapDetail={schemaVersion:1,object:node,neighbors:[],edges:[],incomplete:false};
   const db=requireDb(context.env.DB);
   function connect(neighbor:MapObject,kind:MapDetail['edges'][number]['kind'],reverse=false){
    if(neighbor.ref===node.ref)return;
    if(!result.neighbors.some(n=>n.ref===neighbor.ref))result.neighbors.push(neighbor);
    const edge={from:reverse?neighbor.ref:node.ref,to:reverse?node.ref:neighbor.ref,kind};
    if(!result.edges.some(e=>e.from===edge.from&&e.to===edge.to&&e.kind===kind))result.edges.push(edge);
   }
   async function link(target:ObjectRef,kind:MapDetail['edges'][number]['kind'],reverse=false){
    try{if(objectRef(target)===node.ref)return;const {node:neighbor}=await read(context,user.id,target);connect(neighbor,kind,reverse);}
    catch(error){if(error instanceof HttpError&&[400,403,404].includes(error.status))return;result.incomplete=true;}
   }
   if(knowledgeDetail){
    if(knowledgeDetail.parent)connect(knowledgeDetail.parent,'contains',true);
    for(const child of knowledgeDetail.children)connect(child,'contains');
    result.incomplete=knowledgeDetail.incomplete;
    const {results=[]}=await db.prepare(`SELECT id FROM improvement_signals
     WHERE author_user_id=? AND subject_type='knowledge' AND subject_id=? ORDER BY created_at DESC, id DESC LIMIT 6`)
     .bind(user.id,reference.id).all<{id:string}>();
    if(results.length>5)result.incomplete=true;
    for(const signal of results.slice(0,5))await link({kind:'feedback',id:signal.id},'reports_on',true);
   }else if(observation){
    await link({kind:'feedback',id:observation.signalId},'has_observation',true);
    await link({kind:'task',id:observation.taskId},'has_observation',true);
    if(observation.releaseRef)await link(observation.releaseRef,'observes_release');
    if(deps.allowImprovementEvidence)await link({kind:'improvement_acceptance',id:observation.acceptanceId},'uses_acceptance');
    try{
     const reports=await readReleaseRecurrences(db,user.id,reference.id);
     if(reports.moreRecurrences)result.incomplete=true;
     for(const report of reports.recurrences)await link({kind:'feedback',id:report.id},'recurs_after',true);
    }catch{result.incomplete=true;}
   }else if(evidenceDetail){
    const item=evidenceDetail.row;
    if('deliveryId' in item){
     result.improvementEvidence={signalId:item.signalId,deliveryId:item.deliveryId};
     const accepted=reference.kind==='improvement_acceptance';
     await link({kind:'task',id:item.taskId},accepted?'has_acceptance':'has_delivery',true);
     if(accepted)await link({kind:'improvement_delivery',id:item.deliveryId},'accepts_delivery');
     if(!accepted&&item.executionId){
      try{
       const {run,releaseId}=await completedExecutionEvidence(db,user.id,item.taskId,item.executionId,JSON.parse(item.executionRun??'null'));
       const source=await read(context,user.id,{kind:'run',id:run.runId,parentId:run.taskId,agentId:run.mateId});
       if(source.raw.taskId!==run.taskId||source.raw.releaseId!==releaseId||source.raw.status!=='completed')throw new HttpError(502,'data_map_evidence_invalid');
       connect(source.node,'uses_run');
      }catch(error){if(!(error instanceof HttpError&&[403,404].includes(error.status)))result.incomplete=true;}
     }
     try{
      const verification=await improvementEvidenceSource(db,user.id).referencedVerification(item);
      if(verification)connect(verification,'checks_candidate');
     }catch{result.incomplete=true;}
    }else{
     result.improvementEvidence={signalId:item.signalId,suiteId:item.suiteId,suiteRevision:item.revision,candidateSha256:item.digest};
     await link({kind:'task',id:item.taskId},'has_verification',true);
    }
   }else if(reference.kind==='ontology_model'){
    await link(parseObjectRef(str(raw.sourceAppRef)),'sourced_from');
    await link({kind:'ontology_version',parentId:reference.id,id:String(raw.currentVersion)},'current_version');
   }else if(reference.kind==='ontology_version'){
    await link({kind:'ontology_model',id:reference.parentId!},'version_of');
    await link(parseObjectRef(str(raw.sourceAppRef)),'sourced_from');
    const definition=raw.definition as OntologyDefinition;
    const targets=[...new Map(definition.relations.filter(r=>r.targetModel).map(r=>[r.targetModel!.key+':'+r.targetModel!.version,r.targetModel!])).values()];
    if(targets.length>10)result.incomplete=true;
    for(const target of targets.slice(0,10))await link({kind:'ontology_version',parentId:target.key,id:String(target.version)},'references_model');
    try{
     const incoming=await readOntologyDependents(context,user.id,{modelKey:reference.parentId!,version:Number(reference.id)},null,
      appRef=>{
       const app=parseObjectRef(appRef);
       if(app.kind!=='app')throw new HttpError(502,'data_map_source_invalid');
       return read(context,user.id,app);
      });
     if(incoming.nextCursor)result.incomplete=true;
     for(const source of incoming.dependents){
      const id=String(source.version);
      const neighbor=project({kind:'ontology_version',parentId:source.modelKey,id},{id,name:source.label+' · v'+id,status:'published'});
      connect(neighbor,'references_model',true);
     }
    }catch{result.incomplete=true;}
   }else if(reference.kind==='feedback'){
    const task=await db.prepare('SELECT id FROM improvement_tasks WHERE signal_id=? AND author_user_id=?').bind(reference.id,user.id).first<{id:string}>();if(task)await link({kind:'task',id:task.id},'proposes');
    if(raw.subject_type==='app'||raw.subject_type==='agent'){try{const target={kind:raw.subject_type,id:str(raw.subject_id)} as ObjectRef;objectRef(target);await link(target,'reports_on');}catch{/* Unverified reporter coordinates are not graph objects. */}}
    if(raw.subject_type==='knowledge'&&knowledge)await link({kind:'knowledge_object',id:str(raw.subject_id)},'reports_on');
    const recurrence=readReleaseRecurrence(str(raw.intake_kind),str(raw.intake_context_json));
    if(recurrence&&observationSource){
     try{connect((await observationSource.read(context,user.id,recurrence.observationId)).node,'recurs_after');}
     catch(error){if(!(error instanceof HttpError&&[403,404].includes(error.status)))result.incomplete=true;}
    }
    const merge=await db.prepare('SELECT target_signal_id AS id FROM improvement_merges WHERE source_signal_id=? AND author_user_id=?').bind(reference.id,user.id).first<{id:string}>();if(merge)await link({kind:'feedback',id:merge.id},'merged_into');
    const children=await db.prepare('SELECT source_signal_id AS id FROM improvement_merges WHERE target_signal_id=? AND author_user_id=? ORDER BY id LIMIT 21').bind(reference.id,user.id).all<{id:string}>();
    if((children.results??[]).length>20)result.incomplete=true;
    for(const child of (children.results??[]).slice(0,20))await link({kind:'feedback',id:child.id},'merged_into',true);
    const sources=await db.prepare("SELECT reference_json AS reference FROM improvement_sources WHERE signal_id=? AND author_user_id=? AND kind='agent_run' ORDER BY id LIMIT 4").bind(reference.id,user.id).all<{reference:string}>();
    if((sources.results??[]).length>3)result.incomplete=true;
    for(const source of(sources.results??[]).slice(0,3)){const sourceRef=JSON.parse(source.reference);await link({kind:'run',id:sourceRef.runId,parentId:sourceRef.taskId,agentId:sourceRef.mateId},'reports_on');}
   }else if(reference.kind==='run'){
    await link({kind:'agent',id:reference.agentId!},'executed_by');
    if(str(raw.releaseId))await link({kind:'agent_version',id:str(raw.releaseId),parentId:reference.agentId!},'uses_version');
   }else if(reference.kind==='task'){
    await link({kind:'feedback',id:str(raw.signal_id)},'proposes',true);
    if(deps.allowImprovementEvidence){
     try{
      const latest=await improvementEvidenceSource(db,user.id).latest(reference.id);
      if(latest){
       await link({kind:'improvement_delivery',id:latest.deliveryId},'has_delivery');
       if(latest.kind==='accepted')await link({kind:'improvement_acceptance',id:latest.id},'has_acceptance');
      }
     }catch{result.incomplete=true;}
    }
   }
   else if(reference.kind.endsWith('_version'))await link({kind:reference.kind==='app_version'?'app':'agent',id:reference.parentId!},'version_of');
   else if(reference.kind==='app'||reference.kind==='agent'){
    if(reference.kind==='app'&&deps.allowOntology!==false){
     try{const models=await ontology(user.id).appModels(context,node.ref);if(models.length>10)result.incomplete=true;for(const model of models.slice(0,10))await link({kind:'ontology_model',id:model.key},'sourced_from',true);}catch{result.incomplete=true;}
    }
    try{
     const payload=await deps.apps(context,`/data-map/${reference.kind==='app'?'apps':'mates'}/${reference.id}/versions`);
     const versions=rows(payload.objects);
     if(versions.length>20||payload.nextCursor)result.incomplete=true;
     for(const version of versions.slice(0,20)){
      const kind=reference.kind==='app'?'app_version':'agent_version';
      if((kind==='app_version'&&version.appId!==reference.id)||(kind==='agent_version'&&version.mateId!==reference.id))throw new HttpError(502,'data_map_source_invalid');
      const neighbor=project({kind,id:str(version.id),parentId:reference.id},version);result.neighbors.push(neighbor);result.edges.push({from:neighbor.ref,to:node.ref,kind:'version_of'});
     }
    }catch{result.incomplete=true;}
   }
   if(observationSource&&(reference.kind==='app_version'||reference.kind==='feedback'||reference.kind==='task')){
    try{
     const related=await observationSource.related(context,user.id,reference);
     if(related.incomplete)result.incomplete=true;
     for(const entry of related.nodes)connect(entry,reference.kind==='app_version'?'observes_release':'has_observation',reference.kind==='app_version');
    }catch{result.incomplete=true;}
   }
   return result;
  }
 };
}
