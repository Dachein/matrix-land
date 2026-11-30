import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../../src/portal/components/Button';
import { FeedbackNotice } from '../../../../src/portal/components/FeedbackNotice';
import { FormField, SelectInput, TextInput } from '../../../../src/portal/components/FormField';
import { useWorkspaceModules } from '../../../../src/portal/brand/PlatformBrandProvider';
import { useI18n } from '../../../../src/portal/i18n';
import { ImprovementError, improvementSourcesClient as api, topicIdFromInput, type ImprovementSource, type ImprovementSourceReference, type ImprovementSourceSnapshot } from '../../../../src/portal/improvements/api';

export function ImprovementSources({ signalId, sources, onAttached, readOnly = false }: { readOnly?: boolean; signalId: string; sources: ImprovementSource[]; onAttached(): void }) {
  const { t } = useI18n();
  const modules = useWorkspaceModules();
  const forumEnabled = modules.includes('discussions'), agentEnabled = modules.includes('mate');
  const [kind, setKind] = useState<ImprovementSourceReference['kind']>('forum_topic');
  const [topic, setTopic] = useState(''), [mateId, setMateId] = useState(''), [taskId, setTaskId] = useState(''), [runId, setRunId] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const submitting = useRef(false);
  const selectedKind = kind === 'forum_topic' && !forumEnabled ? 'agent_run' : kind === 'agent_run' && !agentEnabled ? 'forum_topic' : kind;
  async function submit(event: FormEvent) {
    event.preventDefault(); if (submitting.current) return;
    const topicId = topicIdFromInput(topic, window.location.origin);
    if (selectedKind === 'forum_topic' && !topicId) { setError(t('improve.source.invalidTopic')); return; }
    submitting.current = true; setBusy(true); setError(undefined);
    const reference: ImprovementSourceReference = selectedKind === 'forum_topic' ? { kind: selectedKind, topicId } : { kind: selectedKind, mateId:mateId.trim(), taskId:taskId.trim(), runId:runId.trim() };
    try { await api.attach(signalId, reference); onAttached(); setTopic(''); setRunId(''); }
    catch(e) { setError(t(e instanceof ImprovementError && e.status === 409 ? 'improve.source.conflict' : 'improve.source.unavailable')); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <section className="improvement-sources">
    <h3>{t('improve.sources')}</h3><p>{t('improve.source.help')}</p>
    {sources.map(source => <SourceCard key={source.id} signalId={signalId} source={source} enabled={source.kind === 'forum_topic' ? forumEnabled : agentEnabled} />)}
    {readOnly ? null : forumEnabled || agentEnabled ? <form className="improvement-form" onSubmit={event => void submit(event)}>
      {error && <FeedbackNotice tone="error">{error}</FeedbackNotice>}
      <FormField label={t('improve.source.kind')}><SelectInput value={selectedKind} disabled={busy} onChange={event => {setKind(event.target.value as typeof kind);setError(undefined);}}>
        {forumEnabled && <option value="forum_topic">{t('improve.source.forum_topic')}</option>}{agentEnabled && <option value="agent_run">{t('improve.source.agent_run')}</option>}
      </SelectInput></FormField>
      {selectedKind === 'forum_topic' ? <FormField label={t('improve.source.topic')} required><TextInput value={topic} maxLength={1000} disabled={busy} onChange={event => setTopic(event.target.value)} /></FormField> : <>
        <FormField label={t('improve.source.mate')} required><TextInput value={mateId} maxLength={180} disabled={busy} onChange={event=>setMateId(event.target.value)} /></FormField>
        <FormField label={t('improve.source.task')} required><TextInput value={taskId} maxLength={180} disabled={busy} onChange={event=>setTaskId(event.target.value)} /></FormField>
        <FormField label={t('improve.source.run')} required><TextInput value={runId} maxLength={180} disabled={busy} onChange={event=>setRunId(event.target.value)} /></FormField>
      </>}
      <Button type="submit" isLoading={busy} disabled={selectedKind === 'forum_topic' ? !topic.trim() : !mateId.trim() || !taskId.trim() || !runId.trim()}>{t('improve.source.attach')}</Button>
    </form> : <p>{t('improve.source.disabled')}</p>}
  </section>;
}

function SourceCard({signalId,source,enabled}:{signalId:string;source:ImprovementSource;enabled:boolean}) {
  const {t,locale}=useI18n();
  const [result,setResult]=useState<ImprovementSourceSnapshot>(),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
  const pending=useRef<AbortController | null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function open() {
    pending.current?.abort(); const controller=new AbortController();pending.current=controller;
    setBusy(true);setFailed(false);setResult(undefined);
    try {const value=await api.read(signalId,source.id,controller.signal);if(!controller.signal.aborted)setResult(value);}
    catch {if(!controller.signal.aborted)setFailed(true);}
    finally {if(!controller.signal.aborted)setBusy(false);}
  }
  return <article className="improvement-source-card">
    <div className="improvements-toolbar"><strong>{t(`improve.source.${source.kind}`)}</strong><Button size="compact" disabled={!enabled} isLoading={busy} onClick={()=>void open()}>{t('improve.source.view')}</Button></div>
    <p className="improvement-copy">{source.reference.kind === 'forum_topic' ? source.reference.topicId : `${source.reference.mateId} / ${source.reference.taskId} / ${source.reference.runId}`}</p>
    <time dateTime={source.createdAt}>{new Date(source.createdAt).toLocaleString(locale)}</time>
    {failed && <FeedbackNotice tone="error">{t('improve.source.unavailable')}</FeedbackNotice>}
    {enabled && result && <div className="improvement-source-snapshot">
      {result.live && <p>{t('improve.source.live')}</p>}
      {result.changed && <FeedbackNotice tone="warning">{t('improve.source.changed')}</FeedbackNotice>}
      {result.snapshot.truncated && <FeedbackNotice>{t('improve.source.truncated')}</FeedbackNotice>}
      <h4>{result.snapshot.title}</h4><p className="improvement-copy">{result.snapshot.content}</p>
    </div>}
  </article>;
}
