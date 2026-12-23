import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { linkSync, realpathSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import type { JobContext, JobDefinition, JobHandle, Json } from '../../../src/extensions';
import { bindPreview, planPreview, startPreview } from '../../../src/jobs/static-preview';
import { parseShellCommandInput } from '../../../src/shell-input';

function context(signal: AbortSignal, network = 'internet'): JobContext {
  return {
    sessionId: 's',
    executionId: 'e',
    signal,
    dispatchAuthorization: {
      revision: '1',
      snapshot: {
        version: '1',
        namespace: 'builtin.permissions',
        data: {
          mode: 'auto',
          workspaceTrust: true,
          capability: {
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            hardAllowed: true,
            executionScope: { filesystem: 'workspace_write', network },
          },
        },
      },
    },
  };
}
test('preview cannot mix access, run detached or claim an arbitrary shell', () => {
  const input = { command: 'kite preview dist', access: { network: 'preview' } } as const;
  expect(parseShellCommandInput(input, 'execute', true)?.access).toEqual(input.access);
  expect(parseShellCommandInput({ command: input.command }, 'execute', true)).toBeUndefined();
  const invalid: Record<string, Json>[] = [
    { command: 'npm run dev' },
    { command: 'kite preview dist; echo bad' },
    { workdir: '..' },
    { cancellation: 'detached' },
    { access: { network: 'preview', write_paths: ['/tmp/a'] } },
  ];
  for (const extra of invalid) {
    expect(parseShellCommandInput({ ...input, ...extra }, 'execute', true)).toBeUndefined();
  }
});

test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  'preview retries a busy default once, preserves fixed ports and closes on abort',
  async () => {
    const root = realpathSync.native(temporaryDirectory('preview-'));
    const dir = join(root, 'dist');
    const controller = new AbortController();
    const owners = new WeakMap<JobHandle, JobDefinition>();
    const job = {} as JobDefinition;
    const busy = createServer();
    try {
      privateDirectory(dir);
      createPrivateText(join(dir, 'index.html'), 'hello');
      createPrivateText(join(root, 'outside.js'), 'never');
      linkSync(join(root, 'outside.js'), join(dir, 'link.js'));
      const command = 'kite preview dist';
      expect(() => planPreview(root, command, [dir])).toThrow();
      const plan = planPreview(root, command, []);
      await expect(
        startPreview(job, context(controller.signal, 'none'), plan, owners),
      ).rejects.toThrow('preview_scope_denied');
      await new Promise<void>((resolve, reject) => {
        busy.once('error', (e: NodeJS.ErrnoException) =>
          e.code === 'EADDRINUSE' ? resolve() : reject(e),
        );
        busy.listen(5173, '127.0.0.1', resolve);
      });
      await expect(
        startPreview(
          job,
          context(controller.signal),
          planPreview(root, command + ' --port 5173', []),
          owners,
        ),
      ).rejects.toThrow('preview_port_busy');
      const handle = await startPreview(job, context(controller.signal), plan, owners);
      const owner = owners.get(handle)!;
      const stream = owner.observe(handle)[Symbol.asyncIterator]();
      const first = (await stream.next()).value;
      if (first?.type !== 'output') throw Error('no ready event');
      const url = first.content.trim();
      expect(new URL(url).port).not.toBe('5173');
      expect(await (await fetch(url)).text()).toBe('hello');
      for (const path of ['link.js', 'package.json', '%2e%2e%2foutside.js', 'app.js.map'])
        expect((await fetch(url + path)).status).toBe(404);
      expect((await fetch(url, { method: 'POST' })).status).toBe(404);
      if (process.platform === 'win32') expect(() => renameSync(dir, join(root, 'old'))).toThrow();
      else {
        renameSync(dir, join(root, 'old'));
        privateDirectory(dir);
        createPrivateText(join(dir, 'index.html'), 'changed root');
        expect((await fetch(url)).status).toBe(404);
      }
      controller.abort();
      expect((await stream.next()).value).toMatchObject({
        type: 'terminal',
        result: { outcome: 'cancelled' },
      });
      await owner.dispose(handle);
      expect(
        await fetch(url).then(
          () => true,
          () => false,
        ),
      ).toBeFalse();
    } finally {
      controller.abort();
      if (busy.listening) busy.close();
      removeTemporaryDirectory(root);
    }
  },
  15000,
);

test('permission recovery is bounded and never changes the listener interface or an exact port', async () => {
  for (const mode of ['denied', 'fixed', 'unknown', 'aborted', 'active', 'twice']) {
    const ports: number[] = [];
    const signal = new AbortController();
    const events = new EventEmitter();
    const server = Object.assign(events, {
      listening: false,
      listen({ host, port }: { host: string; port: number }) {
        expect(host).toBe('127.0.0.1');
        ports.push(port);
        if (mode === 'aborted') signal.abort();
        if (mode === 'active') this.listening = true;
        if (ports.length === 2 && mode === 'denied') {
          events.emit('listening');
          return;
        }
        events.emit(
          'error',
          Object.assign(Error('bind failed'), { code: mode === 'unknown' ? 'EIO' : 'EACCES' }),
        );
      },
    });
    const pending = bindPreview(
      server as unknown as import('node:http').Server,
      mode === 'fixed' ? 5173 : null,
      signal.signal,
    );
    if (mode === 'denied') await pending;
    else await expect(pending).rejects.toThrow();
    expect(ports).toEqual(['denied', 'twice'].includes(mode) ? [5173, 0] : [5173]);
    expect(server.listenerCount('error') + server.listenerCount('listening')).toBe(0);
  }
});
