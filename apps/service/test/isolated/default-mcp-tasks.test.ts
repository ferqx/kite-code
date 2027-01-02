import { expect, test } from 'bun:test';
import { createMcpConfiguration } from '../../src/mcp-configuration';

test('pure capability listing has actual kind-specific static identities and zero port/model I/O', async () => {
  let opens = 0;
  const mcp = createMcpConfiguration({
    servers: [{ id: 'local', transport: { type: 'http', url: 'http://pure.invalid/mcp' } }],
    transportPort: {
      async open() {
        opens++;
        throw Error('must-not-open');
      },
    },
  });
  const selection = mcp.select([{ id: 'local' }], ['mcp.connect']);
  const before = selection.listCapabilities();
  expect(Object.isFrozen(before)).toBe(true);
  expect(opens).toBe(0);
  expect(before.some((d) => d.kind === 'job' && d.definitionId === 'mcp.connection.local')).toBe(
    true,
  );
  expect(before.filter((d) => d.safeRead).map((d) => d.definitionId)).toEqual(['mcp.result.read']);
  expect(
    mcp
      .listCapabilities()
      .some((d) => d.kind === 'job' && d.definitionId === 'builtin.mcp/mcp.connect'),
  ).toBe(true);
  expect(
    mcp
      .select([], [])
      .listCapabilities()
      .some((d) => d.definitionId === 'mcp.connection.local'),
  ).toBe(false);
  expect(opens).toBe(0);
});

test('a new or replaced server cannot connect or publish tools when restoring an original step', async () => {
  let opens = 0;
  const mcp = createMcpConfiguration({
    servers: [{ id: 'local', transport: { type: 'http', url: 'http://new.invalid/mcp' } }],
    transportPort: {
      async open() {
        opens++;
        throw Error('unexpected_open');
      },
    },
  });
  const selection = mcp.select([{ id: 'local' }], ['mcp.connect']);
  const session = { id: 's' },
    run = { id: 'run' };
  const request = {
    executionId: 'connect',
    signal: new AbortController().signal,
    sessionId: session.id,
    runId: run.id,
    kind: 'tool' as const,
    definitionId: 'mcp.connect',
    definitionVersion: '1',
    input: { serverId: 'local' },
  };
  for (const selected of [[], [{ id: 'local', configDigest: 'old' }], selection.snapshot.servers]) {
    const step = await selection.readStepCapabilities({
      session,
      run,
      command: { originStoreId: 'store' },
      signal: new AbortController().signal,
      originalSnapshot: { selected },
    } as unknown as Parameters<typeof selection.readStepCapabilities>[0]);
    const allowed = selected === selection.snapshot.servers;
    expect(step.snapshot).toEqual({ selected: allowed ? selected : [], cached: [] });
    expect(step.toolIds?.includes('mcp.tools.search')).toBe(allowed);
    expect(selection.admissionError(request)).toBe(allowed ? null : 'mcp_server_not_selected');
    expect(
      selection.admissionError(request, { serverId: request.input.serverId.slice(0, -1) }),
    ).toBe('mcp_server_not_selected');
  }
  expect(opens).toBe(0);
});
