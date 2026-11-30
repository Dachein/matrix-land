import {WorkspaceMcpAuthorization,type WorkspaceAuthorizedMcpTool} from './appMcp.ts';
import type {WorkspaceAppDataset,WorkspaceAppDatasetField} from './manifest.ts';
import {WorkspaceAuthSdkError} from './types.ts';

export type WorkspaceDatasetRecord=Record<string,unknown>;
export type WorkspaceDatasetPage={records:WorkspaceDatasetRecord[];nextCursor:string|null};
export type WorkspaceDatasetContext=WorkspaceAuthorizedMcpTool&{dataset:WorkspaceAppDataset};
export type WorkspaceDatasetReader={
  /** Apply source query/tenant policies. A page may be empty and still continue. */
  list(context:WorkspaceDatasetContext,input:{after?:string;limit:number}):Promise<WorkspaceDatasetPage>;
  get(context:WorkspaceDatasetContext,id:string):Promise<WorkspaceDatasetRecord|null>;
  /** Required defense against an unfiltered storage adapter. Called for each row. */
  canRead(context:WorkspaceDatasetContext,record:WorkspaceDatasetRecord):Promise<boolean>;
};

/** Storage-independent source protocol for Ontology. Does not grant database
 * access or execute SQL; the App supplies its own query and row policy. */
export class WorkspaceDatasetService {
  private authorization:WorkspaceMcpAuthorization;
  private readers:Record<string,WorkspaceDatasetReader>;
  private cursorSecret:string;
  private digest:Promise<string>;
  constructor(options:{authorization:WorkspaceMcpAuthorization;readers:Record<string,WorkspaceDatasetReader>;cursorSecret:string}) {
    if(options.cursorSecret.length<32)fail('dataset_cursor_secret_required',503);
    this.authorization=options.authorization;this.readers=options.readers;this.cursorSecret=options.cursorSecret;
    this.digest=crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(options.authorization.manifest)))
      .then(value=>Array.from(new Uint8Array(value),byte=>byte.toString(16).padStart(2,'0')).join(''));
  }
  async handle(request:Request):Promise<Response> {
    const url=new URL(request.url),manifest=this.authorization.manifest;
    const tool=manifest.tools.find(tool=>tool.method===request.method&&tool.path===url.pathname);
    const dataset=manifest.datasets?.find(dataset=>dataset.listTool===tool?.name||dataset.getTool===tool?.name);
    if(!tool||!dataset||!Object.hasOwn(this.readers,dataset.key))fail('dataset_not_found',404);
    const authorized=await this.authorization.requireTool(request,tool.name),context={...authorized,dataset};
    const digest=await this.digest;
    if(request.headers.get('if-match')!==`"${digest}"`)fail('dataset_version_changed',412);
    const list=tool.name===dataset.listTool;
    for(const key of url.searchParams.keys())if(!(list?['after','limit']:['id']).includes(key)||url.searchParams.getAll(key).length!==1)fail('dataset_query_invalid',400);
    const reader=this.readers[dataset.key];
    if(!list){
      const id=url.searchParams.get('id');if(!id||id.length>256)fail('dataset_record_id_invalid',400);
      const value=await reader.get(context,id);
      if(!value||!await reader.canRead(context,value))fail('dataset_record_not_found',404);
      const record=projectDatasetRecord(dataset,value);
      if(record[dataset.keyField]!==id)fail('dataset_record_invalid',502);
      return response({schemaVersion:'workspace.dataset-record/v1',dataset:dataset.key,manifestSha256:digest,record});
    }
    const limit=Number(url.searchParams.get('limit')??20),cursor=url.searchParams.get('after');
    if(!Number.isInteger(limit)||limit<1||limit>50)fail('dataset_limit_invalid',400);
    if(cursor==='')fail('dataset_cursor_invalid',400);
    const binding=JSON.stringify([authorized.principal.sub,dataset.key,digest]);
    const after=cursor?await readCursor(this.cursorSecret,binding,cursor):undefined;
    const page=await reader.list(context,{after,limit});
    if(!Array.isArray(page.records)||page.records.length>limit||!(page.nextCursor===null||typeof page.nextCursor==='string'&&page.nextCursor.length>0&&page.nextCursor.length<=256))fail('dataset_page_invalid',502);
    const records:WorkspaceDatasetRecord[]=[],ids=new Set<string>();
    for(const value of page.records){
      if(!await reader.canRead(context,value))continue;
      const record=projectDatasetRecord(dataset,value),id=String(record[dataset.keyField]);
      if(ids.has(id))fail('dataset_duplicate_key',502);ids.add(id);records.push(record);
    }
    const nextCursor=page.nextCursor===null?null:await writeCursor(this.cursorSecret,binding,page.nextCursor);
    return response({schemaVersion:'workspace.dataset-page/v1',dataset:dataset.key,manifestSha256:digest,records,nextCursor});
  }
}

/** Only declared fields cross the source boundary; missing/invalid required
 * values fail rather than silently becoming unverified business records. */
export function projectDatasetRecord(dataset:WorkspaceAppDataset,value:unknown):WorkspaceDatasetRecord {
  if(!value||typeof value!=='object'||Array.isArray(value))fail('dataset_record_invalid',502);
  const input=value as WorkspaceDatasetRecord,record:WorkspaceDatasetRecord={};
  for(const field of dataset.fields){
    if(!Object.hasOwn(input,field.key)){if(field.required)fail('dataset_record_invalid',502);continue;}
    const v=input[field.key];if(!validField(field,v))fail('dataset_record_invalid',502);record[field.key]=v;
  }
  const id=record[dataset.keyField];if(typeof id!=='string'||!id.trim()||id.length>256)fail('dataset_record_invalid',502);
  if(new TextEncoder().encode(JSON.stringify(record)).byteLength>65536)fail('dataset_record_too_large',502);
  return record;
}
function validField(field:WorkspaceAppDatasetField,value:unknown) {
  switch(field.type){
    case 'string':return typeof value==='string'&&value.length<=8000;
    case 'number':return typeof value==='number'&&Number.isFinite(value);
    case 'boolean':return typeof value==='boolean';
    case 'enum':return typeof value==='string'&&Boolean(field.values?.includes(value));
    case 'string[]':return Array.isArray(value)&&value.length<=100&&value.every(v=>typeof v==='string'&&v.length<=1000);
    case 'date':return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
  }
}
function response(value:unknown){const body=JSON.stringify(value);if(new TextEncoder().encode(body).byteLength>1024*1024)fail('dataset_page_too_large',502);return new Response(body,{headers:{'content-type':'application/json','cache-control':'private, no-store'}});}
function fail(code:string,status:number):never{throw new WorkspaceAuthSdkError(code,code,status);}
const encoder=new TextEncoder();
async function cursorKey(secret:string){return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('workspace-dataset-cursor-v1:'+secret)),'AES-GCM',false,['encrypt','decrypt']);}
async function writeCursor(secret:string,binding:string,after:string){
  const iv=crypto.getRandomValues(new Uint8Array(12)),bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(binding)},await cursorKey(secret),encoder.encode(JSON.stringify({after,expires:Date.now()+900000}))));
  const value=btoa(String.fromCharCode(...iv,...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  if(value.length>1000)fail('dataset_cursor_invalid',502);return value;
}
async function readCursor(secret:string,binding:string,value:string){
  if(!/^[A-Za-z0-9_-]{40,1000}$/.test(value))fail('dataset_cursor_invalid',400);
  try{const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),v=>v.charCodeAt(0));const decoded=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encoder.encode(binding)},await cursorKey(secret),bytes.slice(12))));if(typeof decoded.after!=='string'||!decoded.after||decoded.after.length>256||!Number.isFinite(decoded.expires)||decoded.expires<=Date.now())throw Error();return decoded.after as string;}catch{fail('dataset_cursor_invalid',400);}
}
