import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import type { NativeToolMessageFact } from './tool-messages-bridge';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
export function nativeBackgroundShellCommands(
  receipts: readonly Pick<
    NativeToolMessageFact,
    'shellInput' | 'shellJobExecutionId' | 'shellResultVerified'
  >[],
): ReadonlyMap<string, string> {
  const commands = new Map<string, string>();
  for (const { shellInput, shellJobExecutionId, shellResultVerified } of receipts) {
    if (
      shellResultVerified &&
      shellJobExecutionId &&
      shellInput?.command &&
      shellInput.commandOffset === 0 &&
      shellInput.commandNextOffset === null
    )
      commands.set(shellJobExecutionId, shellInput.command);
  }
  return commands;
}

// Call only after verifying the original numeric Job, its owner and visible receipt.
// A command's stderr or a Tool-level error string cannot establish non-dispatch.
export function shellJobDeniedBeforeStart(
  job: Record<string, unknown>,
  receipt: Record<string, unknown>,
) {
  const authorization = record(job.authorization);
  const human = record(authorization?.human);
  const result = record(job.result);
  const details = record(result?.details);
  return (
    authorization?.dispatched === false &&
    human?.state === 'answered' &&
    human.decision === 'deny' &&
    job.status === 'failed' &&
    result?.content === 'approval_denied' &&
    details?.adapterAttempted === false &&
    details.exitCode === undefined &&
    details.executionCwd === undefined &&
    !details.supervisorFailure &&
    receipt.error_code === 'approval_denied' &&
    receipt.output === '' &&
    receipt.has_more === false &&
    receipt.exit_code === undefined &&
    !receipt.stdout &&
    !receipt.stderr &&
    !receipt.truncated
  );
}

/** Use the public result of the already verified original Shell Job. */
export function desktopShellFailure(status: unknown, result: unknown): string | undefined {
  if (status !== 'failed' && status !== 'outcome_unknown') return;
  const saved = record(result);
  const detail = record(saved?.details);
  const content = saved?.content;
  const reason = detail?.reason ?? detail?.supervisorFailure;
  if (typeof reason === 'string' && reason.trim()) return reason;
  if (typeof content === 'string' && !['Shell failed', 'Shell completed'].includes(content))
    return content || undefined;
  return undefined;
}

/** Display only: a Tool receipt never promotes acceptance to a completed Shell Job. */
export function desktopShell(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion' | 'status'> &
    Pick<
      Partial<NativeToolMessageFact>,
      | 'shellInput'
      | 'shellDisplay'
      | 'shellOutputReceipt'
      | 'shellResultVerified'
      | 'shellSession'
      | 'shellStop'
      | 'shellJobExecutionId'
      | 'shellJobSettlement'
      | 'target'
    >,
  text: string,
): DesktopMessage['shell'] {
  const declaredOperation = fact.definitionId.slice('shell.'.length);
  if (
    fact.definitionVersion !== '1' ||
    !fact.definitionId.startsWith('shell.') ||
    !['execute', 'launch', 'read', 'wait', 'stop'].includes(declaredOperation)
  )
    return;
  const input = fact.shellInput;
  const operation =
    declaredOperation === 'execute' && input?.operation === 'launch' ? 'launch' : declaredOperation;
  const shell: NonNullable<DesktopMessage['shell']> = {
    operation: operation as NonNullable<DesktopMessage['shell']>['operation'],
    ...(input?.shellId ? { shellId: input.shellId } : {}),
    ...(input?.guiApplicationName ? { guiApplicationName: input.guiApplicationName } : {}),
    ...(fact.shellStop
      ? { jobExecutionId: fact.shellStop.jobExecutionId }
      : fact.shellJobExecutionId
        ? { jobExecutionId: fact.shellJobExecutionId }
        : {}),
    ...(input?.command === undefined && fact.target && ['execute', 'launch'].includes(operation)
      ? { commandPreview: fact.target }
      : {}),
    ...(input?.command !== undefined &&
    input.commandOffset === 0 &&
    input.commandNextOffset === null
      ? { command: input.command }
      : {}),
  };
  if (fact.shellDisplay) return { ...shell, ...fact.shellDisplay, ...fact.shellJobSettlement };
  if (!fact.shellResultVerified || !fact.shellOutputReceipt) return shell;
  if (fact.shellSession || fact.shellStop)
    return { ...shell, ...fact.shellOutputReceipt, ...fact.shellJobSettlement };
  // A model-preview receipt already contains the output in the original message.
  return { ...shell, ...fact.shellOutputReceipt, output: text };
}
