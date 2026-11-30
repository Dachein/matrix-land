import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ButtonLink } from '../../../../src/portal/components/Button';
import { FeedbackNotice } from '../../../../src/portal/components/FeedbackNotice';
import { FormField, SelectInput, TextArea } from '../../../../src/portal/components/FormField';
import { useDeliveryI18n } from '../../../../src/portal/i18n/useDeliveryI18n';
import { ImprovementError } from '../../../../src/portal/improvements/api';
import type { AppReleaseEvidence, ReleaseObservationInput, ReleaseObservationView } from '../../../../src/shared/improvementRelease';
import { objectRef } from '../../../../src/shared/dataMap';
import { portalRoutePath } from '../routing/portalRoutes';

type Preview = { acceptanceId: string; release: AppReleaseEvidence };

async function releaseRequest<T>(signalId: string, suffix = '', init?: RequestInit): Promise<T> {
  const response = await fetch('/api/improvements/' + encodeURIComponent(signalId) + '/release-observations' + suffix, {
    credentials: 'same-origin', ...init
  });
  if (!response.ok) throw new ImprovementError(response.status);
  return response.json() as Promise<T>;
}

export function ImprovementReleaseObservations({signalId, deliveryRevision, disabled}: {
  signalId: string; deliveryRevision: number; disabled: boolean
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
    : error instanceof ImprovementError && error.status === 404 ? 'releaseMissing' : 'releaseError';

  return <section className="improvement-deliveries" aria-label={t('releaseTitle')}>
    <div className="improvements-toolbar">
      <h4>{t('releaseTitle')}</h4>
      <Button size="compact" disabled={loading || working} onClick={() => {setBefore(undefined); setReload(value => value + 1);}}>{t('refresh')}</Button>
    </div>
    <p>{t('releaseHelp')}</p>
    {loading && <FeedbackNotice tone="loading">{t('loading')}</FeedbackNotice>}
    {error!==undefined && <FeedbackNotice tone="error">{t(errorKey)}</FeedbackNotice>}
    {view && <>
      {view.observations.length > 0 && <ol className="improvement-history">{view.observations.map((entry, index) =>
        <li key={entry.id}>
          <strong>{entry.release.version} · {t(entry.outcome)}</strong>
          <time>{new Date(entry.recordedAt).toLocaleString(locale)}</time>
          <small>{t('releaseAcceptance')} #{entry.acceptanceRevision}</small>
          <code>{entry.release.deploymentId}</code>
          {entry.release.artifactSha256 && <code>{entry.release.artifactSha256}</code>}
          {index===0 && view.latestReleaseStatus && <p>{t(view.latestReleaseStatus==='published'?'releasePublished':'releaseSuperseded')}</p>}
          <p className="improvement-copy">{entry.evidence}</p>
          <ButtonLink size="compact" href={portalRoutePath({page: 'data-map', ref: objectRef({kind: 'release_observation', id: entry.id})})}>{t('releaseMap')}</ButtonLink>
        </li>
      )}</ol>}
      {view.nextBefore && <Button size="compact" disabled={unavailable} onClick={() => setBefore(view.nextBefore!)}>{t('more')}</Button>}
      {!view.acceptanceId && <p>{t('releaseNeedsAcceptance')}</p>}
      {view.acceptanceId && <Button disabled={unavailable} onClick={reviewRelease}>{t('releaseCheck')}</Button>}
      {active && <form onSubmit={submit} className="improvement-form">
        <article className="improvement-delivery-report">
          <strong>{active.release.version}</strong>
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
