import { ModelAttemptError } from '@kite-ai/ai';
import type { Store } from './storage/port';
import { AgentError, type RunRecord } from './storage/types';

const emptyResponseMaxAttempts = 6;
const reconnectIntervalMs = 5_000;
const interruptedImageMaxAttempts = 2;

export interface ModelRetrySource {
  readonly previousExecutionId: string;
  readonly attempt: number;
  readonly maxAttempts: number | null;
  readonly reason: ModelAttemptError['reason'];
}
/** The Runtime owns visible retries; SDK adapters always perform one Provider attempt. */
export async function waitForModelRetry(
  attempt: number,
  signal: AbortSignal,
  kind: 'reconnect' | 'empty_response' | 'refresh' = 'reconnect',
): Promise<void> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(attempt) || attempt < 2) throw new Error('invalid_model_retry_attempt');
  const delay =
    kind === 'reconnect'
      ? reconnectIntervalMs
      : Math.min(100 * 2 ** Math.min(attempt - 2, 9), 30_000);
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export function modelRetryReason(error: unknown): ModelAttemptError['reason'] | null {
  return ModelAttemptError.isInstance(error) ? error.reason : null;
}

/** An empty but closed reply is a response failure with its existing bounded recovery. */
export function modelRetryLimit(detail: unknown): number | null {
  return detail === 'empty_response' ? emptyResponseMaxAttempts : null;
}

/** Only structured evidence that the model did not accept the image request. */
export function canRetryRejectedImageRequest(error: ModelAttemptError): boolean {
  return (
    error.retrySafety === 'safe' &&
    ((error.reason === 'provider_unavailable' && error.detail === 'rate_limited') ||
      (error.reason === 'connection_failed' &&
        (error.detail === 'connection_refused' || error.detail === 'name_resolution_failed')))
  );
}

/** A new attempt is allowed only before any output, with no hosted tool effect. */
export function isReconnectableImageInterruption(error: ModelAttemptError): boolean {
  return (
    error.retrySafety === 'safe' &&
    error.reason === 'connection_failed' &&
    error.detail === 'connection_interrupted'
  );
}

export async function nextModelRetry(
  store: Pick<Store, 'getExecution'>,
  run: RunRecord,
  requestId: string,
  currentAttempt: number,
  error: ModelAttemptError,
  signal: AbortSignal,
  imageWindow = false,
): Promise<ModelRetrySource> {
  signal.throwIfAborted();
  const previous = await store.getExecution(requestId);
  signal.throwIfAborted();
  // A failed close/publication is not a confirmed retry boundary.
  if (
    previous?.status !== 'failed' ||
    previous.kind !== 'model' ||
    previous.sessionId !== run.sessionId ||
    previous.runId !== run.id ||
    previous.originStoreId !== run.originStoreId ||
    previous.originCommandId !== run.originCommandId ||
    previous.rootWorkCommandId !== run.rootWorkCommandId ||
    previous.rootWorkSeq !== run.rootWorkSeq ||
    !previous.result ||
    typeof previous.result !== 'object' ||
    Array.isArray(previous.result) ||
    previous.result.incomplete !== true ||
    previous.result.code !== error.message
  )
    throw error;
  const limitedImageReconnect = imageWindow && isReconnectableImageInterruption(error);
  const maxAttempts = limitedImageReconnect
    ? interruptedImageMaxAttempts
    : modelRetryLimit(error.detail);
  if (maxAttempts !== null && currentAttempt >= maxAttempts)
    throw new AgentError('model_reconnect_exhausted');
  const attempt = currentAttempt + 1;
  await waitForModelRetry(
    attempt,
    signal,
    limitedImageReconnect || maxAttempts === null ? 'reconnect' : 'empty_response',
  );
  return {
    previousExecutionId: previous.id,
    attempt,
    maxAttempts,
    reason: error.reason,
  };
}
