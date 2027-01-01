import { expect, test } from 'bun:test';
import {
  delegatedSourceTool,
  registerDelegatedDefinition,
} from '../../../src/execution/definition-owner';
import type { ToolDefinition } from '../../../src/extensions';

const original: ToolDefinition = {
  id: `mcp.owned.${'a'.repeat(32)}`,
  version: 'b'.repeat(64),
  description: 'Local fixture',
  inputSchema: { type: 'object' },
  async execute() {
    return { outcome: 'succeeded', content: 'result' };
  },
};
const copy: ToolDefinition = {
  ...original,
  async execute(...args) {
    return original.execute(...args);
  },
};
const selected = { id: 'owned', configDigest: '1'.repeat(64) };
const receipt = {
  original,
  spawnId: 'spawn',
  parent: 'root',
  storeId: 'store',
  serverId: selected.id,
  configDigest: selected.configDigest,
};
registerDelegatedDefinition(copy, receipt);
const captured = { catalogue: { selected: [selected], cached: [] } };
const extension = 'builtin.mcp.remote.owned';

test('only the authenticated callback from the selected, previously unpublished parent catalogue is eligible', () => {
  expect(delegatedSourceTool(copy, 'spawn', 'store', 'root', extension, captured)).toBe(original);
  expect(
    delegatedSourceTool(original, 'spawn', 'store', 'root', extension, captured),
  ).toBeUndefined();
});
for (const change of [
  'unselected',
  'already frozen',
  'config',
  'owner',
  'spawn',
  'store',
  'extension',
] as const) {
  test('late MCP definition stays unavailable after changing ' + change, () => {
    const selectedSource =
      change === 'config' ? { ...selected, configDigest: '2'.repeat(64) } : selected;
    const snapshot = {
      catalogue: {
        selected: change === 'unselected' ? [] : [selectedSource],
        cached: change === 'already frozen' ? [{ serverId: selected.id }] : [],
      },
    };
    expect(
      delegatedSourceTool(
        copy,
        change === 'spawn' ? 'other' : 'spawn',
        change === 'store' ? 'other' : 'store',
        change === 'owner' ? 'other' : 'root',
        change === 'extension' ? 'builtin.mcp.remote.other' : extension,
        snapshot,
      ),
    ).toBeUndefined();
  });
}
