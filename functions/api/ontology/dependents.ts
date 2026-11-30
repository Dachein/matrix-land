import {HttpError,requireDb} from '../http.ts';
import type {PagesContext} from '../env.ts';
import type {OntologyDefinition,OntologyDependentVersion,OntologyDependentsPage} from '../../../src/shared/ontology.ts';
import {decodeRecordCursor,encodeRecordCursor} from './recordCursor.ts';

type DependencyRow={
  modelKey:string;version:number;currentVersion:number;definitionJson:string;sourceAppRef:string;
};

/** The caller has already authorized the exact target model version. */
export async function readOntologyDependents(
  context:PagesContext,userId:string,target:OntologyDependentsPage['target'],after:string|null,
  authorize:(sourceAppRef:string)=>Promise<unknown>,
  record?:{type:string;id:string;digest:string}
):Promise<OntologyDependentsPage> {
  const db=requireDb(context.env.DB);
  const binding=JSON.stringify(record?['ontology-incoming',userId,target.modelKey,target.version,record.type,record.id,record.digest]:['ontology-dependents',userId,target.modelKey,target.version]);
  let cursorKey='',cursorVersion=0;
  if(after!==null){
    const position=await decodeRecordCursor(context.env.APPS_JWT_SECRET,binding,after);
    const cursor=/^([a-z][a-z0-9_]{0,63})-([1-9]\d{0,5})$/.exec(position);
    if(!cursor||Number(cursor[2])>100000)throw new HttpError(400,'ontology_record_cursor_invalid');
    cursorKey=cursor[1]!;
    cursorVersion=Number(cursor[2]);
  }
  const pageSize=10;
  const rows=(await db.prepare(`
    SELECT d.source_model_key AS modelKey,d.source_version AS version,
           m.current_version AS currentVersion,v.definition_json AS definitionJson,m.source_app_ref AS sourceAppRef
    FROM ontology_model_dependencies d
    JOIN ontology_versions v ON v.model_key=d.source_model_key AND v.version=d.source_version
    JOIN ontology_models m ON m.key=d.source_model_key AND m.current_version>=d.source_version
    WHERE d.target_model_key=? AND d.target_version=?
      AND (d.source_model_key,d.source_version)>(?,?)
    ORDER BY d.source_model_key,d.source_version LIMIT ?
  `).bind(target.modelKey,target.version,cursorKey,cursorVersion,pageSize+1).all<DependencyRow>()).results??[];

  const page=rows.slice(0,pageSize);
  const apps=[...new Set(page.map(row=>row.sourceAppRef))];
  const permissions=new Map(await Promise.all(apps.map(async app=>{
    try{await authorize(app);return [app,true] as const;}
    catch(error){if(error instanceof HttpError&&[403,404].includes(error.status))return [app,false] as const;throw error;}
  })));
  const dependents:OntologyDependentVersion[]=[];
  for(const row of page){
    if(!permissions.get(row.sourceAppRef))continue;
    const definition=JSON.parse(row.definitionJson) as OntologyDefinition;
    const relations=definition.relations
      .filter(relation=>relation.targetModel?.key===target.modelKey&&relation.targetModel.version===target.version)
      .map(({key,label,fromType,fromProperty,toType})=>({key,label,fromType,fromProperty,toType}));
    if(relations.length===0)throw new HttpError(502,'ontology_dependency_invalid');
    const matching=record?relations.filter(relation=>relation.toType===record.type):relations;
    if(matching.length)dependents.push({modelKey:row.modelKey,version:row.version,label:definition.label,isCurrent:row.currentVersion===row.version,relations:matching});
  }
  const last=page.at(-1);
  const nextCursor=rows.length>pageSize&&last
    ? await encodeRecordCursor(context.env.APPS_JWT_SECRET,binding,`${last.modelKey}-${last.version}`)
    : null;
  return {target,dependents,nextCursor};
}
