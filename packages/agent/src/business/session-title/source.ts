import type { CommandRecord, Json } from '../../storage/types';

const fields = (value: Json): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

export function isTitleSource(command: CommandRecord) {
  if (
    !['run.start', 'input.follow_up'].includes(command.kind) ||
    typeof fields(command.request).content !== 'string'
  )
    return false;
  const receipt = fields(command.receipt);
  return !(
    'humanInputCommandId' in receipt ||
    'inputCommandId' in receipt ||
    'decisionCommandId' in receipt
  );
}
