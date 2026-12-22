import type { Store } from '../storage/port';
import type { CompressionRecord, ExecutionRecord, Json } from '../storage/types';
import type { WorktreeActivityReference } from '../working-environment';
import { isAdditionalWorktreeObservation, type TaskWorktreeResolver } from './environment-context';

export type WorktreeActivityReceipt = {
  execution: ExecutionRecord;
  /** Verified canonical checkout identity, transient and never sealed as a path. */
  checkout: string;
  reference: WorktreeActivityReference;
};
const limit = 8;
const sequence = /^(0|[1-9][0-9]{0,18})$/;
const identifier = /^[A-Za-z0-9_-]{1,128}$/;

export function rememberWorktreeActivity(
  activity: WorktreeActivityReceipt[],
  item: WorktreeActivityReceipt,
) {
  // Keep the first and newest proof per canonical checkout: a repeated command
  // must not evict another checkout or replace all proofs in the covered prefix.
  const grouped = new Map<string, WorktreeActivityReceipt[]>();
  for (const row of sortBySeq([
    ...activity.filter(({ execution }) => execution.id !== item.execution.id),
    item,
  ])) {
    const same = grouped.get(row.checkout);
    if (same) same[1] = row;
    else grouped.set(row.checkout, [row]);
  }
  const newest = [...grouped].sort((a, b) => compareSeq(a[1].at(-1)!, b[1].at(-1)!));
  const keep = new Set([
    ...[...grouped.keys()].slice(0, limit),
    ...newest.slice(-limit).map(([checkout]) => checkout),
  ]);
  activity.splice(
    0,
    activity.length,
    ...sortBySeq([...grouped.values()].filter(([first]) => keep.has(first!.checkout)).flat()),
  );
}

function compareSeq(a: WorktreeActivityReceipt, b: WorktreeActivityReceipt) {
  const left = BigInt(a.reference.seq);
  const right = BigInt(b.reference.seq);
  return left === right ? 0 : left < right ? -1 : 1;
}
function sortBySeq(rows: WorktreeActivityReceipt[]) {
  return rows.sort(compareSeq);
}

/** Filter the official prefix separately from the uncompressed tail before capping checkout IDs. */
export function coveredWorktreeActivity(
  earlier: readonly WorktreeActivityReceipt[] | undefined,
  live: readonly WorktreeActivityReceipt[] | undefined,
  cutoff: string,
) {
  const covered = BigInt(cutoff);
  const distinct = new Map<string, WorktreeActivityReceipt>();
  for (const row of sortBySeq([...(earlier ?? []), ...(live ?? [])]))
    if (BigInt(row.reference.seq) <= covered) distinct.set(row.checkout, row);
  return sortBySeq([...distinct.values()])
    .slice(-limit)
    .map(({ reference }) => reference);
}

export async function restoreWorktreeActivity(
  store: Pick<Store, 'getExecution' | 'getMessageOrigin'>,
  input: {
    checkpoint: CompressionRecord;
    compressionModel: ExecutionRecord;
    storeId: string;
    sessionId: string;
    subjectId: string;
    selectionId: string;
    resolveTaskWorktree: TaskWorktreeResolver;
    signal?: AbortSignal;
  },
): Promise<WorktreeActivityReceipt[]> {
  const { checkpoint, compressionModel, storeId, sessionId, subjectId, selectionId, signal } =
    input;
  // A fork/copy or the wrong selection cannot borrow the original checkout observations.
  if (
    checkpoint.originStoreId !== storeId ||
    checkpoint.originSessionId !== sessionId ||
    checkpoint.contextSelectionId !== selectionId ||
    compressionModel.originStoreId !== storeId ||
    compressionModel.sessionId !== sessionId ||
    !sequence.test(checkpoint.coveredThroughSeq)
  )
    return [];
  const source = compressionModel.decisionSource;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return [];
  const refs = source.worktreeActivityRefs;
  if (
    source.kind !== 'model_request' ||
    source.compressionId !== checkpoint.originCompressionId ||
    !Array.isArray(refs) ||
    refs.length > limit
  )
    return [];
  const seen = new Set<string>();
  const result: WorktreeActivityReceipt[] = [];
  for (const value of refs as Json[]) {
    signal?.throwIfAborted();
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const { executionId, messageId, seq } = value;
    if (
      Object.keys(value).length !== 3 ||
      typeof executionId !== 'string' ||
      !identifier.test(executionId) ||
      typeof messageId !== 'string' ||
      !identifier.test(messageId) ||
      typeof seq !== 'string' ||
      !sequence.test(seq) ||
      BigInt(seq) > BigInt(checkpoint.coveredThroughSeq) ||
      seen.has(executionId)
    )
      continue;
    seen.add(executionId);
    const execution = await store.getExecution(executionId);
    if (
      !execution ||
      execution.kind !== 'tool' ||
      execution.originStoreId !== storeId ||
      execution.sessionId !== sessionId ||
      !execution.authorization?.dispatched ||
      !isAdditionalWorktreeObservation(execution)
    )
      continue;
    const observed = await store
      .getMessageOrigin({ expectedStoreId: storeId, sessionId, subjectId, messageId })
      .catch(() => undefined);
    signal?.throwIfAborted();
    const message = observed?.message;
    if (
      message?.id !== messageId ||
      message.sessionId !== sessionId ||
      message.seq !== seq ||
      message.role !== 'tool' ||
      message.status !== 'complete' ||
      message.runId !== execution.runId ||
      message.toolCallId !== execution.callId ||
      message.sourceIds?.length !== 1 ||
      message.sourceIds[0] !== executionId ||
      (observed?.originStoreId !== undefined && observed.originStoreId !== storeId)
    )
      continue;
    const checkout = await input.resolveTaskWorktree(execution);
    if (checkout)
      rememberWorktreeActivity(result, {
        checkout,
        execution,
        reference: { executionId, messageId, seq },
      });
  }
  return result;
}
