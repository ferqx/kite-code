import { expect, test } from 'bun:test';
import type {
  ArtifactRef,
  ArtifactWriter,
  Json,
  ToolContext,
  ToolResult,
} from '../../../src/extensions';
import { createComputerTool } from '../../../src/tools/computer';
import { ComputerTrace } from '../../../src/tools/computer-trace';

const allowed = async () => {};
test('macOS trace denial seals later operations even when a guest catches the failure', async () => {
  for (const reason of ['disabled', 'access', 'owner', 'invalid']) {
    const f = fixture('darwin');
    let running = false,
      blocked = false,
      nativeCalls = 0;
    const tool = createComputerTool(
      async () => ({
        async execute({ call }) {
          running = true;
          try {
            await call('traceExport', reason === 'invalid' ? { path: 'not-allowed' } : {});
          } catch {}
          try {
            await call('status', {});
          } catch {
            blocked = true;
          }
          return { value: 'not a successful receipt', output: '' };
        },
        async close() {
          return { confirmed: true };
        },
      }),
      {
        desktopEnabled: () => !running || reason !== 'disabled',
        desktopAccess: async () => !running || reason !== 'access',
      },
    );
    const result = await tool.execute({ app: 'Fixture', code: 'unused' }, {
      ...f.context,
      runId: 'run',
      getExecution: async () => ({
        id: f.context.executionId,
        sessionId: f.context.sessionId,
        runId: 'run',
        kind: 'tool',
        definitionId: 'computer.execute',
        definitionVersion: '1',
        status: 'dispatching',
        extensionId: reason === 'owner' ? 'foreign' : 'builtin.shell',
        authorization: { dispatched: true },
      }),
      operations: {
        async ensure() {
          nativeCalls++;
          throw Error('unexpected native action');
        },
      },
    } as unknown as ToolContext);
    expect(result.outcome).toBe('failed');
    expect(blocked).toBe(true);
    expect(nativeCalls).toBe(0);
    expect(f.published()).toBe(0);
  }
});
const unexpected = async (): Promise<never> => {
  throw Error('unexpected native dispatch');
};
const success: ToolResult = {
  outcome: 'succeeded',
  content: 'guest result',
  details: { computerAction: { kind: 'click' } },
};
function fixture(platform: 'win32' | 'darwin' = 'win32') {
  const abort = new AbortController();
  let published = 0,
    read = 0,
    content = Buffer.alloc(0);
  const executionId = 'private-execution';
  const artifacts: ArtifactWriter = {
    async publish(input) {
      published++;
      expect(input.key).toBe('computer-trace');
      expect(input.mediaType).toBe('application/json');
      content = Buffer.from(input.content);
      return {
        id: 'private-id',
        scope: { id: executionId, kind: 'execution' },
        size: String(content.length),
        mediaType: input.mediaType,
      };
    },
    async read(ref) {
      read++;
      expect(ref.id).toBe('private-id');
      return Uint8Array.from(content);
    },
  };
  const context = { executionId, sessionId: 'private-session', signal: abort.signal, artifacts };
  const trace = new ComputerTrace(context, platform);
  return {
    trace,
    abort,
    context,
    artifacts,
    show: (args: Json = {}) => trace.run('traceShow', args, unexpected, allowed),
    export: (args: Json = {}, authorize = allowed) =>
      trace.run('traceExport', args, unexpected, authorize),
    published: () => published,
    reads: () => read,
    bytes: () => content,
  };
}
for (const platform of ['win32', 'darwin'] as const)
  test(`only bounded host outcomes are shown for the current ${platform} script`, async () => {
    const f = fixture(platform);
    const sensitive = {
      name: 'private-name',
      title: 'private-title',
      value: 'private-input',
      text: 'private-text',
      image: 'private-pixels',
      ref: 'private-ref',
      path: 'private-path',
      command: 'private-command',
      password: 'private-credential',
    };
    const native = { ...sensitive, delivery: 'delivered_verified', action: 'forged-action' };
    const click = () => f.trace.run('click', sensitive, async () => native, unexpected);
    expect(await click()).toBe(native);
    await f.trace.run(
      'snapshot',
      {},
      async () => ({ ...native, delivery: 'private-output' }),
      unexpected,
    );
    await click();
    const selected = await f.show({ action: 'click', limit: 1 });
    expect(selected).toEqual({
      source: 'kite.computer.execute',
      totalEvents: 3,
      matchedEvents: 2,
      truncated: true,
      events: [
        { sequence: 3, action: 'click', outcome: 'succeeded', delivery: 'delivered_verified' },
      ],
    });
    (selected as { events: { action: string }[] }).events[0]!.action = 'forged-event';
    const report = await f.show({ limit: 0 });
    expect(JSON.stringify(report)).not.toMatch(/private|forged/);
    expect(report).toMatchObject({ totalEvents: 3, matchedEvents: 3, truncated: false });
    expect(await fixture(platform).show()).toMatchObject({ totalEvents: 0, events: [] });
    expect(f.published()).toBe(0);
    expect(f.trace.attach(success)).toBe(success);
  });

test('verified JSON export preserves other host artifacts and never leaks its reference to the guest', async () => {
  const f = fixture();
  await f.trace.run(
    'check',
    { ref: 'private' },
    async () => ({ delivery: 'not_delivered', alreadyInState: true }),
    allowed,
  );
  const report = await f.show();
  let checks = 0;
  const receipt = await f.export({}, async () => {
    checks++;
  });
  expect(checks).toBe(2);
  expect(receipt).toEqual({
    source: 'kite.computer.execute',
    exported: true,
    mediaType: 'application/json',
    bytes: String(f.bytes().length),
    matchedEvents: 1,
    totalEvents: 1,
    truncated: false,
  });
  expect(JSON.parse(f.bytes().toString())).toEqual(report);
  expect(f.bytes().toString()).not.toContain('private');
  const image: ArtifactRef = { id: 'observation', mediaType: 'image/png', size: '42' };
  const delivered = f.trace.attach({ ...success, artifactRefs: [image], modelImages: [image] });
  expect(delivered.details).toEqual({
    computerAction: { kind: 'click' },
    computerTrace: {
      artifactId: 'private-id',
      name: 'computer-trace.json',
      bytes: String(f.bytes().length),
    },
  });
  expect(delivered.modelImages).toEqual([image]);
  expect(delivered.artifactRefs).toHaveLength(2);
  expect(delivered.artifactRefs?.[1]).toMatchObject({
    scope: { kind: 'execution', id: 'private-execution' },
    id: 'private-id',
  });
  expect(f.trace.attach({ ...success, outcome: 'failed' }).artifactRefs).toBeUndefined();
  await expect(f.export()).rejects.toThrow('computer_trace_already_exported');
  expect(f.published()).toBe(1);
  expect(f.reads()).toBe(1);
});

test('unknown commands, path selection, session selection and malformed limits are not trace queries', async () => {
  const f = fixture();
  const bad: Json[] = [
    null,
    [],
    { action: 'traceShow' },
    { action: 'open' },
    { action: 'private' },
    { event: 'click' },
    { limit: -1 },
    { limit: 33 },
    { limit: 1.5 },
    { limit: '1' },
    { path: 'example' },
    { sessionId: 'other' },
  ];
  for (const args of bad)
    await expect(f.export(args)).rejects.toThrow('invalid_computer_arguments');
  await expect(f.trace.run('private', {}, unexpected, allowed)).rejects.toThrow(
    'invalid_computer_action',
  );
  expect(f.published()).toBe(0);
  for (let i = 0; i < 32; i++) await f.trace.run('status', {}, async () => null, allowed);
  await expect(f.trace.run('status', {}, unexpected, allowed)).rejects.toThrow(
    'computer_action_limit',
  );
  expect(await f.show()).toMatchObject({ totalEvents: 32 });
});
test('unverified publication cannot be attached or retried', async () => {
  for (const mode of ['size', 'scope', 'type', 'read', 'lost', 'cancel', 'permission']) {
    const f = fixture();
    const publish = f.artifacts.publish;
    f.artifacts.publish = async (input) => {
      const ref = await publish(input);
      if (mode === 'size') ref.size = '99';
      if (mode === 'scope') ref.scope = { kind: 'execution', id: 'foreign' };
      if (mode === 'type') ref.mediaType = 'text/plain';
      if (mode === 'lost') throw Error('private-error');
      if (mode === 'cancel') f.abort.abort();
      return ref;
    };
    if (mode === 'read') f.artifacts.read = async () => new Uint8Array();
    let calls = 0;
    const error = await f
      .export({}, async () => {
        if (++calls === 2 && mode === 'permission') throw Error('disabled');
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain('private-error');
    expect(f.trace.attach(success)).toBe(success);
    await expect(f.export()).rejects.toThrow();
    expect(f.published()).toBe(1);
  }
});
test('a pending dispatch, revoked grant or changed owner cannot expose or publish a report', async () => {
  const f = fixture();
  const gate = Promise.withResolvers<Json>();
  const call = f.trace.run('get', {}, () => gate.promise, allowed);
  await expect(f.show()).rejects.toThrow('computer_action_stopped');
  gate.resolve(null);
  await call;
  await expect(
    f.export({}, async () => {
      throw Error('denied');
    }),
  ).rejects.toThrow('denied');
  f.context.sessionId = 'other-session';
  await expect(f.show()).rejects.toThrow('computer_trace_scope_changed');
  expect(f.published()).toBe(0);
});
