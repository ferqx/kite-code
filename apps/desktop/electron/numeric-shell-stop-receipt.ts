import { isDeepStrictEqual } from 'node:util';
import type { Execution } from '@kite-ai/client';
import { desktopShellFailure } from '../src/native-shell-receipt';
import type { NativeShellInput, NativeToolMessageFact } from '../src/tool-messages-bridge';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function numericShellStopReceipt(
  execution: Execution,
  shell: NativeShellInput,
  details: Record<string, unknown>,
  content: string,
): Pick<NativeToolMessageFact, 'shellStop' | 'shellOutputReceipt'> | undefined {
  if (shell.operation !== 'stop') return;
  const ref = object(details.ref);
  const job = object(details.execution);
  const status = job?.status as NonNullable<
    NativeToolMessageFact['shellOutputReceipt']
  >['jobStatus'];
  const terminal = ['succeeded', 'failed', 'cancelled'].includes(String(status));
  const result = object(job?.result);
  if (
    execution.status !== 'succeeded' ||
    execution.authorization?.dispatched === false ||
    object(execution.result)?.outcome !== 'succeeded' ||
    !shell.sessionId ||
    details.session_id !== shell.sessionId ||
    details.cancel_requested !== true ||
    details.cancelRequested !== true ||
    details.command_id !== `shell-stop-${execution.id}` ||
    details.cancellation_execution_id !== execution.id ||
    details.status !== status ||
    details.terminal !== terminal ||
    (!terminal && !['planned', 'dispatching', 'running'].includes(String(status))) ||
    ref?.extensionId !== 'builtin.shell' ||
    typeof ref.key !== 'string' ||
    !ref.key ||
    typeof ref.commandId !== 'string' ||
    !ref.commandId ||
    ref.sessionId !== execution.sessionId ||
    ref.originStoreId !== execution.originStoreId ||
    !job ||
    typeof job.id !== 'string' ||
    !job.id ||
    job.id !== ref.executionId ||
    job.originCommandId !== ref.commandId ||
    job.sessionId !== ref.sessionId ||
    job.originStoreId !== ref.originStoreId ||
    job.kind !== 'job' ||
    job.definitionId !== 'shell.command' ||
    job.definitionVersion !== '1' ||
    typeof job.parentExecutionId !== 'string' ||
    !job.parentExecutionId ||
    job.parentExecutionId === job.id ||
    job.parentExecutionId === execution.id ||
    (terminal && (result?.outcome !== status || typeof result?.content !== 'string')) ||
    !isDeepStrictEqual(JSON.parse(content), {
      session_id: shell.sessionId,
      status,
      terminal,
      cancel_requested: true,
    })
  )
    return;
  const exitCode = object(result?.details)?.exitCode;
  return {
    shellStop: {
      sessionId: shell.sessionId,
      jobExecutionId: job.id,
      starterExecutionId: job.parentExecutionId,
      terminal,
    },
    shellOutputReceipt: {
      jobStatus: status,
      failureReason: desktopShellFailure(status, result),
      ...(typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? { exitCode } : {}),
    },
  };
}
