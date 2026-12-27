import { expect, test } from 'bun:test';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import type { JobDefinition, JobHandle } from '../../../src/extensions';
import {
  directPlanner,
  publicConsole,
  startDirectJob,
} from '../../../src/permissions/direct-process';
import { textPlanner } from '../../../src/permissions/text-sandbox';
import { parseShellCommandInput } from '../../../src/shell-input';

for (const powershell of [false, true])
  test.skipIf(!['darwin', 'win32'].includes(process.platform))(
    'Rust text sandbox binds a single creation without invoking the interpreter ' + powershell,
    async () => {
      const path = realpathSync.native(temporaryDirectory('kite-text-'));
      const directory = { path, dev: '', ino: '' };
      const target = join(path, 'notes.txt');
      const command = powershell
        ? "Set-Content -LiteralPath 'notes.txt' -Value 'text' -Encoding ASCII"
        : 'echo text > notes.txt';
      const input = parseShellCommandInput({ command }, 'job', true)!;
      const planner = textPlanner(path, powershell, [], true);
      try {
        const plan = planner(input, directory);
        if (powershell) {
          const unicode = {
            ...input,
            command: "Set-Content -LiteralPath '报告.md' -Value '完成' -Encoding UTF8",
          };
          expect(textPlanner(path, true, [], true, 5)(unicode, directory)?.content).toBe(
            '\uFEFF完成\r\n',
          );
          expect(textPlanner(path, true, [], true, 7)(unicode, directory)?.content).toBe(
            '完成\r\n',
          );
        }
        expect(textPlanner(path, powershell, [target], true)(input, directory)).toBeNull();
        expect(plan?.content).toBe(powershell ? 'text\r\n' : 'text\n');
        expect(planner({ ...input, command: command + '; echo oops' }, directory)).toBeNull();
        expect(
          planner(
            { ...input, executionScope: { filesystem: 'workspace_write', network: 'internet' } },
            directory,
          ),
        ).toBeNull();
        expect(textPlanner(path, powershell, [path], true)(input, directory)).toBeNull();
        const never = async (): Promise<never> => {
          throw Error('unexpected process');
        };
        const job: JobDefinition = {
          id: 'test',
          version: '1',
          description: 'test',
          inputSchema: { type: 'object', properties: {} },
          start: never,
          observe(): never {
            throw Error('unexpected process');
          },
          cancel: never,
          dispose: never,
        };
        async function run(signal: AbortSignal) {
          const owners = new WeakMap<JobHandle, JobDefinition>();
          const handle = await startDirectJob(
            job,
            { signal, executionId: 'e', sessionId: 's' },
            path,
            plan!,
            owners,
          );
          const events = [];
          const owner = owners.get(handle)!;
          for await (const event of owner.observe(handle)) events.push(event);
          await owner.dispose(handle);
          return events;
        }
        expect(await run(AbortSignal.abort())).toMatchObject([
          { result: { outcome: 'cancelled' } },
        ]);
        expect(existsSync(target)).toBeFalse();
        expect(await run(new AbortController().signal)).toMatchObject([
          {
            type: 'terminal',
            supervision: 'ended',
            result: { outcome: 'succeeded', details: { cleanupConfirmed: true } },
          },
        ]);
        expect(readFileSync(target, 'utf8')).toBe(plan!.content);
        writeFileSync(target, 'other');
        expect(planner(input, directory)).toBeNull();
        expect(await run(new AbortController().signal)).toMatchObject([
          { result: { outcome: 'failed', content: 'file_baseline_conflict' } },
        ]);
        expect(readFileSync(target, 'utf8')).toBe('other');
      } finally {
        removeTemporaryDirectory(path);
      }
    },
  );

test('literal console dispatch neither expands shell syntax nor grants implicit paths', async () => {
  const { operands } = await import('../../../src/permissions/direct-process');
  expect(operands('unknown-tool.exe -abc new.data source.txt')?.files).toEqual([
    'new.data',
    'source.txt',
  ]);
  expect(operands('another.exe')?.args).toEqual([]);
  expect(operands('bin/tool.exe library/group/item', true)?.files).toEqual(['library/group/item']);
  expect(operands('program.exe data/ library/group/', true)).toMatchObject({
    args: ['data/', 'library/group/'],
    files: ['data', 'library/group'],
  });
  for (const path of [
    'data//',
    'data/.env/',
    'data/../',
    'group/secret.key/',
    '../items',
    'assets/.git/config',
    'items//file',
    'private.pem/file',
    'bin/aux.txt',
    'bin/file:stream',
    'group/credentials.json',
    '/absolute',
    'data/../other',
    'bin/tool.exe;foo',
  ]) {
    expect(operands('bin/tool.exe ' + path, true)).toBeUndefined();
  }
  for (const command of [
    'tool.exe --x=1',
    'tool.exe file.txt; calc',
    'tool.exe file.txt | other.exe',
    'tool.exe ..\\outside.txt',
    'tool.exe .env',
    'tool.exe private.pem',
    'tool.exe test.key',
    'tool.exe aux.txt',
    'tool.exe file.txt:stream',
    'tool.exe A.txt a.txt',
    'tool.exe $HOME',
    'tool.exe %USERPROFILE%',
    'tool.exe a.txt\n',
    './tool.exe',
    'tool.exe file.txt > out.bin',
  ])
    expect(operands(command)).toBeUndefined();
});

test.skipIf(process.platform !== 'win32')(
  'a mismatched file-expression Runner is rejected before spawn with no output or retained Job',
  async () => {
    const root = temporaryDirectory('kite-worker-mismatch-');
    try {
      const identity = lstatSync(root, { bigint: true });
      const runner = {
        path: resolve(
          import.meta.dir,
          '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
        ),
        digest: '0'.repeat(64),
      };
      const planner = directPlanner(runner, root + '-control', root, false, [], true);
      writeFileSync(join(root, 'a.txt'), 'original');
      const argv = ['cp', 'a.txt', 'b.txt'];
      const input = parseShellCommandInput({ command: argv.join(' ') }, 'job', true)!;
      const plan = planner(
        input,
        { path: root, dev: String(identity.dev), ino: String(identity.ino) },
        true,
        [argv],
        {
          path: 'bash.exe',
          digest: '1'.repeat(64),
          powerShell: false,
          expression: { argv },
        },
      );
      if (!plan || !('interpreter' in plan) || !plan.interpreter)
        throw Error('missing_expression_plan');
      expect(plan).toMatchObject({ name: runner.path, digest: runner.digest, interpreter: true });
      const owners = new WeakMap<JobHandle, JobDefinition>();
      const handle = await startDirectJob(
        {} as JobDefinition,
        {
          signal: new AbortController().signal,
          executionId: 'e',
          sessionId: 's',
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
                  executionScope: input.executionScope,
                },
              },
            },
          },
        },
        root,
        plan,
        owners,
      );
      const owner = owners.get(handle)!;
      const events = [];
      try {
        for await (const event of owner.observe(handle)) events.push(event);
      } finally {
        await owner.dispose(handle);
      }
      expect(events).toMatchObject([
        {
          type: 'terminal',
          supervision: 'ended',
          result: {
            outcome: 'failed',
            details: { cleanupConfirmed: true, reason: 'worker_image_changed' },
          },
        },
      ]);
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('original');
      expect(existsSync(join(root, 'b.txt'))).toBeFalse();
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

test('explicit public egress grants no data from argv and cannot escape the accepted Job scope', async () => {
  const root = realpathSync.native(temporaryDirectory('kite-network-binding-'));
  try {
    const dir = { path: root, dev: '1', ino: '2' };
    const program = 'app' + crypto.randomUUID() + '.exe';
    writeFileSync(join(root, program), 'image');
    writeFileSync(join(root, 'argument'), 'private data');
    const runner = { path: join(root, 'kite-windows-runner.exe'), digest: 'a'.repeat(64) };
    const planner = directPlanner(runner, root + '-control', root, false, [], true);
    const command = './' + program + ' argument unknown';
    for (const kind of ['execute', 'job'] as const) {
      const input = parseShellCommandInput(
        kind === 'job'
          ? { command, access: { network: 'public' } }
          : { command, network: 'public' },
        kind,
        true,
      )!;
      const plan = planner(input, dir, true);
      expect(publicConsole(plan)).toBeTrue();
      expect(plan).toMatchObject({
        args: ['argument', 'unknown'],
        original: { files: [program], modules: [], systemImage: false, runner },
      });
      expect(publicConsole(planner(input, dir, false))).toBeFalse();
      expect(
        publicConsole(planner({ ...input, access: { network: 'localhost' } }, dir, true)),
      ).toBeFalse();
      expect(
        publicConsole(
          planner(
            { ...input, executionScope: { filesystem: 'workspace_write', network: 'none' } },
            dir,
            true,
          ),
        ),
      ).toBeFalse();
      expect(
        publicConsole(planner({ ...input, command: command + ' && other' }, dir, true)),
      ).toBeFalse();
    }
  } finally {
    removeTemporaryDirectory(root);
  }
});
