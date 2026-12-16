import { displayText } from '../i18n';

import { trajectoryOutputPresence, trajectoryOutputState } from './output-presence';
import type { WorkbenchRow } from './workbench';

/** List labels come from the verified event prefix and never require opening a detail. */
export function loopPartLabel(row: WorkbenchRow): string {
  const part = row.virtualPart;
  switch (part?.kind) {
    case 'system':
      return displayText('content', 'systemPrompt');
    case 'input':
      return displayText('content', 'requestContext');
    case 'thinking':
      return displayText('content', 'reasoning');
    case 'reply': {
      if (row.outputHistory) return displayText('content', 'pastOutput');
      const presence = trajectoryOutputPresence(
        part.targets.find(({ reference }) => reference.kind === 'model_output'),
      );
      return presence?.hasText && presence.toolCallCount > 0
        ? displayText('content', 'agentNotes')
        : displayText('content', 'currentOutput');
    }
    default:
      return row.label;
  }
}

export function loopPartSnippet(row: WorkbenchRow): string {
  const part = row.virtualPart;
  if (!part || row.outputHistory) return '';
  if (!part.targets.length) return displayText('content', 'materialUnavailableInThisVersion');
  if (part.kind !== 'reply') return '';
  const member =
    row.operation?.members.find(({ nodeId }) => nodeId === row.operation?.primaryNodeId) ?? row;
  const target = part.targets.find(({ reference }) => reference.kind === 'model_output');
  return target && trajectoryOutputState(member, target) === 'empty'
    ? displayText('content', 'completedWithoutText')
    : '';
}
