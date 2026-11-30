import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {datasetFixture,datasetManifest} from '../../../sdk/auth/datasets.fixture.mjs';
import {createOntologySourceClient} from './sourceApp.ts';
import {createOntologyApi} from './service.ts';
import {HttpError} from '../http.ts';
import {readFileSync} from 'node:fs';

/** Two independent SQLite-backed Apps and real dataset SDKs; registry/token issuer are local fixtures. */
export async function relationshipFixture(t){
 const raw=datasetManifest();raw.datasets[0].fields.push({key:'related_ids',label:'Related IDs',type:'string[]',required:false});
 const crm=datasetFixture(t,raw),remoteRaw=datasetManifest();
 Object.assign(remoteRaw,{appId:'accounts',name:'Accounts',baseUrl:'https://accounts.test',audience:'https://accounts.test',resourceId:'app-mcp:accounts'});
 const accounts=datasetFixture(t,remoteRaw),sources={crm,accounts};
 for(let i=0;i<8;i++)accounts.sql.prepare('INSERT INTO customers VALUES(?,?,?,?)').run('target_'+i,'Account '+i,i<5?'bob':'alice','hidden field');
 const references=new Map([['a',['target_0','target_1','target_2','target_3','target_4','target_5','target_6','target_7','target_7']],['c',['a']]]);
 const get=crm.readers.customers.get;crm.readers.customers.get=async(ctx,id)=>{const row=await get(ctx,id);return row?{...row,related_ids:references.get(id)??[]}:null;};
 const list=crm.readers.customers.list;crm.readers.customers.list=async(ctx,input)=>{const page=await list(ctx,input);return {...page,records:page.records.map(row=>({...row,related_ids:references.get(row.customer_id)??[]}))};};
 const db=new TestD1('schemas/core/0007_ontology_contracts.sql');t.after(()=>db.database.close());
 db.database.exec("CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('alice'),('bob');");
 const env={DB:db,APPS_JWT_SECRET:'relationship-cursor-material-at-least-32-characters',WORKSPACE_MODULES_JSON:'["studio"]',APPS_ORG_ID:'org',APPS_WORKER_URL:'https://apps.test',AUTH_WORKER_URL:'https://auth.test',PORTAL_AUTH_SERVICE_TOKEN:'fixture-service'};
 const deniedModels=new Set();
 const fetcher=async(input,init)=>{
  const url=new URL(input);
  const app=url.origin==='https://apps.test'?url.pathname.split('/').at(-1):url.origin==='https://auth.test'?JSON.parse(init.body).resourceId.slice(8):url.hostname.split('.')[0];
  if(!sources[app])throw Error('unexpected fixture source '+app);
  // The common fixture asserts the registry path for its original app; preserve the selected app and response.
  if(url.origin==='https://apps.test')url.pathname='/mcp-apps/crm';
  return sources[app].fetcher(url,init);
 };
 const records=createOntologySourceClient({fetch:fetcher,identity:async c=>({id:c.user.id}),signAppsToken:async()=> 'fixture-apps-token'});
 const api=createOntologyApi({records,resolveCurrentUser:async c=>{if(!c.user)throw new HttpError(401,'not_authenticated');return c.user;},resolveSource:async(c,ref)=>{if(deniedModels.has(ref)||!c.user)throw new HttpError(404,'source_unavailable');return{};}});
 const context=(params={},user='alice',body)=>({env,user:user?{id:user,role:'admin'}:null,request:new Request('https://portal.test/api/ontology?'+new URLSearchParams(params),body?{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}:{})});
 const target={schemaVersion:1,label:'Accounts model',description:'Synthetic cross-App acceptance',sourceAppRef:'ml:v1:app:accounts',sourceBinding:accounts.binding,types:[{key:'account',label:'Account',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',sourceField:'customer_id',type:'string',required:true},{key:'name',label:'Name',sourceField:'display_name',type:'string',required:true}]}],relations:[],actions:[]};
 const origin={schemaVersion:1,label:'CRM model',description:'Synthetic relationship acceptance',sourceAppRef:'ml:v1:app:crm',sourceBinding:crm.binding,types:[{...target.types[0],key:'customer',label:'Customer',properties:[...target.types[0].properties,{key:'accounts',label:'Account references',sourceField:'related_ids',type:'string[]',required:false}]}],relations:[{key:'accounts',label:'Linked accounts',fromType:'customer',fromProperty:'accounts',toType:'account',targetModel:{key:'accounts_model',version:1},cardinality:'many'},{key:'local',label:'Local customer',fromType:'customer',fromProperty:'id',toType:'customer',cardinality:'one'}],actions:[]};
 const publish=(key,definition,baseVersion=0)=>api.publish(context({},'alice',{definition,baseVersion,changeNote:'Fixture version'}),key);
 await publish('accounts_model',target);await publish('crm_model',origin);
 db.database.exec(readFileSync(new URL('../../../schemas/core/0014_ontology_reverse_dependencies.sql',import.meta.url),'utf8'));
 const read=(params={},user='alice')=>api.related(context({version:'1',relation:'accounts',id:'a',...params},user),'crm_model');
 return {api,db,env,crm,accounts,origin,target,references,deniedModels,publish,context,read};
}
