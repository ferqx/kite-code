import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  CLI_REGISTRATION_FILE,
  readCLIRegistration,
} from '../../../apps/cli/host/cli-registration';
import {
  ptyDeadline,
  spawnTuiPTY,
  terminateTuiTree,
} from '../../../apps/cli/test/fixtures/tui-pty';
import { buildNativeCandidate } from '../../../apps/desktop/scripts/build-native';
import { ownedUserConfiguration } from '../../../apps/service/test/fixtures/user-configuration-fixture';
import {
  installNativeBundle,
  uninstallNativeBundle,
} from '../../../scripts/release/native-install';
import {
  buildTerminalBundle,
  installedElectronDist,
  installTerminalBundle,
} from '../../../scripts/release/terminal-bundle';
import { privateDirectory, temporaryDirectory } from '../../fixtures/test-filesystem';
import { includeTuiJourneys } from '../../fixtures/unified-agent/ci-tui-scope';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const repositoryRoot = resolve(import.meta.dir, '../../..');
test.skipIf(process.platform !== 'darwin')(
  'actual installed standard and Native PATH entries run the selected full Native closure; cached standard recovers and Native-path stale hash is explicit',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-cli-registration-live-'));
    const began = performance.now();
    const phase = (name: string, detail: Record<string, unknown> = {}) =>
      console.log(
        JSON.stringify({
          stage: 'cli_registration_lifecycle',
          phase: name,
          elapsedMs: Math.round(performance.now() - began),
          root,
          ...detail,
        }),
      );
    const home = join(root, 'home'),
      workspace = join(home, 'workspace');
    privateDirectory(workspace);
    const userConfiguration = ownedUserConfiguration(home);
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    let calls = 0,
      nativeRoot = '',
      nativeExecutable = '',
      observedNativeCLI = false,
      observedNativeService = false,
      observedNativeTUI = false;
    let preserved: { database: string; config: string; caller: string } | undefined;
    const snapshots = () => ({
      database: sha(readFileSync(profile.databasePath)),
      config: sha(readFileSync(join(profile.profilePath, 'config.jsonc'))),
      caller: sha(readFileSync(join(profile.profilePath, 'ui/caller-intents.json'))),
    });
    let nativePrefix = '';
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/uninstall') {
          preserved = snapshots();
          uninstallNativeBundle(nativePrefix);
          return Response.json({ removed: true });
        }
        const body = (await request.json()) as { messages: { role: string; content: string }[] };
        const content = [...body.messages]
          .reverse()
          .find(
            (message) =>
              message.role === 'user' &&
              [
                '完整 Native CLI 申请\r\n中🪁',
                'New task: 完整 Native CLI 申请\r\n中🪁',
                'New task: Registered TUI task',
              ].includes(message.content),
          )?.content;
        if (content === undefined) return new Response('unexpected original work', { status: 500 });
        expect([
          '完整 Native CLI 申请\r\n中🪁',
          'New task: 完整 Native CLI 申请\r\n中🪁',
          'New task: Registered TUI task',
        ]).toContain(content);
        calls++;
        const registrationBefore = readCLIRegistration(
          readCLIRegistration(nativePrefix, true)!.terminalPrefix,
        );
        expect(() => uninstallNativeBundle(nativePrefix)).toThrow('Lock is busy');
        expect(readCLIRegistration(registrationBefore!.terminalPrefix)).toEqual(registrationBefore);
        const owned = String(execFileSync('/bin/ps', ['-axo', 'pid=,comm=,args=']))
          .split('\n')
          .filter((line) => line.includes(nativeRoot));
        observedNativeCLI ||= owned.some(
          (line) =>
            line.includes(nativeExecutable) && line.includes('/terminal/entrypoints/native-cli.js'),
        );
        observedNativeService ||= owned.some(
          (line) =>
            line.includes(nativeExecutable) &&
            line.includes('/node_modules/@kite-ai/service/main.js'),
        );
        observedNativeTUI ||= owned.some(
          (line) =>
            line.includes(nativeExecutable) && line.includes('/terminal/entrypoints/native-tui.js'),
        );
        const frame = (delta: unknown, finish_reason: string | null) =>
          `data: ${JSON.stringify({ id: 'registration', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        return new Response(
          frame(
            {
              content:
                content === 'New task: Registered TUI task'
                  ? 'Registered TUI complete'
                  : 'Registered Native complete',
            },
            null,
          ) +
            frame({}, 'stop') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    const execute = async (argv: string[], path: string) => {
      const started = performance.now();
      phase('execute_begin', { executable: argv[0] });
      const child = Bun.spawn(argv, {
        cwd: workspace,
        env: {
          ...userConfiguration.homeEnvironment,
          PATH: path,
          LANG: 'C.UTF-8',
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        phase('execute_complete', {
          executable: argv[0],
          code,
          durationMs: Math.round(performance.now() - started),
        });
        return { code, stdout, stderr };
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      const storeId = (await store.getMetadata()).storeId;
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: 'w',
        name: 'Owned registration',
        rootUri: pathToFileURL(workspace).href,
      });
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        title: 'Registered',
      });
      await store.close();
      writeFileSync(
        join(profile.profilePath, 'config.jsonc'),
        JSON.stringify({
          modelId: 'fixed',
          tools: [],
          models: [
            {
              id: 'fixed',
              provider: 'compatible',
              model: 'fixed',
              baseURL: `${provider.url.href}v1`,
            },
          ],
        }),
        { mode: 0o600 },
      );
      // Retain the original Profile bytes; the default model source is the owned user file.
      writeFileSync(
        userConfiguration.path,
        readFileSync(join(profile.profilePath, 'config.jsonc')),
        { mode: 0o600 },
      );
      const electronDist = installedElectronDist(repositoryRoot);
      const terminal = await buildTerminalBundle({
        destination: join(root, 'terminal-source'),
        electronDist,
      });
      phase('terminal_built');
      const native = await buildNativeCandidate({
        terminalRoot: terminal.root,
        electronDist,
        outdir: join(root, 'native-source'),
      });
      phase('native_built');
      const standalone = installTerminalBundle({
        bundleRoot: terminal.root,
        prefix: join(root, 'standalone'),
      });
      phase('standalone_installed');
      const installed = installNativeBundle({
        bundleRoot: native.root,
        prefix: join(root, 'native'),
        cliPrefix: standalone.root,
      });
      phase('native_installed');
      nativePrefix = installed.root;
      nativeRoot = installed.releaseRoot;
      nativeExecutable = join(nativeRoot, native.manifest.entries.electron);
      rmSync(terminal.root, { recursive: true });
      const body = {
        kind: 'run.start',
        expectedStoreId: storeId,
        commandId: 'registered-work',
        content: '完整 Native CLI 申请\r\n中🪁',
      };
      const first = await execute(
        [
          '/bin/bash',
          '--noprofile',
          '--norc',
          '-c',
          'hash kite; hash -t kite; kite "$@"',
          'owned',
          'work',
          's',
          '--input',
          JSON.stringify(body),
        ],
        `${standalone.root}/bin:${installed.root}/bin:/usr/bin:/bin`,
      );
      expect(first.code).toBe(0);
      expect(first.stdout).toContain(`${standalone.root}/bin/kite`);
      expect(first.stdout).toContain('completed');
      expect(calls).toBe(1);
      expect(observedNativeCLI).toBe(true);
      expect(observedNativeService).toBe(true);
      const intent = JSON.parse(
        readFileSync(join(profile.profilePath, 'ui/caller-intents.json'), 'utf8'),
      ).records[0].intent;
      expect(intent.request).toEqual(body);
      expect(intent.scope).toEqual({ storeId, sessionId: 's', workspaceId: 'w' });
      const second = await execute(
        [
          '/bin/bash',
          '--noprofile',
          '--norc',
          '-c',
          'hash kite; hash -t kite; kite "$@"',
          'owned',
          'work',
          's',
          '--input',
          JSON.stringify({
            ...body,
            commandId: 'native-direct-work',
            content: `New task: ${body.content}`,
          }),
        ],
        `${installed.root}/bin:${standalone.root}/bin:/usr/bin:/bin`,
      );
      expect(second.code).toBe(0);
      expect(second.stdout).toContain(`${installed.root}/bin/kite`);
      expect(second.stdout).toContain('completed');
      expect(calls).toBe(2);
      if (includeTuiJourneys) {
        const pty = spawnTuiPTY({
          cmd: [
            join(standalone.root, 'bin/kite-tui'),
            '--thread',
            's',
            '--workspace',
            workspace,
            '--data-root',
            profile.dataRoot,
          ],
          cwd: workspace,
          env: {
            ...userConfiguration.homeEnvironment,
            PATH: '/usr/bin:/bin',
            LANG: 'C.UTF-8',
            TERM: 'xterm-256color',
          },
        });
        const waitFrame = async (
          label: string,
          deadline: number,
          matches: (frame: string) => boolean,
        ) => {
          for (;;) {
            await pty.drain();
            const frame = pty.viewport();
            if (matches(frame)) return frame;
            if (pty.ended || performance.now() >= deadline)
              throw Error(`registered TUI ${label} (provider requests: ${calls})\n${frame}`);
            await Bun.sleep(30);
          }
        };
        const idle = (frame: string) => /^❯\s*$/m.test(frame.trim());
        const startupDeadline = performance.now() + 20_000;
        const trust = '› 信任此工作区并继续';
        const exit = '› 退出 Kite Code';
        try {
          const trustFrame = await waitFrame(
            'workspace trust',
            startupDeadline,
            (frame) =>
              frame.includes('是否打开此工作区？') &&
              (frame.includes(trust) || frame.includes(exit)),
          );
          if (trustFrame.includes(exit)) {
            await pty.key('\x1b[A');
            await waitFrame('trust selected', startupDeadline, (frame) => frame.includes(trust));
          }
          await pty.key('\r');
          await waitFrame(
            'original history',
            startupDeadline,
            (frame) => idle(frame) && frame.includes('Registered Native complete'),
          );
          await pty.key('\x1b[200~New task: Registered TUI task\x1b[201~');
          await waitFrame('editable input', performance.now() + 10_000, (frame) =>
            frame.includes('❯ New task: Registered TUI task'),
          );
          expect(calls).toBe(2);
          await pty.key('\r');
          await waitFrame(
            'submitted reply',
            performance.now() + 10_000,
            (frame) => idle(frame) && frame.includes('Registered TUI complete'),
          );
          await pty.key('\x11');
          expect(
            await ptyDeadline(
              Promise.all([pty.host.exited, pty.eof]),
              8000,
              'registered TUI did not exit',
            ),
          ).toEqual([0, undefined]);
        } finally {
          try {
            if (!pty.ended) await terminateTuiTree(pty, { exitTimeoutMs: 5000 });
          } finally {
            writeFileSync(join(root, 'registered-pty-output'), pty.text());
            pty.close();
          }
        }
      }
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      expect(observedNativeTUI).toBe(includeTuiJourneys);
      const persisted = JSON.parse(
        readFileSync(join(profile.profilePath, 'ui/caller-intents.json'), 'utf8'),
      ).records as { intent: { request: { commandId: string } } }[];
      const commandIds = persisted.map((record) => record.intent.request.commandId);
      expect(commandIds).toHaveLength(includeTuiJourneys ? 3 : 2);
      const observe = async () => {
        const result = await execute(
          [
            '/usr/bin/env',
            'ELECTRON_RUN_AS_NODE=1',
            join(standalone.releaseRoot, terminal.manifest.entries.runtime),
            '--input-type=module',
            '-e',
            `import {openSqliteStore} from ${JSON.stringify(pathToFileURL(join(standalone.releaseRoot, 'node_modules/@kite-ai/agent/sqlite.js')).href)}; const store=await openSqliteStore(${JSON.stringify({ dataRoot: profile.dataRoot, profile: profile.profile, mode: 'readonly' })}); try { const commands=await Promise.all(${JSON.stringify(commandIds)}.map(id=>store.getCommand(id))); const runs=await Promise.all(commands.map(command=>store.getRun(command.receipt.runId))); console.log(JSON.stringify({command:commands[0],commands,runs,session:await store.getSession('s'),metadata:await store.getMetadata()})); } finally {await store.close();}`,
          ],
          '/usr/bin:/bin',
        );
        expect(result.code).toBe(0);
        return JSON.parse(result.stdout) as {
          command: { originStoreId: string; status: string; requestDigest: string };
          metadata: { storeId: string; lastChangeCursor: string };
          session: { workspaceId: string };
          commands: { id: string; receipt: { runId: string; businessCommandId?: string } }[];
          runs: {
            id: string;
            originCommandId: string;
            originStoreId: string;
            sessionId: string;
            status: string;
          }[];
        };
      };
      const original = await observe(),
        command = original.command,
        before = original.metadata;
      const assertRuns = (value: Awaited<ReturnType<typeof observe>>) => {
        expect(value.session.workspaceId).toBe('w');
        expect(value.runs).toHaveLength(includeTuiJourneys ? 3 : 2);
        value.runs.forEach((run, index) => {
          expect(run).toMatchObject({
            id: value.commands[index]!.receipt.runId,
            originCommandId: value.commands[index]!.receipt.businessCommandId ?? commandIds[index],
            originStoreId: storeId,
            sessionId: 's',
            status: 'completed',
          });
          expect(run.originCommandId).toBe(commandIds[index]!);
        });
      };
      assertRuns(original);
      expect(command.originStoreId).toBe(storeId);
      expect(command.status).toBe('applied');
      expect(command.requestDigest).toBe(intent.requestDigest);
      const coldArgs = ['caller', 'lookup', 's', '--input', JSON.stringify(intent)];
      const direct = await execute(
        [join(installed.root, 'bin/kite'), ...coldArgs],
        `${installed.root}/bin:${standalone.root}/bin:/usr/bin:/bin`,
      );
      expect(direct.code).toBe(0);
      expect(direct.stdout).toContain(body.commandId);
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      const recordPath = join(standalone.root, CLI_REGISTRATION_FILE),
        record = readFileSync(recordPath);
      writeFileSync(
        recordPath,
        JSON.stringify({ ...readCLIRegistration(standalone.root), nonce: 'f'.repeat(32) }),
      );
      const bad = await execute([join(standalone.root, 'bin/kite'), ...coldArgs], '/usr/bin:/bin');
      expect(bad.code).not.toBe(0);
      expect(bad.stderr).toContain('cli_registration_owner_mismatch');
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      writeFileSync(recordPath, record);
      // One real shell retains its original standard hash while registration disappears.
      const cleanup = await execute(
        [
          '/bin/bash',
          '--noprofile',
          '--norc',
          '-c',
          `hash kite; hash -t kite; /usr/bin/curl -fsS ${JSON.stringify(`${provider.url.href}uninstall`)}; kite "$@"`,
          'owned',
          ...coldArgs,
        ],
        `${standalone.root}/bin:${installed.root}/bin:/usr/bin:/bin`,
      );
      expect(cleanup.code).toBe(0);
      expect(cleanup.stdout).toContain(`${standalone.root}/bin/kite`);
      expect(cleanup.stdout).toContain(body.commandId);
      expect(snapshots()).toEqual(preserved!);
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      // Native-first PATH has a distinct parent-shell cache; observe it rather than claiming child uninstall can clear it.
      phase('native_reinstall_begin');
      const reinstalled = installNativeBundle({
        bundleRoot: native.root,
        prefix: installed.root,
        cliPrefix: standalone.root,
      });
      phase('native_reinstalled');
      nativeRoot = reinstalled.releaseRoot;
      const nativeFirst = await execute(
        [
          '/bin/bash',
          '--noprofile',
          '--norc',
          '-c',
          `hash kite; hash -t kite; kite "$@"; /usr/bin/curl -fsS ${JSON.stringify(`${provider.url.href}uninstall`)}; kite "$@"; stale=$?; echo "NATIVE_HASH_STALE=$stale"; hash -r; kite "$@"`,
          'owned',
          ...coldArgs,
        ],
        `${installed.root}/bin:${standalone.root}/bin:/usr/bin:/bin`,
      );
      expect(nativeFirst.code).toBe(0);
      expect(nativeFirst.stdout).toContain(`${installed.root}/bin/kite`);
      expect(nativeFirst.stdout).toContain('NATIVE_HASH_STALE=127');
      expect(nativeFirst.stderr).toContain('No such file or directory');
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      expect(snapshots()).toEqual(preserved!);
      const fresh = await execute(
        ['/bin/bash', '--noprofile', '--norc', '-c', 'kite "$@"', 'owned', ...coldArgs],
        `${installed.root}/bin:${standalone.root}/bin:/usr/bin:/bin`,
      );
      expect(fresh.code).toBe(0);
      expect(fresh.stdout).toContain(body.commandId);
      expect(calls).toBe(includeTuiJourneys ? 3 : 2);
      expect(readCLIRegistration(standalone.root)).toBeUndefined();
      expect(existsSync(installed.root)).toBe(false);
      const after = await observe();
      assertRuns(after);
      expect(after.metadata.storeId).toBe(storeId);
      expect(after.metadata.lastChangeCursor).toBe(before.lastChangeCursor);
      phase('complete');
      console.log(
        JSON.stringify({
          qualification: 'native-cli-registration',
          root,
          terminal: standalone.candidateId,
          native: installed.candidateId,
          storeId,
          calls,
          observedNativeCLI,
          observedNativeService,
          observedNativeTUI,
        }),
      );
    } finally {
      provider.stop(true);
    }
  },
  120000,
);
