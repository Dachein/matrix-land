import {runtimeEventJson} from '../../../../src/shared/runtimeEventTransport.ts';
import {improvementUserForSubject} from '../../../../functions/api/identity/subjectBindings.ts';
import {HttpError as PortalHttpError} from '../../../../functions/api/http.ts';
import {HttpError,type Env} from '../types.ts';
import {executeVerificationRequest} from './requests.ts';

/** Browser-session bridge for a previously confirmed reservation. This route
 * does not accept Runtime service credentials, tool principals or user headers. */
export async function handleVerificationRun(request:Request,env:Env,requestId:string){
 try{
  if(request.method!=='POST')throw new HttpError(405,'method_not_allowed');
  const cookie=request.headers.get('cookie'),authorization=request.headers.get('authorization');
  if(!cookie&&!authorization)throw new HttpError(401,'not_authenticated');
  let auth:URL,portal:URL;
  try{auth=new URL(env.AUTH_WORKER_URL??'');portal=new URL(env.PORTAL_URL??'');}catch{throw new HttpError(503,'verification_not_configured');}
  if([auth,portal].some(url=>url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/'))throw new HttpError(503,'verification_not_configured');
  if(request.headers.get('origin')!==portal.origin)throw new HttpError(403,'verification_origin_invalid');
  if(request.body!==null)throw new HttpError(400,'verification_reservation_only');
  const headers=new Headers({accept:'application/json'});if(cookie)headers.set('cookie',cookie);else headers.set('authorization',authorization!);
  let session:Awaited<ReturnType<typeof runtimeEventJson>>;
  try{session=await runtimeEventJson(new Request(auth.origin+'/auth/session',{headers}),request=>fetch(request),5000,16384);}catch{throw new HttpError(502,'verification_identity_unavailable');}
  if(session.status===401||session.status===403)throw new HttpError(401,'not_authenticated');
  if(!session.ok)throw new HttpError(502,'verification_identity_unavailable');
  if(session.body.authenticated!==true)throw new HttpError(401,'not_authenticated');
  const actor=session.body.user;
  const subject=actor&&typeof actor==='object'&&!Array.isArray(actor)?((actor as Record<string,unknown>).id??(actor as Record<string,unknown>).userId):undefined;
  if(typeof subject!=='string'||!subject||subject.length>180)throw new HttpError(502,'verification_identity_invalid');
  const user=await improvementUserForSubject(env.DB,subject);
  if(env.WORKSPACE_VERIFICATION_ENABLED!=='1'||!env.VERIFICATION_LOADER)throw new HttpError(503,'verification_not_configured');
  const result=await executeVerificationRequest(env.DB,env.VERIFICATION_LOADER,user.id,requestId);
  // Portal reads the full receipt from the shared authoritative database. No
  // candidate source or raw result needs to traverse this dispatch response.
  return {requestId:result.requestId,state:result.state};
 }catch(error){
  if(error instanceof HttpError)throw error;
  if(error instanceof PortalHttpError)throw new HttpError(error.status,error.message);
  throw new HttpError(502,'verification_execution_unavailable');
 }
}
