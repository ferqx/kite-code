import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  privateDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import {
  type JobContext,
  type JobEvent,
  type JobHandle,
  JobStartError,
} from '../../../src/extensions';
import {
  captureInstalledWindowsGitBashRuntime,
  discoverInstalledWindowsGitBash,
} from '../../../src/jobs/windows-git-bash';
import {
  createWindowsShellJob,
  requireUnelevatedWindowsUser,
} from '../../../src/jobs/windows-shell';
import { createPermissionPolicy } from '../../../src/permissions';
import { createShellConfiguration } from '../../../src/permissions/shell';

async function cancelExplicitWorkdirRecheck(
  authority: Awaited<ReturnType<typeof createShellConfiguration>>,
  cwd: string,
  control: string,
) {
  const job = authority.extensions
    .flatMap((extension) => extension.jobs ?? [])
    .find((definition) => definition.id === 'shell.command')!;
  const capability = { kind: 'job', definitionId: job.id, definitionVersion: job.version } as const;
  const settings = {
    mode: 'full',
    revision: 'fixture',
    workspaceTrust: true,
    allowed: [capability],
  } as const;
  const input = { command: 'printf started > cancelled.txt', workdir: 'nested' };
  mkdirSync(join(cwd, input.workdir));
  const controller = new AbortController();
  const request = {
    ...capability,
    sessionId: 'owned',
    runId: 'workdir-run',
    executionId: 'workdir-cancel',
    input,
    signal: controller.signal,
  };
  const description = await authority.describeRequest(request, settings);
  expect(structuredClone(description)).toMatchObject({
    hardAllowed: true,
    commandDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    executionScope: { filesystem: 'workspace_write', network: 'none' },
  });
  const accepted = await createPermissionPolicy({
    readPolicy: () => settings,
    describeCapability: () => ({
      ...capability,
      ...authority.describe(job.id),
      revision: settings.revision,
      hardAllowed: false,
      ...description,
    }),
  }).authorize(request);
  expect(accepted.allowed).toBe(true);

  // Cancel during asynchronous workdir preparation without relying on a Git file read.
  let unexpectedHandle: JobHandle | undefined;
  const attempt = job.start(input, { ...request, dispatchAuthorization: accepted }).then(
    (handle) => {
      unexpectedHandle = handle;
      return handle;
    },
    (error: unknown) => {
      if (error instanceof JobStartError) unexpectedHandle = error.handle;
      return error;
    },
  );
  try {
    controller.abort(new Error('cancelled_during_workdir'));
    expect(await attempt).toMatchObject({
      name: 'JobStartError',
      handle: undefined,
    });
  } finally {
    if (unexpectedHandle) await job.dispose(unexpectedHandle);
  }
  expect(existsSync(join(cwd, input.workdir, 'cancelled.txt'))).toBe(false);
  expect(readdirSync(control)).toEqual([]);
}

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'original Git Bash uses the accepted user scope, reports its real install, and reaps the owned Job on stop',
  async () => {
    const root = temporaryDirectory('kite-original-bash-');
    const cwd = join(root, 'workspace'),
      control = join(root, 'control'),
      stateRoot = join(root, 'state');
    for (const dir of [cwd, control, stateRoot]) privateDirectory(dir);
    const { shell } = discoverInstalledWindowsGitBash();
    const installed = await captureInstalledWindowsGitBashRuntime(shell);
    const supervisorPath = resolve(
      import.meta.dir,
      '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
    );
    const opts = {
      kind: 'native-git-bash' as const,
      shellExecutable: shell,
      fullShellExecutable: shell,
      expectedNativeRuntimeIdentity: installed.identity,
      supervisorPath,
      cwd,
      controlBase: control,
      stateRoot,
      env: {
        SystemRoot: process.env.SystemRoot!,
        HOME: root,
        USERPROFILE: root,
        PATH: process.env.PATH!,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: 'NUL',
        GIT_TERMINAL_PROMPT: '0',
      },
    };
    const authority = await createShellConfiguration({
      workspaceRoot: cwd,
      toolIds: ['shell.launch', 'shell.execute'],
      options: {
        platform: 'win32',
        configurationId: 'original-git-bash-detached',
        env: opts.env,
        supervisorPath,
        bunExecutable: process.execPath,
        shellExecutable: shell,
        windows: { kind: 'native-git-bash', stateRoot, fullShellExecutable: shell },
        host: {
          controlBase: control,
        },
      },
    });
    const ordinary = authority.extensions
      .flatMap((extension) => extension.tools ?? [])
      .find((tool) => tool.id === 'shell.execute')!;
    expect(ordinary.description).toContain('The host manages file and network access');
    expect(ordinary.description).not.toContain('Default local named pipes can deny');
    expect(ordinary.description).toContain('Kite stops remaining child processes');
    for (const mode of ['accept_edits', 'auto', 'full'] as const) {
      const decision = await authority.describeRequest(
        {
          kind: 'tool',
          definitionId: 'shell.launch',
          definitionVersion: '1',
          sessionId: 'owned',
          runId: 'detached-run',
          executionId: 'detached-input',
          signal: new AbortController().signal,
          input: {
            key: 'owned-detached',
            command: 'printf owned > detached.txt',
            cancellation: 'detached',
          },
        },
        { mode, revision: 'fixture', workspaceTrust: true, allowed: [] },
      );
      expect(decision?.hardAllowed).toBe(true);
      expect(decision).not.toHaveProperty('windowsNativeUserProcess');
    }
    expect(existsSync(join(cwd, 'detached.txt'))).toBe(false);
    await cancelExplicitWorkdirRecheck(authority, cwd, control);
    const context = (id: string): JobContext => ({
      executionId: id,
      sessionId: 'owned',
      signal: new AbortController().signal,
    });
    const narrow = await createWindowsShellJob({
      ...opts,
      executionScope: () => ({ filesystem: 'workspace_write', network: 'none' }),
    });
    const nativeOptions = {
      ...opts,
      executionScope: () => ({ filesystem: 'full_access', network: 'internet' }) as const,
    };
    await expect(createWindowsShellJob(nativeOptions, undefined, { ...installed })).rejects.toThrow(
      'windows_git_bash_identity_required',
    );
    const opened = spyOn(fs, 'open');
    const native = await (async () => {
      try {
        const job = await createWindowsShellJob(nativeOptions, undefined, installed);
        expect(opened.mock.calls.some(([path]) => path === installed.git)).toBe(false);
        return job;
      } finally {
        opened.mockRestore();
      }
    })();
    // Hosted Windows runners may have an elevated token. Test the installation
    // independently and require the actual Job owner to refuse that token.
    const probe = Bun.spawnSync(
      [
        shell,
        '--noprofile',
        '--norc',
        '-c',
        'set -eo pipefail; test -s /etc/profile; /usr/bin/cygpath -w /usr/bin/bash.exe; /usr/bin/printf kite | /usr/bin/tr a-z A-Z; git --version',
      ],
      { cwd, env: opts.env },
    );
    expect(probe.exitCode, probe.stderr.toString()).toBe(0);
    expect(probe.stdout.toString().toLowerCase()).toContain(shell.toLowerCase());
    expect(probe.stdout.toString()).toContain('KITEgit version ');
    try {
      requireUnelevatedWindowsUser();
    } catch (error) {
      if (process.env.KITE_TEST_STANDARD_USER === '1') throw error;
      expect(error).toMatchObject({ message: 'windows_native_shell_elevated' });
      await expect(
        native.start({ command: 'printf forbidden > elevated.txt' }, context('elevated')),
      ).rejects.toThrow('windows_native_shell_elevated');
      expect(existsSync(join(cwd, 'elevated.txt'))).toBeFalse();
      expect(existsSync(join(stateRoot, 'runtime'))).toBeFalse();
      expect(readdirSync(control)).toEqual([]);
      console.log('Verified installed Bash and refusal of elevated launch');
      return;
    }
    const restricted = await narrow.start(
      { command: "printf '%s\\n' '--- root ---' && ls -la | sed -n '1,180p'" },
      context('restricted'),
    );
    expect(restricted.reference).toMatchObject({
      confinement: {
        backend: 'windows-restricted-token-job',
        filesystem: 'workspace_write',
        network: 'none',
      },
    });
    const events: JobEvent[] = [];
    for await (const event of narrow.observe(restricted)) events.push(event);
    await narrow.dispose(restricted);
    expect(events.at(-1)).toMatchObject({
      type: 'terminal',
      supervision: 'ended',
      result: { details: { cleanupConfirmed: true, processTreeStopped: true } },
    });
    const output = events
      .flatMap((event) => (event.type === 'output' ? [event.content] : []))
      .join('');
    if (output.includes("couldn't create signal pipe")) {
      expect(events.at(-1)).toMatchObject({ result: { outcome: 'failed' } });
      expect(output).not.toContain('--- root ---');
    } else {
      expect(events.at(-1), output).toMatchObject({ result: { outcome: 'succeeded' } });
      expect(output).toContain('--- root ---');
    }
    const dispatchReads = spyOn(fs, 'open');
    const first = await native
      .start(
        {
          command:
            'set -eo pipefail; test -s /etc/profile; /usr/bin/printf OWNED | /usr/bin/tr A-Z a-z > ../approved.txt; /usr/bin/cygpath -w /usr/bin/bash.exe; git --version',
        },
        context('approved'),
      )
      .finally(() => {
        const paths = dispatchReads.mock.calls.map(([path]) => path);
        dispatchReads.mockRestore();
        for (const asset of installed.launchIdentities) expect(paths).not.toContain(asset.path);
      });
    const stream: JobEvent[] = [];
    for await (const event of native.observe(first)) stream.push(event);
    await native.dispose(first);
    const stdout = stream
      .filter((x) => x.type === 'output' && x.stream === 'stdout')
      .map((x) => ('content' in x ? x.content : ''))
      .join('');
    expect(stdout.toLowerCase()).toContain(shell.toLowerCase());
    expect(stdout).toContain('git version ');
    expect(readFileSync(join(root, 'approved.txt'), 'utf8')).toBe('owned');
    expect(first.reference).toMatchObject({
      confinement: {
        backend: 'windows-full-job',
        filesystem: 'full_access',
        network: 'internet',
      },
    });
    expect(stream.at(-1)).toMatchObject({
      type: 'terminal',
      supervision: 'ended',
      result: {
        outcome: 'succeeded',
        details: {
          cleanupConfirmed: true,
          processTreeStopped: true,
          ownedProcesses: { closed: true, job: { activeProcesses: 0 } },
        },
      },
    });
    const live = await native.start(
      { command: "printf 'started\\n'; sleep 20; printf 'late' > late.txt" },
      context('cancel'),
    );
    let stopping: ReturnType<typeof native.cancel> | undefined;
    const end: JobEvent[] = [];
    for await (const event of native.observe(live)) {
      end.push(event);
      if (
        event.type === 'output' &&
        event.stream === 'stdout' &&
        event.content.includes('started') &&
        !stopping
      )
        stopping = native.cancel(live);
    }
    expect(await stopping).toEqual({ status: 'stopped' });
    await native.dispose(live);
    expect(end.at(-1)).toMatchObject({
      type: 'terminal',
      result: {
        outcome: 'cancelled',
        details: {
          cleanupConfirmed: true,
          processTreeStopped: true,
          ownedProcesses: { closed: true, job: { activeProcesses: 0 } },
        },
      },
    });
    expect(existsSync(join(cwd, 'late.txt'))).toBe(false);
    expect(readdirSync(control)).toEqual([]);
    expect(existsSync(join(stateRoot, 'runtime'))).toBe(false);
  },
  45000,
);
