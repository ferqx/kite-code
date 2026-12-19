import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../../scripts/build-native';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';

function gate() {
  let release!: () => void, enter!: () => void;
  return {
    promise: new Promise<void>((r) => {
      release = r;
    }),
    entered: new Promise<void>((r) => {
      enter = r;
    }),
    release: () => release(),
    enter: () => enter(),
  };
}
async function bounded<T>(promise: Promise<T>, milliseconds = 15000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('native_fixture_timeout')), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
test.skipIf(process.platform !== 'darwin')(
  'actual Electron Runtime logs navigate to original Model input, confirmed complete metadata reads remain view-only',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-electron-')),
      barrier = gate();
    const userConfiguration = ownedUserConfiguration(root);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' }),
      workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Native fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const id of ['s', 'other'])
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: `create-${id}`,
        sessionId: id,
        workspaceId: 'w',
        title: id === 's' ? 'Native A' : 'Native B',
      });
    await store.close();
    let requests = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/release') {
          barrier.release();
          return new Response('ok');
        }
        if (path === '/count') return new Response(String(requests));
        if (path === '/entered') {
          await barrier.entered;
          return new Response('ok');
        }
        await request.json();
        requests++;
        barrier.enter();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: ' +
                    JSON.stringify({
                      id: 'native',
                      object: 'chat.completion.chunk',
                      choices: [
                        {
                          index: 0,
                          delta: { role: 'assistant', content: 'NATIVE STREAM START' },
                          finish_reason: null,
                        },
                      ],
                    }) +
                    '\n\n',
                ),
              );
              await barrier.promise;
              controller.enqueue(
                new TextEncoder().encode(
                  'data: ' +
                    JSON.stringify({
                      id: 'native',
                      object: 'chat.completion.chunk',
                      choices: [
                        {
                          index: 0,
                          delta: { content: ' NATIVE STREAM END' },
                          finish_reason: 'stop',
                        },
                      ],
                      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                    }) +
                    '\n\ndata: [DONE]\n\n',
                ),
              );
              controller.close();
            } catch {
              /* A canceled client owns its socket; no success is fabricated. */
            }
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    writeFileSync(
      userConfiguration.path,
      JSON.stringify({
        modelId: 'local',
        models: [
          {
            id: 'local',
            provider: 'compatible',
            model: 'local',
            baseURL: `http://127.0.0.1:${provider.port}/v1`,
          },
        ],
      }),
    );
    const repository = resolve(import.meta.dir, '../../../..');
    const electronExecutable = developmentElectronExecutable(repository);
    const service = await buildDevelopmentService(repository, root, electronExecutable);
    const serviceEntrypoint = join(root, 'services', service.id, 'main.js');
    const outdir = join(root, 'app');
    await buildNativeDesktop(
      {
        serviceEntrypoint,
        bunExecutable: electronExecutable,
        serviceSha256: service.sha256,
        bunSha256: createHash('sha256').update(readFileSync(electronExecutable)).digest('hex'),
        buildId: 'native-electron-fixture',
        apiMajor: 1,
        requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
        profile: { dataRoot: profile.dataRoot, profile: profile.profile },
      },
      outdir,
      { testDiagnostics: true, nodeService: true },
    );
    directoryLink(join(repository, 'packages/agent/node_modules'), join(outdir, 'node_modules'));
    const fixture = join(root, 'driver.ts'),
      driverPath = join(root, 'driver.js');
    writeFileSync(
      fixture,
      readFileSync(resolve(import.meta.dir, '../native-model-input-electron.fixture.ts'), 'utf8')
        .replace(
          "'./native-model-selection.fixture'",
          JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
        )
        .replace(
          "'./native-root-page.fixture'",
          JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
        )
        .replace(
          "'../../../tests/fixtures/loopback-model-environment'",
          JSON.stringify(
            resolve(import.meta.dir, '../../../../tests/fixtures/loopback-model-environment.ts'),
          ),
        )
        .replace(
          "'../../../tests/fixtures/unified-agent/native-service-process'",
          JSON.stringify(
            resolve(
              import.meta.dir,
              '../../../../tests/fixtures/unified-agent/native-service-process.ts',
            ),
          ),
        )
        .replace(
          "import { _electron } from 'playwright';",
          `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
        ),
    );
    const built = await Bun.build({
      entrypoints: [fixture],
      target: 'node',
      format: 'esm',
      outdir: root,
      naming: 'driver.js',
      packages: 'external',
    });
    if (!built.success) throw new AggregateError(built.logs, 'driver_build_failed');
    directoryLink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
    const nodeExecutable = realpathSync(Bun.which('node')!);
    const driver = Bun.spawn(
      [
        nodeExecutable,
        driverPath,
        outdir,
        root,
        profile.dataRoot,
        storeId,
        `127.0.0.1:${provider.port}`,
        electronExecutable,
        `http://127.0.0.1:${provider.port}`,
        serviceEntrypoint,
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      },
    );
    let owner: NativeOwnedProcesses | undefined;
    let completed = false;
    let failure: unknown;
    const decoder = new TextDecoder();
    let pending = '';
    function observe(text: string) {
      const lines = (pending + text).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!/^native_model_input_(phase|error) |^native_permission_attempt /.test(line)) continue;
        console.error(line);
        if (
          /^native_model_input_phase (launch|window|permission_controls|provider_entered)$/.test(
            line,
          )
        ) {
          owner ??= new NativeOwnedProcesses({ pid: driver.pid, nodeExecutable, driverPath, root });
          owner.capture();
        }
      }
    }
    const stderrPromise = new Response(
      driver.stderr.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            observe(decoder.decode(chunk, { stream: true }));
          },
          flush() {
            observe(`${decoder.decode()}\n`);
          },
        }),
      ),
    ).text();
    try {
      const exit = await bounded(driver.exited, 45000);
      const stderr = await stderrPromise;
      if (exit !== 0) {
        writeFileSync(join(root, 'driver.stderr.log'), stderr);
        console.error(stderr.slice(-7000));
      }
      expect(exit).toBe(0);
      completed = true;
    } catch (error) {
      failure = error;
    } finally {
      barrier.release();
      owner?.capture();
      driver.kill('SIGKILL');
      await driver.exited;
      try {
        await owner?.settle(completed);
      } finally {
        provider.stop(true);
        console.info('native_owned_processes', owner?.metadata);
        if (completed && owner?.confirmed) rmSync(root, { recursive: true, force: true });
        else console.error('native_model_input_root_retained', root);
      }
    }
    if (!owner?.confirmed || owner.errors.length)
      throw new AggregateError(
        [...(failure === undefined ? [] : [failure]), ...(owner?.errors ?? [])],
        'native_owned_cleanup_failed',
      );
    if (failure !== undefined) throw failure;
  },
  60000,
);
