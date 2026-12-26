import { afterAll, beforeAll, expect, test } from 'bun:test';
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
import { buildMacContextMenuDriver } from '../macos-context-menu.fixture';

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
function phaseLogger() {
  const started = performance.now();
  return (phase: string) =>
    console.info(
      `native_electron_phase:${phase}:elapsed_ms=${Math.round(performance.now() - started)}`,
    );
}

async function collectDriverOutput(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let output = '';
  let partial = '';
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    output += text;
    const lines = (partial + text).split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('native_electron_driver_phase:')) console.info(line);
  }
  return output + decoder.decode();
}

async function prepareFixture(root: string) {
  const stage = phaseLogger();
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
  const repository = resolve(import.meta.dir, '../../../..');
  const electronExecutable = developmentElectronExecutable(repository);
  stage('build-service');
  const service = await buildDevelopmentService(repository, root, electronExecutable);
  const serviceEntrypoint = join(root, 'services', service.id, 'main.js');
  const outdir = join(root, 'app');
  stage('build-app');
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
  stage('build-driver');
  buildMacContextMenuDriver(root);
  const fixture = join(root, 'driver.ts'),
    driverPath = join(root, 'driver.js');
  writeFileSync(
    fixture,
    readFileSync(resolve(import.meta.dir, '../native-electron.fixture.ts'), 'utf8')
      .replace(
        "'./native-model-selection.fixture'",
        JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
      )
      .replace(
        "'./native-root-page.fixture'",
        JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
      )
      .replace(
        "'./native-settings-page.fixture'",
        JSON.stringify(resolve(import.meta.dir, '../native-settings-page.fixture.ts')),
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
  stage('prepare-done');
  return { root, profile, outdir, driverPath, electronExecutable, serviceEntrypoint };
}

let root: string | undefined;
let fixture: Awaited<ReturnType<typeof prepareFixture>> | undefined;
beforeAll(
  async () => {
    if (process.platform !== 'darwin') return;
    root = realpathSync(temporaryDirectory('kite-native-electron-'));
    fixture = await prepareFixture(root);
  },
  { timeout: 180_000 },
);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test.skipIf(process.platform !== 'darwin')(
  'actual Electron sandbox/preload/main/Native HTTP chain retains exact intent, private draft and live Service across refresh; owned quit reaps its PID',
  async () => {
    if (!fixture) throw Error('native_fixture_not_prepared');
    const { root, profile, outdir, driverPath, electronExecutable, serviceEntrypoint } = fixture;
    const stage = phaseLogger();
    stage('initialize-profile');
    const barrier = gate();
    const userConfiguration = ownedUserConfiguration(root);
    const workspace = join(root, 'workspace');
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
        providers: {
          local: {
            type: 'openai-compatible',
            name: 'OpenAI-compatible',
            baseURL: `http://127.0.0.1:${provider.port}/v1`,
            models: { local: {} },
          },
        },
        agent: { model: 'local:local' },
      }),
    );
    stage('spawn-driver');
    const driver = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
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
    const stderrPromise = new Response(driver.stderr).text(),
      stdoutPromise = collectDriverOutput(driver.stdout);
    try {
      const exit = await bounded(driver.exited, 45000);
      stage(`driver-exit-${exit}`);
      const stderr = await stderrPromise;
      for (const line of stderr.split('\n'))
        if (line.startsWith('native_permission_attempt ')) console.error(line);
      if (exit !== 0) console.error(stderr.slice(0, 5000));
      expect(exit).toBe(0);
      const output = await stdoutPromise;
      expect(output).toContain('Native Settings read Node assertions: 6');
      expect(output).toContain(
        'Native session window: two physical windows, independent navigation, shared pin, owned close',
      );
      expect(output).toContain(
        'Native section: bulk read and remove preserve the original conversation',
      );
      console.info(
        output
          .split('\n')
          .filter((line) => !line.startsWith('native_electron_driver_phase:'))
          .join('\n')
          .trim(),
      );
    } finally {
      barrier.release();
      driver.kill('SIGKILL');
      await driver.exited;
      provider.stop(true);
      stage('cleanup-complete');
    }
  },
  60000,
);
