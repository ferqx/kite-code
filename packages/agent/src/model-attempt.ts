import { ModelAttemptError } from '@kite-ai/ai';
import type { Store } from './storage/port';
import { AgentError, type RunRecord } from './storage/types';

/** One initial request followed by at most five transport reconnections. */
export const modelMaxAttempts = 6;

export interface ModelRetrySource {
  readonly previousExecutionId: string;
  readonly attempt: number;
  readonly maxAttempts: number | null;
  readonly reason: ModelAttemptError['reason'];
}
/** The Runtime owns visible retries; SDK adapters always perform one Provider attempt. */
export async function waitForModelRetry(attempt: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(attempt) || attempt < 2) throw new Error('invalid_model_retry_attempt');
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', abort);
        resolve();
      },
      Math.min(100 * 2 ** Math.min(attempt - 2, 9), 30000),
    );
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export function modelRetryReason(error: unknown): ModelAttemptError['reason'] | null {
  return ModelAttemptError.isInstance(error) ? error.reason : null;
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

export async function nextModelRetry(
  store: Pick<Store, 'getExecution'>,
  run: RunRecord,
  requestId: string,
  currentAttempt: number,
  error: ModelAttemptError,
  signal: AbortSignal,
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
  if (currentAttempt >= modelMaxAttempts) throw new AgentError('model_reconnect_exhausted');
  const attempt = currentAttempt + 1;
  await waitForModelRetry(attempt, signal);
  return {
    previousExecutionId: previous.id,
    attempt,
    maxAttempts: modelMaxAttempts,
    reason: error.reason,
  };
}
