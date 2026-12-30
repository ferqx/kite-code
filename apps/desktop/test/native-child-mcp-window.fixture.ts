import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { initializeLivePermissionFixture } from '../../service/test/fixtures/live-permission-fixture';
import {
  localModelConfiguration,
  userConfigurationPath,
} from '../../service/test/fixtures/user-configuration-fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { withStoppedNativeStore } from './native-stopped-store.fixture';

// Run with a verified native candidate and an isolated home. The optional
// crash mode terminates only the synthetic STDIO server after its receipt.
const crash = process.argv[3] === 'crash';
const operation = crash ? 'save_draft' : 'lookup';
const candidate = realpathSync(process.argv[2]!);
const bundle = verifyNativeRuntimeBundle(candidate);
const dir = resolve('dist/acceptance');
mkdirSync(dir, { recursive: true });
const home = mkdtempSync(join(dir, 'mcp-desktop-'));
console.log('evidence', home);
const workspace = join(home, 'workspace');
mkdirSync(workspace);
const profile = selectProfile({
  dataRoot: join(home, '.kite-code/unified-agent'),
  profile: 'default',
});
const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
const runtime = createRuntime({
  store,
  permissions: {
    async authorize() {
      return { allowed: false, reason: 'seed_only', revision: 'fixture' };
    },
  },
});
const base = {
  expectedStoreId: (await store.getMetadata()).storeId,
  subjectId: 'local-user',
  sessionId: 'audit',
};
const title = 'MCP audit';
try {
  await runtime.createWorkspace({
    expectedStoreId: base.expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(workspace).href,
    name: 'Test workspace',
  });
  await runtime.createSession({ ...base, commandId: 'create', workspaceId: 'w', title });
  await initializeLivePermissionFixture({
    ...base,
    profile,
    runtime,
    workspaceId: 'w',
    mode: 'accept_edits',
    trusted: true,
  });
} finally {
  await runtime.close();
}
const ledger = join(home, 'stdio.log');
const rpc = () => (existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n') : []);
const script = join(home, 'lookup.mjs');
writeFileSync(
  script,
  `import {appendFileSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
for await (const line of createInterface({input:process.stdin})){
const {method,id}=JSON.parse(line);if(id===undefined)continue;
appendFileSync(process.argv[2],method+'\\n');
if(${crash} && method==='tools/call' && readFileSync(process.argv[2],'utf8').split('tools/call').length===3)process.exit(71);
const result=method==='server/discover'?{supportedVersions:['2026-07-28'],serverInfo:{name:'owned',version:'1'},capabilities:{tools:{}}}:method==='tools/list'?{tools:[{name:'${operation}',description:'${crash ? 'Save a local test draft' : 'Read a public book'}',annotations:{readOnlyHint:${!crash},openWorldHint:false},inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false}}]}:{content:[{type:'text',text:'book found'}]};
console.log(JSON.stringify({jsonrpc:'2.0',id,result:{resultType:'complete',ttlMs:0,cacheScope:'private',...result}}));
}`,
);
const assignment = crash ? 'Save a local draft in owned' : 'Read a public book from owned';
let calls = 0,
  main = 0,
  child = 0;
const ready = Promise.withResolvers<void>();
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    const { messages, tools } = (await req.json()) as {
      tools?: { function: { name: string } }[];
      messages: { role: string; content: unknown }[];
    };
    const delegated = messages.some(
      (m) =>
        m.role === 'user' &&
        JSON.stringify(m.content).includes(assignment) &&
        !JSON.stringify(m.content).includes('Check books'),
    );
    const step = delegated ? child++ : main++;
    const n = ++calls;
    if (n === 1) await ready.promise;
    const call = (name: string, input: unknown) => ({
      tool_calls: [
        {
          index: 0,
          id: 'call-' + n,
          type: 'function',
          function: { name, arguments: JSON.stringify(input) },
        },
      ],
    });
    const tool = JSON.stringify(tools ?? []).match(
      new RegExp('mcp_mcp_[a-z0-9_]+' + '_' + operation + '_[a-f0-9]{8}'),
    )?.[0];
    const delta = !delegated
      ? step === 0
        ? call('search_tools', { server_name: 'owned', query: operation })
        : step === 1 && tool
          ? call(tool, { query: 'book' })
          : step === 2
            ? call('spawn_agent', { message: assignment, task_name: 'Books' })
            : { content: 'DELEGATED' }
      : step === 0
        ? call('search_tools', { server_name: 'owned', query: operation })
        : step <= (crash ? 1 : 2) && tool
          ? call(tool, { query: 'book' })
          : { content: 'READ DONE' };
    console.log('model', n, delegated, step, tool ?? '-', rpc());
    const frame = (d: unknown, finishReason: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'output-' + n,
        object: 'chat.completion.chunk',
        model: 'fixed',
        choices: [{ index: 0, delta: d, finish_reason: finishReason }],
      }) +
      '\n\n';
    return new Response(
      frame(delta, null) +
        frame({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  },
});
const cfg = userConfigurationPath(home);
writeFileSync(
  cfg,
  JSON.stringify(localModelConfiguration(provider.url.href + 'v1', { id: 'fixed' })),
);
writeFileSync(
  join(home, '.kite-code/mcp.json'),
  JSON.stringify({
    mcpServers: {
      owned: { type: 'stdio', command: realpathSync(Bun.which('node')!), args: [script, ledger] },
    },
  }),
);
let answers = 0;
const expectedSteps = crash ? 3 : 4;
const expectedCards = crash ? 6 : 7;
const seen = new Set<string>();
let completed: { calls: number; wire: string[] } | undefined;
try {
  for (const cold of [false, true]) {
    const app = await _electron.launch({
      executablePath: join(bundle.root, bundle.manifest.entries.electron),
      args: [join(candidate, 'app'), '--user-data-dir=' + join(home, 'electron-data')],
      cwd: home,
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin',
        LANG: 'C.UTF-8',
        ...loopbackModelEnvironment(provider.url),
      },
      chromiumSandbox: true,
      timeout: 30000,
    });
    try {
      const page = await nativeRootPage(app, 25000);
      page.setDefaultTimeout(14000);
      try {
        await selectNativeFixtureSession(page, title, base.sessionId);
        const input = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
        const region = page.getByRole('region', { name: '需要人工审批', exact: true });
        if (cold) {
          assert(completed);
          await page.getByText('DELEGATED', { exact: true }).first().waitFor();
          await page.waitForTimeout(1800);
          assert.equal(await region.count(), 0);
          assert.deepEqual({ calls, wire: rpc() }, completed);
          await page.screenshot({ path: join(home, 'cold.png') });
          continue;
        }
        await selectNativeFixtureModel(page, 'fixed');
        await input.fill('Check books using an assistant');
        await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
        await input.fill('pending draft');
        ready.resolve();
        await region.waitFor();
        const deadline = Date.now() + 45000;
        let last = '';
        while (Date.now() < deadline && child < expectedSteps) {
          await page.waitForTimeout(160);
          if (!(await region.count())) continue;
          const summary = await region.innerText();
          const cardId = await page.evaluate(async () => {
            const st = (await window.kiteNative!.request({
              method: 'state',
              generation: 1,
            })) as import('../src/native-bridge').NativeState;
            return st.selection?.interactions.find((c) => c.state === 'pending')?.id;
          });
          if (!summary || !cardId || last === cardId) continue;
          assert(!seen.has(cardId));
          seen.add(cardId);
          last = cardId;
          console.log('card', summary, rpc());
          await page.screenshot({ path: join(home, 'card-' + answers + '.png') });
          assert(!(await input.isVisible()));
          assert.equal(
            rpc().filter((m) => m === 'tools/call').length,
            answers < 3 ? 0 : answers === 6 ? 2 : 1,
          );
          if (summary.includes('lookup') && answers === 2) {
            await region.locator('[aria-label="更多批准方式"]').click();
            const item = page.getByRole('menuitem', { name: '允许后续执行', exact: true });
            await item.waitFor();
            await page.screenshot({ path: join(home, 'menu.png') });
            await item.click();
          } else if (answers === 6) {
            assert(summary.includes('lookup'));
            await region.getByRole('button', { name: '拒绝', exact: true }).click();
          } else
            await region
              .getByRole('button', { name: /^(允许一次|仅此次)$/ })
              .first()
              .click();
          answers++;
        }
        await input.waitFor({ state: 'visible' });
        await page.waitForTimeout(1500);
        assert.equal(child, expectedSteps);
        assert.equal(await region.count(), 0);
        assert.equal(await input.inputValue(), 'pending draft');
        assert.equal(answers, expectedCards);
        assert.deepEqual(rpc(), [
          'server/discover',
          'tools/list',
          'tools/call',
          'server/discover',
          'tools/list',
          'tools/call',
        ]);
        await page.screenshot({ path: join(home, 'finished.png') });
        completed = { calls, wire: rpc() };
      } catch (e) {
        console.log((await page.locator('body').innerText()).slice(-750));
        await page.screenshot({ path: join(home, 'failure.png') });
        throw e;
      }
    } finally {
      await app.close();
    }
  }
  await withStoppedNativeStore(profile, (copy) => {
    const db = new Database(copy.databasePath, { readonly: true });
    try {
      const cards = db
        .query("SELECT id FROM interaction WHERE kind='approval' AND state='answered'")
        .all() as { id: string }[];
      assert.deepEqual(new Set(cards.map((row) => row.id)), seen);
      const executions = db
        .query(
          "SELECT state,dispatched FROM execution WHERE adapter_id GLOB 'mcp.mcp-*.*' ORDER BY rowid",
        )
        .all();
      assert.deepEqual(executions, [
        { state: 'succeeded', dispatched: 1 },
        ...(crash
          ? [{ state: 'outcome_unknown', dispatched: 1 }]
          : [
              { state: 'succeeded', dispatched: 1 },
              { state: 'failed', dispatched: 0 },
            ]),
      ]);
      writeFileSync(
        join(home, 'evidence.json'),
        JSON.stringify(
          { digest: bundle.digest, operation, answers, calls, wire: rpc(), executions },
          null,
          2,
        ),
      );
    } finally {
      db.close();
    }
  });
  console.log('verified', answers, calls, rpc());
} finally {
  ready.resolve();
  provider.stop(true);
}
