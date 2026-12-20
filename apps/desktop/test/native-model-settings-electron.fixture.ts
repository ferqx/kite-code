import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { readNativeCallerRequest } from './native-caller-body.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import {
  closeNativeSettingsPage,
  openConnectionModels,
  openNativeSettingsPage,
} from './native-settings-page.fixture';

async function openSettings(rootPage: import('playwright').Page) {
  const page = await openNativeSettingsPage(app, rootPage);
  const category = page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '提供商与模型', exact: true });
  if ((await category.getAttribute('aria-pressed')) !== 'true') await category.click();
  return page;
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function selectSession(page: import('playwright').Page, title: string, id: string) {
  await closeNativeSettingsPage(app);
  await selectNativeFixtureSession(page, title, id);
  await page.locator('.session-header .breadcrumb').getByText(title, { exact: true }).waitFor();
  await openSessionTools(page);
}

const [outdir, root, storeId, electronExecutable, control, serviceEntry, A, B, command] =
  process.argv.slice(2) as [string, string, string, string, string, string, string, string, string];
const launch = () =>
  _electron.launch({
    executablePath: electronExecutable,
    args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
    cwd: outdir,
    env: {
      HOME: root!,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control)),
    },
    timeout: 30000,
  });
let app = await launch();
const pids: number[] = [];
let assertions = 0;
function eq(actual: unknown, expected: unknown) {
  assert.equal(actual, expected);
  assertions++;
}
const step = (label: string) => console.log('Settings step:', label, assertions);
async function bounded<T>(promise: Promise<T>, milliseconds = 30000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('native_model_settings_step_timeout')), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const controlFetch = (path: string) =>
  fetch(`${control}/${path}`, { signal: AbortSignal.timeout(30000) });
const count = async () => Number(await (await controlFetch('count')).text());
async function inputDiagnostics(page: import('playwright').Page, phase: string) {
  const value = await state(page);
  const dom = await page.evaluate(() => {
    const draft = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    const button = [...document.querySelectorAll('button')].find(
      (v) => v.getAttribute('aria-label') === '发送明确的新轮次',
    );
    return {
      focused: document.hasFocus(),
      activeTag: document.activeElement?.tagName,
      activeText: document.activeElement?.textContent?.slice(0, 64),
      draftLength: draft?.value.length,
      disabled: button?.disabled,
      events: Reflect.get(window, '__settingsInputEvents'),
    };
  });
  console.log(
    'Settings input:',
    JSON.stringify({
      phase,
      ...dom,
      generation: value.generation,
      sessionId: value.selection?.session.id,
      permissionUnavailable: value.selection?.permissionUnavailable,
      runs: value.selection?.runs.map((v) => ({
        id: v.id,
        status: v.status,
        isActive: v.isActive,
      })),
      activeCommand: value.selection?.activeCommand
        ? {
            id: value.selection.activeCommand.id,
            kind: value.selection.activeCommand.kind,
            status: value.selection.activeCommand.status,
          }
        : null,
      inputSubmissions: value.inputSubmissions.map((v) => ({
        commandId: v.intent.commandId,
        phase: v.phase,
        error: v.error,
      })),
    }),
  );
}
async function state(page: import('playwright').Page, milliseconds = 30000) {
  return bounded(
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    ),
    milliseconds,
  );
}
async function waitState(
  page: import('playwright').Page,
  predicate: (value: NativeState) => boolean,
) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const value = await state(page, Math.max(1, deadline - Date.now()));
    if (predicate(value)) return value;
    if (Date.now() >= deadline) throw Error('native_model_settings_state_timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}
const evidence = root + '-evidence';
mkdirSync(evidence, { mode: 0o700 });
console.log('Settings evidence:', evidence);
const capture = async (page: import('playwright').Page, label: string) => {
  await page.screenshot({
    path: join(evidence, label + '.png'),
    scale: 'css',
    animations: 'disabled',
  });
  step(label);
};
const mainConfig = () =>
  JSON.parse(
    readFileSync(join(root, '.kite-code', 'kite-code.jsonc'), 'utf8').replace(
      '// external editor retained',
      '',
    ),
  );
const mcpConfig = () => JSON.parse(readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8'));
const args = [join(root, 'fixture-mcp.js'), join(root, 'rpc')];
async function mcpEditor(page: import('playwright').Page, create = false) {
  const plugins = page.getByRole('button', { name: '插件', exact: true });
  await plugins.click();
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  const editor = page.locator('.plugin-page-editor').getByRole('complementary');
  const manage = page.getByRole('button', { name: '管理 window-demo', exact: true });
  if (create) {
    await page.getByRole('button', { name: '添加 MCP', exact: true }).click();
    await editor.getByRole('textbox', { name: '名称', exact: true }).fill('window-demo');
    await editor.getByRole('combobox', { name: '类型', exact: true }).click();
    await page.getByRole('option', { name: 'STDIO 本地命令', exact: true }).click();
    await editor.getByRole('textbox', { name: 'URL 或命令', exact: true }).fill(command);
    for (const [i, arg] of args.entries()) {
      await editor.getByRole('button', { name: /添加参数/ }).click();
      await editor.getByRole('textbox', { name: '参数 ' + (i + 1), exact: true }).fill(arg);
    }
    await capture(page, '03-mcp-before-add');
    await editor.getByRole('button', { name: '添加', exact: true }).click();
  }
  await manage.click();
  const toggle = editor.getByRole('switch', { name: '启用 window-demo', exact: true });
  await toggle.waitFor();
  eq(mcpConfig().mcpServers['window-demo'].command, command);
  assert.deepEqual(mcpConfig().mcpServers['window-demo'].args, args);
  return toggle;
}
async function setMcp(page: import('playwright').Page, enabled: boolean) {
  const toggle = await mcpEditor(page, !enabled);
  eq(await toggle.isChecked(), !enabled);
  const before = readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8');
  await toggle.click();
  await waitState(
    page,
    (s) =>
      s.userMcpSubmissions?.some(
        (row) =>
          row.operation.kind === 'enabled' &&
          row.operation.enabled === enabled &&
          row.phase === 'completed',
      ) === true,
  );
  await page
    .locator(`[aria-label="启用 window-demo"][aria-checked="${enabled}"]:not(:disabled):visible`)
    .first()
    .waitFor();
  eq(mainConfig().agent.mcp.exclude.includes('global:window-demo'), !enabled);
  eq(readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8'), before);
  await capture(page, enabled ? '06-mcp-enabled' : '04-mcp-disabled');
  await selectSession(page, 'Native A', 's');
}
async function sendCheck(
  page: import('playwright').Page,
  turn: number,
  text: string,
  expected: string,
) {
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿' });
  await draft.fill(text);
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  const done = await waitState(
    page,
    (s) => s.selection?.runs.length === turn && s.selection.runs.every((r) => !r.isActive),
  );
  eq(
    done.selection!.runs.every((r) => r.status === 'completed'),
    true,
  );
  const failures = done.selection!.executions.filter((e) =>
    ['failed', 'outcome_unknown'].includes(e.status),
  );
  if (failures.length) console.error('Execution failures', JSON.stringify(failures).slice(-2000));
  eq(failures.length, 0);
  await page.getByText(expected, { exact: false }).first().waitFor();
  eq(await draft.inputValue(), '');
  await capture(page, turn === 3 ? '05-disabled-run' : '09-cold-run');
}
async function quitOwned() {
  const children = nativeServicePids(app.process().pid!, electronExecutable, serviceEntry);
  eq(children.length, 1);
  const pid = children[0]!;
  pids.push(pid);
  await app.evaluate(({ app }) => app.quit());
  await bounded(app.close());
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    if (Date.now() >= deadline) throw Error('owned_service_still_live');
    await new Promise((r) => setTimeout(r, 20));
  }
  eq(true, true);
}
try {
  let page = await nativeRootPage(app, 30000);
  page.setDefaultTimeout(8000);
  await selectSession(page, 'Native A', 's');
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
  });
  await page.evaluate(
    async ({ generation, storeId, sessionId, workspaceId }) => {
      const identity = (state: NativeState) => {
        if (
          state.generation !== generation ||
          state.selection?.storeId !== storeId ||
          state.selection.session.id !== sessionId ||
          state.selection.session.workspaceId !== workspaceId
        )
          throw Error('permission_fixture_identity_changed');
      };
      const intentIds = (state: NativeState) =>
        JSON.stringify(state.permissionSubmissions.map((row) => row.intent.commandId).sort());
      for (const kind of ['permission.mode', 'permission.trust'] as const) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          const fresh = (await window.kiteNative!.request({
            method: 'permission.refresh',
            generation,
          })) as NativeState;
          identity(fresh);
          const facts = fresh.selection!.permissions!;
          if (
            fresh.permissionSubmissions.some((entry) =>
              ['saved', 'submitting', 'unknown'].includes(entry.phase),
            )
          )
            throw Error('permission_fixture_original_intent_pending');
          if (
            (kind === 'permission.mode' && facts.mode.mode === 'full') ||
            (kind === 'permission.trust' && facts.trust.trusted)
          )
            break;
          const observationId = facts.observationId;
          const before = intentIds(fresh);
          console.error(
            'native_permission_attempt ' +
              JSON.stringify({ kind, attempt, observationId, phase: 'choice' }),
          );
          try {
            await window.kiteNative!.request(
              kind === 'permission.mode'
                ? { method: kind, generation, observationId, mode: 'full', makeDefault: false }
                : { method: kind, generation, observationId, trusted: true },
            );
            console.error(
              'native_permission_attempt ' +
                JSON.stringify({ kind, attempt, observationId, phase: 'success' }),
            );
            break;
          } catch (error) {
            if (!(error instanceof Error) || error.message !== 'permission_observation_changed')
              throw error;
            const after = (await window.kiteNative!.request({
              method: 'state',
              generation,
            })) as NativeState;
            identity(after);
            if (intentIds(after) !== before) throw Error('permission_fixture_intent_changed');
            console.error(
              'native_permission_attempt ' +
                JSON.stringify({ kind, attempt, observationId, phase: 'pre_intent_rejected' }),
            );
            if (attempt === 3) throw error;
          }
        }
      }
      const deadline = Date.now() + 10000;
      for (;;) {
        const verified = (await window.kiteNative!.request({
          method: 'permission.refresh',
          generation,
        })) as NativeState;
        identity(verified);
        const facts = verified.selection!.permissions;
        if (
          !verified.selection!.permissionUnavailable &&
          facts?.mode.mode === 'full' &&
          facts.trust.trusted
        )
          break;
        if (Date.now() >= deadline) throw Error('permission_fixture_controls_unverified');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    { generation: 1, storeId: storeId, sessionId: 's', workspaceId: 'w' },
  );
  await page.evaluate(() => {
    const events: Record<string, unknown>[] = [];
    Object.defineProperty(window, '__settingsInputEvents', { value: events });
    for (const type of ['keydown', 'keyup', 'click', 'submit'])
      document.addEventListener(
        type,
        (event) => {
          if (event instanceof KeyboardEvent && event.key !== 'Enter') return;
          const button = [...document.querySelectorAll('button')].find(
            (v) => v.getAttribute('aria-label') === '发送明确的新轮次',
          );
          events.push({
            type,
            key: event instanceof KeyboardEvent ? event.key : undefined,
            trusted: event.isTrusted,
            disabled: button?.disabled,
            target: event.target instanceof Element ? event.target.tagName : undefined,
            focused: document.hasFocus(),
          });
          if (events.length > 24) events.shift();
        },
        { capture: true },
      );
  });
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿' });
  await closeNativeSettingsPage(app);
  await draft.fill('Held original model A');
  await selectNativeFixtureModel(page, 'fixed-A', A);
  eq(await draft.inputValue(), 'Held original model A');
  await inputDiagnostics(page, 'draft-filled');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  eq(
    await page.evaluate(
      () =>
        (
          Reflect.get(window, '__settingsInputEvents') as { type: string; trusted: boolean }[]
        ).filter((v) => v.type === 'submit' && v.trusted).length,
    ),
    1,
  );
  await inputDiagnostics(page, 'click-returned');
  await fetch(`${control}/entered`, { signal: AbortSignal.timeout(30000) });
  step('provider-held');
  const held = await waitState(page, (s) => s.selection?.runs.some((r) => r.isActive) === true);
  const prepared = held.inputSubmissions.filter(
    (v) =>
      v.sessionId === 's' && v.intent.expectedStoreId === storeId && v.intent.kind === 'run.start',
  );
  eq(prepared.length, 1);
  const heldCommand = prepared[0]!.intent.commandId;
  const heldRequest = await readNativeCallerRequest(page, held.generation, heldCommand);
  eq('content' in heldRequest && heldRequest.content, 'Held original model A');
  eq('modelId' in heldRequest && heldRequest.modelId, A);
  const oldRun = held.selection!.runs.find((r) => r.isActive)!.id;
  eq(await count(), 1);
  let settingsPage = await openSettings(page);
  let panel = settingsPage.getByRole('region', { name: '提供商与模型设置', exact: true });
  eq(await panel.locator('.settings-model-current').count(), 0);
  eq(await panel.getByRole('button', { name: '默认模型', exact: true }).count(), 0);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  await settingsPage
    .getByRole('complementary', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .locator(`[role="switch"][aria-label="启用模型 ${B}"]:not(:disabled)`)
    .waitFor();
  await capture(settingsPage, '01-held-settings');
  // The removed picker no longer drives this retained backend/held-Run contract.
  const defaultObservation = await page.evaluate(
    async ({ storeId, B }) => {
      const state = (await window.kiteNative!.request({
        method: 'state',
        generation: 1,
      })) as NativeState;
      const facts = await window.kiteNative!.request({
        method: 'settings.models.read',
        generation: state.generation,
        scope: 'user',
      });
      if (
        !facts ||
        !('kind' in facts) ||
        !('models' in facts) ||
        facts.kind !== 'settings.models' ||
        facts.storeId !== storeId ||
        facts.scope !== 'user' ||
        !facts.canWrite ||
        !facts.models.some((model) => model.id === B && model.enabled && model.configured)
      )
        throw Error('fixture_default_observation_unavailable');
      return { generation: state.generation, observationId: facts.observationId, B };
    },
    { storeId, B },
  );
  // Replace only the owned main-process fetch. Read the physically committed response fully,
  // destroy that socket, and discard its receipt; the Service is not mocked.
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__settingsOriginal=original;globalThis.__settingsPosts=0;globalThis.__settingsGets=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);const path=new URL(request.url).pathname;if(request.method==='GET'&&path.includes('/host-mutations/'))globalThis.__settingsGets++;if(request.method!=='POST'||!path.endsWith('/config/user/models'))return original(input,init);globalThis.__settingsPosts++;const body=Buffer.from(await request.arrayBuffer());const http=process.getBuiltinModule('node:http');return await new Promise((resolve,reject)=>{const outgoing=http.request(request.url,{method:'POST',headers:Object.fromEntries(request.headers)},response=>{response.on('data',()=>{});response.on('end',()=>{response.destroy();outgoing.destroy();reject(new TypeError('owned_settings_response_lost'));});});outgoing.on('error',reject);outgoing.end(body);});};})()`,
  );
  await page.evaluate(async ({ generation, observationId, B }) => {
    try {
      await window.kiteNative!.request({
        method: 'settings.models.default',
        generation,
        observationId,
        modelId: B,
      });
    } catch (cause) {
      const state = (await window.kiteNative!.request({
        method: 'state',
        generation,
      })) as NativeState;
      if (
        !state.modelSettingsSubmissions?.some(
          (entry) =>
            entry.observationId === observationId &&
            entry.phase === 'unknown' &&
            entry.operation.kind === 'default' &&
            entry.operation.modelId === B,
        )
      )
        throw cause;
    }
  }, defaultObservation);
  step('default-dispatched');
  const unknown = await waitState(
    page,
    (s) => s.modelSettingsSubmissions?.some((v) => v.phase === 'unknown') === true,
  );
  const original = unknown.modelSettingsSubmissions!.find((v) => v.phase === 'unknown')!;
  eq(original.scope, 'user');
  eq(original.storeId, storeId);
  eq(original.operation.kind === 'default' && original.operation.modelId, B);
  eq(await app.evaluate('globalThis.__settingsPosts'), 1);
  eq(await app.evaluate('globalThis.__settingsGets'), 0);
  eq((await state(page)).selection!.runs.find((r) => r.id === oldRun)!.isActive, true);
  eq(await count(), 1);
  eq(JSON.parse(await (await controlFetch('configuration')).text()).agent.model, 'lab:fixed-B');
  await openSettings(page);
  eq(await panel.getByRole('combobox', { name: '模型配置范围' }).count(), 0);
  await selectSession(page, 'Native B', 'other');
  settingsPage = await openSettings(page);
  await settingsPage
    .getByRole('region', { name: '待确认的模型更改', exact: true })
    .getByRole('button', { name: '查看结果', exact: true })
    .click();
  step('original-lookup');
  const applied = await waitState(
    page,
    (s) =>
      s.modelSettingsSubmissions?.some(
        (v) => v.commandId === original.commandId && v.phase === 'applied',
      ) === true,
  );
  eq(
    applied.modelSettingsSubmissions!.find((v) => v.commandId === original.commandId)!.scope,
    'user',
  );
  eq(await app.evaluate('globalThis.__settingsPosts'), 1);
  eq(await app.evaluate('globalThis.__settingsGets'), 1);
  eq(await count(), 1);
  await app.evaluate('globalThis.fetch=globalThis.__settingsOriginal');
  await selectSession(page, 'Native A', 's');
  settingsPage = await openSettings(page);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  await settingsPage
    .getByRole('complementary', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: `启用模型 ${A}`, exact: true })
    .waitFor();
  await controlFetch('edit');
  await settingsPage
    .getByRole('complementary', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: `启用模型 ${A}`, exact: true })
    .uncheck();
  step('stale-dispatched');
  const failed = await waitState(
    page,
    (s) =>
      s.modelSettingsSubmissions?.some(
        (v) => v.operation.kind === 'enabled' && v.phase === 'failed',
      ) === true,
  );
  const stale = failed.modelSettingsSubmissions!.find(
    (v) => v.operation.kind === 'enabled' && v.phase === 'failed',
  )!;
  eq(stale.scope, 'user');
  eq(stale.error, 'configuration_read_set_conflict');
  const retained = await (await controlFetch('configuration')).text();
  eq(retained.includes('// external editor retained'), true);
  eq(
    JSON.parse(retained.replace(/\n\/\/ external editor retained\n$/, '')).providers.lab.models[
      'fixed-A'
    ].enabled !== false,
    true,
  );
  eq(await count(), 1);
  await settingsPage
    .getByText('暂时无法读取或更新模型配置，请稍后重新打开设置。', { exact: true })
    .first()
    .waitFor();
  await capture(settingsPage, '02-stale-rejected');
  await controlFetch('release');
  await waitState(
    page,
    (s) => s.selection?.runs.find((r) => r.id === oldRun)?.status === 'completed',
  );
  await closeNativeSettingsPage(app);
  const picker = page.getByRole('region', { name: '下一轮模型选择', exact: true });
  // The global default is B; this existing Session still owns its original next-run preference A.
  eq(await picker.getByRole('button', { name: /^模型：fixed-A/ }).isVisible(), true);
  eq(
    JSON.parse(retained.replace(/\n\/\/ external editor retained\n$/, '')).agent.model,
    'lab:fixed-B',
  );
  await picker.getByRole('button', { name: /^模型：/ }).click();
  const modelPopup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
  await modelPopup.getByRole('button', { name: /^选择模型，当前/ }).click();
  await modelPopup.getByRole('option', { name: `选择模型 ${B}`, exact: true }).click();
  await modelPopup.press('Escape');
  eq(await picker.getByRole('button', { name: /^模型：fixed-B/ }).isVisible(), true);
  eq(await count(), 1);
  await page.evaluate(() => {
    (Reflect.get(window, '__settingsInputEvents') as unknown[]).length = 0;
  });
  await closeNativeSettingsPage(app);
  await draft.fill('Explicit next model B');
  eq(await draft.inputValue(), 'Explicit next model B');
  await inputDiagnostics(page, 'next-draft-filled');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  eq(
    await page.evaluate(
      () =>
        (
          Reflect.get(window, '__settingsInputEvents') as { type: string; trusted: boolean }[]
        ).filter((v) => v.type === 'submit' && v.trusted).length,
    ),
    1,
  );
  await inputDiagnostics(page, 'next-click-returned');
  const finished = await waitState(
    page,
    (s) => s.selection?.runs.length === 2 && s.selection.runs.every((r) => !r.isActive),
  );
  const latestCommands = finished.inputSubmissions.filter(
    (v) =>
      v.sessionId === 's' && v.intent.expectedStoreId === storeId && v.intent.kind === 'run.start',
  );
  eq(latestCommands.length, 1);
  const nextCommand = latestCommands[0]!.intent.commandId;
  eq(heldCommand === nextCommand, false);
  const nextRequest = await readNativeCallerRequest(page, finished.generation, nextCommand);
  eq('content' in nextRequest && nextRequest.content, 'Explicit next model B');
  eq('modelId' in nextRequest && nextRequest.modelId, B);
  const retainedRun = finished.selection!.runs.find((value) => value.id === oldRun);
  eq(retainedRun?.status, 'completed');
  eq(finished.selection!.runs.filter((value) => value.originCommandId === nextCommand).length, 1);
  eq(await count(), 2);
  const bodies = await (await controlFetch('requests')).json();
  eq(bodies[0].model, 'fixed-A');
  eq(bodies[1].model, 'fixed-B');
  step('next-run-complete');
  // Change the connection in the actual settings form. Both the next turn and the
  // post-restart turn must arrive on this path without selecting another model.
  settingsPage = await openSettings(page);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  const endpoint = settingsPage.getByRole('textbox', { name: '服务地址', exact: true });
  eq(await endpoint.inputValue(), control + '/v1');
  const edited = control + '/edited/v1';
  await endpoint.fill(edited);
  const save = settingsPage.getByRole('button', { name: '保存提供商配置', exact: true });
  await capture(settingsPage, '02-provider-edit');
  await save.click();
  await waitState(
    page,
    (s) =>
      s.providerSettingsSubmissions?.some(
        (v) => v.phase === 'applied' && v.configurationState === 'published',
      ) === true,
  );
  await save.waitFor({ state: 'hidden' });
  eq(mainConfig().providers.lab.baseURL, edited);
  eq(mainConfig().agent.model, 'lab:fixed-B');
  await capture(settingsPage, '02-provider-saved');
  await closeNativeSettingsPage(app);
  await setMcp(page, false);
  await sendCheck(page, 3, 'Check available MCP servers', 'DISABLED CHECK COMPLETE');
  eq(await count(), 4);
  eq(existsSync(join(root, 'rpc')), false);
  await setMcp(page, true);
  settingsPage = await openSettings(page);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  const aSwitch = settingsPage.getByRole('switch', { name: `启用模型 ${A}`, exact: true });
  await aSwitch.uncheck();
  await waitState(
    page,
    (s) =>
      s.modelSettingsSubmissions?.some(
        (v) => v.operation.kind === 'enabled' && v.phase === 'applied',
      ) === true,
  );
  eq(mainConfig().providers.lab.models['fixed-A'].enabled, false);
  eq(mainConfig().agent.model, 'lab:fixed-B');
  await capture(settingsPage, '07-model-saved');
  await closeNativeSettingsPage(app);
  const savedMain = readFileSync(join(root, '.kite-code', 'kite-code.jsonc'), 'utf8');
  const savedMcp = readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8');
  await quitOwned();
  app = await launch();
  page = await nativeRootPage(app, 30000);
  page.setDefaultTimeout(8000);
  await selectSession(page, 'Native A', 's');
  settingsPage = await openSettings(page);
  panel = settingsPage.getByRole('region', { name: '提供商与模型设置', exact: true });
  eq(await panel.locator('.settings-model-current').count(), 0);
  eq(await panel.getByRole('button', { name: '默认模型', exact: true }).count(), 0);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  const enabledB = settingsPage
    .getByRole('complementary', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: `启用模型 ${B}`, exact: true });
  await enabledB.waitFor();
  eq(await enabledB.getAttribute('aria-checked'), 'true');
  eq(await enabledB.locator('..').getByText('默认', { exact: true }).count(), 0);
  const coldConfiguration = await (await controlFetch('configuration')).text();
  eq(coldConfiguration.includes('// external editor retained'), true);
  eq(
    JSON.parse(coldConfiguration.replace(/\n\/\/ external editor retained\n$/, '')).agent.model,
    'lab:fixed-B',
  );
  eq(await count(), 4);
  eq((await state(page)).selection!.runs.length, 3);
  eq(
    await settingsPage.getByRole('switch', { name: `启用模型 ${A}`, exact: true }).isChecked(),
    false,
  );
  eq(
    await settingsPage.getByRole('textbox', { name: '服务地址', exact: true }).inputValue(),
    edited,
  );
  await capture(settingsPage, '08-cold-settings');
  await closeNativeSettingsPage(app);
  await page
    .getByRole('region', { name: '下一轮模型选择', exact: true })
    .getByRole('button', { name: /^模型：fixed-B/ })
    .waitFor();
  eq(
    await page
      .getByRole('region', { name: '下一轮模型选择', exact: true })
      .getByRole('button', { name: /^模型：fixed-B/ })
      .isVisible(),
    true,
  );
  eq(await (await mcpEditor(page)).isChecked(), true);
  await page.getByRole('button', { name: '建立连接', exact: true }).waitFor();
  await capture(page, '08-cold-mcp');
  eq(readFileSync(join(root, '.kite-code', 'kite-code.jsonc'), 'utf8'), savedMain);
  eq(readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8'), savedMcp);
  eq(existsSync(join(root, 'rpc')), false);
  await selectSession(page, 'Native A', 's');
  await sendCheck(
    page,
    4,
    'Use window-demo packaged_effect once with exact',
    'COLD TOOL CHECK COMPLETE',
  );
  eq(await count(), 7);
  eq(readFileSync(join(root, '.kite-code', 'kite-code.jsonc'), 'utf8'), savedMain);
  eq(readFileSync(join(root, '.kite-code', 'mcp.json'), 'utf8'), savedMcp);
  await quitOwned();
  console.log(
    'Native Model Settings Node assertions:',
    assertions,
    JSON.stringify({
      pids,
      stopped: true,
      storeId,
      models: bodies.map((v: { model: string }) => v.model),
      originalCommandId: original.commandId,
      posts: 1,
      lookups: 1,
    }),
  );
} catch (error) {
  console.error(error, 'assertions', assertions);
  const page = await nativeRootPage(app, 1000).catch(() => undefined);
  for (const win of app.windows())
    console.error(
      (
        await win
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1050),
    );
  if (page) {
    await capture(page, 'failure').catch(() => {});
    await inputDiagnostics(page, 'failure').catch((diagnosticError) =>
      console.error('Settings diagnostic failed', diagnosticError),
    );
    console.error(
      await page
        .locator('main')
        .innerText()
        .catch(() => ''),
    );
  }
  await controlFetch('release').catch(() => {});
  await app.close().catch(() => {});
  throw error;
}
