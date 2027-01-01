import { expect, test } from 'bun:test';
import {
  type CapabilityFacts,
  independentCatalogueChange,
} from '../../../src/runtime/catalogue-change';

function facts(cached: string[], epoch = '1'): CapabilityFacts {
  const selected = ['alpha', 'beta'].map((id) => ({ id, configDigest: id + '-selected' }));
  const bindings = [
    ['mcp.connect', 'builtin.mcp'],
    ['files.read', 'builtin.files'],
    ...cached.map((id) => ['mcp.' + id + '.lookup', 'builtin.mcp.remote.' + id]),
  ];
  const tools = bindings.map(([id, extensionId]) => ({
    id: id!,
    extensionId: extensionId!,
    version: '1',
    description: 'read',
    inputSchema: { type: 'object' },
    model: null,
    resources: null,
  }));
  return {
    snapshot: {
      executionRoot: { epoch },
      catalogue: {
        selected,
        cached: cached.map((serverId) => ({
          serverId,
          configDigest: serverId + '-selected',
          connectionExecutionId: serverId + '-owner',
          generation: 1,
          definitions: [{ id: 'mcp.' + serverId + '.lookup', version: '1' }],
        })),
      },
    },
    extensions: tools.map(({ extensionId }) => ({ id: extensionId, version: '1' })),
    tools,
    toolBehaviors: tools.map(({ id, version }) => ({
      capability: { kind: 'tool', definitionId: id, definitionVersion: version },
      contractRef: 'fixture',
      configurationDigest: 'original',
    })),
    jobs: [],
  };
}

test('only independent publications can change while a tool is pending', () => {
  const first = facts(['alpha']);
  const both = facts(['alpha', 'beta']);
  const scoped = (old: CapabilityFacts, current: CapabilityFacts, id: string, serverId?: string) =>
    independentCatalogueChange(old, current, id, serverId ? { serverId } : {});
  for (const [from, to] of [
    [first, both],
    [both, first],
  ] as const) {
    expect(scoped(from, to, 'files.read')).toBeTrue();
    expect(scoped(from, to, 'mcp.alpha.lookup')).toBeTrue();
    expect(scoped(from, to, 'mcp.connect', 'alpha')).toBeTrue();
    expect(scoped(from, to, 'mcp.connect', 'beta')).toBeFalse();
  }
  expect(scoped(both, first, 'mcp.beta.lookup')).toBeFalse();
  expect(scoped(first, both, 'mcp.connect', 'unselected')).toBeFalse();
  expect(scoped(first, facts(['alpha', 'beta'], '2'), 'files.read')).toBeFalse();
  const changed = structuredClone(both);
  changed.tools[1]!.inputSchema = { type: 'string' };
  expect(scoped(first, changed, 'files.read')).toBeFalse();
  const policy = structuredClone(both);
  policy.toolBehaviors[1]!.configurationDigest = 'replacement';
  expect(scoped(first, policy, 'files.read')).toBeFalse();
});
