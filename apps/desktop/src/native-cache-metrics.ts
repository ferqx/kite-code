import { displayText } from '@kite-ai/ui/desktop/messages';
import type { NativeExecutionObservation, NativeSelection } from './native-bridge';

/** Core owns the cumulative provider receipt scope, including incomplete usage coverage.
 * The renderer computes only the complement of reported cached input and never walks message history. */
export function useNativeCacheMetrics({
  generation,
  selection,
  executionObservation,
  historyEpoch,
  suspended = false,
  retry,
}: {
  generation: number;
  selection?: NativeSelection;
  executionObservation?: NativeExecutionObservation;
  historyEpoch: number;
  suspended?: boolean;
  retry: () => unknown;
}) {
  const unavailable =
    suspended || !selection || (selection.permissionUnavailable && !selection.viewLoading);
  if (unavailable) return { metrics: undefined, pending: false, error: '', retry };

  const observed =
    executionObservation?.generation === generation &&
    executionObservation.storeId === selection.storeId &&
    executionObservation.sessionId === selection.session.id &&
    executionObservation.workspaceId === selection.session.workspaceId &&
    executionObservation.viewSelection === (selection.viewSelection ?? selection.viewGeneration) &&
    executionObservation.historyEpoch === historyEpoch &&
    (!selection.historyCursor ||
      BigInt(executionObservation.observedCursor) >= BigInt(selection.historyCursor))
      ? executionObservation
      : undefined;
  const usage = observed
    ? observed.phase === 'unavailable'
      ? undefined
      : observed.sessionUsage
    : selection.sessionUsage;
  const pending = !!selection.viewLoading || observed?.phase === 'refreshing';
  if (!usage) return { metrics: undefined, pending, error: '', retry };
  const partial = usage.reportedCache;
  const complete =
    usage.missingInputCount === 0 &&
    usage.inputTokens !== undefined &&
    usage.cachedInputTokens !== undefined;
  if (!complete && !partial) return { metrics: undefined, pending, error: '', retry };
  const input = complete ? usage.inputTokens! : partial!.inputTokens,
    cached = complete ? usage.cachedInputTokens! : partial!.cachedInputTokens;
  const coverage =
    !complete && partial
      ? { executionCount: partial.executionCount, missingCount: partial.missingCount }
      : undefined;
  if (
    !Number.isSafeInteger(input) ||
    !Number.isSafeInteger(cached) ||
    cached < 0 ||
    input < cached ||
    (coverage &&
      (!Number.isSafeInteger(coverage.executionCount) ||
        coverage.executionCount <= 0 ||
        !Number.isSafeInteger(coverage.missingCount) ||
        coverage.missingCount <= 0 ||
        coverage.executionCount + coverage.missingCount !== usage.executionCount))
  )
    return {
      metrics: undefined,
      pending: false,
      error: displayText('activity', 'cacheMetricsOutsideVerifiableRange'),
      retry,
    };
  return {
    metrics: {
      cacheHitTokens: cached,
      cacheMissTokens: input - cached,
      ...(coverage ? { coverage } : {}),
    },
    pending,
    error: '',
    retry,
  };
}
