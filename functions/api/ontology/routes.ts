import {json} from '../http.ts';
import type {ApiRouteHandler} from '../routeTypes.ts';
export const dispatchOntologyRoutes:ApiRouteHandler=async(context,services,path)=>{
 const init={headers:{'Cache-Control':'private, no-store'}},method=context.request.method;
 if(path==='ontology'&&method==='GET')return json(await services.ontologyApi.list(context),init);
 if(path==='ontology/sources/catalog'&&method==='GET')return json(await services.ontologyApi.sourceCatalog(context),init);
 const match=path.match(/^ontology\/([a-z][a-z0-9_]{0,63})(?:\/(versions|validate|records|related|dependents|incoming|referrers))?$/);if(!match)return undefined;
 const[,key,action]=match;
 if(method==='GET'&&!action)return json(await services.ontologyApi.detail(context,key),init);
 if(method==='GET'&&action==='records')return json(await services.ontologyApi.records(context,key),init);
 if(method==='GET'&&action==='related')return json(await services.ontologyApi.related(context,key),init);
 if(method==='GET'&&action==='dependents')return json(await services.ontologyApi.dependents(context,key),init);
 if(method==='GET'&&action==='incoming')return json(await services.ontologyApi.incoming(context,key),init);
 if(method==='GET'&&action==='referrers')return json(await services.ontologyApi.referrers(context,key),init);
 if(method==='POST'&&action==='validate')return json(await services.ontologyApi.validate(context,key),init);
 if(method==='POST'&&action==='versions'){const result=await services.ontologyApi.publish(context,key);return json(result,{...init,status:result.replayed?200:201});}
 return undefined;
};
