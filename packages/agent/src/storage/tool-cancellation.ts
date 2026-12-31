import { canonicalJson } from '../json';
import { grantDigest } from '../permission-grants';
import type { CommandRecord, ExecutionRecord, Json } from './types';

/** The abort signal and a Tool's own result text are not cancellation authority.
 * Apply the same durable checks to the live receipt and to a restored call. */
export function exactToolCancellation(
  execution: ExecutionRecord,
  command: CommandRecord | null,
  subjectId: string,
): boolean {
  const source = execution.decisionSource as Record<string, Json> | null;
  const result = execution.result as Record<string, Json> | null;
  const details = result?.details as Record<string, Json> | undefined;
  const request = { kind: 'execution.cancel', executionId: execution.id };
  return (
    execution.kind === 'tool' &&
    execution.runId !== null &&
    source?.kind === 'model_decision' &&
    source.fileEditBatch === undefined &&
    execution.status === 'cancelled' &&
    execution.cancelRequestedAt !== null &&
    execution.authorization?.dispatched === false &&
    result?.outcome === 'cancelled' &&
    result.content === 'execution_cancel_requested' &&
    details?.code === 'execution_cancel_requested' &&
    details.dispatchCommitted === false &&
    details.adapterAttempted === false &&
    !!command &&
    command.kind === request.kind &&
    command.status === 'applied' &&
    command.originStoreId === execution.originStoreId &&
    command.sessionId === execution.sessionId &&
    command.subjectId === subjectId &&
    command.requestDigest === grantDigest(request) &&
    canonicalJson(command.request) === canonicalJson(request) &&
    canonicalJson(command.receipt) ===
      canonicalJson({ ...request, outcome: 'cancel_requested', affectedCount: 1 })
  );
}
