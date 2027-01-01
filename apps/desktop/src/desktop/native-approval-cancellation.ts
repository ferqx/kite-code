import type { Interaction } from '@kite-ai/client';
import { isOrdinaryNativeApproval } from '../native-approval-priority';
import type { NativeCallerMetadata } from '../native-bridge';

export function matchesApprovalCancellation(row: NativeCallerMetadata, card: Interaction) {
  return (
    row.request.kind === 'execution.cancel' &&
    row.target.kind === 'execution' &&
    row.target.id === card.executionId &&
    row.scope.sessionId === card.sessionId &&
    row.scope.storeId === card.originStoreId &&
    isOrdinaryNativeApproval(card)
  );
}

// A stop already submitted by an earlier client must still be reconciled.
export function approvalCancellationPhase(
  rows: readonly NativeCallerMetadata[] | undefined,
  card: Interaction,
) {
  const stop = rows?.find(
    (row) => row.phase !== 'rejected' && matchesApprovalCancellation(row, card),
  );
  return stop?.phase === 'unknown' ? 'unknown' : stop ? 'stopping' : undefined;
}
