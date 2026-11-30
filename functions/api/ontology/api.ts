import {createOntologyApi} from './service.ts';
import {resolveBoundPortalUser} from '../identity/subjectBindings.ts';
import {readMapApps} from '../dataMap/api.ts';
import {parseObjectRef} from '../../../src/shared/dataMap.ts';
export function createOntologyServices(){return{ontologyApi:createOntologyApi({resolveCurrentUser:resolveBoundPortalUser,resolveSource:(context,ref)=>readMapApps(context,'/data-map/apps/'+parseObjectRef(ref).id)})};}
