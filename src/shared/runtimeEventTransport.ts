/** A transport deadline includes body reads and bounds non-cooperative bindings. */
export async function runtimeEventJson(request:Request,fetcher:(request:Request)=>Promise<Response>,timeoutMs=20000,maxBytes=4096){
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('runtime_event_timeout'));},timeoutMs);});
 const operation=async()=>{
  const response=await fetcher(new Request(request,{signal:controller.signal,redirect:'error'}));
  if(response.redirected||(response.status>=300&&response.status<400))throw Error('runtime_event_redirect');
  const reader=response.body?.getReader();if(!reader)throw Error('runtime_event_invalid_response');
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};controller.signal.addEventListener('abort',cancel,{once:true});
  const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){if(controller.signal.aborted)throw Error('runtime_event_timeout');const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maxBytes)throw Error('runtime_event_invalid_response');chunks.push(part.value);}}
  finally{controller.signal.removeEventListener('abort',cancel);cancel();}
  if(controller.signal.aborted)throw Error('runtime_event_timeout');
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const body:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('runtime_event_invalid_response');
  return {status:response.status,ok:response.ok,body:body as Record<string,unknown>};
 };
 try{return await Promise.race([operation(),deadline]);}
 finally{clearTimeout(timer);controller.abort();}
}
