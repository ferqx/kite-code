import { readExecutionToolOwner } from './execution/definition-owner';
import { verifiedNumericShellResult } from './shell-result-presentation';
import type { Store } from './storage/port';
import type { ExecutionRecord } from './storage/types';

/** Polling and background completion use the same original job, even after
 * compression. Never parse progress or instructions from summary text. */
export async function coveredShellReceipts(
  store: Store,
  input: Parameters<Store['readCoveredShellReceipts']>[0],
  job?: ExecutionRecord,
) {
  const receipts = await store.readCoveredShellReceipts(input);
  const start = receipts.find((row) => row.execution.definitionId === 'shell.execute');
  if (!start) return;
  const operation = job ?? (await store.getExecution(input.operationId));
  if (!operation || operation.id !== input.operationId || !operation.authorization?.dispatched)
    return;
  const verified = async (execution: ExecutionRecord) => {
    const result = execution.result;
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      (await readExecutionToolOwner(store, execution)) !== 'builtin.shell'
    )
      return;
    const receipt = verifiedNumericShellResult({
      execution,
      operation,
      result,
      starter: start.execution,
    });
    const position = receipt?.details.outputPosition;
    if (
      !position ||
      typeof position !== 'object' ||
      Array.isArray(position) ||
      typeof position.afterSeq !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(position.afterSeq) ||
      typeof position.offset !== 'number' ||
      !Number.isSafeInteger(position.offset) ||
      position.offset < 0
    )
      return;
    return {
      afterSeq: position.afterSeq,
      offset: position.offset,
      backlog: receipt?.details.has_more === true,
    };
  };
  const cursor = await verified(start.execution);
  if (!cursor) return;
  const poll = receipts.find((row) => row.execution.definitionId === 'shell.read');
  const last =
    poll && BigInt(poll.seq) > BigInt(start.seq) ? await verified(poll.execution) : undefined;
  return { start, latest: last ? poll : undefined, position: last ?? cursor };
}
