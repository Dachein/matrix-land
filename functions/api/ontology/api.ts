import {createOntologyApi} from './service.ts';
import {resolveBoundPortalUser} from '../identity/subjectBindings.ts';
import {readMapApps} from '../dataMap/api.ts';
import {parseObjectRef} from '../../../src/shared/dataMap.ts';
import {createOntologySourceClient} from './sourceApp.ts';
import {HttpError} from '../http.ts';
export function createOntologyServices(){return{ontologyApi:createOntologyApi({resolveCurrentUser:resolveBoundPortalUser,records:createOntologySourceClient(),resolveSource:(context,ref)=>{
 let parsed;try{parsed=parseObjectRef(ref);if(parsed.kind!=='app')throw Error();}catch{throw new HttpError(400,'ontology_source_invalid');}
 return readMapApps(context,'/data-map/apps/'+encodeURIComponent(parsed.id));
}})};}
