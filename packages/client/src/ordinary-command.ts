import type { Command, Run } from './generated/api';
import type { AgentClient } from './index';

export type OrdinaryCommandApplication = { run: Run; sourceCommandId: string };
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export function assertCurrentOrdinaryReceipt(command: Command) {
  const receipt = object(command.receipt);
  if (
    receipt &&
    ((typeof receipt.outcome === 'string' && receipt.outcome.startsWith('human_input_')) ||
      'businessCommandId' in receipt ||
      'humanInputCommandId' in receipt ||
      'decisionCommandId' in receipt)
  )
    throw Error('ordinary_command_format_unsupported');
  return receipt;
}

/** Resolve saved ordinary input facts; this never submits or replays an input. */
export async function readOrdinaryCommandApplication(
  client: Pick<AgentClient, 'getRun'>,
  command: Command,
  options: { signal?: AbortSignal; targetRunId?: string } = {},
): Promise<OrdinaryCommandApplication | null> {
  if (!['run.start', 'input.follow_up', 'input.steer'].includes(command.kind))
    throw Error('ordinary_command_kind_mismatch');
  const receipt = assertCurrentOrdinaryReceipt(command);
  if (command.status !== 'applied') return null;
  if (!receipt) throw Error('ordinary_command_receipt_unavailable');
  const runId = receipt.runId;
  if (!text(runId)) throw Error('ordinary_command_run_unavailable');
  const run = await client.getRun(runId, options);
  if (
    run.id !== runId ||
    run.originStoreId !== command.originStoreId ||
    run.sessionId !== command.sessionId
  )
    throw Error('ordinary_command_identity_mismatch');
  if (command.kind === 'input.steer') {
    if (options.targetRunId !== runId) throw Error('ordinary_command_origin_mismatch');
  } else if (run.originCommandId !== command.id) throw Error('ordinary_command_origin_mismatch');
  if (options.targetRunId && options.targetRunId !== runId)
    throw Error('ordinary_command_target_mismatch');
  return { run, sourceCommandId: command.id };
}
