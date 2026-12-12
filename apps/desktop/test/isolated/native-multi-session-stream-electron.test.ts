import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import {
  buildMixedShellSupervisor,
  mixedShellConfiguration,
  writeMixedShellScript,
} from '../../../service/test/isolated/multi-session-shell-load.shared';
import { buildNativeDesktop } from '../../scripts/build-native';
import { liveSwitchDelta, liveSwitchReply } from '../live-session-switch.fixture';
import { buildNativeDriver } from '../native-driver-build.fixture';
import { NativeMemoryCensus } from '../native-memory-census.fixture';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';
import {
  countDetachedStreamNodes,
  readStreamCaches,
  streamOwner,
} from '../native-stream-cache.fixture';

const require = createRequire(import.meta.url);
// Test-host inputs only: neither value is forwarded to a normal desktop build.
const mixedShell = process.env.KITE_NATIVE_MULTI_SHELL === '1';
const workerProbeOnly = process.env.KITE_NATIVE_MULTI_PROBE === '1';
const memoryTag = process.env.KITE_NATIVE_MULTI_MEMORY_TAG;
if (memoryTag && (!mixedShell || !/^[a-z][a-z0-9-]{0,40}$/.test(memoryTag)))
  throw Error('invalid_native_memory_test_tag');
const mainInstrumentation = String.raw`
const originalFetch = globalThis.fetch;
const metrics = globalThis.multiStreamMetrics = {
  finite: { total: 0, active: 0, peak: 0, aborted: 0, bytes: 0, durations: [] },
  observe: { total: 0, active: 0, peak: 0 },
  holdNextModel: false, holdNextOutput: false, held: false,
  trackedModelReads: 0,
};
globalThis.fetch = Object.assign(async (...args) => {
  const pathname = new URL(String(args[0])).pathname;
  if (pathname === metrics.trackedModelPath) metrics.trackedModelReads++;
  const event = pathname === '/v1/events';
  const finite = /\/messages$|\/model-output$|\/background-executions$|\/output$/.test(pathname);
  const counters = event ? metrics.observe : finite ? metrics.finite : undefined;
  const signal = args[1]?.signal;
  const started = performance.now();
  let finished = false;
  const close = () => {
    if (!counters || finished) return;
    finished = true;
    counters.active--;
    signal?.removeEventListener('abort', onAbort);
    if (finite) { counters.durations.push(performance.now() - started); if(counters.durations.length > 4096) counters.durations.shift(); }
  };
  const onAbort = () => { if (finite && !finished) counters.aborted++; close(); };
  if (counters) {
    counters.total++; counters.active++; counters.peak = Math.max(counters.peak, counters.active);
    signal?.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const response = await originalFetch(...args);
    if (!response.body || !counters) { close(); return response; }
    const body = response.body;
    const getReader = body.getReader.bind(body);
    const hold = pathname === metrics.holdPath || (metrics.holdNextModel && pathname.endsWith('/model-output')) || (metrics.holdNextOutput && pathname.endsWith('/output'));
    if (hold) { metrics.holdNextModel = false; metrics.holdNextOutput = false; metrics.holdPath = undefined; }
    Reflect.set(body, 'getReader', (...options) => {
      const reader = Reflect.apply(getReader, body, options);
      const read = reader.read.bind(reader), cancel = reader.cancel.bind(reader);
      let firstRead = true;
      Reflect.set(reader, 'read', async () => {
        try {
          if (hold && firstRead) {
            firstRead = false; metrics.held = true;
            try { await new Promise((resolve, reject) => {
              if (signal?.aborted) { reject(signal.reason); return; }
              const abortHold = () => { signal?.removeEventListener('abort', abortHold); reject(signal.reason); };
              metrics.release = () => { signal?.removeEventListener('abort', abortHold); resolve(); };
              signal?.addEventListener('abort', abortHold, { once: true });
            }); } finally { metrics.held = false; metrics.release = undefined; }
          }
          const result = await read();
          if (result.done) close();
          else if (finite) metrics.finite.bytes += result.value.byteLength;
          return result;
        } catch (error) { close(); throw error; }
      });
      Reflect.set(reader, 'cancel', async (reason) => { try { return await cancel(reason); } finally { close(); } });
      return reader;
    });
    return response;
  } catch(error) { close(); throw error; }
}, { preconnect: originalFetch.preconnect });
`;

const revealCostInstrumentation = `
(() => {
  const metrics = globalThis.multiRevealCosts = {};
  const record = (name, start) => {
    const elapsed = performance.now() - start;
    const row = metrics[name] ??= { calls: 0, totalMs: 0, maximumMs: 0 };
    row.calls++; row.totalMs += elapsed; row.maximumMs = Math.max(row.maximumMs, elapsed);
  };
  const wrap = (host, name, label) => {
    const original = host[name];
    host[name] = function(...args) {
      const start = performance.now();
      try { return Reflect.apply(original, this, args); }
      finally { record(label, start); }
    };
  };
  wrap(CharacterData.prototype, 'appendData', 'appendData');
  const originalComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = function(...args) {
    const start = performance.now();
    const style = Reflect.apply(originalComputedStyle, this, args);
    record('computedStyle', start);
    return new Proxy(style, { get(target, key) {
      const start = performance.now();
      const value = Reflect.get(target, key, target);
      record('computedProperty.' + String(key), start);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  wrap(Element.prototype, 'animate', 'animate');
  wrap(Animation.prototype, 'cancel', 'cancel');
  wrap(Element.prototype, 'closest', 'closest');
  wrap(globalThis, 'matchMedia', 'matchMedia');
  wrap(CSSStyleDeclaration.prototype, 'setProperty', 'styleSet');
  wrap(CSSStyleDeclaration.prototype, 'removeProperty', 'styleRemove');
  const OriginalHighlight = Highlight;
  globalThis.Highlight = class extends OriginalHighlight {
    constructor(...ranges) { const start = performance.now(); super(...ranges); record('highlightConstructor', start); }
  };
  const segments = new Intl.Segmenter().segment('x');
  wrap(Intl.Segmenter.prototype, 'segment', 'segment');
  wrap(Object.getPrototypeOf(segments), 'containing', 'containing');
  wrap(Object.getPrototypeOf(segments[Symbol.iterator]()), 'next', 'segmentNext');
  wrap(CSS.highlights, 'set', 'highlightSet');
  wrap(CSS.highlights, 'delete', 'highlightDelete');
  const OriginalStaticRange = StaticRange;
  globalThis.StaticRange = class extends OriginalStaticRange {
    constructor(init) { const start = performance.now(); super(init); record('staticRange', start); }
  };
  const textContent = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', { ...textContent, set(value) {
    if (this.nodeType !== 1 || this.tagName !== 'STYLE' || !String(value).startsWith('::highlight(kite-reveal'))
      return Reflect.apply(textContent.set, this, [value]);
    const start = performance.now();
    try { return Reflect.apply(textContent.set, this, [value]); }
    finally { record('revealStyleText', start); }
  } });
})();
`;

test('detached stream accounting checks the original child Run and excludes only its unique paragraphs', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM();
  try {
    const child = streamOwner('CHILD_1_2', {
      id: 'run',
      originStoreId: 'store',
      sessionId: 'child',
      originCommandId: 'child-start-job',
    });
    const node = dom.window.document.createElement('div');
    node.className = 'conversation-cache-container';
    node.innerHTML =
      '<article class="message assistant"><div class="typeset"><p>CHILD_1_2_TICK_1</p><p>Other text</p></div></article>';
    const measure = (...nodes: HTMLDivElement[]) =>
      countDetachedStreamNodes(readStreamCaches.call(nodes, [child]));
    const row = node.querySelector('article')!;
    expect(() => measure(node)).toThrow('foreign tick');
    row.dataset.conversationEntryKey = child.submission;
    expect(measure(node)).toBe(2);
    row.dataset.conversationEntryKey = child.turn;
    expect(measure(node)).toBe(2);
    expect(() => measure(node, node)).toThrow('one body tree');
    dom.window.document.body.append(node);
    expect(measure(node)).toBe(0);
    node.remove();
    const other = node.querySelector('p:last-child')!;
    const gap = dom.window.document.createTextNode('\n');
    other.before(gap);
    expect(measure(node)).toBe(2);
    other.textContent = 'CHILD_1_2_TICK_2';
    expect(measure(node)).toBe(5);
    gap.nodeValue = 'unrelated';
    expect(measure(node)).toBe(4);
    other.textContent = 'ROOT_1_TICK_1';
    expect(() => measure(node)).toThrow('foreign tick');
    other.textContent = 'CHILD_1_2_TICK_1';
    expect(() => measure(node)).toThrow('duplicated');
  } finally {
    dom.window.close();
  }
});

const scenarios = [
  {
    name: workerProbeOnly
      ? 'ordinary Native packaged Markdown Worker asset probe'
      : `ordinary Native ${mixedShell ? 'mixed real Shell and Model load' : 'Model load'} switches among four live roots and twelve live children without replay, scope leakage or growing readers`,
    switching: false,
  },
];
if (!workerProbeOnly && !mixedShell && process.env.KITE_NATIVE_MULTI_PROFILE !== '1')
  scenarios.push({
    name: 'ordinary Native switches between two streaming sessions and a static history',
    switching: true,
  });

test.skipIf(process.platform !== 'darwin').each(scenarios)(
  '$name',
  async ({ switching }) => {
    const root = realpathSync(temporaryDirectory('kite-native-multi-stream-'));
    let switchDirectory: string | undefined;
    if (switching) {
      const cache = resolve(import.meta.dir, '../../../../.cache');
      mkdirSync(cache, { recursive: true });
      switchDirectory = mkdtempSync(join(cache, 'native-live-switch-'));
    }
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
    const memoryDirectory = memoryTag
      ? resolve(
          import.meta.dir,
          '../../../../.cache/native-session-stream-evidence',
          `memory-${Date.now()}-${memoryTag}`,
        )
      : undefined;
    const memoryCensus = memoryDirectory
      ? new NativeMemoryCensus({
          databasePath: profile.databasePath,
          evidenceDir: memoryDirectory,
        })
      : undefined;
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    if (switching)
      for (const id of [0, 1])
        writeFileSync(join(workspace, `ROOT_${id}-record.txt`), `ROOT_${id}_TOOL_OK\n`);
    const shell = mixedShell ? writeMixedShellScript(workspace) : undefined;
    const shellOptions = shell
      ? mixedShellConfiguration(profile, await buildMixedShellSupervisor(root))
      : undefined;
    const configuration = ownedUserConfiguration(root);
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Multi-session streams',
      rootUri: pathToFileURL(workspace).href,
    });
    for (let index = 0; index < (switching ? 3 : 4); index++)
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: `create-root-${index}`,
        sessionId: `root-${index}`,
        workspaceId: 'w',
        title: `Live Root ${index}`,
      });
    await store.close();
    const streams = new Map<
      string,
      { controller: ReadableStreamDefaultController<Uint8Array>; tick: number }
    >();
    const calls: string[] = [],
      aborted: string[] = [];
    let releaseToolCalls: (() => void) | undefined;
    let finishing = false,
      shellProcessesCaptured = false;
    const frame = (delta: unknown, reason: string | null = null) =>
      `data: ${JSON.stringify({ id: 'multi-stream', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
    const encode = (value: string) => new TextEncoder().encode(value);
    const finishStreams = (only?: string) => {
      for (const [marker, stream] of streams) {
        if (only && only !== marker) continue;
        try {
          stream.controller.enqueue(
            encode(`${frame({ content: `\n${marker}_DONE` }, 'stop')}data: [DONE]\n\n`),
          );
          stream.controller.close();
        } catch {}
        streams.delete(marker);
      }
    };
    const timer = setInterval(() => {
      for (const [marker, stream] of streams) {
        try {
          const tick = ++stream.tick;
          stream.controller.enqueue(
            encode(
              frame({
                content: switching
                  ? liveSwitchDelta(marker, tick)
                  : `\n\n${marker}_TICK_${tick}\n\n`,
              }),
            ),
          );
        } catch {
          streams.delete(marker);
        }
      }
    }, 700);
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/gpu-memory-census' && memoryCensus) {
          const input = (await request.json()) as { stage: string; pid: number };
          try {
            return Response.json(await memoryCensus.collectGpu(input.stage, input.pid));
          } catch (cause) {
            return Response.json({ status: 'unknown', error: String(cause) }, { status: 500 });
          }
        }
        if (url.pathname === '/memory-census' && memoryCensus) {
          const input = (await request.json()) as {
            servicePid: number;
            electronPid: number;
            stage: string;
            physical: boolean;
          };
          const shells = Array.from({ length: 4 }, (_, index) => [
            `ROOT_${index}`,
            ...Array.from({ length: 3 }, (_, child) => `CHILD_${index}_${child}`),
          ])
            .flat()
            .map((label) => JSON.parse(readFileSync(shell!.ledgerPath(label), 'utf8')));
          try {
            return Response.json(await memoryCensus.collect({ ...input, shells }));
          } catch (cause) {
            return Response.json({ status: 'unknown', error: String(cause) }, { status: 500 });
          }
        }
        if (url.pathname === '/status') {
          const shells = shell
            ? Array.from({ length: 4 }, (_, index) => [
                `ROOT_${index}`,
                ...Array.from({ length: 3 }, (_, child) => `CHILD_${index}_${child}`),
              ])
                .flat()
                .flatMap((label) => {
                  try {
                    return [JSON.parse(readFileSync(shell.ledgerPath(label), 'utf8'))];
                  } catch {
                    return [];
                  }
                })
            : [];
          if (shells.length === 16 && !shellProcessesCaptured) {
            // One full launch receipt, outside navigation/cancellation timing.
            // Reading a 16-broker tree is test metadata work, not a Job timeout.
            owner?.capture(performance.now() + 3000);
            shellProcessesCaptured = true;
          }
          return Response.json({
            calls,
            active: [...streams].map(([marker, stream]) => ({ marker, tick: stream.tick })),
            aborted,
            shells,
          });
        }
        if (switching && url.pathname === '/continue-tools') {
          if (!releaseToolCalls) return new Response('inactive', { status: 409 });
          releaseToolCalls();
          releaseToolCalls = undefined;
          return new Response('ok');
        }
        if (switching && url.pathname === '/more-reasoning') {
          const stream = streams.get('ROOT_0');
          if (!stream) return new Response('inactive', { status: 409 });
          stream.controller.enqueue(
            encode(frame({ reasoning_content: '\n\nROOT_0_THOUGHT_MORE' })),
          );
          return new Response('ok');
        }
        if (url.pathname === '/finish') {
          const marker = url.searchParams.get('marker');
          if (switching && marker) {
            const stream = streams.get(marker);
            if (!stream) return new Response('inactive', { status: 409 });
            finishStreams(marker);
            return Response.json({ marker, tick: stream.tick });
          }
          if (shell) writeFileSync(shell.finishPath, 'finish');
          finishing = true;
          finishStreams();
          return new Response('ok');
        }
        const body = (await request.json()) as { messages: { role: string; content: unknown }[] };
        if (calls.length === 0) owner?.capture();
        const rootTasks = Array.from({ length: 4 }, (_, index) => ({
          source: `MULTI_ROOT_${index}`.replaceAll('_', '\\_'),
          original: `ROOT_${index}`,
        }));
        const childTasks = Array.from({ length: 4 }, (_, index) =>
          Array.from({ length: 3 }, (_, child) => ({
            source: `MULTI_CHILD_${index}_${child}`,
            original: `CHILD_${index}_${child}`,
          })),
        ).flat();
        const originalTasks = [...rootTasks, ...childTasks];
        const input = [...body.messages]
          .reverse()
          .find(
            (row) =>
              row.role === 'user' &&
              typeof row.content === 'string' &&
              originalTasks.some(
                (task) =>
                  task.source === row.content || task.source.replaceAll('\\', '') === row.content,
              ),
          );
        const original =
          originalTasks.find(
            (task) =>
              task.source === input?.content || task.source.replaceAll('\\', '') === input?.content,
          )?.original ?? '';
        if (!/^(ROOT_\d|CHILD_\d_\d)$/.test(original)) throw Error('provider_marker_missing');
        const tools = body.messages.filter((row) => row.role === 'tool').length;
        calls.push(`${original}:${tools ? 'after-tools' : 'initial'}`);
        if (finishing || (switching && original === 'ROOT_2'))
          return new Response(
            `${frame({ content: `${original}_FINAL` })}${frame({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        if (switching && !tools) {
          const toolCalls = ['record', 'missing'].map((file, index) => ({
            index,
            id: `${original}-read-${index}`,
            type: 'function',
            function: {
              name: 'read_file',
              arguments: JSON.stringify({ path: `${original}-${file}.txt` }),
            },
          }));
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  encode(frame({ reasoning_content: `${original}_THOUGHT_INITIAL` })),
                );
                const sendTools = () => {
                  controller.enqueue(
                    encode(`${frame({ tool_calls: toolCalls }, 'tool_calls')}data: [DONE]\n\n`),
                  );
                  controller.close();
                };
                if (original === 'ROOT_1') releaseToolCalls = sendTools;
                else sendTools();
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        if (
          switching &&
          (tools !== 2 ||
            !body.messages.some(
              (row) => row.role === 'tool' && String(row.content).includes(`${original}_TOOL_OK`),
            ))
        )
          throw Error(`missing original tool receipts for ${original}`);
        if (!switching && !tools && (original.startsWith('ROOT_') || shell)) {
          const rootIndex = Number(original.slice(5));
          const delta = {
            tool_calls: [
              ...(shell
                ? [
                    {
                      index: 0,
                      id: `${original}-shell`,
                      type: 'function',
                      function: {
                        name: 'exec_command',
                        arguments: JSON.stringify({
                          cmd: shell.shellCommand(original),
                          background: true,
                          wait_ms: 0,
                        }),
                      },
                    },
                  ]
                : []),
              ...Array.from({ length: original.startsWith('ROOT_') ? 3 : 0 }, (_, index) => ({
                index: index + (shell ? 1 : 0),
                id: `root-${rootIndex}-task-${index}`,
                type: 'function',
                function: {
                  name: 'spawn_agent',
                  arguments: JSON.stringify({
                    message: `MULTI_CHILD_${rootIndex}_${index}`,
                    task_name: `child-${index}`,
                  }),
                },
              })),
            ],
          };
          return new Response(`${frame(delta)}${frame({}, 'tool_calls')}data: [DONE]\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        const padding = original.startsWith('ROOT_')
          ? 'Parent streaming sentence. '.repeat(35)
          : `${'Child streaming paragraph 中文🙂 '.repeat(120)}\n\n`.repeat(28);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streams.set(original, { controller, tick: 0 });
              if (switching)
                controller.enqueue(
                  encode(frame({ reasoning_content: `${original}_THOUGHT_LIVE` })),
                );
              controller.enqueue(
                encode(
                  frame({
                    content: switching
                      ? liveSwitchReply(original)
                      : `# ${original}\n\n${padding}\n\n${original}_INITIAL_TAIL`,
                  }),
                ),
              );
            },
            cancel() {
              streams.delete(original);
              aborted.push(original);
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let owner: NativeOwnedProcesses | undefined;
    let succeeded = false;
    try {
      writeFileSync(
        configuration.path,
        JSON.stringify({
          modelId: 'fixture',
          // All four roots share the Service's child slots. Keep three live children per root.
          ...(!switching && !workerProbeOnly ? { maxSubagents: 12 } : {}),
          models: [
            {
              id: 'fixture',
              provider: 'compatible',
              model: 'fixture',
              baseURL: `${provider.url.href}v1`,
              // This streaming Provider does not implement the summary algorithm.
              modelCapabilities: { contextWindowTokens: 1_000_000 },
            },
          ],
          tools: switching
            ? [{ id: 'files.read', definitionVersion: '5' }]
            : ['task.spawn', ...(shell ? ['shell.execute', 'shell.read', 'shell.stop'] : [])].map(
                (id) => ({ id, definitionVersion: '1' }),
              ),
        }),
      );
      const serviceOutdir = join(root, 'apps/service/dist');
      mkdirSync(serviceOutdir, { recursive: true });
      directoryLink(
        resolve(import.meta.dir, '../../../service/node_modules'),
        join(root, 'apps/service/node_modules'),
      );
      const serviceEntrypoint = join(serviceOutdir, 'service.js'),
        bunExecutable = realpathSync(process.execPath);
      const serviceSource = join(root, 'multi-service.ts');
      writeFileSync(
        serviceSource,
        shellOptions
          ? `import { runServiceProcess } from ${JSON.stringify(resolve(import.meta.dir, '../../../service/src/main.ts'))};
import { createDefaultProcessConfiguration } from ${JSON.stringify(resolve(import.meta.dir, '../../../service/src/configuration.ts'))};
import { selectProfile } from '@kite-ai/agent/profile';
await runServiceProcess({ configure: (startup, host) => ({ ...createDefaultProcessConfiguration({ ordinaryHostTools: true, profile: selectProfile(startup.profile), observerSubjectId: host.subjectId, hostConfiguration: startup.hostConfiguration, shell: ${JSON.stringify(shellOptions)} }), modelConcurrency: 16, processConcurrency: 16 }) });`
          : switching
            ? `import { runServiceProcess } from ${JSON.stringify(resolve(import.meta.dir, '../../../service/src/main.ts'))}; await runServiceProcess();`
            : `import { runServiceProcess } from ${JSON.stringify(resolve(import.meta.dir, '../../../service/src/main.ts'))}; await runServiceProcess({ decorateConfiguration: configuration => ({ ...configuration, modelConcurrency: 16 }) });`,
      );
      const built = await Bun.build({
        entrypoints: [serviceSource],
        target: 'bun',
        format: 'esm',
        packages: 'external',
        outdir: serviceOutdir,
        naming: 'service.js',
      });
      expect(built.success).toBe(true);
      const outdir = join(root, 'app');
      // Bun's test runner sets NODE_ENV=test. Qualify the production React
      // renderer explicitly; diagnostics remain build-time false throughout.
      const previousNodeEnvironment = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await buildNativeDesktop(
          {
            serviceEntrypoint,
            bunExecutable,
            serviceSha256: createHash('sha256')
              .update(readFileSync(serviceEntrypoint))
              .digest('hex'),
            bunSha256: createHash('sha256').update(readFileSync(bunExecutable)).digest('hex'),
            buildId: 'native-multi-session-stream-fixture',
            apiMajor: 1,
            requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
            profile: { dataRoot: profile.dataRoot, profile: profile.profile },
          },
          outdir,
        );
      } finally {
        if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnvironment;
      }
      // External test instrumentation precedes the real Main entry, so its one global
      // observe is measured from admission. It adds no UI, IPC or business authority.
      const mainPath = join(outdir, 'main.cjs');
      writeFileSync(join(outdir, 'runtime-main.cjs'), readFileSync(mainPath));
      writeFileSync(mainPath, `${mainInstrumentation}\nrequire('./runtime-main.cjs');\n`);
      if (process.env.KITE_NATIVE_MULTI_PROFILE === '1') {
        const rendererPath = join(outdir, 'renderer.js');
        writeFileSync(rendererPath, revealCostInstrumentation + readFileSync(rendererPath, 'utf8'));
      }
      const driverPath = await buildNativeDriver(
        root,
        'native-multi-session-stream-electron.fixture.ts',
      );
      directoryLink(
        resolve(import.meta.dir, '../../../../node_modules'),
        join(root, 'node_modules'),
      );
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          driverPath,
          outdir,
          root,
          require('electron') as string,
          provider.url.href.replace(/\/$/, ''),
          workerProbeOnly
            ? 'worker-probe'
            : process.env.KITE_NATIVE_MULTI_PROFILE === '1'
              ? 'profile'
              : 'normal',
          switching ? 'switching' : mixedShell ? 'mixed' : 'model',
          memoryDirectory ?? '',
          switchDirectory ?? '',
        ],
        {
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        },
      );
      owner = new NativeOwnedProcesses({
        pid: driver.pid,
        nodeExecutable: realpathSync(Bun.which('node')!),
        driverPath,
        root,
      });
      const retain = (stream: ReadableStream<Uint8Array>, path: string) =>
        new Response(
          stream.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                appendFileSync(path, chunk);
                controller.enqueue(chunk);
              },
            }),
          ),
        ).text();
      const stdout = retain(driver.stdout, join(root, 'driver.stdout.log')),
        stderr = retain(driver.stderr, join(root, 'driver.stderr.log'));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exit = await Promise.race([
        driver.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('multi_stream_driver_timeout')), 160000);
        }),
      ]).finally(() => clearTimeout(timer));
      const output = await stdout,
        errors = await stderr;
      writeFileSync(join(root, 'driver.stdout.log'), output);
      writeFileSync(join(root, 'driver.stderr.log'), errors);
      if (exit !== 0) console.error(errors.slice(-8000), output.slice(-3000), root);
      expect(exit).toBe(0);
      if (memoryCensus) await memoryCensus.assertExited();
      console.log(output.trim());
      succeeded = true;
    } finally {
      clearInterval(timer);
      finishStreams();
      provider.stop(true);
      owner?.capture();
      driver?.kill('SIGKILL');
      if (driver) await driver.exited;
      await owner?.settle(succeeded);
      if (owner?.confirmed && succeeded) rmSync(root, { recursive: true, force: true });
      else
        console.error(
          'native_multi_stream_evidence_retained',
          root,
          owner?.metadata,
          owner?.errors,
        );
    }
    expect(owner?.confirmed).toBe(true);
    expect(owner?.errors).toHaveLength(0);
  },
  190000,
);
