import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ButtonLink } from '../../../../src/portal/components/Button';
import { EmptyState } from '../../../../src/portal/components/EmptyState';
import { FeedbackNotice } from '../../../../src/portal/components/FeedbackNotice';
import { FormField, SelectInput, TextArea, TextInput } from '../../../../src/portal/components/FormField';
import { PageHeading } from '../../../../src/portal/components/PageHeading';
import { useI18n } from '../../../../src/portal/i18n';
import {useDeliveryI18n} from '../../../../src/portal/i18n/useDeliveryI18n';
import { improvementsClient as api, ImprovementError, type ImprovementDetail, type ImprovementInput, type ImprovementSignal } from '../../../../src/portal/improvements/api';
import './improvements.css';
import {AutomaticIntake} from './AutomaticIntake';
import {isAutomaticFailure,isAutomaticForumFeedback} from '../../../../src/portal/improvements/api';
import { ImprovementSources } from './ImprovementSources';
import { ImprovementMerge } from './ImprovementMerge';
import { ImprovementDeliveries } from './ImprovementDeliveries';
import { ImprovementExecutions,type SuggestedExecutionRun } from './ImprovementExecutions';
import {ImprovementVerifications} from './ImprovementVerifications';
import type {VerificationReceipt} from '../../../../src/shared/improvementVerification';
import {portalRoutePath,type ImprovementEvidenceTarget} from '../routing/portalRoutes';
import {objectRef} from '../../../../src/shared/dataMap';
import {readReleaseRecurrence} from '../../../../src/shared/improvementRelease';

function useErrorMessage() {
  const { t } = useI18n();
  return (error: unknown) => t(error instanceof ImprovementError && error.status === 401 ? 'improve.error.auth' : error instanceof ImprovementError && error.status === 409 ? 'improve.error.conflict' : error instanceof ImprovementError && error.status === 404 ? 'improve.error.missing' : 'improve.error.general');
}

export function PortalImprovements({signalId,candidateId,evidence}: {signalId?:string;candidateId?:string;evidence?:ImprovementEvidenceTarget} = {}) {
  const { t, locale } = useI18n(), message = useErrorMessage();
  const [items, setItems] = useState<ImprovementSignal[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState(signalId), [creating, setCreating] = useState(false);
  const [revision, setRevision] = useState(0), [loading, setLoading] = useState(true), [error, setError] = useState<unknown>();
  const [moreBusy, setMoreBusy] = useState(false);
  const epoch = useRef(0);
  useEffect(() => {
    const controller = new AbortController(); const version = ++epoch.current;
    setLoading(true); setError(undefined);
    void api.list(undefined, controller.signal).then(result => {
      if (version === epoch.current) { setItems(result.signals); setCursor(result.nextCursor); }
    }).catch(e => { if (!controller.signal.aborted) setError(e); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); ++epoch.current; };
  }, [revision]);
  async function more() {
    if (!cursor || moreBusy) return;
    const version = epoch.current; setMoreBusy(true); setError(undefined);
    try { const result = await api.list(cursor); if (version === epoch.current) { setItems(current => [...current, ...result.signals.filter(s => !current.some(item => item.id === s.id))]); setCursor(result.nextCursor); } }
    catch (e) { if (version === epoch.current) setError(e); }
    finally { setMoreBusy(false); }
  }
  function saved(signal: ImprovementSignal) {
    setItems(current => [signal, ...current.filter(item => item.id !== signal.id)]);
    setCreating(false); setSelected(signal.id);
    setRevision(value => value + 1);
  }
  return <section className="portal-improvements" aria-labelledby="improvements-title">
    <PageHeading id="improvements-title" title={t('improve.title')} eyebrow={t('improve.eyebrow')} subtitle={t('improve.subtitle')}
      actions={<Button variant="primary" onClick={() => { setCreating(true); setSelected(undefined); }}>{t('improve.new')}</Button>} />
    <p className="improvements-privacy">{t('improve.privacy')}</p>
    <AutomaticIntake source="forum" />
    <AutomaticIntake />
    <div className="improvements-layout">
      <section className="improvements-list" aria-label={t('improve.list')}>
        <div className="improvements-toolbar"><h2>{t('improve.list')}</h2><Button size="compact" disabled={loading || moreBusy} onClick={() => setRevision(v => v + 1)}>{t('improve.refresh')}</Button></div>
        {loading && <FeedbackNotice tone="loading">{t('improve.loading')}</FeedbackNotice>}
        {error !== undefined && <FeedbackNotice tone="error">{message(error)}</FeedbackNotice>}
        {!loading && error === undefined && !items.length && <EmptyState title={t('improve.empty')} description={t('improve.emptyHint')} actions={<Button onClick={() => setCreating(true)}>{t('improve.new')}</Button>} />}
        <ul>{items.map(item => <li key={item.id}><button type="button" className="improvement-row" aria-pressed={!creating && selected === item.id} onClick={() => { setCreating(false); setSelected(item.id); }}>
          <strong>{item.title}</strong><span>{t(item.mergedInto ? 'improve.merged' : item.status === 'proposed' ? 'improve.proposed' : 'improve.received')} · {new Date(item.createdAt).toLocaleDateString(locale)}</span>
        </button></li>)}</ul>
        {cursor && <Button onClick={() => void more()} isLoading={moreBusy} disabled={loading}>{t('improve.more')}</Button>}
      </section>
      <section className="improvements-content" aria-label={t('improve.details')}>
        {creating ? <FeedbackForm onSaved={saved} onCancel={() => setCreating(false)} /> : selected ? <ImprovementDetails key={selected} id={selected} candidateId={selected===signalId?candidateId:undefined} evidence={selected===signalId?evidence:undefined} candidates={items} onNavigate={setSelected} onMerged={targetId => {setSelected(targetId);setRevision(value => value + 1);}} onProposed={() => setItems(current => current.map(item => item.id === selected ? { ...item, status: 'proposed' } : item))} /> : <EmptyState title={t('improve.choose')} description={t('improve.chooseHint')} />}
      </section>
    </div>
  </section>;
}

function FeedbackForm({ onSaved, onCancel }: { onSaved(signal: ImprovementSignal): void; onCancel(): void }) {
  const { t } = useI18n(), message = useErrorMessage();
  const [input, setInput] = useState<ImprovementInput>({ title: '', description: '', subjectType: 'workspace', subjectId: 'current' });
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const attempt = useRef<{ payload: string; key: string } | undefined>(undefined), submitting = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(undefined);
    const payload = JSON.stringify(input);
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
    try { onSaved((await api.create(input, attempt.current!.key)).signal); }
    catch (e) { setError(e); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <form onSubmit={event => void submit(event)} className="improvement-form">
    <h2>{t('improve.new')}</h2>
    {error !== undefined && <FeedbackNotice tone="error">{message(error)}</FeedbackNotice>}
    <FormField label={t('improve.summary')} required><TextInput value={input.title} maxLength={160} disabled={busy} onChange={e => setInput({ ...input, title: e.target.value })} /></FormField>
    <FormField label={t('improve.description')} description={t('improve.descriptionHint')} required><TextArea value={input.description} rows={5} maxLength={8000} disabled={busy} onChange={e => setInput({ ...input, description: e.target.value })} /></FormField>
    <FormField label={t('improve.subject')}><SelectInput value={input.subjectType} disabled={busy} onChange={e => setInput({ ...input, subjectType: e.target.value as ImprovementInput['subjectType'], subjectId: e.target.value === 'workspace' ? 'current' : '' })}>
      <option value="workspace">{t('improve.subject.workspace')}</option><option value="app">{t('improve.subject.app')}</option><option value="knowledge">{t('improve.subject.knowledge')}</option><option value="agent">{t('improve.subject.agent')}</option>
    </SelectInput></FormField>
    {input.subjectType !== 'workspace' && <FormField label={t('improve.subjectId')} description={t('improve.subjectHint')} required><TextInput value={input.subjectId} maxLength={160} disabled={busy} onChange={e => setInput({ ...input, subjectId: e.target.value })} /></FormField>}
    <div className="improvements-actions"><Button type="submit" variant="primary" isLoading={busy} disabled={!input.title.trim() || !input.description.trim() || !input.subjectId.trim()}>{t('improve.submit')}</Button><Button disabled={busy} onClick={onCancel}>{t('improve.cancel')}</Button></div>
  </form>;
}

function ImprovementDetails({ id, candidateId, evidence, onProposed, candidates, onNavigate, onMerged }: { id: string; candidateId?: string; evidence?: ImprovementEvidenceTarget; onProposed(): void; candidates: ImprovementSignal[]; onNavigate(id:string):void; onMerged(id:string):void }) {
  const { t, locale } = useI18n(), message = useErrorMessage();
  const {t:deliveryText}=useDeliveryI18n();
  const [detail, setDetail] = useState<ImprovementDetail>(), [revision, setRevision] = useState(0), [loading, setLoading] = useState(true), [error, setError] = useState<unknown>();
  const [objective, setObjective] = useState(''), [criteria, setCriteria] = useState(''), [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [suggestedRun,setSuggestedRun]=useState<SuggestedExecutionRun>();
  const [suggestedVerification,setSuggestedVerification]=useState<VerificationReceipt>(),[verificationRevision,setVerificationRevision]=useState(0);
  const recurrence=detail ? readReleaseRecurrence(detail.signal.intakeKind,detail.signal.intakeContext) : undefined;
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(undefined);
    void api.detail(id, controller.signal).then(setDetail).catch(e => { if (!controller.signal.aborted) setError(e); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, revision]);
  async function propose(event: FormEvent) {
    event.preventDefault(); if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(undefined);
    try {
      const { task } = await api.propose(id, { objective, acceptanceCriteria: criteria });
      setDetail(current => current ? { ...current, task, signal: { ...current.signal, status: 'proposed' } } : current);
      onProposed(); setRevision(v => v + 1);
    } catch (e) { setError(e); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <>
    {loading && <FeedbackNotice tone="loading">{t('improve.loading')}</FeedbackNotice>}
    {error !== undefined && <FeedbackNotice tone="error" actions={<Button disabled={busy || loading} onClick={() => setRevision(v => v + 1)}>{t('improve.refresh')}</Button>}>{message(error)}</FeedbackNotice>}
    {detail && <article>
      <p>{t(detail.signal.status === 'proposed' ? 'improve.proposed' : 'improve.received')}</p><h2>{detail.signal.title}</h2>
      <p className="improvement-copy">{detail.signal.description}</p>
      {isAutomaticFailure(detail.signal)&&<FeedbackNotice tone="info">{t('improve.auto.source')}</FeedbackNotice>}
      {isAutomaticForumFeedback(detail.signal)&&<FeedbackNotice tone="info">{t('improve.auto.forum.source')}</FeedbackNotice>}
      {recurrence&&<ButtonLink href={portalRoutePath({page:'data-map',ref:objectRef({kind:'release_observation',id:recurrence.observationId})})}>{deliveryText('releaseRecurrenceSource')}</ButtonLink>}
      <p>{t('improve.intake.label')} · {t(`improve.intake.${detail.signal.intakeKind}`)}</p>
      {detail.signal.mergedInto && <FeedbackNotice tone="info" actions={<Button onClick={() => onNavigate(detail.signal.mergedInto!)}>{t('improve.merge.open')}</Button>}>{t('improve.merge.readOnly')}</FeedbackNotice>}
      <dl><dt>{t('improve.subject')}</dt><dd>{t(`improve.subject.${detail.signal.subjectType}`)}{detail.signal.subjectType !== 'workspace' && <> · {detail.signal.subjectId}</>}</dd></dl>
      {detail.task ? <section><h3>{t('improve.task')}</h3><p>{t('improve.draftHint')}</p><h4>{t('improve.objective')}</h4><p className="improvement-copy">{detail.task.objective}</p><h4>{t('improve.criteria')}</h4><p className="improvement-copy">{detail.task.acceptanceCriteria}</p></section> : detail.signal.mergedInto ? null : <form className="improvement-form" onSubmit={event => void propose(event)}>
        <h3>{t('improve.propose')}</h3><p>{t('improve.draftHint')}</p>
        <FormField label={t('improve.objective')} required><TextArea rows={3} maxLength={4000} value={objective} disabled={busy} onChange={e => setObjective(e.target.value)} /></FormField>
        <FormField label={t('improve.criteria')} description={t('improve.criteriaHint')} required><TextArea rows={3} maxLength={4000} value={criteria} disabled={busy} onChange={e => setCriteria(e.target.value)} /></FormField>
        <Button type="submit" variant="primary" isLoading={busy} disabled={loading || !objective.trim() || !criteria.trim()}>{t('improve.propose')}</Button>
      </form>}
      {detail.task && <ImprovementExecutions key={`execution:${id}`} signalId={id} readOnly={Boolean(detail.signal.mergedInto)} onUseRun={setSuggestedRun} />}
      {detail.task && <ImprovementVerifications key={`verification:${id}`} signalId={id} initialCandidateId={candidateId} initialRequestId={evidence?.kind==='verifications'?evidence.id:undefined} readOnly={Boolean(detail.signal.mergedInto)} onChanged={()=>{setSuggestedVerification(undefined);setVerificationRevision(value=>value+1);}} onUseResult={setSuggestedVerification} />}
      {detail.task && <ImprovementDeliveries key={`delivery:${id}`} signalId={id} acceptanceCriteria={detail.task.acceptanceCriteria} initialDeliveryId={evidence?.kind==='deliveries'?evidence.id:undefined} releaseScope={detail.signal.subjectType==='app' ? 'app' : detail.signal.subjectType==='workspace' && detail.signal.subjectId==='current' ? 'portal' : undefined} readOnly={Boolean(detail.signal.mergedInto)} suggestedRun={suggestedRun} suggestedVerification={suggestedVerification} verificationRevision={verificationRevision} />}
      <ImprovementSources readOnly={Boolean(detail.signal.mergedInto)} signalId={id} sources={detail.sources} onAttached={() => setRevision(value => value + 1)} />
      <ImprovementMerge detail={detail} candidates={candidates} onNavigate={onNavigate} onMerged={onMerged} />
      <section><h3>{t('improve.history')}</h3><ol className="improvement-history">{detail.events.map(event => <li key={event.id}><strong>{t(event.kind === 'task.proposed' ? 'improve.event.proposed' : event.kind === 'source.attached' ? 'improve.event.source' : 'improve.event.received')}</strong><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString(locale)}</time></li>)}</ol></section>
    </article>}
  </>;
}
