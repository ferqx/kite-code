import { NativeButton } from '@kite-ai/ui/desktop';
import { currentLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeBridge,
  NativeRecommendedModel,
  NativeRecoveryFacts,
  NativeRecoveryReports,
  NativeRecoverySubmission,
  NativeSelection,
} from './native-bridge';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';

export function NativeRecoveryView({
  bridge,
  generation,
  selection,
  modelSelection,
  submissions = [],
  onRefresh,
}: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  modelSelection?: NativeRecommendedModel;
  submissions?: readonly NativeRecoverySubmission[];
  onRefresh: () => Promise<unknown>;
}) {
  const t = useTranslation('recovery');
  const diagnostics = useNativeDiagnostics();
  const runs = selection.runs.filter(
    (run) =>
      run.sessionId === selection.session.id &&
      run.originStoreId === selection.storeId &&
      (run.isActive || run.status === 'interrupted' || run.status === 'failed'),
  );
  const unsettled =
    !diagnostics &&
    submissions.some((entry) =>
      ['accepted', 'submitting', 'outcome_unknown'].includes(entry.phase),
    );
  const [kind, setKind] = useState<'run' | 'report' | 'interrupt'>('run'),
    [reports, setReports] = useState<NativeRecoveryReports['reports']>([]),
    [target, setTarget] = useState(''),
    [facts, setFacts] = useState<NativeRecoveryFacts>(),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const current = useRef(0),
    read = useRef<string | undefined>(undefined);
  const sessionId = selection.session.id;
  useEffect(() => {
    void sessionId;
    current.current++;
    setReports([]);
    setFacts(undefined);
    setConfirm(false);
    setBusy(false);
    setError('');
    if (read.current) {
      void bridge
        .request({ method: 'recovery.close', generation, readId: read.current })
        .catch(() => {});
      read.current = undefined;
    }
    return () => {
      current.current++;
      if (read.current)
        void bridge
          .request({ method: 'recovery.close', generation, readId: read.current })
          .catch(() => {});
    };
  }, [bridge, generation, sessionId]);
  const perform = async (action: () => Promise<unknown>, reading = false) => {
    const observed = current.current;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      if (observed === current.current)
        setError(
          reading && !diagnostics
            ? 'read'
            : ((cause as { code?: string }).code ?? 'recovery_unavailable'),
        );
    } finally {
      if (observed === current.current) {
        setBusy(false);
        try {
          await onRefresh();
        } catch (cause) {
          if (observed === current.current)
            setError((cause as { code?: string }).code ?? 'recovery_unavailable');
        }
      }
    }
  };
  const root =
    selection.session.parentSessionId === null &&
    selection.session.rootSessionId === selection.session.id;
  async function loadReports() {
    const requestId = crypto.randomUUID();
    read.current = requestId;
    const version = current.current;
    try {
      const value = await bridge.request({
        method: 'recovery.reports',
        generation,
        readId: requestId,
      });
      if (current.current !== version || read.current !== requestId) return;
      if (
        !value ||
        !('kind' in value) ||
        value.kind !== 'recovery.reports' ||
        !('reports' in value) ||
        value.sessionId !== sessionId ||
        value.storeId !== selection.storeId
      )
        throw Error('recovery_scope_unavailable');
      setReports(value.reports);
    } finally {
      if (read.current === requestId) read.current = undefined;
    }
  }
  return (
    <section aria-label={t('title')}>
      <NativeDiagnostic>
        <h2>{t('title')}</h2>
        <p>
          <NativeDiagnostic>{t('session', { id: selection.session.id })}</NativeDiagnostic>
          {t('intro')}
        </p>
      </NativeDiagnostic>
      <label>
        {t('operation')}
        <select
          data-slot="native-select"
          aria-label={t('operation')}
          value={kind}
          disabled={busy}
          onChange={(event) => {
            setKind(event.target.value as typeof kind);
            setReports([]);
            if (root && event.target.value === 'report') void perform(loadReports, true);
            setTarget('');
            setError('');
            setFacts(undefined);
            setConfirm(false);
          }}
        >
          <optgroup label="">
            <option value="run">{t('run')}</option>
            <option value="report">{t('report')}</option>
            <option value="interrupt">{t('interrupt')}</option>
          </optgroup>
        </select>
      </label>
      {kind === 'run' && runs.length > 0 && (
        <label>
          {t('runChoice')}
          <select
            aria-label={t('runChoice')}
            disabled={busy}
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              setFacts(undefined);
              setError('');
            }}
          >
            <option value="">{t('runChoice')}</option>
            {runs.map((run) => (
              <option value={run.id} key={run.id}>
                {new Date(run.createdAt).toLocaleString(currentLanguage())} · {t(run.status)}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === 'report' && reports.length > 0 && (
        <label>
          {t('reportChoice')}
          <select
            aria-label={t('reportChoice')}
            disabled={busy}
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              setFacts(undefined);
              setError('');
            }}
          >
            <option value="">{t('reportChoice')}</option>
            {reports.map((report) => (
              <option key={report.commandId} value={report.commandId}>
                {[
                  report.createdAt !== undefined &&
                    new Date(report.createdAt).toLocaleString(currentLanguage()),
                  report.definitionId,
                  report.commandId.slice(-8),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind !== 'interrupt' && (
        <label>
          {t('id')}
          <input
            aria-label={t('id')}
            value={target}
            disabled={busy}
            onChange={(event) => {
              setTarget(event.target.value);
              setFacts(undefined);
              setError('');
            }}
          />
        </label>
      )}
      <NativeButton
        type="button"
        disabled={
          !root ||
          busy ||
          unsettled ||
          (kind !== 'interrupt' && !/^[A-Za-z0-9_-]{1,128}$/.test(target))
        }
        onClick={() =>
          void perform(async () => {
            const id = crypto.randomUUID(),
              observed = current.current;
            read.current = id;
            try {
              const value = await bridge.request({
                method: 'recovery.prepare',
                generation,
                kind,
                ...(kind === 'interrupt' ? {} : { targetId: target }),
                readId: id,
              });
              if (observed === current.current && read.current === id) {
                if (
                  !value ||
                  !('observationId' in value) ||
                  !('kind' in value) ||
                  value.kind !== kind ||
                  !('sessionId' in value) ||
                  value.sessionId !== sessionId ||
                  value.storeId !== selection.storeId ||
                  value.targetId !== (kind === 'interrupt' ? undefined : target)
                )
                  throw Error('recovery_observation_changed');
                setFacts(value);
                setConfirm(false);
              }
            } finally {
              if (read.current === id) read.current = undefined;
            }
          }, true)
        }
      >
        {t('prepare')}
      </NativeButton>
      {facts && (
        <div>
          <p>
            {t('verified', { kind: t(facts.kind) })}
            <NativeDiagnostic>
              {' '}
              · {facts.sessionId} · {facts.targetId ?? t('group')}
            </NativeDiagnostic>
          </p>
          {facts.kind === 'interrupt' && (
            <label>
              <input
                type="checkbox"
                aria-label={t('confirm')}
                checked={confirm}
                disabled={busy}
                onChange={(event) => setConfirm(event.target.checked)}
              />
              {t('risk')}
            </label>
          )}
          <NativeButton
            type="button"
            disabled={busy || unsettled || (facts.kind === 'interrupt' && !confirm)}
            onClick={() =>
              void perform(async () => {
                setFacts(undefined);
                setConfirm(false);
                await bridge.request({
                  method: 'recovery.submit',
                  generation,
                  observationId: facts.observationId,
                  confirm,
                  ...(facts.kind === 'run' && modelSelection ? { modelSelection } : {}),
                });
              })
            }
          >
            {t('submit')}
          </NativeButton>
        </div>
      )}
      {(diagnostics || (busy && read.current)) && (
        <NativeButton
          type="button"
          disabled={!busy || !read.current}
          onClick={() => {
            current.current++;
            setFacts(undefined);
            setBusy(false);
            if (read.current)
              void bridge
                .request({ method: 'recovery.close', generation, readId: read.current })
                .catch(() => {});
          }}
        >
          {t('stop')}
        </NativeButton>
      )}
      {error && (
        <p role="alert">
          {diagnostics ? error : error === 'read' ? t('targetUnavailable') : t('requestFailed')}
        </p>
      )}
      {submissions.map((saved) => (
        <div key={saved.commandId}>
          <p>
            {t('status', { kind: t(saved.kind), phase: t(saved.phase) })}
            <NativeDiagnostic>
              {' '}
              · {t('origin', { session: saved.sessionId, command: saved.commandId })}
            </NativeDiagnostic>
          </p>
          {saved.run && (
            <p>
              {t('result')} <NativeDiagnostic>{saved.run.id} · </NativeDiagnostic>
              {t(saved.run.status)}
            </p>
          )}
          {saved.command?.kind === 'session.recover' && saved.command.receipt && (
            <NativeDiagnostic>
              <pre>{JSON.stringify(saved.command.receipt, null, 2)}</pre>
            </NativeDiagnostic>
          )}
          <NativeButton
            type="button"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const id = crypto.randomUUID();
                read.current = id;
                try {
                  await bridge.request({
                    method: 'recovery.lookup',
                    generation,
                    commandId: saved.commandId,
                    readId: id,
                  });
                } finally {
                  if (read.current === id) read.current = undefined;
                }
              })
            }
          >
            {t('lookup')}
          </NativeButton>
        </div>
      ))}
    </section>
  );
}
