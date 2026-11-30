import {dataMapSchema} from '../../../src/shared/dataMap.ts';
import {json} from '../http.ts';
import type {ApiRouteHandler} from '../routeTypes.ts';
export const dispatchDataMapRoutes:ApiRouteHandler=async(context,services,path)=>{
 if(context.request.method!=='GET')return undefined;
 const init={headers:{'Cache-Control':'private, no-store'}};
 if(path==='data-map/schema'){await services.resolveCurrentUser(context);return json(dataMapSchema,init);}
 if(path==='data-map')return json(await services.dataMapApi.list(context),init);
 if(path==='data-map/object')return json(await services.dataMapApi.detail(context,new URL(context.request.url).searchParams.get('ref')??''),init);
 return undefined;
};
