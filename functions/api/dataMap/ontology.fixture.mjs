import {relationshipFixture} from '../ontology/relationships.fixture.mjs';
import {createDataMapApi} from './service.ts';
import {HttpError} from '../http.ts';
export async function ontologyMapFixture(t){
 const f=await relationshipFixture(t),calls=[];
 const appObjects={crm:{id:'crm',name:'CRM App',status:'published'},accounts:{id:'accounts',name:'Accounts App',status:'published'}};
 const deps={resolveCurrentUser:async c=>{if(!c.user)throw new HttpError(401,'not_authenticated');return c.user;},apps:async(c,path)=>{
  calls.push(path);const match=path.match(/^\/data-map\/apps\/([^/]+)(\/versions)?$/);
  if(path==='/data-map/apps')return{objects:Object.values(appObjects).filter(a=>!f.deniedModels.has('ml:v1:app:'+a.id)),nextCursor:null};
  if(!match||!appObjects[match[1]]||f.deniedModels.has('ml:v1:app:'+match[1])||c.user.id!=='alice')throw new HttpError(404,'not_found');
  return match[2]?{objects:[],nextCursor:null}:{object:appObjects[match[1]]};
 },run:async()=>{throw Error('Runtime is not involved in model metadata');}};
 const api=createDataMapApi(deps),metadataOnly=createDataMapApi({...deps,allowOntology:false});
 const ctx=(params={},user='alice')=>f.context(params,user);
 function seed(key,definition,version=1){
  if(version===1)f.db.database.prepare('INSERT INTO ontology_models VALUES(?,?,?,?,?)').run(key,definition.sourceAppRef,1,definition.label,'now');
  f.db.database.prepare('INSERT INTO ontology_versions VALUES(?,?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),key,version,JSON.stringify(definition),'fixture-digest-'+version,'Fixture','alice',crypto.randomUUID(),'now');
  f.db.database.prepare('UPDATE ontology_models SET current_version=?,label=? WHERE key=?').run(version,definition.label,key);
 }
 return{...f,map:api,metadataOnly,ctx,calls,seed};
}
