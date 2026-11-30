import {useEffect,useRef,useState} from 'react';
import {Button} from '../../../../src/portal/components/Button';
import {FeedbackNotice} from '../../../../src/portal/components/FeedbackNotice';
import {FormField,SelectInput,TextArea,TextInput} from '../../../../src/portal/components/FormField';
import {useVerificationI18n} from '../../../../src/portal/i18n/useVerificationI18n';
import {verificationsClient as api,VerificationError,type VerificationQuery} from '../../../../src/portal/improvements/verifications';
import {emptyVerificationCase,draftToSuite,suiteToDraft,verificationRequestState,canUseVerification,type VerificationCaseDraft} from '../../../../src/portal/improvements/verificationForms';
import {verificationCandidateSchema,type VerificationCandidate,type VerificationCandidateArtifact,type VerificationPanel,type VerificationReceipt,type VerificationSuiteArtifact} from '../../../../src/shared/improvementVerification';
import {ImprovementEvidenceLink,useImprovementEvidenceFocus} from './ImprovementEvidenceLink';

const newCandidate=():VerificationCandidate=>({summary:'',entrypoint:'index.js',modules:[{name:'index.js',source:''}]});
function SuiteCases({artifact}:{artifact:VerificationSuiteArtifact}){
 const {t}=useVerificationI18n();
 return <div><p>{t('version')} {artifact.revision} · <code>{artifact.sha256}</code></p><ol>{artifact.suite.cases.map(item=><li key={item.id}>
  <strong>{item.criterion}</strong><p><code>{item.request.method} {item.request.path}</code></p>
  {item.request.json!==undefined&&<><p>{t('input')}</p><pre>{JSON.stringify(item.request.json,null,2)}</pre></>}
  <p>{t('expectedStatus')}: {item.expected.status}</p><pre>{JSON.stringify(item.expected.json,null,2)}</pre>
 </li>)}</ol></div>;
}
export function VerificationResultView({receipt,current,focusOnMount=false}:{receipt:VerificationReceipt;current:boolean;focusOnMount?:boolean}){
 const {t}=useVerificationI18n();
 const evidenceRef=useImprovementEvidenceFocus(focusOnMount);
 return <article className="improvement-verification-result" ref={evidenceRef} data-evidence-target={focusOnMount||undefined} tabIndex={focusOnMount?-1:undefined}>
  <h4>{t('result')} · {t(receipt.state)}</h4><p>{t('request')}: <code>{receipt.requestId}</code></p>
  {receipt.result&&<ImprovementEvidenceLink kind="improvement_verification" id={receipt.requestId}/>}
  <p>{t('version')} {receipt.suite.revision}</p><p>{t('digest')}: <code>{receipt.candidate.sha256}</code></p>
  {!current&&<FeedbackNotice tone="info">{t('oldSuite')}</FeedbackNotice>}
  {!receipt.result&&<p>{t('notFinished')}</p>}
  {receipt.result&&<ol>{receipt.result.checks.map(check=><li key={check.caseId}><strong>{check.criterion} · {t(check.reason)}</strong>
   {check.actualStatus!==undefined&&<p>{t('actualStatus')}: {check.actualStatus}</p>}
   {check.actualJson!==undefined&&<details><summary>{t('actual')}</summary><pre>{JSON.stringify(check.actualJson,null,2)}</pre></details>}
  </li>)}</ol>}<p>{t('scope')}</p>
 </article>;
}

export function ImprovementVerifications({signalId,initialCandidateId='',initialRequestId='',readOnly,onChanged,onUseResult}:{signalId:string;initialCandidateId?:string;initialRequestId?:string;readOnly:boolean;onChanged():void;onUseResult(receipt:VerificationReceipt):void}){
 const {t,locale}=useVerificationI18n();
 const [view,setView]=useState<VerificationPanel>(),[query,setQuery]=useState<VerificationQuery>({}),[revision,setRevision]=useState(0);
 const [candidateId,setCandidateId]=useState(initialCandidateId),[requestId,setRequestId]=useState(initialRequestId),[historyId,setHistoryId]=useState('');
 const [candidate,setCandidate]=useState<VerificationCandidateArtifact>(),[receipt,setReceipt]=useState<VerificationReceipt>(),[historical,setHistorical]=useState<VerificationSuiteArtifact>();
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[loadError,setLoadError]=useState<unknown>(),[actionError,setActionError]=useState<unknown>();
 const [editingSuite,setEditingSuite]=useState(false),[suiteDraft,setSuiteDraft]=useState<VerificationCaseDraft[]>(()=>[emptyVerificationCase()]),[suiteBase,setSuiteBase]=useState(0),[suiteConfirmed,setSuiteConfirmed]=useState(false);
 const [editingCandidate,setEditingCandidate]=useState(false),[candidateDraft,setCandidateDraft]=useState(newCandidate),[runConfirmed,setRunConfirmed]=useState(false);
 const submitting=useRef(false),attempts=useRef(new Map<string,{payload:string;key:string}>());
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setLoadError(undefined);setView(undefined);setCandidate(undefined);setReceipt(undefined);setHistorical(undefined);setRunConfirmed(false);
  void (async()=>{
   const panel=await api.read(signalId,query,controller.signal);if(controller.signal.aborted)return;setView(panel);
   const [code,result,history]=await Promise.all([
    candidateId?api.candidate(signalId,candidateId,controller.signal):undefined,
    requestId?api.result(signalId,requestId,controller.signal):undefined,
    historyId?api.suite(signalId,historyId,controller.signal):undefined
   ]);if(controller.signal.aborted)return;setCandidate(code);setReceipt(result);setHistorical(history);
  })().catch(error=>{if(!controller.signal.aborted)setLoadError(error);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[signalId,query,revision,candidateId,requestId,historyId]);
 const locked=busy||loading||readOnly||!!view?.readOnly||!view||loadError!==undefined;
 const canConfirmSuite=!locked&&view?.enabled===true;
 const suiteParsed=draftToSuite(suiteDraft),candidateValid=verificationCandidateSchema.safeParse(candidateDraft).success;
 function retryKey(operation:string,input:unknown){const payload=JSON.stringify(input),prior=attempts.current.get(operation);if(prior?.payload===payload)return prior.key;const key=crypto.randomUUID();attempts.current.set(operation,{payload,key});return key;}
 async function mutate(operation:()=>Promise<void>){
  if(locked||submitting.current)return;submitting.current=true;setBusy(true);setActionError(undefined);setRunConfirmed(false);
  try{await operation();}catch(error){setActionError(error);}finally{submitting.current=false;setBusy(false);setRevision(value=>value+1);onChanged();}
 }
 function errorText(error:unknown){return t(error instanceof VerificationError?(error.code==='verification_dispatch_uncertain'?'uncertain':error.status===401?'auth':error.status===404?'missing':error.status===409?'conflict':'error'):'error');}
 function editSuite(){setRunConfirmed(false);setSuiteBase(view?.currentSuite?.revision??0);setSuiteDraft(view?.currentSuite?suiteToDraft(view.currentSuite.suite):[emptyVerificationCase()]);setSuiteConfirmed(false);setEditingSuite(true);}
 function updateCase(index:number,change:Partial<VerificationCaseDraft>){setSuiteConfirmed(false);setSuiteDraft(items=>items.map((item,i)=>i===index?{...item,...change}:item));}
 async function start(){
  if(!view?.currentSuite||!candidate||candidate.id!==candidateId||!runConfirmed||editingSuite||editingCandidate)return;
  const input={suiteId:view.currentSuite.id,candidateId};
  await mutate(async()=>{
   const reserved=await api.reserve(signalId,input.suiteId,input.candidateId,retryKey('reserve',input));setRequestId(reserved.request.id);
   const result=await api.execute(signalId,reserved.request.id);
   if(result.result||['expired','exhausted'].includes(result.state))attempts.current.delete('reserve');
  });
 }
 const candidates=view?.candidates??[],selection=candidate&&!candidates.some(item=>item.id===candidate.id)?[candidate,...candidates]:candidates;
 const candidateOrigin=(kind:string)=>t(kind==='mcp'?'candidateMcp':kind==='runtime'?'candidateRuntime':'candidatePortal');
 return <section className="improvement-verification" aria-label={t('title')}>
  <div className="improvements-toolbar"><h3>{t('title')}</h3><Button size="compact" disabled={busy||loading} onClick={()=>setRevision(v=>v+1)}>{t('refresh')}</Button></div>
  <p>{t('help')}</p>
  {loading&&<FeedbackNotice tone="loading">{t('loading')}</FeedbackNotice>}
  {loadError!==undefined&&<FeedbackNotice tone="error">{errorText(loadError)}</FeedbackNotice>}
  {actionError!==undefined&&<FeedbackNotice tone="error">{errorText(actionError)}</FeedbackNotice>}
  {view&&!view.enabled&&<FeedbackNotice tone="info">{t('disabled')}</FeedbackNotice>}
  {view&&<>
   <h4>{t('cases')}</h4>{view.currentSuite?<SuiteCases artifact={view.currentSuite}/>:<p>{t('noSuite')}</p>}
   {!editingSuite&&<Button disabled={locked} onClick={editSuite}>{t(view.currentSuite?'editSuite':'newSuite')}</Button>}
  </>}
  {editingSuite&&<form className="improvement-form" onSubmit={event=>{event.preventDefault();if(!canConfirmSuite||!suiteParsed.suite||!suiteConfirmed||suiteBase!==(view?.currentSuite?.revision??0))return;void mutate(async()=>{await api.publish(signalId,suiteBase,suiteParsed.suite,retryKey('suite',{baseRevision:suiteBase,suite:suiteParsed.suite}));setEditingSuite(false);setSuiteConfirmed(false);});}}>
   <p>{t('suiteHelp')}</p>
   {suiteDraft.map((item,index)=><fieldset key={item.id} disabled={locked}><legend>{t('cases')} {index+1}</legend>
    <FormField label={t('criterion')} required><TextInput value={item.criterion} maxLength={500} onChange={e=>updateCase(index,{criterion:e.target.value})}/></FormField>
    <FormField label={t('method')}><SelectInput value={item.method} onChange={e=>updateCase(index,{method:e.target.value as 'GET'|'POST'})}><option value="GET">GET</option><option value="POST">POST</option></SelectInput></FormField>
    <FormField label={t('path')} required><TextInput value={item.path} maxLength={500} onChange={e=>updateCase(index,{path:e.target.value})}/></FormField>
    {item.method==='POST'&&<FormField label={t('input')}><TextArea value={item.input} rows={3} maxLength={16384} onChange={e=>updateCase(index,{input:e.target.value})}/></FormField>}
    <FormField label={t('expectedStatus')} required><TextInput value={item.status} type="number" min={200} max={599} step={1} onChange={e=>updateCase(index,{status:e.target.value})}/></FormField>
    <FormField label={t('expected')} required><TextArea value={item.expected} rows={4} maxLength={16384} onChange={e=>updateCase(index,{expected:e.target.value})}/></FormField>
    <Button disabled={suiteDraft.length===1} onClick={()=>{setSuiteDraft(items=>items.filter((_,i)=>i!==index));setSuiteConfirmed(false);}}>{t('remove')}</Button>
   </fieldset>)}
   <Button disabled={locked||suiteDraft.length>=8} onClick={()=>{setSuiteDraft(items=>[...items,emptyVerificationCase()]);setSuiteConfirmed(false);}}>{t('addCase')}</Button>
   {suiteParsed.error&&suiteDraft.some(item=>item.criterion.trim())&&<FeedbackNotice tone="info">{t(suiteParsed.error)}</FeedbackNotice>}
   {view&&suiteBase!==(view.currentSuite?.revision??0)&&<FeedbackNotice tone="info" actions={<Button disabled={locked} onClick={()=>{setSuiteBase(view.currentSuite?.revision??0);setSuiteConfirmed(false);}}>{t('rebase')}</Button>}>{t('suiteChanged')}</FeedbackNotice>}
   <label><input type="checkbox" disabled={!canConfirmSuite} checked={suiteConfirmed} onChange={e=>setSuiteConfirmed(e.target.checked)}/> {t('confirmSuite')}</label>
   <div className="improvements-actions"><Button type="submit" disabled={!canConfirmSuite||!suiteConfirmed||!suiteParsed.suite||suiteBase!==(view?.currentSuite?.revision??0)}>{t('saveSuite')}</Button><Button disabled={busy} onClick={()=>setEditingSuite(false)}>{t('cancel')}</Button></div>
  </form>}
  {view&&<>
   <h4>{t('candidates')}</h4>
   <FormField label={t('choose')}><SelectInput value={candidateId} disabled={busy||loading} onChange={e=>{setRunConfirmed(false);setCandidateId(e.target.value);}}><option value="">{t('choose')}</option>{selection.map(item=><option key={item.id} value={item.id}>{item.summary} · {candidateOrigin(item.actorKind)} · {item.sha256.slice(0,12)}</option>)}</SelectInput></FormField>
   {!selection.length&&<p>{t('noCandidate')}</p>}
   {candidate&&<><p>{t('candidateOrigin')} · {candidateOrigin(candidate.actorKind)} · <time dateTime={candidate.createdAt}>{new Date(candidate.createdAt).toLocaleString(locale)}</time></p>
    <details><summary>{t('inspectCandidate')}</summary><p>{t('digest')}: <code>{candidate.sha256}</code></p><p>{t('entrypoint')}: <code>{candidate.candidate.entrypoint}</code></p>{candidate.candidate.modules.map(module=><div key={module.name}><h5>{module.name}</h5><pre>{module.source}</pre></div>)}</details></>}
   {!editingCandidate&&<Button disabled={locked} onClick={()=>{setRunConfirmed(false);setEditingCandidate(true);}}>{t('newCandidate')}</Button>}
  </>}
  {editingCandidate&&<form className="improvement-form" onSubmit={event=>{event.preventDefault();if(!candidateValid)return;void mutate(async()=>{const saved=await api.submit(signalId,candidateDraft,retryKey('candidate',candidateDraft));setCandidateId(saved.candidate.id);setCandidateDraft(newCandidate());setEditingCandidate(false);});}}>
   <p>{t('candidateHelp')}</p><FormField label={t('summary')} required><TextArea value={candidateDraft.summary} disabled={locked} maxLength={2000} onChange={e=>setCandidateDraft({...candidateDraft,summary:e.target.value})}/></FormField>
   {candidateDraft.modules.map((module,index)=><fieldset key={index} disabled={locked}><legend>{t('source')} {index+1}</legend>
    <FormField label={t('moduleName')} required><TextInput value={module.name} maxLength={180} onChange={e=>{const name=e.target.value;setCandidateDraft({...candidateDraft,entrypoint:candidateDraft.entrypoint===module.name?name:candidateDraft.entrypoint,modules:candidateDraft.modules.map((item,i)=>i===index?{...item,name}:item)});}}/></FormField>
    <FormField label={t('source')} required><TextArea value={module.source} rows={8} maxLength={196608} onChange={e=>setCandidateDraft({...candidateDraft,modules:candidateDraft.modules.map((item,i)=>i===index?{...item,source:e.target.value}:item)})}/></FormField>
    <Button disabled={candidateDraft.modules.length===1} onClick={()=>{const modules=candidateDraft.modules.filter((_,i)=>i!==index);setCandidateDraft({...candidateDraft,modules,entrypoint:candidateDraft.entrypoint===module.name?modules[0].name:candidateDraft.entrypoint});}}>{t('remove')}</Button>
   </fieldset>)}
   <Button disabled={locked||candidateDraft.modules.length>=16} onClick={()=>setCandidateDraft({...candidateDraft,modules:[...candidateDraft.modules,{name:'',source:''}]})}>{t('addModule')}</Button>
   <FormField label={t('entrypoint')} required><SelectInput disabled={locked} value={candidateDraft.entrypoint} onChange={e=>setCandidateDraft({...candidateDraft,entrypoint:e.target.value})}>{candidateDraft.modules.map((module,index)=><option key={index} value={module.name}>{module.name||t('moduleName')}</option>)}</SelectInput></FormField>
   {!candidateValid&&candidateDraft.summary.trim()&&<FeedbackNotice tone="info">{t('candidateInvalid')}</FeedbackNotice>}
   <div className="improvements-actions"><Button type="submit" disabled={locked||!candidateValid}>{t('saveCandidate')}</Button><Button disabled={busy} onClick={()=>setEditingCandidate(false)}>{t('cancel')}</Button></div>
  </form>}
  {view&&<>
   <div className="improvement-form"><h4>{t('run')}</h4><p>{t('runHelp')}</p>
    <p>{t('version')}: {view.currentSuite?.revision??'—'} · {t('choose')}: {candidate?.summary??'—'}</p>
    <label><input type="checkbox" checked={runConfirmed} disabled={locked||editingSuite||editingCandidate||!view.enabled||!candidate||!view.currentSuite} onChange={e=>setRunConfirmed(e.target.checked)}/> {t('confirmRun')}</label>
    <Button disabled={locked||editingSuite||editingCandidate||!view.enabled||!runConfirmed||!candidate||!view.currentSuite} onClick={()=>void start()}>{t('run')}</Button>
   </div>
   <h4>{t('requests')}</h4>{!view.requests.length&&<p>{t('noRequests')}</p>}
   <ol className="improvement-history">{view.requests.map(item=><li key={item.id}><strong>{t(verificationRequestState(item))}</strong><time>{new Date(item.createdAt).toLocaleString(locale)}</time><code>{item.id}</code><Button size="compact" disabled={busy||loading} onClick={()=>setRequestId(item.id)}>{t('viewResult')}</Button></li>)}</ol>
   {receipt&&<><VerificationResultView receipt={receipt} current={receipt.suite.id===view.currentSuite?.id} focusOnMount={initialRequestId===receipt.requestId}/>
    {!receipt.result&&['pending','running'].includes(receipt.state)&&<Button disabled={locked||!view.enabled} onClick={()=>void mutate(async()=>{await api.execute(signalId,receipt.requestId);})}>{t('retry')}</Button>}
    {canUseVerification(receipt,view.currentSuite?.id)&&<Button disabled={locked} onClick={()=>onUseResult(receipt)}>{t('useResult')}</Button>}
   </>}
   <details><summary>{t('earlierSuites')}</summary><ul>{view.suites.map(item=><li key={item.id}>{t('version')} {item.revision} · <time>{new Date(item.createdAt).toLocaleString(locale)}</time> <Button size="compact" disabled={busy||loading} onClick={()=>setHistoryId(item.id)}>{t('viewSuite')}</Button></li>)}</ul></details>
   {historical&&<div><SuiteCases artifact={historical}/><Button size="compact" disabled={busy} onClick={()=>setHistoryId('')}>{t('close')}</Button></div>}
   <div className="improvements-actions">
    {view.suiteBefore&&<Button disabled={busy||loading} onClick={()=>setQuery({...query,suiteBefore:view.suiteBefore!})}>{t('earlierSuites')}</Button>}
    {view.candidateBefore&&<Button disabled={busy||loading} onClick={()=>setQuery({...query,candidateBefore:view.candidateBefore!})}>{t('earlierCandidates')}</Button>}
    {view.before&&<Button disabled={busy||loading} onClick={()=>setQuery({...query,before:view.before!})}>{t('earlierRequests')}</Button>}
    {!!Object.keys(query).length&&<Button disabled={busy||loading} onClick={()=>setQuery({})}>{t('latest')}</Button>}
   </div>
  </>}
 </section>;
}
