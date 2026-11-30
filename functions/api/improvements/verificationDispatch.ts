import type {PagesContext} from '../env.ts';
import {HttpError,requireDb} from '../http.ts';
import {runtimeEventJson} from '../../../src/shared/runtimeEventTransport.ts';
import {ownedVerificationRequest,readVerificationResult} from './verificationResults.ts';
import {body} from './service.ts';

export async function dispatchVerification(context:PagesContext,userId:string,signalId:string,requestId:string){
 if(context.request.body&&Object.keys(await body(context.request)).length)throw new HttpError(400,'verification_reservation_only');
 const db=requireDb(context.env.DB),reservation=await ownedVerificationRequest(db,userId,requestId);
 if(reservation.signalId!==signalId)throw new HttpError(404,'verification_request_not_found');
 const origin=context.request.headers.get('origin');
 if(context.request.headers.get('sec-fetch-site')==='cross-site'||(origin&&origin!==new URL(context.request.url).origin))throw new HttpError(403,'verification_origin_invalid');
 const current=await readVerificationResult(db,userId,requestId);
 if(current.result||current.state==='expired'||current.state==='exhausted')return current;
 if(context.env.WORKSPACE_VERIFICATION_ENABLED!=='1')throw new HttpError(503,'verification_not_configured');
 let endpoint:URL;
 try{endpoint=new URL(context.env.MCP_RESOURCE_URL??'');}catch{throw new HttpError(503,'verification_not_configured');}
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/')throw new HttpError(503,'verification_not_configured');
 const headers=new Headers({origin:new URL(context.request.url).origin}),cookie=context.request.headers.get('cookie'),authorization=context.request.headers.get('authorization');
 if(cookie)headers.set('cookie',cookie);else if(authorization)headers.set('authorization',authorization);else throw new HttpError(401,'not_authenticated');
 let response:Awaited<ReturnType<typeof runtimeEventJson>>;
 try{response=await runtimeEventJson(new Request(endpoint.origin+'/internal/improvements/verifications/'+requestId+'/run',{method:'POST',headers}),request=>fetch(request),25000);}catch{throw new HttpError(502,'verification_dispatch_uncertain');}
 if(!response.ok)throw new HttpError([401,403,404,409,503].includes(response.status)?response.status:502,'verification_dispatch_unavailable');
 if(response.body.requestId!==requestId||!['pending','running','passed','failed','expired','exhausted'].includes(String(response.body.state)))throw new HttpError(502,'verification_dispatch_uncertain');
 return readVerificationResult(db,userId,requestId);
}
