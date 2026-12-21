import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { parseNativeUserMcpRecord } from '../../electron/mcp-journal';
import { buildNativeDesktop } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';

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
  'Electron model and MCP settings preserve held Runs, CAS, lost receipts and next-turn selection across restart',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-model-settings-')),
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
    const ledger = join(root, 'rpc');
    const peer = join(root, 'fixture-mcp.js');
    const server = await Bun.build({
      entrypoints: [
        resolve(import.meta.dir, '../../../service/test/fixtures/mcp-source-packaged-server.ts'),
      ],
      target: 'bun',
    });
    if (!server.success) throw new AggregateError(server.logs);
    writeFileSync(peer, await server.outputs[0]!.text(), { mode: 0o600 });
    let requests = 0;
    const paths: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/release') {
          barrier.release();
          return new Response('ok');
        }
        if (path === '/edit') {
          const path = userConfiguration.path;
          writeFileSync(path, `${readFileSync(path, 'utf8')}\n// external editor retained\n`);
          return new Response('ok');
        }
        if (path === '/configuration')
          return new Response(readFileSync(userConfiguration.path, 'utf8'));
        if (path === '/requests') return Response.json(bodies);
        if (path === '/count') return new Response(String(requests));
        if (path === '/entered') {
          await barrier.entered;
          return new Response('ok');
        }
        paths.push(path);
        bodies.push((await request.json()) as Record<string, unknown>);
        requests++;
        const ordinal = requests;
        if (ordinal >= 3) {
          const body = bodies.at(-1)!;
          const last = (body.messages as { role: string; content: string }[])
            .filter((m) => m.role === 'tool')
            .at(-1)?.content;
          const remote = (body.tools as { function: { name: string } }[]).find((t) =>
            t.function.name.includes('packaged_effect'),
          );
          console.info(
            'Native model request',
            ordinal,
            body.model,
            last?.slice(0, 350),
            remote?.function.name,
          );
          const call =
            ordinal === 3
              ? { name: 'search_tools', input: { type: 'source' } }
              : ordinal === 5
                ? {
                    name: 'search_tools',
                    input: { server_name: 'window-demo', query: 'packaged_effect' },
                  }
                : ordinal === 6 && remote
                  ? { name: remote.function.name, input: { value: 'exact' } }
                  : undefined;
          const delta = call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: 'test-' + ordinal,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  },
                ],
              }
            : {
                content:
                  ordinal === 4
                    ? 'DISABLED CHECK COMPLETE'
                    : ordinal === 7
                      ? 'COLD TOOL CHECK COMPLETE'
                      : 'MCP LOOKUP FAILED',
              };
          const frame = (delta: unknown, finishReason: string | null) =>
            'data: ' +
            JSON.stringify({
              id: 'test-' + ordinal,
              object: 'chat.completion.chunk',
              model: body.model,
              choices: [{ index: 0, delta, finish_reason: finishReason }],
            }) +
            '\n\n';
          return new Response(
            frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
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
                          delta: {
                            content: ordinal === 1 ? 'OLD A COMPLETE' : 'NEW B COMPLETE',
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
        providers: {
          lab: {
            name: 'OpenAI-compatible',
            type: 'openai-compatible',
            baseURL: `http://127.0.0.1:${provider.port}/v1`,
            models: { 'fixed-A': {}, 'fixed-B': {} },
          },
        },
        agent: { model: 'lab:fixed-A' },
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
    // The isolated Service guardian resolves its external native FFI from the build root.
    directoryLink(join(repository, 'node_modules'), join(root, 'node_modules'));
    const driverPath = await buildNativeDriver(root, 'native-model-settings-electron.fixture.ts');
    const driver = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        driverPath,
        outdir,
        root,
        storeId,
        electronExecutable,
        `http://127.0.0.1:${provider.port}`,
        serviceEntrypoint,
        routeId('lab', 'fixed-A'),
        routeId('lab', 'fixed-B'),
        realpathSync(process.execPath),
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      },
    );
    async function captured(stream: ReadableStream<Uint8Array>) {
      const reader = stream.getReader();
      let output = '';
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const part = decoder.decode(chunk.value, { stream: true });
        output += part;
        console.info(part.trim());
      }
      return output + decoder.decode();
    }
    const stderrPromise = captured(driver.stderr),
      stdoutPromise = captured(driver.stdout);
    try {
      const exit = await bounded(driver.exited, 90000);
      const stderr = await stderrPromise;

      for (const line of stderr.split('\n'))
        if (line.startsWith('native_permission_attempt ')) console.error(line);
      if (exit !== 0) console.error(stderr.slice(0, 5000));
      expect(exit).toBe(0);
      const output = await stdoutPromise;
      expect(output).toContain('Native Model Settings Node assertions:');
      const journal = new Database(join(profile.profilePath, 'desktop-private', 'data.sqlite'), {
        readonly: true,
      });
      try {
        const changes = journal
          .query<{ state: string }, []>('SELECT state FROM mcp_intents ORDER BY rowid')
          .all()
          .map(({ state }) => parseNativeUserMcpRecord(JSON.parse(state)))
          .flatMap(({ request, phase }) =>
            request.operation.kind === 'enabled'
              ? [{ enabled: request.operation.enabled, phase }]
              : [],
          );
        expect(changes).toEqual([
          { enabled: false, phase: 'completed' },
          { enabled: true, phase: 'completed' },
        ]);
      } finally {
        journal.close();
      }
      expect(requests).toBe(7);
      expect(paths).toEqual([
        ...Array(2).fill('/v1/chat/completions'),
        ...Array(5).fill('/edited/v1/chat/completions'),
      ]);
      expect(bodies.map((b) => b.model)).toEqual(['fixed-A', ...Array(6).fill('fixed-B')]);
      const result = (index: number) =>
        (bodies[index]!.messages as { role: string; content: string }[])
          .filter((m) => m.role === 'tool')
          .at(-1)!.content;
      expect(JSON.parse(result(3)).items).toEqual([]);
      expect(result(5)).toContain('window-demo');
      expect(result(6)).toContain('OWNED_PACKAGED_EFFECT_ONCE');
      const { server: serverPid, guardian: guardianPid } = JSON.parse(
        readFileSync(ledger + '.pid', 'utf8'),
      );
      for (const pid of [serverPid, guardianPid]) {
        expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH|No such process/i);
      }
      const calls = readFileSync(ledger + '.effects', 'utf8')
        .trim()
        .split('\n');
      expect(calls).toHaveLength(1);
      expect(JSON.parse(calls[0]!)).toMatchObject({
        name: 'packaged_effect',
        arguments: { value: 'exact' },
      });
    } finally {
      barrier.release();
      driver.kill('SIGKILL');
      await driver.exited;
      const owned = String(execFileSync('/bin/ps', ['-axo', 'pid=,command=']))
        .split('\n')
        .filter(
          (line) =>
            line.includes(`--user-data-dir=${join(root, 'electron-data')}`) ||
            line.trim().endsWith(` ${serviceEntrypoint}`),
        )
        .map((line) => Number(line.trim().split(/\s+/)[0]));
      for (const pid of owned) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 500));
      for (const pid of owned) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      console.info('Owned fixture cleanup:', JSON.stringify(owned));
      await Promise.all([stderrPromise, stdoutPromise]);
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  120000,
);
