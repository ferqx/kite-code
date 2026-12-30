import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../scripts/development/desktop-reload';
import { directoryLink, temporaryDirectory } from '../../../tests/fixtures/test-filesystem';
import { initializeLivePermissionFixture } from '../../service/test/fixtures/live-permission-fixture';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../scripts/build-native';
import { prepareMacosElectronRuntime } from '../scripts/macos-electron-runtime';
import { NativeOwnedProcesses } from './native-owned-processes.fixture';
import { buildNativePermissionFixture } from './native-permission-build.fixture';

export type LiveBrowserProvider = {
  codexHome: string;
  configuration: Record<string, unknown>;
};

export async function runBrowserHarness(options: {
  live?: LiveBrowserProvider;
  openAIModelId?: string;
  driver: string;
  sessions: readonly (readonly [string, string])[];
  timeoutMs?: number;
  fixtureModes?: Map<string, 'accept_edits' | 'full' | 'auto'>;
  serve(db: Database): {
    origin: string;
    args?: string[];
    unblock(): void;
    stop(): void;
  };
}) {
  const { live } = options;
  assert.ok(process.platform === 'darwin' && process.arch === 'arm64', 'requires macOS arm64');
  const root = realpathSync(temporaryDirectory('kite-native-browser-background-'));
  console.log('browser_background_evidence_root', root);
  const ownerPackage = resolve(import.meta.dir, '../package.json');
  const require = createRequire(ownerPackage);
  const runtime = options.openAIModelId
    ? undefined
    : prepareMacosElectronRuntime({
        sourceDist: join(dirname(realpathSync(require.resolve('electron/package.json'))), 'dist'),
        outdir: join(root, 'electron-runtime'),
      });
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
  const config = ownedUserConfiguration(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, '出发计划.txt'), '先看路线。');
  writeFileSync(join(workspace, '行程备注.txt'), '确认已收藏。');
  const store = await openSqliteStore(profile);
  let seed: ReturnType<typeof createRuntime> | undefined;
  try {
    const { storeId } = await store.getMetadata();
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      name: 'Owned browser acceptance',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const [id, title] of options.sessions)
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: `create-${id}`,
        workspaceId: 'workspace',
        sessionId: id,
        title,
      });
    if (options.fixtureModes?.size || options.openAIModelId) {
      assert.ok(!live || !options.fixtureModes, 'fixture_modes_require_fixed_model');
      // Prepare only disposable sessions. No model or effect-capable tools
      // are installed in this bootstrap Runtime.
      seed = createRuntime({
        store,
        permissions: {
          authorize: async () => {
            throw Error('unexpected_seed_execution');
          },
        },
      });
      for (const [sessionId, mode] of options.fixtureModes ??
        options.sessions.map(([id]) => [id, 'accept_edits'] as const))
        await initializeLivePermissionFixture({
          runtime: seed,
          profile,
          expectedStoreId: storeId,
          subjectId: 'local-user',
          workspaceId: 'workspace',
          sessionId,
          ...(options.openAIModelId ? { trusted: true } : {}),
          mode,
        });
    }
  } finally {
    if (seed) await seed.close();
    else await store.close();
  }
  const db = new Database(profile.databasePath, { readonly: true });
  const site = options.serve(db);
  let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  let processOwner: NativeOwnedProcesses | undefined;
  let completed = false,
    failure: unknown;
  try {
    if (!options.openAIModelId)
      writeFileSync(
        config.path,
        JSON.stringify(
          live?.configuration ?? localModelConfiguration(`${site.origin}/v1`, { id: 'fixture' }),
        ),
        { mode: 0o600, flag: 'wx' },
      );
    const repository = resolve(import.meta.dir, '../../..');
    directoryLink(join(repository, 'node_modules'), join(root, 'node_modules'));
    const outdir = join(root, 'app');
    let executable: string;
    if (!runtime) {
      executable = (await buildNativePermissionFixture(root, profile)).electron;
      directoryLink(join(repository, 'node_modules'), join(root, 'services', 'node_modules'));
    } else {
      executable = runtime.executable;
      const service = await buildDevelopmentService(repository, root);
      const serviceEntrypoint = join(root, 'services', service.id, 'main.js');

      const bunExecutable = realpathSync(process.execPath);
      const bunSha256 = new Bun.CryptoHasher('sha256')
        .update(await Bun.file(bunExecutable).bytes())
        .digest('hex');
      await buildNativeDesktop(
        {
          serviceEntrypoint,
          bunExecutable,
          serviceSha256: service.sha256,
          bunSha256,
          buildId: 'native-browser-script',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
          profile: { dataRoot: profile.dataRoot, profile: profile.profile },
        },
        outdir,
        { macosResize: runtime.resize },
      );
    }
    const driverPath = join(root, 'driver.mjs');
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, options.driver)],
      target: 'node',
      format: 'esm',
      outdir: root,
      naming: 'driver.mjs',
    });
    if (!built.success) throw new AggregateError(built.logs, 'browser_background_driver_build');
    const nodeExecutable = realpathSync(Bun.which('node')!);
    driver = Bun.spawn(
      [
        nodeExecutable,
        driverPath,
        root,
        outdir,
        executable,
        ownerPackage,
        site.origin,
        ...(options.openAIModelId ? [options.openAIModelId] : live ? ['codex'] : ['fixture']),
        ...(site.args ?? []),
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        stdin: 'ignore',
        env: {
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
          ...(options.openAIModelId
            ? { HOME: process.env.HOME! }
            : live
              ? { CODEX_HOME: live.codexHome }
              : {}),
        },
      },
    );
    const stdout = new Response(driver.stdout).text();
    const stderr = (async () => {
      const decoder = new TextDecoder();
      let tail = '';
      for await (const chunk of driver!.stderr) {
        const data = decoder.decode(chunk, { stream: true });
        process.stderr.write(data);
        tail += data;
        const lines = tail.split('\n');
        tail = (lines.pop() ?? '').slice(-2048);
        for (const line of lines) {
          if (!line.startsWith('browser_background_phase ')) continue;
          processOwner ??= new NativeOwnedProcesses({
            pid: driver!.pid,
            nodeExecutable,
            driverPath,
            root,
          });
          if (/^browser_background_phase (window_ready|sent_a|a_terminal_under_b)$/.test(line))
            processOwner.capture();
        }
      }
    })();
    const timer = setTimeout(
      () => {
        site.unblock();
        driver!.kill('SIGKILL');
      },
      options.timeoutMs ?? (live ? 240000 : 75000),
    );
    try {
      const [code, out] = await Promise.all([driver.exited, stdout, stderr]);
      if (out) process.stdout.write(out);
      assert.equal(code, 0, 'browser_background_driver_failed');
      completed = true;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    failure = error;
  } finally {
    site.unblock();
    if (driver?.exitCode === null) {
      processOwner?.capture();
      driver.kill('SIGKILL');
      await driver.exited;
    }
    site.stop();
    db.close();
    await processOwner?.settle(completed);
  }
  if (driver && (!processOwner?.confirmed || processOwner.errors.length))
    throw new AggregateError(
      [...(failure === undefined ? [] : [failure]), ...(processOwner?.errors ?? [])],
      'browser_background_cleanup_unconfirmed',
    );
  if (failure !== undefined) throw failure;
  return root;
}
