import {HttpError,json,stableErrorCode} from '../http.ts';
import type {PagesContext} from '../env.ts';
import {readPluginLifecycleBody} from './lifecycle.ts';

/** The Auth host owns identity state. Never forward caller-selected actors or credentials. */
export async function proxyEntraLifecycle(context:PagesContext,fetcher:typeof fetch=(...args)=>fetch(...args)){
 if(!['GET','POST'].includes(context.request.method))throw new HttpError(405,'method_not_allowed');
 const secret=context.env.PORTAL_AUTH_SERVICE_TOKEN?.trim()||context.env.AUTH_SERVICE_TOKEN?.trim();
 const session=context.request.headers.get('cookie')?.match(/(?:^|;\s*)workspace_session=([^;]+)/)?.[1];
 if(!secret)throw new HttpError(503,'identity_plugin_service_not_configured');
 if(!session||session.length>8192)throw new HttpError(401,'not_authenticated');
 let target:URL;
 try{target=new URL('/v1/admin/identity-plugins/entra/lifecycle',context.env.AUTH_WORKER_URL);}catch{throw new HttpError(503,'auth_worker_url_not_configured');}
 if(target.protocol!=='https:'&&!(target.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(target.hostname)))throw new HttpError(503,'auth_worker_url_not_configured');
 if(target.username||target.password)throw new HttpError(503,'auth_worker_url_not_configured');
 const before=new URL(context.request.url).searchParams.get('before');if(before!==null)target.searchParams.set('before',before);
 const body=context.request.method==='POST'?JSON.stringify(await readPluginLifecycleBody(context.request)):undefined;
 const headers=new Headers({'authorization':'Bearer '+secret,'cookie':'workspace_session='+session,'content-type':'application/json','origin':new URL(context.request.url).origin});
 if(body)headers.set('idempotency-key',context.request.headers.get('idempotency-key')??'');
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new HttpError(504,'identity_plugin_timeout'));},10000);});
 const operation=async()=>{
  const response=await fetcher(target.toString(),{method:context.request.method,headers,body,signal:controller.signal,redirect:'error'});
  if(response.redirected||(response.status>=300&&response.status<400)||(response.url&&response.url!==target.toString()))throw new HttpError(502,'identity_plugin_unavailable');
  const reader=response.body?.getReader();if(!reader)throw new HttpError(502,'identity_plugin_unavailable');
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};
  controller.signal.addEventListener('abort',cancel,{once:true});
  const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){if(controller.signal.aborted)throw new HttpError(504,'identity_plugin_timeout');const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>131072)throw new HttpError(502,'identity_plugin_response_too_large');chunks.push(part.value);}}
  finally{controller.signal.removeEventListener('abort',cancel);cancel();}
  if(controller.signal.aborted)throw new HttpError(504,'identity_plugin_timeout');
  const bytes=new Uint8Array(size);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
  const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new HttpError(502,'identity_plugin_unavailable');
  return json(response.ok?payload:{error:stableErrorCode(payload.error,'identity_plugin_unavailable')},{status:response.status,headers:{'cache-control':'private, no-store'}});
 };
 try{return await Promise.race([operation(),deadline]);}
 catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'identity_plugin_unavailable');}
 finally{clearTimeout(timer);controller.abort();}
}
