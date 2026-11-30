import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ButtonLink } from '../../../../src/portal/components/Button';
import { FeedbackNotice } from '../../../../src/portal/components/FeedbackNotice';
import { FormField, SelectInput, TextArea, TextInput } from '../../../../src/portal/components/FormField';
import { useDeliveryI18n } from '../../../../src/portal/i18n/useDeliveryI18n';
import { ImprovementError } from '../../../../src/portal/improvements/api';
import type { ReleaseEvidence, ReleaseFollowUp, ReleaseFollowUps, ReleaseObservationInput, ReleaseObservationView } from '../../../../src/shared/improvementRelease';
import { objectRef } from '../../../../src/shared/dataMap';
import { portalRoutePath } from '../routing/portalRoutes';

type Preview = { acceptanceId: string; release: ReleaseEvidence };

async function releaseRequest<T>(signalId: string, suffix = '', init?: RequestInit): Promise<T> {
  const response = await fetch('/api/improvements/' + encodeURIComponent(signalId) + '/release-observations' + suffix, {
    credentials: 'same-origin', ...init
  });
  if (!response.ok) throw new ImprovementError(response.status);
  return response.json() as Promise<T>;
}

export function ImprovementReleaseObservations({signalId, scope, deliveryRevision, disabled}: {
  signalId: string; scope: 'app' | 'portal'; deliveryRevision: number; disabled: boolean
}) {
  const {t, locale} = useDeliveryI18n();
  const [view, setView] = useState<ReleaseObservationView>();
  const [reload, setReload] = useState(0);
  const [before, setBefore] = useState<number>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [outcome, setOutcome] = useState<ReleaseObservationInput['outcome']>('inconclusive');
  const [evidence, setEvidence] = useState('');
  const [error, setError] = useState<unknown>();
  const mutation = useRef<AbortController | undefined>(undefined);
  const pending = useRef<{body: string; key: string} | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setView(undefined);
    setError(undefined);
    const suffix = before ? '?before=' + before : '';
    void releaseRequest<ReleaseObservationView>(signalId, suffix, {signal: controller.signal})
      .then(value => { if (!controller.signal.aborted) setView(value); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [signalId, deliveryRevision, before, reload]);

  useEffect(() => () => mutation.current?.abort(), []);

  async function perform(work: (signal: AbortSignal) => Promise<void>) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setWorking(true);
    setError(undefined);
    try {
      await work(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      mutation.current = undefined;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  function reviewRelease() {
    setPreview(undefined);
    void perform(async signal => {
      const result = await releaseRequest<Preview>(signalId, '/current', {signal});
      if (!signal.aborted) setPreview(result);
    });
  }

  const active = preview && preview.acceptanceId === view?.acceptanceId ? preview : undefined;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!active || !evidence.trim() || disabled || loading || working) return;
    const body = JSON.stringify({
      acceptanceId: active.acceptanceId, deploymentId: active.release.deploymentId, outcome, evidence
    });
    if (pending.current?.body !== body) pending.current = {body, key: crypto.randomUUID()};
    const key = pending.current.key;
    void perform(async signal => {
      await releaseRequest(signalId, '', {
        signal, method: 'POST', headers: {'content-type': 'application/json', 'idempotency-key': key}, body
      });
      if (signal.aborted) return;
      pending.current = undefined;
      setPreview(undefined);
      setEvidence('');
      setBefore(undefined);
      setReload(value => value + 1);
    });
  }

  const unavailable = loading || working || disabled;
  const errorKey = error instanceof ImprovementError && error.status === 409 ? 'releaseConflict'
    : error instanceof ImprovementError && error.status === 404 ? scope==='portal'?'portalReleaseMissing':'releaseMissing' : 'releaseError';

  return <section className="improvement-deliveries" aria-label={t('releaseTitle')}>
    <div className="improvements-toolbar">
      <h4>{t('releaseTitle')}</h4>
      <Button size="compact" disabled={loading || working} onClick={() => {setBefore(undefined); setReload(value => value + 1);}}>{t('refresh')}</Button>
    </div>
    <p>{t(scope==='portal'?'portalReleaseHelp':'releaseHelp')}</p>
    {loading && <FeedbackNotice tone="loading">{t('loading')}</FeedbackNotice>}
    {error!==undefined && <FeedbackNotice tone="error">{t(errorKey)}</FeedbackNotice>}
    {view && <>
      {view.observations.length > 0 && <ol className="improvement-history">{view.observations.map((entry, index) =>
        <li key={entry.id}>
          <strong>{entry.release.version} · {t(entry.outcome)}</strong>
          <time>{new Date(entry.recordedAt).toLocaleString(locale)}</time>
          <small>{t('releaseAcceptance')} #{entry.acceptanceRevision}</small>
          {'kind' in entry.release && <p>{t('portalReleasedAt')} <time dateTime={entry.release.deployedAt}>{new Date(entry.release.deployedAt).toLocaleString(locale)}</time></p>}
          <code>{entry.release.deploymentId}</code>
          {entry.release.artifactSha256 && <code>{entry.release.artifactSha256}</code>}
          {index===0 && view.latestReleaseStatus && <p>{t(view.latestReleaseStatus==='published'?'releasePublished':'releaseSuperseded')}</p>}
          <p className="improvement-copy">{entry.evidence}</p>
          <ButtonLink size="compact" href={portalRoutePath({page: 'data-map', ref: objectRef({kind: 'release_observation', id: entry.id})})}>{t('releaseMap')}</ButtonLink>
          {index === 0 && view.followUps && <div className="release-follow-ups">
            <h5>{t('releaseFollowUpTitle')}</h5>
            <ReleaseFollowUpsSummary results={view.followUps} />
          </div>}
          {index > 0 && view.followUps && <HistoricalReleaseFollowUps signalId={signalId} observationId={entry.id} />}
          {view.followUps && !disabled && <ReleaseRecurrenceForm signalId={signalId} observationId={entry.id} />}
        </li>
      )}</ol>}
      {view.nextBefore && <Button size="compact" disabled={unavailable} onClick={() => setBefore(view.nextBefore!)}>{t('more')}</Button>}
      {!view.acceptanceId && <p>{t('releaseNeedsAcceptance')}</p>}
      {view.acceptanceId && <Button disabled={unavailable} onClick={reviewRelease}>{t('releaseCheck')}</Button>}
      {active && <form onSubmit={submit} className="improvement-form">
        <article className="improvement-delivery-report">
          <strong>{active.release.version}</strong>
          {'kind' in active.release && <p>{t('portalReleasedAt')} <time dateTime={active.release.deployedAt}>{new Date(active.release.deployedAt).toLocaleString(locale)}</time></p>}
          <p><code>{active.release.deploymentId}</code></p>
          {active.release.artifactSha256 && <p><code>{active.release.artifactSha256}</code></p>}
        </article>
        <FormField label={t('releaseOutcome')}><SelectInput value={outcome} disabled={unavailable} onChange={event => setOutcome(event.target.value as ReleaseObservationInput['outcome'])}>
          {(['inconclusive','improved','unchanged','regressed'] as const).map(value => <option key={value} value={value}>{t(value)}</option>)}
        </SelectInput></FormField>
        <FormField label={t('releaseEvidence')} required><TextArea required maxLength={2000} value={evidence} disabled={unavailable} onChange={event => setEvidence(event.target.value)}/></FormField>
        <Button type="submit" disabled={unavailable || !evidence.trim()}>{t('releaseSave')}</Button>
      </form>}
    </>}
  </section>;
}

function ReleaseRecurrenceForm({signalId,observationId}:{signalId:string;observationId:string}) {
  const {t}=useDeliveryI18n();
  const [title,setTitle]=useState(''), [description,setDescription]=useState('');
  const [saved,setSaved]=useState<string>(), [working,setWorking]=useState(false), [failed,setFailed]=useState(false);
  const attempt=useRef<{body:string;key:string}|undefined>(undefined);
  const request=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>request.current?.abort(),[]);

  async function submit(event:FormEvent) {
    event.preventDefault();
    if(request.current||saved||!title.trim()||!description.trim())return;
    const body=JSON.stringify({title:title.trim(),description:description.trim()});
    if(attempt.current?.body!==body)attempt.current={body,key:crypto.randomUUID()};
    const controller=new AbortController();
    request.current=controller;
    setWorking(true);
    setFailed(false);
    try {
      const result=await releaseRequest<{id:string}>(signalId,'/'+encodeURIComponent(observationId)+'/follow-ups',{
        signal:controller.signal,method:'POST',headers:{'content-type':'application/json','idempotency-key':attempt.current.key},body
      });
      if(!controller.signal.aborted)setSaved(result.id);
    } catch {
      if(!controller.signal.aborted)setFailed(true);
    } finally {
      request.current=undefined;
      if(!controller.signal.aborted)setWorking(false);
    }
  }

  return <details className="release-follow-ups">
    <summary>{t('releaseRecurrenceTitle')}</summary>
    {saved ? <FeedbackNotice tone="info" actions={<ButtonLink size="compact" href={portalRoutePath({page:'improvements',signalId:saved})}>{t('releaseRecurrenceOpen')}</ButtonLink>}>{t('releaseRecurrenceSaved')}</FeedbackNotice>
     : <form className="improvement-form" onSubmit={submit}>
        <p>{t('releaseRecurrenceHelp')}</p>
        <FormField label={t('releaseRecurrenceSubject')} required><TextInput maxLength={160} value={title} disabled={working} onChange={event=>setTitle(event.target.value)}/></FormField>
        <FormField label={t('releaseRecurrenceDescription')} required><TextArea maxLength={8000} rows={3} value={description} disabled={working} onChange={event=>setDescription(event.target.value)}/></FormField>
        {failed&&<FeedbackNotice tone="error">{t('releaseRecurrenceError')}</FeedbackNotice>}
        <Button type="submit" isLoading={working} disabled={!title.trim()||!description.trim()}>{t('releaseRecurrenceSubmit')}</Button>
      </form>}
  </details>;
}

function HistoricalReleaseFollowUps({signalId, observationId}: {signalId: string; observationId: string}) {
  const {t} = useDeliveryI18n();
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<ReleaseFollowUps>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void releaseRequest<ReleaseFollowUps>(signalId, '/' + encodeURIComponent(observationId) + '/follow-ups', {signal: controller.signal})
      .then(value => { if (!controller.signal.aborted) setResults(value); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, signalId, observationId]);
  return <details className="release-follow-ups" onToggle={event => {
    if (!event.currentTarget.open) {
      setResults(undefined);
      setFailed(false);
    }
    setOpen(event.currentTarget.open);
  }}>
    <summary>{t('releaseFollowUpTitle')}</summary>
    {open && (failed ? <FeedbackNotice tone="error">{t('releaseFollowUpError')}</FeedbackNotice>
      : results ? <ReleaseFollowUpsSummary results={results} />
        : <FeedbackNotice tone="loading">{t('releaseFollowUpLoading')}</FeedbackNotice>)}
  </details>;
}

function ReleaseFollowUpsSummary({results}: {results: ReleaseFollowUps}) {
  const {t, locale} = useDeliveryI18n();
  function group(title: string, reports: ReleaseFollowUp[], more: boolean) {
    if (!reports.length) return null;
    return <>
      <strong>{title}</strong>
      <ul>{reports.map(report => <li key={report.id}>
        <ButtonLink size="compact" href={portalRoutePath({page: 'improvements', signalId: report.id})}>{report.title}</ButtonLink>
        <time dateTime={report.receivedAt}>{new Date(report.receivedAt).toLocaleString(locale)} · {t(report.source === 'forum' ? 'releaseFollowUpForum' : report.source)}</time>
      </li>)}</ul>
      {more && <small>{t('releaseFollowUpMore')}</small>}
    </>;
  }
  return <>
    {group(t('releaseRecurrenceReports'),results.recurrences??[],Boolean(results.moreRecurrences))}
    <p>{t('releaseFollowUpHelp')}</p>
    {results.through && <p>{t('releaseFollowUpThrough')} <time dateTime={results.through}>{new Date(results.through).toLocaleString(locale)}</time></p>}
    {group(t('releaseFollowUpRelated'), results.related, results.moreRelated)}
    {group(t('releaseFollowUpSameApp'), results.sameApp, results.moreSameApp)}
    {!results.related.length && !results.sameApp.length && !results.recurrences?.length && <p>{t('releaseFollowUpEmpty')}</p>}
  </>;
}
