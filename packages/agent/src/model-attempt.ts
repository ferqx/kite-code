import { ModelAttemptError } from '@kite-ai/ai';
import type { Store } from './storage/port';
import { AgentError, type ExecutionRecord, type Json, type RunRecord } from './storage/types';

const emptyResponseMaxAttempts = 6;
const reconnectIntervalMs = 5_000;
const interruptedImageMaxAttempts = 2;

export interface ModelRetrySource {
  readonly previousExecutionId: string;
  readonly attempt: number;
  readonly maxAttempts: number | null;
  /** An owner interruption has a predecessor but no Provider failure reason. */
  readonly reason?: ModelAttemptError['reason'];
}

const failureCodes = {
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable': 'provider_unavailable',
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed': 'connection_failed',
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete': 'stream_incomplete',
} as const;

function object(value: Json | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/** The Store, HTTP projection and recovery share one interpretation of sealed retry metadata. */
export function readModelRetry(
  value: Json | undefined,
  executionId: string,
): ModelRetrySource | undefined {
  const retry = object(value);
  if (!retry) return;
  const { previousExecutionId, attempt, maxAttempts, reason } = retry;
  if (
    typeof previousExecutionId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(previousExecutionId) ||
    previousExecutionId === executionId ||
    typeof attempt !== 'number' ||
    !Number.isSafeInteger(attempt) ||
    attempt < 2 ||
    (maxAttempts !== null &&
      (typeof maxAttempts !== 'number' ||
        !Number.isSafeInteger(maxAttempts) ||
        maxAttempts < attempt)) ||
    (reason !== undefined &&
      reason !== 'provider_unavailable' &&
      reason !== 'connection_failed' &&
      reason !== 'stream_incomplete')
  )
    return;
  return { previousExecutionId, attempt, maxAttempts, ...(reason ? { reason } : {}) };
}

type ModelFailure = Pick<ExecutionRecord, 'id' | 'result' | 'decisionSource'> & { status: string };

function recordedReason(result: Json) {
  const code = object(result)?.code;
  return typeof code === 'string' && Object.hasOwn(failureCodes, code)
    ? failureCodes[code as keyof typeof failureCodes]
    : undefined;
}

export function matchesRetryPredecessor(retry: ModelRetrySource, previous: ModelFailure) {
  const result = object(previous.result);
  const prior = object(previous.decisionSource)?.retry;
  const attempt = prior === undefined ? 1 : readModelRetry(prior, previous.id)?.attempt;
  return (
    previous.id === retry.previousExecutionId &&
    previous.status === 'failed' &&
    result?.incomplete === true &&
    attempt === retry.attempt - 1 &&
    (retry.reason
      ? recordedReason(previous.result) === retry.reason
      : result.code === 'model_attempt_interrupted')
  );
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

/** Recovery has already verified effect-free owner loss before a running Model can reach this boundary. */
export function retryFromModelRecord(
  previous: ModelFailure,
  currentAttempt: number,
  limitedImageReconnect = false,
): ModelRetrySource | undefined {
  const result = object(previous.result);
  const interrupted =
    previous.status === 'running' ||
    previous.status === 'dispatching' ||
    (previous.status === 'failed' && result?.code === 'model_attempt_interrupted');
  const reason = recordedReason(previous.result);
  if (previous.status === 'failed' && result?.incomplete !== true) return;
  if (!interrupted && (previous.status !== 'failed' || !reason)) return;
  const maxAttempts = limitedImageReconnect
    ? interruptedImageMaxAttempts
    : modelRetryLimit(object(result?.modelFailure)?.detail);
  if (maxAttempts !== null && currentAttempt >= maxAttempts)
    throw new AgentError('model_reconnect_exhausted');
  return {
    previousExecutionId: previous.id,
    attempt: currentAttempt + 1,
    maxAttempts,
    ...(reason && !interrupted ? { reason } : {}),
  };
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
    object(previous.result)?.code !== error.message
  )
    throw error;
  const limitedImageReconnect = imageWindow && isReconnectableImageInterruption(error);
  const retry = retryFromModelRecord(previous, currentAttempt, limitedImageReconnect);
  if (!retry || !matchesRetryPredecessor(retry, previous)) throw error;
  await waitForModelRetry(
    retry.attempt,
    signal,
    limitedImageReconnect || retry.maxAttempts === null ? 'reconnect' : 'empty_response',
  );
  return retry;
}
