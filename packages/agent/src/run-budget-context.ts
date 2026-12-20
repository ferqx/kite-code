import type { ModelMessage } from '@kite-ai/ai';

const nearDeadlineSeconds = 300;
const start = '<runtime-state source="runtime.kernel">\n';
const end = '\n</runtime-state>';
const deadlineLine = 'Child Run hard deadline: ';

/** A real host deadline, not a suggested task budget. Do not refresh a sealed request. */
export function childDeadlineMessage(
  runId: string,
  deadlineAt: number | null,
  observedAt: number,
): ModelMessage | undefined {
  if (deadlineAt === null) return undefined;
  const remaining = Math.ceil((deadlineAt - observedAt) / 1000);
  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > nearDeadlineSeconds)
    return undefined;
  const deadline = new Date(deadlineAt).toISOString();
  return {
    role: 'user',
    sourceIds: [`runtime:child-deadline:${runId}`],
    content: `${start}${deadlineLine}${deadline} (~${remaining}s remaining at request preparation). Prioritize the required result and report anything unfinished.${end}`,
  };
}

/** Reuse the sealed model display when estimating; never derive a new wall-clock message. */
export function isChildDeadlineMessage(
  message: ModelMessage | undefined,
  runId: string,
  deadlineAt: number | null,
): boolean {
  if (
    deadlineAt === null ||
    message?.role !== 'user' ||
    Object.keys(message).length !== 3 ||
    message.sourceIds?.length !== 1 ||
    message.sourceIds[0] !== `runtime:child-deadline:${runId}` ||
    !message.content.startsWith(start + deadlineLine)
  )
    return false;
  const match = /\(~([1-9]\d{0,2})s remaining at request preparation\)/u.exec(message.content);
  if (!match) return false;
  const remaining = Number(match[1]);
  if (remaining > nearDeadlineSeconds) return false;
  return (
    childDeadlineMessage(runId, deadlineAt, deadlineAt - remaining * 1000)?.content ===
    message.content
  );
}
