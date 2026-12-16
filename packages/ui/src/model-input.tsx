import {
  ClientError,
  type ModelInputPage,
  type ModelInputSnapshot,
  parseCursorSequence,
  type ServerInfo,
} from '@kite-ai/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './desktop/ui';

export type { ModelInputSnapshot } from '@kite-ai/client';
export type ModelInputIdentity = Pick<
  ModelInputPage['items'][number],
  'executionId' | 'runId' | 'attempt' | 'status' | 'confirmation'
>;
export type ModelInputDirectory = ModelInputPage;
export interface ModelInputPort {
  readonly serverInfo?: {
    readonly storeId?: string | null;
    readonly capabilities: readonly string[];
    readonly dataAvailability: ServerInfo['dataAvailability'];
    readonly instanceId?: string;
    readonly buildId?: string;
    readonly pageIdentity?: string;
  };
  listModelInputs?(
    sessionId: string,
    options: { afterSeq?: string; upperSeq?: string; limit?: number; signal?: AbortSignal },
  ): Promise<ModelInputPage>;
  getModelInput?(
    sessionId: string,
    executionId: string,
    options: { signal?: AbortSignal },
  ): Promise<ModelInputSnapshot>;
}
function conflict(): never {
  throw new ClientError('model_input_identity_conflict');
}
export async function readModelDirectory(
  client: ModelInputPort,
  sessionId: string,
  storeId: string,
  signal: AbortSignal,
): Promise<readonly ModelInputIdentity[]> {
  if (
    !client.listModelInputs ||
    client.serverInfo?.dataAvailability !== 'available' ||
    client.serverInfo.storeId !== storeId
  )
    conflict();
  let afterSeq = '0';
  let upperSeq: string | undefined;
  let rootSessionId: string | undefined;
  const items: ModelInputIdentity[] = [],
    ids = new Set<string>();
  while (true) {
    signal.throwIfAborted();
    const page = await client.listModelInputs(sessionId, {
      afterSeq,
      ...(upperSeq === undefined ? {} : { upperSeq }),
      limit: 200,
      signal,
    });
    signal.throwIfAborted();
    if (
      client.serverInfo?.storeId !== storeId ||
      page.storeId !== storeId ||
      page.sessionId !== sessionId
    )
      conflict();
    if (rootSessionId !== undefined && rootSessionId !== page.rootSessionId) conflict();
    rootSessionId = page.rootSessionId;
    const high = parseCursorSequence(page.highWaterSeq);
    if (upperSeq !== undefined && upperSeq !== page.upperSeq) conflict();
    upperSeq = page.upperSeq;
    if (parseCursorSequence(upperSeq) > high) conflict();
    let last = parseCursorSequence(afterSeq);
    for (const item of page.items) {
      const seq = parseCursorSequence(item.seq);
      if (
        item.sessionId !== sessionId ||
        seq <= last ||
        seq > parseCursorSequence(upperSeq) ||
        ids.has(item.executionId)
      )
        conflict();
      last = seq;
      ids.add(item.executionId);
      items.push(item);
    }
    if (page.nextAfterSeq === null) return items;
    if (!page.items.length || parseCursorSequence(page.nextAfterSeq) !== last) conflict();
    afterSeq = page.nextAfterSeq;
  }
}
function errorCode(error: unknown) {
  return error instanceof ClientError ? error.code : 'model_input_unavailable';
}

// Standalone browser defaults. The desktop host supplies its own translator.
const defaultLabels = {
  'attempt': 'attempt',
  'store': 'Original Store',
  'chat': 'Session',
  'root': 'root',
  'command': 'Origin command',
  'rootWork': 'root work',
  'model': 'Model',
  'request': 'original request',
  'run': 'Run',
  'bytes': 'input bytes',
  'sourceList': 'Sources:',
  'adapter': 'Adapter',
  'provider': 'Provider',
  'conversion': 'Adapter transformation',
  'missing': 'unavailable',
  'adapterError': 'Adapter and request settings unavailable',
  'assemblyError': 'Assembly unavailable',
  'sourcesError': 'Context transformation and sources unavailable',
  'policyError': 'Policy explanation unavailable; final authorization facts remain recorded.',
  'authError': 'Dispatch authorization unavailable',
  'notice':
    'These facts belong to this original execution. Current configuration is not substituted. Private transport endpoint, credentials and headers are unavailable.',
  'calls': 'Model calls',
  'unavailable': 'Original Model input capability unavailable',
  'input': 'Original Model input',
  'sensitive': 'Sensitive local diagnostic. Current selected context is a separate projection.',
  'close': 'Close Model inspector',
  'empty': 'No recorded Model calls',
  'prompt':
    'Read the complete sensitive input of {target}? Content can include project text. No execution or permission is granted.',
  'confirm': 'Confirm read original input',
  'overview': 'Overview',
  'system': 'System prompt',
  'messages': 'Messages · original order',
  'tools': 'Tools · original order',
  'settings': 'Frozen adapter and request settings',
  'sources': 'Frozen assembly and source identities',
  'auth': 'Final dispatch authorization',
  'error': 'Original input unavailable',
  'unconfirmed':
    'Persisted prepared input; successful Model completion is unconfirmed. This does not prove the Provider received the request.',
};

type ModelInputText = (key: keyof typeof defaultLabels, values?: { target: string }) => string;
const defaultText: ModelInputText = (key, values) =>
  values ? defaultLabels[key].replace('{target}', () => values.target) : defaultLabels[key];

/** Sensitive immutable original request; never a current Context reconstruction. */
export function ModelInputs({
  client,
  sessionId,
  storeId,
  window: browser,
  text: t = defaultText,
  suspended = false,
  initialExecutionId,
}: {
  client: ModelInputPort;
  sessionId: string;
  storeId: string;
  window: Window;
  text?: ModelInputText;
  suspended?: boolean;
  initialExecutionId?: string;
}) {
  const [open, setOpen] = useState(false),
    [calls, setCalls] = useState<readonly ModelInputIdentity[]>();
  const [target, setTarget] = useState<string>(),
    [snapshot, setSnapshot] = useState<ModelInputSnapshot>();
  const [error, setError] = useState<string>(),
    [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined),
    generation = useRef(0);
  const enabled =
    !!client.listModelInputs &&
    !!client.getModelInput &&
    client.serverInfo?.storeId === storeId &&
    client.serverInfo.capabilities.includes('model_inputs');
  const stop = useCallback(() => {
    generation.current++;
    request.current?.abort();
    request.current = undefined;
    setSnapshot(undefined);
    setLoading(false);
  }, []);
  useEffect(() => {
    const hide = () => {
      if (browser.document.visibilityState === 'hidden') stop();
    };
    browser.document.addEventListener('visibilitychange', hide);
    return () => {
      generation.current++;
      request.current?.abort();
      browser.document.removeEventListener('visibilitychange', hide);
    };
  }, [browser, stop]);
  useEffect(() => {
    if (suspended) stop();
  }, [suspended, stop]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A changed original read scope must clear sensitive body even when this component stays mounted.
  useEffect(() => {
    stop();
    setCalls(undefined);
    setError(undefined);
    setOpen(initialExecutionId !== undefined);
    setTarget(initialExecutionId);
  }, [client, storeId, sessionId, initialExecutionId, stop]);
  async function directory() {
    stop();
    setOpen(true);
    setTarget(undefined);
    setCalls(undefined);
    setError(undefined);
    if (!enabled || suspended || browser.document.visibilityState === 'hidden') return;
    const controller = new AbortController();
    request.current = controller;
    const current = generation.current;
    setLoading(true);
    try {
      const result = await readModelDirectory(client, sessionId, storeId, controller.signal);
      if (current === generation.current && !controller.signal.aborted) setCalls(result);
    } catch (cause) {
      if (current === generation.current && !controller.signal.aborted) setError(errorCode(cause));
    } finally {
      if (current === generation.current) {
        setLoading(false);
        request.current = undefined;
      }
    }
  }
  async function confirm() {
    if (
      !target ||
      !enabled ||
      suspended ||
      browser.document.visibilityState === 'hidden' ||
      request.current
    )
      return;
    const id = target,
      current = generation.current,
      controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(undefined);
    setSnapshot(undefined);
    try {
      const value = await client.getModelInput!(sessionId, id, { signal: controller.signal });
      controller.signal.throwIfAborted();
      if (
        value.storeId !== storeId ||
        value.sessionId !== sessionId ||
        value.executionId !== id ||
        value.request.requestId !== id ||
        client.serverInfo?.storeId !== storeId
      )
        conflict();
      parseCursorSequence(value.bodyBytes);
      if (current === generation.current) setSnapshot(value);
    } catch (cause) {
      if (current === generation.current && !controller.signal.aborted) setError(errorCode(cause));
    } finally {
      if (current === generation.current) {
        setLoading(false);
        request.current = undefined;
      }
    }
  }
  return (
    <section className="model-inputs" aria-label={t('calls')} aria-busy={loading || undefined}>
      <Button type="button" disabled={!enabled || suspended} onClick={() => void directory()}>
        {t('calls')}
      </Button>
      {!enabled && <p>{t('unavailable')}</p>}
      {open && (
        <div className="model-input-panel">
          <h2>{t('input')}</h2>
          <p>{t('sensitive')}</p>
          <Button
            type="button"
            onClick={() => {
              stop();
              setOpen(false);
              setCalls(undefined);
              setTarget(undefined);
            }}
          >
            {t('close')}
          </Button>
          {error && (
            <p role="alert">
              {t('error')} · {error}
            </p>
          )}
          {calls?.map((call) => (
            <Button
              type="button"
              key={call.executionId}
              onClick={() => {
                stop();
                setError(undefined);
                setTarget(call.executionId);
              }}
            >
              {call.executionId} · {t('attempt')} {call.attempt} · {call.status} ·{' '}
              {call.confirmation}
            </Button>
          ))}
          {calls?.length === 0 && <p>{t('empty')}</p>}
          {target && !snapshot && (
            <div>
              <p>{t('prompt', { target })}</p>
              <Button type="button" disabled={loading || suspended} onClick={() => void confirm()}>
                {t('confirm')}
              </Button>
            </div>
          )}
          {snapshot && (
            <>
              <h3>{t('overview')}</h3>
              {snapshot.confirmation === 'unconfirmed' && <p>{t('unconfirmed')}</p>}
              <p>
                {t('store')} {snapshot.storeId} · {t('chat')} {snapshot.sessionId} · {t('root')}{' '}
                {snapshot.rootSessionId}
              </p>
              <p>
                {t('command')} {snapshot.originCommandId} · {t('rootWork')}{' '}
                {snapshot.rootWorkCommandId} / {snapshot.rootWorkSeq}
              </p>
              <p>
                {snapshot.executionId} · {t('attempt')} {snapshot.attempt} · {snapshot.status} ·{' '}
                {snapshot.confirmation}
              </p>
              <p>
                {t('model')} {snapshot.request.modelId} · {t('request')}{' '}
                {snapshot.request.requestId}
              </p>
              <p>
                {t('run')} {snapshot.runId ?? t('missing')} · {t('bytes')} {snapshot.bodyBytes}
              </p>
              <h3>{t('system')}</h3>
              {snapshot.request.messages
                .filter((m) => m.role === 'system')
                .map((m, i) => (
                  <pre key={i}>{m.content}</pre>
                ))}
              <h3>{t('messages')}</h3>
              {snapshot.request.messages.map((m, i) => (
                <article key={i}>
                  <p>
                    {i + 1} · {m.role} {m.toolCallId ?? ''}
                  </p>
                  <pre>{m.content}</pre>
                  {m.toolCalls && <pre>{JSON.stringify(m.toolCalls, null, 2)}</pre>}
                  {m.sourceIds && (
                    <p>
                      {t('sourceList')} {m.sourceIds.join(', ')}
                    </p>
                  )}
                </article>
              ))}
              <h3>{t('tools')}</h3>
              {snapshot.request.tools.map((tool, i) => (
                <article key={i}>
                  <p>
                    {tool.id} · {tool.definitionVersion}
                  </p>
                  <pre>{tool.description ?? ''}</pre>
                  <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                </article>
              ))}
              <h3>{t('settings')}</h3>
              {snapshot.metadata.adapter.availability === 'available' ? (
                <>
                  <p>
                    {t('adapter')} {snapshot.metadata.adapter.adapterId} /{' '}
                    {snapshot.metadata.adapter.adapterVersion}
                  </p>
                  <p>
                    {t('provider')}{' '}
                    {snapshot.metadata.adapter.provider.availability === 'available'
                      ? `${snapshot.metadata.adapter.provider.family} / ${snapshot.metadata.adapter.provider.modelId}`
                      : `${t('missing')} · ${snapshot.metadata.adapter.provider.reason}`}
                  </p>
                  <pre>{JSON.stringify(snapshot.metadata.adapter.settings, null, 2)}</pre>
                  <p>
                    {t('conversion')} {snapshot.metadata.adapter.transformation.id} /{' '}
                    {snapshot.metadata.adapter.transformation.version}
                  </p>
                </>
              ) : (
                <p>
                  {t('adapterError')} · {snapshot.metadata.adapter.reason}
                </p>
              )}
              <h3>{t('sources')}</h3>
              {snapshot.metadata.assembly === null ? (
                <p>{t('assemblyError')}</p>
              ) : (
                <pre>{JSON.stringify(snapshot.metadata.assembly, null, 2)}</pre>
              )}
              {snapshot.metadata.context === null ? (
                <p>{t('sourcesError')}</p>
              ) : (
                <pre>{JSON.stringify(snapshot.metadata.context, null, 2)}</pre>
              )}
              <h3>{t('auth')}</h3>
              {snapshot.metadata.authorization.availability === 'available' ? (
                <>
                  <pre>{JSON.stringify(snapshot.metadata.authorization, null, 2)}</pre>
                  {snapshot.metadata.authorization.policy === null && <p>{t('policyError')}</p>}
                </>
              ) : (
                <p>
                  {t('authError')} · {snapshot.metadata.authorization.reason}
                </p>
              )}
              <p>{t('notice')}</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
