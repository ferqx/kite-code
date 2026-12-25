import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { type ExecutionPlan, ExecutionRuntime } from '../../../src/execution-runtime';
import { detectCapabilities } from '../../../src/execution-runtime/capabilities';
import { bindLoopback, PortManager } from '../../../src/execution-runtime/ports';
import { type JobDefinition, JobStartError } from '../../../src/extensions';

const scope = { filesystem: 'workspace_write', network: 'none' } as const;
const capabilities = detectCapabilities({ platform: 'darwin' });
function plan(
  sessionId = 'parent',
  executionId = 'job',
  extra: Partial<JobDefinition> = {},
): ExecutionPlan {
  const backend: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'isolated runtime',
    inputSchema: { type: 'object' },
    async start(_, context) {
      return { reference: { sessionId: context.sessionId } };
    },
    async *observe(handle) {
      yield { type: 'output', stream: 'stdout', content: JSON.stringify(handle.reference) };
    },
    async cancel() {
      return { status: 'stopped' };
    },
    async dispose() {},
    ...extra,
  };
  return {
    cwd: process.cwd(),
    context: { sessionId, executionId, signal: new AbortController().signal },
    launch: { kind: 'shell', backend, scope, command: 'fixture' },
  };
}
test('concurrent execution ownership survives overlapping session-local IDs and cancellation', async () => {
  const runtime = new ExecutionRuntime(capabilities);
  let stops = 0,
    closes = 0;
  const a = plan('parent', 'same', {
    async cancel() {
      stops++;
      return { status: 'stopped' };
    },
    async dispose() {
      closes++;
    },
  });
  const b = plan('child', 'same');
  const pending = runtime.start(a);
  await expect(runtime.start(a)).rejects.toThrow('execution_already_running');
  const [one, two] = await Promise.all([pending, runtime.start(b)]);
  await Promise.all([runtime.cancel(one), runtime.cancel(one)]);
  await Promise.all([runtime.dispose(one), runtime.dispose(one)]);
  expect(stops).toBe(1);
  expect(closes).toBe(1);
  expect(() => runtime.observe(one)).toThrow();
  expect(() => runtime.observe({ ...two })).toThrow();
  expect((await runtime.observe(two)[Symbol.asyncIterator]().next()).value).toMatchObject({
    content: '{"sessionId":"child"}',
  });
  await runtime.dispose(two);
});
test('failed admission retains the exact process handle until the owner confirms cleanup', async () => {
  const runtime = new ExecutionRuntime(capabilities);
  const handle = { reference: 'private' };
  let disposed = 0;
  const planned = plan('s', 'job', {
    async start() {
      throw new JobStartError(handle);
    },
    async dispose(actual) {
      expect(actual).toBe(handle);
      if (!disposed++) throw Error('unconfirmed');
    },
  });
  await expect(runtime.start(planned)).rejects.toThrow();
  await expect(runtime.dispose(handle)).rejects.toThrow('unconfirmed');
  await expect(runtime.start(planned)).rejects.toThrow('execution_already_running');
  await runtime.dispose(handle);
  expect(disposed).toBe(2);
  const retry = await runtime.start(plan('s'));
  await runtime.dispose(retry);
});
test('process disposal and a copied plan do not authorize another native launch', async () => {
  const runtime = new ExecutionRuntime(capabilities);
  const first = plan();
  const original = await runtime.start(first);
  await runtime.dispose(original);
  if (first.launch.kind !== 'shell') throw Error();
  await expect(
    runtime.start({
      ...first,
      launch: {
        ...first.launch,
        kind: 'recovery',
        original,
        grant: { kind: 'native', filesystem: 'full_access', network: 'internet' },
      },
    }),
  ).rejects.toThrow('shell_recovery_unavailable');
});
test('managed listener catalogue is scoped to a host binding and revoked on socket close', async () => {
  const manager = new PortManager(),
    other = new PortManager();
  const server = createServer();
  const owner = { sessionId: 'parent', executionId: 'test', rootWorkCommandId: 'root' };
  const signal = new AbortController().signal;
  expect(() => manager.register(owner, server, '/demo/', signal)).toThrow();
  await bindLoopback(server, 0, signal);
  try {
    manager.register(owner, server, '/demo/', signal);
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw Error();
    const target = { host: bound.address, port: bound.port, path: '/demo/', local: true };
    const entry = manager.match(target, owner);
    expect(entry?.executionId).toBe('test');
    expect(manager.match(target, { ...owner, sessionId: 'child' })).toBeUndefined();
    expect(other.match(target, owner)).toBeUndefined();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(entry?.signal.aborted).toBe(true);
    expect(manager.match(target, owner)).toBeUndefined();
  } finally {
    if (server.listening) server.close();
  }
});
test('host policy and platform facts never grant a native fallback on protected roots', () => {
  const mac = detectCapabilities({
    platform: 'darwin',
    host: {
      controlBase: '/control',
      protectedRoots: ['/protected'],
      readonlyAssets: [],
      runtimeReadOnlyRoots: [],
    },
  });
  expect(mac.nativeValidation).toBeFalse();
  expect(mac.desktop).toBeFalse();
  expect(detectCapabilities({ platform: 'win32' }).recovery).toBeFalse();
});

test.skipIf(process.platform !== 'win32')(
  'Windows discovery uses live Job membership and the actual bound port',
  async () => {
    const { startWindowsOwnedChild } = await import(
      '../../../src/platform/process/windows-owned-child'
    );
    const { bindWindowsListeners, windowsListeners } = await import(
      '../../../src/execution-runtime/windows-listeners'
    );
    const child = startWindowsOwnedChild({
      executable: process.execPath,
      argv: [
        '-e',
        `const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('ok')});console.log(server.port);await Bun.stdin.text();server.stop(true);`,
      ],
      cwd: process.cwd(),
      env: { SystemRoot: process.env.SystemRoot! },
      stdin: 'pipe',
    });
    const runtime = new ExecutionRuntime(detectCapabilities({ platform: 'win32' }));
    const handle = await runtime.start(
      plan('windows', 'bound', {
        async start() {
          return { reference: null };
        },
      }),
    );
    const out: string[] = [];
    const stdout = (async () => {
      for await (const chunk of child.stdout) out.push(Buffer.from(chunk).toString());
    })();
    const stderr = (async () => {
      for await (const _ of child.stderr) {
      }
    })();
    try {
      bindWindowsListeners(handle, child);
      const deadline = Date.now() + 8000;
      while (!out.join('').includes('\n') && Date.now() < deadline) await Bun.sleep(20);
      const port = Number(out.join('').trim());
      expect(port).toBeGreaterThan(0);
      expect(windowsListeners(handle)).toContainEqual({
        pid: child.pid,
        address: '127.0.0.1',
        port,
      });
      expect(windowsListeners({ ...handle })).toBeUndefined();
      expect(await runtime.listening('other', 'bound')).toBeUndefined();
      expect(await runtime.listening('windows', 'bound')).toContainEqual({
        address: '127.0.0.1',
        port,
      });
      await child.endStdin();
      expect(await child.exited).toBe(0);
    } finally {
      await child.stop({ graceMs: 0 });
      await child.close();
      await runtime.dispose(handle);
      expect(await runtime.listening('windows', 'bound')).toBeUndefined();
      await Promise.all([stdout, stderr]);
    }
  },
  20000,
);
