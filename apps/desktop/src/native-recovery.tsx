import { NativeButton } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeBridge,
  NativeRecommendedModel,
  NativeRecoveryFacts,
  NativeRecoverySubmission,
  NativeSelection,
} from './native-bridge';
import { NativeDiagnostic } from './native-diagnostics';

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
  const [kind, setKind] = useState<'run' | 'report' | 'interrupt'>('run'),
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
  const perform = async (action: () => Promise<unknown>) => {
    const observed = current.current;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      if (observed === current.current)
        setError((cause as { code?: string }).code ?? 'recovery_unavailable');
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
  return (
    <section aria-label={t('title')}>
      <h2>{t('title')}</h2>
      <p>
        <NativeDiagnostic>{t('session', { id: selection.session.id })}</NativeDiagnostic>
        {t('intro')}
      </p>
      <label>
        {t('operation')}
        <select
          data-slot="native-select"
          aria-label={t('operation')}
          value={kind}
          disabled={busy}
          onChange={(event) => {
            setKind(event.target.value as typeof kind);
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
            }}
          />
        </label>
      )}
      <NativeButton
        type="button"
        disabled={!root || busy || (kind !== 'interrupt' && !/^[A-Za-z0-9_-]{1,128}$/.test(target))}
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
                setFacts(value as NativeRecoveryFacts);
                setConfirm(false);
              }
            } finally {
              if (read.current === id) read.current = undefined;
            }
          })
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
            disabled={busy || (facts.kind === 'interrupt' && !confirm)}
            onClick={() =>
              void perform(() =>
                bridge.request({
                  method: 'recovery.submit',
                  generation,
                  observationId: facts.observationId,
                  confirm,
                  ...(facts.kind === 'run' && modelSelection ? { modelSelection } : {}),
                }),
              )
            }
          >
            {t('submit')}
          </NativeButton>
        </div>
      )}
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
      {error && <p role="alert">{error}</p>}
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
