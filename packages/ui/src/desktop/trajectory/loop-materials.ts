import { trajectoryOutputPresence, trajectoryOutputState } from './output-presence';
import type { WorkbenchRow } from './workbench';

/** List labels come from the verified event prefix and never require opening a detail. */
export function loopPartLabel(row: WorkbenchRow): string {
  const part = row.virtualPart;
  switch (part?.kind) {
    case 'system':
      return '系统提示词';
    case 'input':
      return '本次请求上下文';
    case 'thinking':
      return '思考';
    case 'reply': {
      if (row.outputHistory) return '历史输出';
      const presence = trajectoryOutputPresence(
        part.targets.find(({ reference }) => reference.kind === 'model_output'),
      );
      return presence?.hasText && presence.toolCallCount > 0 ? 'Agent 说明' : '本次输出';
    }
    default:
      return row.label;
  }
}

export function loopPartSnippet(row: WorkbenchRow): string {
  const part = row.virtualPart;
  if (!part || row.outputHistory) return '';
  if (!part.targets.length) return '此版本未保存对应材料';
  if (part.kind !== 'reply') return '';
  const member =
    row.operation?.members.find(({ nodeId }) => nodeId === row.operation?.primaryNodeId) ?? row;
  const target = part.targets.find(({ reference }) => reference.kind === 'model_output');
  return target && trajectoryOutputState(member, target) === 'empty' ? '已完成，无正文' : '';
}
