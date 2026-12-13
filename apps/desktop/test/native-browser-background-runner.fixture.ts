import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { accessSync, constants, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentBrowserExecutableAsset } from '@kite-ai/agent/browser';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  buildBrowserScriptFixtureService,
  buildDevelopmentService,
} from '../../../scripts/development/desktop-reload';
import { directoryLink, temporaryDirectory } from '../../../tests/fixtures/test-filesystem';
import { ownedUserConfiguration } from '../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../scripts/build-native';
import { prepareMacosElectronRuntime } from '../scripts/macos-electron-runtime';
import { browserTaskPage } from './native-browser-task-page.fixture';
import { NativeOwnedProcesses } from './native-owned-processes.fixture';

type ScriptScenario = {
  page: string;
  model(input: {
    origin: string;
    messages: { role: string; content: unknown }[];
    requests: string[];
    call: (index: number, name: string, args: Record<string, string>) => Response;
    response: (delta: Record<string, unknown>, reason: 'stop') => Response;
    later: Promise<void>;
  }): Promise<Response>;
};

type CodexScenario = {
  codexHome: string;
  configuration: Record<string, unknown>;
  secondPage: string;
};

/** Shared isolated profile. Only the dedicated Codex entry supplies a live provider. */
export async function runNativeBrowserFixture(scenario?: ScriptScenario | CodexScenario) {
  const live = scenario && 'codexHome' in scenario ? scenario : undefined;
  const script = scenario && 'model' in scenario ? scenario : undefined;
  assert.ok(process.platform === 'darwin' && process.arch === 'arm64', 'requires macOS arm64');
  const root = realpathSync(temporaryDirectory('kite-native-browser-background-'));
  console.log('browser_background_evidence_root', root);
  if (!scenario) accessSync(agentBrowserExecutableAsset(), constants.X_OK);
  const ownerPackage = resolve(import.meta.dir, '../package.json');
  const require = createRequire(ownerPackage);
  const runtime = prepareMacosElectronRuntime({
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
  try {
    const { storeId } = await store.getMetadata();
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      name: 'Owned browser acceptance',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const [id, title] of [
      ['browser-a', 'Browser A'],
      ['browser-b', 'Browser B'],
    ] as const)
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: `create-${id}`,
        workspaceId: 'workspace',
        sessionId: id,
        title,
      });
  } finally {
    await store.close();
  }
  const db = new Database(profile.databasePath, { readonly: true });
  const requests: string[] = [];
  const effects: { at: number; receipt: string }[] = [];
  let release!: () => void;
  const later = new Promise<void>((resolve) => {
    release = resolve;
  });
  const response = (
    delta: Record<string, unknown>,
    reason: 'tool_calls' | 'stop',
    thought?: string,
  ) => {
    const frame = (value: Record<string, unknown>, finish: string | null) =>
      `data: ${JSON.stringify({
        id: 'owned-browser-acceptance',
        object: 'chat.completion.chunk',
        model: 'fixture',
        choices: [{ index: 0, delta: value, finish_reason: finish }],
      })}\n\n`;
    const preceding = thought ? frame({ reasoning_content: thought }, null) : '';
    return new Response(`${preceding}${frame(delta, null)}${frame({}, reason)}data: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const call = (index: number, name: string, args: Record<string, string>) =>
    response(
      {
        tool_calls: [
          {
            index: 0,
            id: `owned-browser-call-${index}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      'tool_calls',
      index >= 2 && index <= 4 ? `测试步骤 ${index - 1}` : undefined,
    );
  let showRoute!: () => void;
  const routeRequested = new Promise<void>((resolve) => {
    showRoute = resolve;
  });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname, origin } = new URL(request.url);
      if (pathname === '/icon.svg')
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="4" fill="#245c54"/></svg>',
          {
            headers: { 'content-type': 'image/svg+xml' },
          },
        );
      if (live && request.method === 'GET' && ['/page', '/park'].includes(pathname)) {
        requests.push(pathname);
        return new Response(pathname === '/page' ? browserTaskPage : live.secondPage, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (
        script &&
        request.method === 'GET' &&
        ['/query', '/park', '/ambiguous', '/pending'].includes(pathname)
      ) {
        requests.push(pathname);
        return new Response(pathname === '/park' ? browserTaskPage : script.page, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (pathname === '/page' && request.method === 'GET')
        return new Response(browserTaskPage, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      if (pathname === '/effect' && request.method === 'POST') {
        if (script) {
          const receipt = await request.text();
          effects.push({ at: Date.now(), receipt });
          await routeRequested;
          return new Response(`查询成功 · ${receipt} · 西湖环线`);
        }
        effects.push({ at: Date.now(), receipt: 'marked' });
        return new Response(null, { status: 204 });
      }
      if (pathname === '/show-route' && request.method === 'POST') {
        showRoute();
        return new Response(null, { status: 204 });
      }
      if (pathname === '/release' && request.method === 'POST') {
        release();
        return new Response(null, { status: 204 });
      }
      if (pathname === '/facts' && request.method === 'GET')
        return Response.json({
          effects,
          requests,
          ...(scenario
            ? {
                children: db
                  .query(
                    "SELECT adapter_id AS id, state FROM execution WHERE session_id='browser-a' AND parent_execution_id IS NOT NULL AND adapter_id LIKE 'browser.%' ORDER BY rowid",
                  )
                  .all(),
              }
            : {}),
          runs: db
            .query(`
            SELECT r.id, r.status, e.cursor AS completedCursor
            FROM run r LEFT JOIN change_event e
              ON e.object_id = r.id AND e.scope_session_id = r.session_id AND e.type = 'run.finished'
            WHERE r.session_id = 'browser-a' ORDER BY r.rowid`)
            .all(),
          tools: db
            .query(`
            SELECT adapter_id AS adapterId, state, completed_cursor AS completedCursor
            FROM execution WHERE session_id = 'browser-a' AND parent_execution_id IS NULL
              AND adapter_id IN ('browser.structured.navigate', 'browser.structured.click', 'browser.execute', 'files.read')
            ORDER BY completed_cursor`)
            .all(),
        });
      if (live || pathname !== '/v1/chat/completions' || request.method !== 'POST')
        return new Response(null, { status: 404 });
      const body = (await request.json()) as {
        messages: { role: string; content: unknown }[];
        tools?: { function?: { name?: string } }[];
      };
      if (!body.tools?.length) return response({ content: 'Browser acceptance' }, 'stop');
      if (!body.tools.some((tool) => tool.function?.name === 'browser_execute'))
        throw Error('model_browser_execute_unavailable');
      if (script) {
        const catalog = body.tools
          .map((t) => t.function?.name)
          .filter((name) => name?.startsWith('browser_'));
        assert.deepEqual(catalog, ['browser_execute']);
        return script.model({ origin, messages: body.messages, requests, call, response, later });
      }
      if (
        !body.messages.some(
          (row) =>
            row.role === 'user' && String(row.content).includes('BROWSER_BACKGROUND_ACCEPTANCE'),
        )
      )
        throw Error('unexpected_model_input');
      const history = body.messages.filter((row) => row.role === 'tool');
      if (!history.length) {
        requests.push('read-plan');
        return call(0, 'read_file', { path: '出发计划.txt' });
      }
      if (!String(history[0]!.content).includes('先看路线')) throw Error('plan_not_read');
      const receipts = history.slice(1);
      if (!receipts.length) {
        requests.push('initial-tool');
        return call(1, 'browser_navigate', { url: `${origin}/page` });
      }
      if (receipts.length < 3) {
        const opening = receipts.length === 1;
        const observed = JSON.parse(String(receipts.at(-1)!.content)) as {
          elements: { name: string; ref: string }[];
        };
        const target = observed.elements.find(
          (element) => element.name === (opening ? '查看路线' : '收藏行程'),
        );
        if (!target) throw Error('local_marker_not_observed');
        requests.push(opening ? 'preview-gated' : 'later-tool-gated');
        await (opening ? routeRequested : later);
        return call(opening ? 2 : 3, 'browser_click', { target: target.ref });
      }
      if (receipts.length === 3) {
        requests.push('verify-background');
        return call(4, 'browser_execute', {
          description: '核对行程收藏状态',
          code: `var active = (await browser.pages()).filter(item => !item.bindingRequired && item.url === ${JSON.stringify(`${origin}/page`)});
if (active.length !== 1) throw Error('original_page_not_observed');
var page = browser.page(active[0].id);
await page.wait('已收藏', 5000);
var verified = await page.snapshot();
if (!verified.snapshot.includes('已收藏')) throw Error('local_marker_not_verified');
console.log('MARKER_VERIFIED');`,
        });
      }
      if (!String(receipts[3]!.content).includes('MARKER_VERIFIED'))
        throw Error(
          `later_browser_tool_unconfirmed: ${String(receipts.at(-1)?.content).slice(0, 700)}`,
        );
      if (receipts.length === 4) {
        requests.push('read-notes');
        return call(5, 'read_file', { path: '行程备注.txt' });
      }
      if (receipts.length !== 5 || !String(receipts[4]!.content).includes('确认已收藏'))
        throw Error('notes_not_read');
      requests.push('final');
      return response({ content: 'BACKGROUND MARKER COMPLETE' }, 'stop');
    },
    error(error) {
      console.error('browser_background_provider_failure', error.message);
      return new Response('owned fixture provider failed', { status: 400 });
    },
  });
  let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  let processOwner: NativeOwnedProcesses | undefined;
  let completed = false,
    failure: unknown;
  try {
    writeFileSync(
      config.path,
      JSON.stringify(
        live?.configuration ?? {
          modelId: 'fixture',
          models: [
            {
              id: 'fixture',
              provider: 'compatible',
              model: 'fixture',
              baseURL: `${server.url.origin}/v1`,
              modelCapabilities: { contextWindowTokens: 1_000_000 },
            },
          ],
        },
      ),
      { mode: 0o600, flag: 'wx' },
    );
    const repository = resolve(import.meta.dir, '../../..');
    directoryLink(join(repository, 'node_modules'), join(root, 'node_modules'));
    const service = await (scenario ? buildBrowserScriptFixtureService : buildDevelopmentService)(
      repository,
      root,
    );
    assert.equal(existsSync(join(root, 'services', service.id, 'agent-browser')), !scenario);
    const serviceEntrypoint = join(root, 'services', service.id, 'main.js');
    const outdir = join(root, 'app');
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
        buildId: scenario ? 'native-browser-script-fixture' : 'native-browser-background-fixture',
        apiMajor: 1,
        requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
        profile: { dataRoot: profile.dataRoot, profile: profile.profile },
      },
      outdir,
      { macosResize: runtime.resize },
    );
    const driverPath = join(root, 'driver.mjs');
    const built = await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          scenario
            ? 'native-browser-script-driver.fixture.ts'
            : 'native-browser-background-driver.fixture.ts',
        ),
      ],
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
        runtime.executable,
        ownerPackage,
        server.url.origin,
        ...(live ? ['codex'] : []),
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        stdin: 'ignore',
        env: {
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
          ...(live ? { CODEX_HOME: live.codexHome } : {}),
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
        showRoute();
        release();
        driver!.kill('SIGKILL');
      },
      live ? 240000 : 75000,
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
    showRoute();
    release();
    if (driver?.exitCode === null) {
      processOwner?.capture();
      driver.kill('SIGKILL');
      await driver.exited;
    }
    server.stop(true);
    db.close();
    await processOwner?.settle(completed);
  }
  if (driver && (!processOwner?.confirmed || processOwner.errors.length))
    throw new AggregateError(
      [...(failure === undefined ? [] : [failure]), ...(processOwner?.errors ?? [])],
      'browser_background_cleanup_unconfirmed',
    );
  if (failure !== undefined) throw failure;
}
if (import.meta.main) await runNativeBrowserFixture();
