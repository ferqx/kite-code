import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../../scripts/build-native';

const require = createRequire(import.meta.url);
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
  'actual Electron preserves focused compression and cold history, and retains the window until compression with the newly selected model',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-compression-')),
      barrier = gate(),
      compressionBarrier = gate(),
      switchedCompression = gate();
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
    const bodies: Record<string, unknown>[] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/release') {
          barrier.release();
          return new Response('ok');
        }
        if (path === '/release-compression') {
          compressionBarrier.release();
          return new Response('ok');
        }
        if (path === '/compression-entered') {
          await compressionBarrier.entered;
          return new Response('ok');
        }
        if (path === '/release-switched-compression') {
          switchedCompression.release();
          return new Response('ok');
        }
        if (path === '/switched-compression-entered') {
          await switchedCompression.entered;
          return new Response('ok');
        }
        if (path === '/requests') return Response.json(bodies);
        if (path === '/count') return new Response(String(requests));
        if (path === '/entered') {
          await barrier.entered;
          return new Response('ok');
        }
        bodies.push((await request.json()) as Record<string, unknown>);
        requests++;
        const messages = bodies.at(-1)!.messages as { role: string; content: string }[];
        const compression = messages.some(
          (message) =>
            message.role === 'user' &&
            message.content.startsWith(
              'Summarize the preceding recorded conversation for a later model request.',
            ) &&
            message.content.endsWith(
              `\nFocus (user data): ${'完整说明。'.repeat(3000)} FULL_FOCUS_TAIL`,
            ),
        );
        const switchedSummary =
          bodies.at(-1)!.model === 'alternate' &&
          messages.some(
            (message) =>
              message.role === 'user' &&
              message.content.startsWith(
                'Summarize the preceding recorded conversation for a later model request.',
              ),
          );
        const task = [...messages]
          .reverse()
          .find(
            (message) =>
              message.role === 'user' &&
              [
                'Original actual user source',
                'New task: Qualifying second settled user turn',
                'New task: Explicit follow-up during original compression',
                'New task: Next explicit user',
              ].includes(message.content),
          )?.content;
        if (!compression && !switchedSummary && !task)
          throw Error('native_compression_original_task_unavailable');
        barrier.enter();
        if (compression) compressionBarrier.enter();
        if (switchedSummary) switchedCompression.enter();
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
              if (compression) await compressionBarrier.promise;
              if (switchedSummary) await switchedCompression.promise;
              controller.enqueue(
                new TextEncoder().encode(
                  'data: ' +
                    JSON.stringify({
                      id: 'native',
                      object: 'chat.completion.chunk',
                      choices: [
                        {
                          index: 0,
                          delta: {
                            content: switchedSummary
                              ? 'Updated factual summary from the selected model'
                              : compression
                                ? 'Factual recorded summary of original user and answer'
                                : task === 'Original actual user source'
                                  ? 'Original actual answer with preserved source'
                                  : task === 'New task: Qualifying second settled user turn'
                                    ? 'Second actual answer completing the settled history'
                                    : 'Next actual answer',
                          },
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
            modelCapabilities: { contextWindowTokens: 65536 },
          },
          {
            id: 'alternate',
            provider: 'compatible',
            model: 'alternate',
            baseURL: `http://127.0.0.1:${provider.port}/v1`,
            modelCapabilities: { contextWindowTokens: 131072 },
            options: { reasoningEffort: 'low' },
          },
        ],
      }),
    );
    const serviceEntrypoint = join(root, 'apps/service/dist/service.js'),
      bunExecutable = realpathSync(process.execPath),
      outdir = join(root, 'app');
    const serviceOutdir = join(root, 'apps/service/dist');
    mkdirSync(serviceOutdir, { recursive: true });
    directoryLink(
      resolve(import.meta.dir, '../../../service/node_modules'),
      join(root, 'apps/service/node_modules'),
    );
    const serviceBuild = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../../../service/src/main.ts')],
      target: 'bun',
      format: 'esm',
      packages: 'external',
      outdir: serviceOutdir,
      naming: 'service.js',
    });
    if (!serviceBuild.success)
      throw new AggregateError(serviceBuild.logs, 'private_service_build_failed');
    await buildNativeDesktop(
      {
        serviceEntrypoint,
        bunExecutable,
        serviceSha256: createHash('sha256').update(readFileSync(serviceEntrypoint)).digest('hex'),
        bunSha256: createHash('sha256').update(readFileSync(bunExecutable)).digest('hex'),
        buildId: 'native-electron-fixture',
        apiMajor: 1,
        requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
        profile: { dataRoot: profile.dataRoot, profile: profile.profile },
      },
      outdir,
      { testDiagnostics: true },
    );
    const fixture = join(root, 'driver.ts'),
      driverPath = join(root, 'driver.js');
    writeFileSync(
      fixture,
      readFileSync(resolve(import.meta.dir, '../native-compression-electron.fixture.ts'), 'utf8')
        .replace(
          "'./native-root-page.fixture'",
          JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
        )
        .replace(
          "'./native-model-selection.fixture'",
          JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
        )
        .replace(
          "import { _electron } from 'playwright';",
          `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
        ),
    );
    directoryLink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
    writeFileSync(
      join(root, 'native-caller-body.fixture.ts'),
      readFileSync(resolve(import.meta.dir, '../native-caller-body.fixture.ts'), 'utf8'),
    );
    const built = await Bun.build({
      entrypoints: [fixture],
      target: 'node',
      format: 'esm',
      outdir: root,
      naming: 'driver.js',
      packages: 'bundle',
    });
    if (!built.success) throw new AggregateError(built.logs, 'driver_build_failed');
    const driver = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        driverPath,
        outdir,
        root,
        profile.dataRoot,
        storeId,
        `127.0.0.1:${provider.port}`,
        require('electron') as string,
        `http://127.0.0.1:${provider.port}`,
        bunExecutable,
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      },
    );
    const stderrPromise = new Response(driver.stderr).text(),
      stdoutPromise = new Response(driver.stdout).text();
    try {
      const exit = await bounded(driver.exited, 45000).catch(async (error) => {
        driver.kill('SIGKILL');
        console.error((await stderrPromise).slice(0, 5000));
        throw error;
      });
      const stderr = await stderrPromise;
      for (const line of stderr.split('\n'))
        if (line.startsWith('native_permission_attempt ')) console.error(line);
      if (exit !== 0) console.error(stderr.slice(0, 5000));
      expect(exit).toBe(0);
      const output = await stdoutPromise;
      console.info(output.trim());
      expect(output).toContain('Native Compression Node assertions:');
      expect(requests).toBe(6);
    } finally {
      barrier.release();
      compressionBarrier.release();
      switchedCompression.release();
      driver.kill('SIGKILL');
      await driver.exited;
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  75000,
);
