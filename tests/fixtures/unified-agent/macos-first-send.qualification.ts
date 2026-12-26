import { constants, Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  nativeServiceExecutable,
  verifyNativeRuntimeBundle,
} from '@kite-ai/service/native-runtime-assets';
import { routeId } from '../../../apps/service/src/user-configuration';
import { ownedUserConfiguration } from '../../../apps/service/test/fixtures/user-configuration-fixture';
import { temporarySocketDirectory } from '../test-filesystem';

const exec = promisify(execFile);
const workspaceId = 'first-send-workspace';
const modelId = 'macos-first-send';
const legacyTitleModelId = 'macos-first-send-title';
const selectedModelId = `local:${modelId}`;
const generatedTitle = '首发验证';
const repository = resolve(import.meta.dir, '../../..');

function snapshot(databasePath: string) {
  // The store owner/installed processes have exited. Never miss an uncheckpointed WAL.
  const wal = `${databasePath}-wal`;
  assert(!existsSync(wal) || statSync(wal).size === 0, 'uncheckpointed_first_send_wal');
  const uri = pathToFileURL(databasePath);
  uri.search = 'mode=ro&immutable=1';
  const database = new Database(
    uri.href,
    constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI | constants.SQLITE_OPEN_NOFOLLOW,
  );
  try {
    return {
      sessions: database
        .query<{ id: string; title: string; workspace_id: string }, []>(
          'SELECT id,title,workspace_id FROM session',
        )
        .all(),
      commands: database
        .query<{ id: string; session_id: string; kind: string; status: string }, []>(
          "SELECT id,session_id,kind,status FROM command WHERE kind IN ('session.create','run.start','input.follow_up') ORDER BY seq",
        )
        .all(),
      runs: database
        .query<{ id: string; session_id: string; origin_command_id: string; status: string }, []>(
          'SELECT id,session_id,origin_command_id,status FROM run',
        )
        .all(),
      messages: database
        .query<{ role: string; session_id: string; source_json: string }, []>(
          'SELECT role,session_id,source_json FROM message ORDER BY seq',
        )
        .all(),
    };
  } finally {
    database.close();
  }
}

/** Only the synthetic workspace and loopback model exist before the real New Conversation click. */
export async function qualifyInstalledFirstSend(app: string) {
  assert.equal(process.platform, 'darwin');
  const native = verifyNativeRuntimeBundle(join(app, 'Contents/Resources/native'));
  const root = temporarySocketDirectory('kite-first-');
  const home = join(root, 'home'),
    workspace = join(home, 'workspace');
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const profile = selectProfile({
    dataRoot: join(home, '.kite-code/unified-agent'),
    profile: 'default',
  });
  const config = ownedUserConfiguration(home);
  const node = Bun.which('node');
  assert(node);
  const message = `first send ${randomUUID()}`,
    answer = `accepted ${randomUUID()}`;
  const requests: { model: string; purpose: 'title' | 'primary'; matches: number }[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/chat/completions')
        return new Response(null, { status: 404 });
      const body = (await request.json()) as {
        model: string;
        messages: { role: string; content: unknown }[];
      };
      const matches = body.messages.filter(
        (m) => m.role === 'user' && m.content === message,
      ).length;
      const purpose = body.messages.some(
        (m) =>
          m.role === 'system' &&
          typeof m.content === 'string' &&
          m.content.startsWith('Generate a concise, readable conversation title'),
      )
        ? 'title'
        : 'primary';
      requests.push({ model: body.model, purpose, matches });
      if (matches !== 1 || body.model !== modelId)
        return new Response('unexpected fixture input or model route', { status: 400 });
      const frame = (delta: unknown, finishReason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'first-send',
          object: 'chat.completion.chunk',
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        }) +
        '\n\n';
      return new Response(
        `${frame({ content: purpose === 'title' ? generatedTitle : answer }, null) + frame({}, 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  console.log(
    JSON.stringify({
      stage: 'installed_first_send',
      evidence: root,
      candidate: native.digest,
      source: native.terminal.manifest.source,
    }),
  );
  try {
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    let storeId: string;
    try {
      ({ storeId } = await store.getMetadata());
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: workspaceId,
        name: 'First send',
        rootUri: pathToFileURL(workspace).href,
      });
    } finally {
      await store.close();
    }
    assert.deepEqual(snapshot(profile.databasePath), {
      sessions: [],
      commands: [],
      messages: [],
      runs: [],
    });
    writeFileSync(
      config.path,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { [modelId]: {}, [legacyTitleModelId]: {} },
          },
        },
        agent: {
          model: selectedModelId,
          tools: { mode: 'none' },
          modelRoles: {
            fast: {
              model: `local:${legacyTitleModelId}`,
              purposes: { sessionTitle: { model: `local:${legacyTitleModelId}` } },
            },
          },
        },
      }),
      { mode: 0o600 },
    );
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, 'macos-dmg-electron.fixture.ts')],
      target: 'node',
      format: 'esm',
    });
    assert(built.success && built.outputs.length === 1, built.logs.join('\n'));
    const driver = join(root, 'driver.mjs');
    writeFileSync(driver, await built.outputs[0]!.text(), { mode: 0o600 });
    async function window(
      phase: 'first-send' | 'reopen-first-send',
      sessionId = '',
      sessionTitle = generatedTitle,
    ) {
      const args = {
        phase,
        storeId,
        sessionId,
        sessionTitle,
        modelId,
        ...(phase === 'first-send' ? { selectableModelId: routeId('local', modelId) } : {}),
        message,
        answer,
        home,
        desktopPackage: join(repository, 'apps/desktop/package.json'),
        executable: join(app, 'Contents/MacOS/KiteDesktop'),
        mainExecutable: join(native.root, native.manifest.entries.electron),
        runtime: nativeServiceExecutable(native).executable,
        serviceEntry: join(native.terminal.root, native.terminal.manifest.entries.service),
        rendererUrl: pathToFileURL(join(native.root, native.manifest.entries.html)).href,
        screenshot: join(root, `${phase}.png`),
      };
      const result = await exec(node!, [driver, JSON.stringify(args)], {
        cwd: home,
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        timeout: 60000,
      });
      writeFileSync(join(root, `${phase}.log`), result.stdout + result.stderr, { mode: 0o600 });
      const rows = result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      return rows.find((row) => row.step === 'original_turn_visible_once');
    }
    const visible = await window('first-send');
    const receipt = snapshot(profile.databasePath);
    assert.equal(receipt.sessions.length, 1);
    const session = receipt.sessions[0]!;
    assert.equal(session.workspace_id, workspaceId);
    assert.equal(session.title, generatedTitle);
    assert.deepEqual(
      receipt.commands.map((c) => [c.session_id, c.kind, c.status]),
      [
        [session.id, 'session.create', 'applied'],
        [session.id, 'run.start', 'applied'],
      ],
    );
    assert.equal(receipt.runs.length, 1);
    const run = receipt.runs[0]!;
    assert.deepEqual(
      [run.session_id, run.origin_command_id, run.status],
      [session.id, receipt.commands[1]!.id, 'completed'],
    );
    assert.deepEqual(
      receipt.messages.map((m) => [m.session_id, m.role, JSON.parse(m.source_json).content]),
      [
        [session.id, 'user', message],
        [session.id, 'assistant', answer],
      ],
    );
    assert.deepEqual([visible?.sessionId, visible?.runId], [session.id, run.id]);
    const beforeReopen = requests.slice();
    assert.deepEqual(
      beforeReopen.filter((r) => r.purpose === 'primary'),
      [{ model: modelId, purpose: 'primary', matches: 1 }],
    );
    const titleRequests = beforeReopen.filter((r) => r.purpose === 'title');
    assert.deepEqual(titleRequests, [{ model: modelId, purpose: 'title', matches: 1 }]);
    const reopened = await window('reopen-first-send', session.id, session.title);
    assert.deepEqual([reopened?.sessionId, reopened?.runId], [session.id, run.id]);
    assert.deepEqual(snapshot(profile.databasePath), receipt);
    assert.deepEqual(requests, beforeReopen, 'cold reopen dispatched another request');
    const verdict = {
      candidate: native.digest,
      source: native.terminal.manifest.source,
      sessionId: session.id,
      createId: receipt.commands[0]!.id,
      inputId: run.origin_command_id,
      runId: run.id,
      primaryCalls: 1,
      titleCalls: titleRequests.length,
      totalProviderCalls: requests.length,
      reopenReplay: 0,
    };
    writeFileSync(join(root, 'result.json'), `${JSON.stringify(verdict, null, 2)}\n`, {
      mode: 0o600,
    });
    return verdict;
  } finally {
    provider.stop(true);
  }
}

if (import.meta.main) {
  const app = process.argv[2];
  assert(app, 'Usage: bun run macos-first-send.qualification.ts <installed .app>');
  console.log(JSON.stringify(await qualifyInstalledFirstSend(resolve(app))));
}
