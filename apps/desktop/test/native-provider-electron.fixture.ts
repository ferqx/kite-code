import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelConfiguration } from '@kite-ai/agent/config';
import type { Page } from 'playwright';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type {
  NativeCallerMetadata,
  NativeProviderSubmission,
  NativeState,
} from '../src/native-bridge';
import { nativeRootPage } from './native-root-page.fixture';
import {
  closeNativeSettingsPage,
  openConnectionModels,
  openNativeSettingsPage,
} from './native-settings-page.fixture';

type PhysicalRequest = { path: string; method: string };
type OwnedTransport = { base: string; headers: RequestInit['headers'] };
type ProviderFixtureGlobal = typeof globalThis & {
  providerPhysical: PhysicalRequest[];
  providerCommands: string[];
  dropProviderSave: boolean;
  ownedTransport?: OwnedTransport;
  cleanupTransport: () => OwnedTransport | undefined;
};
type ProviderRun = {
  id: string;
  sessionId: string;
  marker: string;
  content: string;
  modelId: string;
};
export type ProviderReport = {
  pids: number[];
  originals: NativeProviderSubmission[];
  runs: ProviderRun[];
  steers: NativeCallerMetadata[];
  counts: PhysicalRequest[][];
  models: ModelConfiguration[];
  refsRevoked: number;
};

/** Change the global default through the user configuration and reopen its readers. */
async function setDefaultModel(root: Page, page: Page, modelId: string, label: string) {
  await openConnectionModels(page, label);
  await page
    .getByRole('complementary', { name: `${label} 的模型管理`, exact: true })
    .locator('.settings-model-options[aria-busy="false"]')
    .waitFor();
  await closeNativeSettingsPage(app!);
  const document = readDocument();
  const model = readConfiguration(document).models.find((value) => value.id === modelId);
  assert.ok(model && model.enabled !== false);
  const nextPath = `${configPath}.next`;
  const route = `${model.providerName}:${model.model}`;
  writeFileSync(
    nextPath,
    JSON.stringify({ ...document, agent: { ...document.agent, model: route } }),
    {
      mode: 0o600,
      flag: 'wx',
    },
  );
  renameSync(nextPath, configPath);
  page = await openNativeSettingsPage(app!, root);
  await root.evaluate(
    async ({ modelId, storeId }) => {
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
        facts.defaultModelId !== modelId ||
        !facts.models.some((model) => model.id === modelId && model.enabled && model.configured)
      )
        throw Error('fixture_default_observation_unavailable');
    },
    { modelId, storeId },
  );
  assert.equal(readConfiguration().modelId, modelId);
  await page.getByRole('button', { name: '模型提供商', exact: true }).click();
  await openConnectionModels(page, label);
  await page
    .getByRole('complementary', { name: `${label} 的模型管理`, exact: true })
    .locator('.settings-model-options[aria-busy="false"]')
    .waitFor();
  return page;
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [candidate, home, control, storeId, configPath, electron, serviceEntry] = process.argv.slice(
  2,
) as [string, string, string, string, string, string, string];
type ProviderDocument = {
  agent?: { model?: string };
  providers?: Record<
    string,
    {
      type: string;
      protocol: NonNullable<ModelConfiguration['protocol']>;
      baseURL: string;
      credentialRef?: string;
      enabled?: boolean;
      models: Record<string, { enabled?: boolean }>;
    }
  >;
};
const readDocument = (): ProviderDocument => JSON.parse(readFileSync(configPath, 'utf8'));
function readConfiguration(document = readDocument()) {
  const models = Object.entries(document.providers ?? {}).flatMap(([providerName, provider]) =>
    Object.entries(provider.models).map(([model, settings]) => ({
      id: `model-${createHash('sha256')
        .update(JSON.stringify([providerName, model]))
        .digest('hex')
        .slice(0, 40)}`,
      provider: provider.type === 'openai-compatible' ? 'compatible' : provider.type,
      providerName,
      model,
      protocol: provider.protocol,
      baseURL: provider.baseURL,
      ...(provider.credentialRef ? { credentialRef: provider.credentialRef } : {}),
      enabled: provider.enabled !== false && settings.enabled !== false,
    })),
  );
  const selected = models.find(
    (model) => `${model.providerName}:${model.model}` === document.agent?.model,
  );
  return { models, modelId: selected?.id };
}
const started = Date.now();
const stage = (name: string, facts = {}) =>
  console.log(JSON.stringify({ stage: name, elapsedMs: Date.now() - started, ...facts }));
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let childPid: number | undefined;
const pids: number[] = [],
  originals: NativeProviderSubmission[] = [],
  runs: ProviderRun[] = [],
  steers: NativeCallerMetadata[] = [];
const counts: PhysicalRequest[][] = [];
async function launch() {
  app = await _electron.launch({
    executablePath: electron,
    args: [join(candidate!, 'app'), `--user-data-dir=${join(home!, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home!,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control!)),
    },
    timeout: 10000,
  });
  const page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: 'Provider A', exact: true }).waitFor();
  const children = nativeServicePids(app.process().pid!, electron, serviceEntry);
  assert.equal(children.length, 1);
  childPid = children[0]!;
  pids.push(childPid!);
  stage('owned_service', { electronPid: app.process().pid, childPid });
  await app.evaluate(() => {
    const t = globalThis as ProviderFixtureGlobal;
    t.providerPhysical = [];
    t.providerCommands = [];
    t.dropProviderSave = false;
    t.ownedTransport = undefined;
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const url = new URL(String(args[0])),
          method = args[1]?.method ?? 'GET';
        if (
          url.pathname === '/v1/config/user/providers' ||
          url.pathname.startsWith('/v1/host-mutations/')
        )
          t.providerPhysical.push({ path: url.pathname, method });
        if (url.pathname === '/v1/config/user/providers')
          t.ownedTransport = { base: url.origin, headers: args[1]?.headers };
        if (url.pathname === '/v1/config/user/providers' && method === 'POST') {
          t.providerCommands.push(JSON.parse(String(args[1]?.body)).commandId);
          const response = await original(...args);
          if (t.dropProviderSave) {
            t.dropProviderSave = false;
            await response.arrayBuffer();
            throw new TypeError('fixture dropped one completed save response');
          }
          return response;
        }
        return original(...args);
      },
      { preconnect: original.preconnect },
    );
  });
  return page;
}
async function close() {
  const owned = app!;
  const exit = new Promise<void>((resolve) => owned.process().once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  assert.throws(() => process.kill(childPid!, 0));
  stage('owned_service_dead', { childPid });
  childPid = undefined;
}
try {
  let page = await launch();
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, label: string) {
    const end = Date.now() + 15000;
    for (;;) {
      const v = await read();
      if (ok(v)) return v;
      assert.ok(Date.now() < end, label);
      await page.waitForTimeout(20);
    }
  }
  async function select(id: string) {
    await closeNativeSettingsPage(app!);
    await page.getByRole('button', { name: `Provider ${id.toUpperCase()}`, exact: true }).click();
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    assert.equal((await state()).selection?.session.id, id);
  }
  await select('a');
  assert.equal((await state()).selection?.storeId, storeId);
  await openSessionTools(page);
  await page
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await page.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  let settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  const aliases = [
    ['compatible', 'OpenAI-compatible', 'model-a'],
    ['ollama', 'Ollama', ''],
    ['openai', 'OpenAI', 'model-openai'],
    ['deepseek', 'DeepSeek', 'model-deepseek'],
  ] as const;
  for (const [alias, label, name] of aliases) {
    await settingsUi.getByRole('button', { name: '新增提供商', exact: true }).click();
    await settingsUi.getByRole('combobox', { name: '服务商预设', exact: true }).click();
    await settingsUi
      .getByRole('option', { name: alias === 'compatible' ? '自定义服务商' : label, exact: true })
      .click();
    // A session can change providers, but its first run fixes the wire protocol.
    const protocol = settingsUi.getByRole('combobox', { name: 'API 协议', exact: true });
    if (alias === 'openai') {
      assert.equal(await protocol.count(), 0);
      assert.equal(
        await settingsUi.getByLabel('API 协议', { exact: true }).innerText(),
        'Responses',
      );
    } else {
      await protocol.click();
      await settingsUi.getByRole('option', { name: 'Responses', exact: true }).click();
    }
    await settingsUi.getByRole('textbox', { name: '提供商名称', exact: true }).fill(label);
    await settingsUi
      .getByRole('textbox', { name: '服务地址', exact: true })
      .fill(`${control}/${alias}/v1`);
    if (alias === 'openai' || alias === 'deepseek')
      await settingsUi
        .locator('input[type="password"][aria-label="API key"]')
        .fill(`owned-fixture-${alias}-nonpaid`);
    else {
      await settingsUi.getByRole('combobox', { name: '凭据处理', exact: true }).click();
      await settingsUi.getByRole('option', { name: '不使用凭据', exact: true }).click();
    }
    if (name) {
      const add = settingsUi.getByRole('button', { name: '添加模型', exact: true });
      await add.click();
      await settingsUi.getByRole('textbox', { name: '模型名称', exact: true }).fill(name);
      await add.click();
      await settingsUi.getByRole('switch', { name: `启用模型 ${name}`, exact: true }).waitFor();
    }
    await settingsUi.getByRole('button', { name: '保存提供商配置', exact: true }).click();
    const commandId = await until(
      () => app!.evaluate(() => (globalThis as ProviderFixtureGlobal).providerCommands.at(-1)),
      (id) => !!id && !originals.some((entry) => entry.commandId === id),
      `${alias} save not sent`,
    );
    const row = await page.evaluate(
      (id) =>
        window.kiteNative!.request({
          method: 'settings.providers.lookup',
          generation: 1,
          commandId: id,
        }),
      commandId!,
    );
    assert.ok(row && 'operation' in row && row.kind === 'settings.providers.submission');
    assert.equal(row.commandId, commandId);
    assert.equal(row.storeId, storeId);
    assert.equal(row.operation.provider, alias);
    originals.push(row);
    stage('provider_save', {
      alias,
      phase: row.phase,
      credentialState: row.credentialState,
      configurationState: row.configurationState,
      error: row.error,
    });
    assert.equal(
      row.phase,
      'applied',
      `${alias} default OS vault qualification failed: ${row.error}`,
    );
    assert.equal(row.configurationState, 'published');
    assert.equal(row.operation.protocol, 'responses');
    assert.equal(
      row.credentialState,
      alias === 'openai' || alias === 'deepseek' ? 'stored' : 'unchanged',
    );
    await settingsUi
      .getByRole('complementary', { name: `${label} 的模型管理`, exact: true })
      .waitFor();
    await settingsUi.locator('.native-settings-back').click();
    await settingsUi.getByRole('button', { name: '新增提供商', exact: true }).waitFor();
    await settingsUi
      .getByRole('textbox', { name: '服务地址', exact: true })
      .waitFor({ state: 'hidden' });
    assert.equal(
      await settingsUi.getByRole('textbox', { name: '服务地址', exact: true }).count(),
      0,
    );
  }
  const { models } = readConfiguration();
  assert.equal(models.length, 4);
  assert.ok(models.every((m) => m.enabled === false && m.protocol === 'responses'));
  const id = (alias: string) => models.find((m) => m.provider === alias)!.id;
  // The old category switch remounted readers; reopen to observe the saved routes.
  await closeNativeSettingsPage(app!);
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  for (const m of models) {
    await openConnectionModels(settingsUi, aliases.find(([alias]) => alias === m.provider)![1]);
    const toggle = settingsUi
      .getByRole('group', { name: m.model, exact: true })
      .getByRole('switch');
    await toggle.waitFor();
    assert.equal(
      await settingsUi.getByRole('button', { name: '默认模型', exact: true }).count(),
      0,
    );
    assert.equal(
      await settingsUi
        .getByRole('menuitemradio', { name: `设为默认 ${m.id}`, exact: true })
        .count(),
      0,
    );
    await toggle.check();
    await settingsUi.getByRole('button', { name: '保存提供商配置' }).click();
    await until(
      async () =>
        readConfiguration().models.find((entry) => entry.id === m.id)?.enabled === true &&
        (await toggle.isEnabled()) &&
        (await toggle.isChecked()),
      (ready) => ready,
      'enabled model refresh incomplete',
    );
  }
  settingsUi = await setDefaultModel(page, settingsUi, id('compatible'), 'OpenAI-compatible');
  await until(
    async () => readConfiguration().modelId,
    (v) => v === id('compatible'),
    'default A absent',
  );
  const defaultToggle = settingsUi
    .getByRole('group', {
      name: models.find((model) => model.provider === 'compatible')!.model,
      exact: true,
    })
    .getByRole('switch');
  assert.equal(await defaultToggle.isDisabled(), false);
  for (const enabled of [false, true]) {
    await defaultToggle.setChecked(enabled);
    await settingsUi.getByRole('button', { name: '保存提供商配置' }).click();
    await until(
      async () => {
        const current = readConfiguration();
        return {
          modelId: current.modelId,
          enabled: current.models.find((model) => model.id === id('compatible'))?.enabled ?? true,
        };
      },
      (value) => value.modelId === id('compatible') && value.enabled === enabled,
      `default model toggle ${enabled} preserves its exact configured default`,
    );
    assert.equal(await defaultToggle.isChecked(), enabled);
  }
  async function choose(alias: string) {
    await closeNativeSettingsPage(app!);
    const picker = page.getByRole('region', { name: '下一轮模型选择', exact: true });
    const popup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
    if (!(await popup.count())) await picker.locator('[data-model-trigger]').click();
    await popup.getByRole('button', { name: /^选择模型，当前/ }).click();
    await popup
      .getByRole('tablist', { name: '模型提供商', exact: true })
      .getByRole('tab', { name: aliases.find(([id]) => id === alias)![1], exact: true })
      .click();
    const model = models.find((entry) => entry.provider === alias)!;
    await popup.getByRole('option').getByText(model.model, { exact: true }).click();
    await popup.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.equal(
      (await page.locator('[data-model-picker] [data-model-trigger]').innerText())
        .trim()
        .split('\n')[0],
      model.model,
    );
  }
  async function effort(value: string) {
    const picker = page.getByRole('region', { name: '下一轮模型选择', exact: true });
    const popup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
    if (!(await popup.count())) await picker.locator('[data-model-trigger]').click();
    const label = ({ low: '轻度', high: '高' } as Record<string, string>)[value];
    assert.ok(label, 'fixture requests an explicit supported effort');
    const slider = popup.getByRole('slider', { name: '思考程度', exact: true });
    await slider.press('Home');
    for (let step = 0; step < 6 && (await slider.getAttribute('aria-valuetext')) !== label; step++)
      await slider.press('ArrowRight');
    assert.equal(await slider.getAttribute('aria-valuetext'), label);
    await popup.press('Escape');
  }
  async function send(marker: string) {
    await closeNativeSettingsPage(app!);
    const preparing =
      (await page.getByRole('textbox', { name: '新对话草稿', exact: true }).count()) > 0;
    const content = preparing ? marker : `New task: ${marker}`;
    await page
      .getByRole('textbox', { name: preparing ? '新对话草稿' : '当前会话私有草稿', exact: true })
      .fill(content);
    const button = page.getByRole('button', {
      name: preparing ? '发送首条消息' : '发送明确的新轮次',
      exact: true,
    });
    await button.click();
    const v = await until(
      state,
      (v) =>
        !!v.selection?.runs.some(
          (r) => r.status === 'completed' && !runs.some((x) => x.id === r.id),
        ),
      `${marker} run missing`,
    );
    const run = v.selection!.runs.find(
      (r) => r.status === 'completed' && !runs.some((x) => x.id === r.id),
    )!;
    runs.push({
      id: run.id,
      sessionId: v.selection!.session.id,
      marker,
      content,
      modelId: id(marker.split('_')[1]!),
    });
    stage('run_complete', { marker, runId: run.id });
  }
  await choose('openai');
  await effort('high');
  assert.equal(readConfiguration().modelId, id('compatible'));
  await select('b');
  await until(
    async () =>
      (await page.locator('[data-model-picker] [data-model-trigger]').innerText())
        .trim()
        .split('\n')[0],
    (value) => value === '选择模型',
    'unselected B model trigger ready',
  );
  assert.equal(
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).isDisabled(),
    true,
    'unselected B cannot borrow A or the global default',
  );
  const untouchedB = await page.evaluate(
    async () =>
      await window.kiteNative!.request({
        method: 'input.models.read',
        generation: 1,
      }),
  );
  assert.equal((untouchedB as { selectedModelId?: string }).selectedModelId, undefined);
  assert.equal(readConfiguration().modelId, id('compatible'));
  await select('a');
  await send('NATIVE_openai_effort');
  await choose('ollama');
  await send('NATIVE_ollama_noeffort');
  await choose('deepseek');
  await send('NATIVE_deepseek_noeffort');
  await choose('compatible');
  await effort('low');
  await send('NATIVE_compatible_effort');
  await closeNativeSettingsPage(app!);
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('New task: NATIVE_compatible_held');
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  const held = await until(
    state,
    (v) => v.selection!.runs.some((r) => r.isActive),
    'held A missing',
  );
  const heldRun = held.selection!.runs.find((r) => r.isActive)!;
  await until(
    async () => Number(await (await fetch(`${control}/count`)).text()),
    (v) => v === 5,
    'original physical A not held',
  );
  await choose('openai');
  await effort('high');
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  settingsUi = await setDefaultModel(page, settingsUi, id('openai'), 'OpenAI');
  await until(
    async () => readConfiguration().modelId,
    (v) => v === id('openai'),
    'changed default B absent',
  );
  await closeNativeSettingsPage(app!);
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('Follow up: NATIVE_plain_steer');
  await page.getByRole('button', { name: '排队后续输入', exact: true }).click();
  await page
    .locator('.composer-queue-row')
    .filter({ hasText: 'Follow up: NATIVE_plain_steer' })
    .getByRole('button', { name: '引导发送排队消息', exact: true })
    .click();
  const steered = await until(
    state,
    (v) => v.callerSubmissions!.some((row) => row.request.kind === 'input.steer'),
    'original steer missing',
  );
  steers.push(steered.callerSubmissions!.find((row) => row.request.kind === 'input.steer')!);
  await fetch(`${control}/release`);
  await until(
    state,
    (v) => v.selection!.runs.some((r) => r.id === heldRun.id && r.status === 'completed'),
    'original held A incomplete',
  );
  runs.push({
    id: heldRun.id,
    sessionId: 'a',
    marker: 'NATIVE_compatible_held',
    content: 'New task: NATIVE_compatible_held',
    modelId: id('compatible'),
  });
  await send('NATIVE_openai_next');
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  settingsUi = await setDefaultModel(page, settingsUi, id('compatible'), 'OpenAI-compatible');
  await until(
    async () => readConfiguration().modelId,
    (v) => v === id('compatible'),
    'new session default A missing',
  );
  const beforeCreate = Number(await (await fetch(`${control}/count`)).text());
  await closeNativeSettingsPage(app!);
  await page.getByRole('button', { name: '在 Providers 中新建对话', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.locator('.new-conversation-page').waitFor();
  assert.equal(Number(await (await fetch(`${control}/count`)).text()), beforeCreate);
  assert.equal(await page.getByRole('textbox', { name: '新对话草稿', exact: true }).count(), 1);
  // A valid explicit same-Store recommendation restores A's last deliberate OpenAI choice,
  // independently of the now-compatible global default. A re-selection below remains explicit.
  await page
    .getByRole('region', { name: '下一轮模型选择', exact: true })
    .getByRole('button', { name: '模型：model-openai，思考程度：高', exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole('button', { name: '发送首条消息', exact: true }).isDisabled(),
    true,
  );
  const unbound = await page.evaluate(
    async () =>
      await window.kiteNative!.request({ method: 'conversation.models.read', generation: 1 }),
  );
  assert.equal((unbound as { selectedModelId?: string }).selectedModelId, undefined);
  await choose('openai');
  await send('NATIVE_openai_newsession');
  const newSession = runs.at(-1)!;
  await until(
    state,
    (value) =>
      value.selection?.session.id === newSession.sessionId &&
      value.selection.session.title === 'Providers',
    'original first-input session did not receive its model title',
  );
  await page.locator('.session-header').getByText('Providers', { exact: true }).waitFor();
  stage('original_session_named', { sessionId: newSession.sessionId, runId: newSession.id });
  await select('a');
  // Drop exactly the first completed physical save response; never replace its Service result.
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  await settingsUi
    .getByRole('button', { name: '管理 OpenAI-compatible 的模型', exact: true })
    .click();
  await settingsUi
    .getByRole('textbox', { name: '提供商名称', exact: true })
    .fill('Updated provider');
  assert.equal(await settingsUi.locator('.connection-models-page').count(), 1);
  await app!.evaluate(() => {
    (globalThis as ProviderFixtureGlobal).dropProviderSave = true;
  });
  await settingsUi.getByRole('button', { name: '保存提供商配置', exact: true }).click();
  const unknown = await until(
    state,
    (v) => !!v.providerSettingsSubmissions?.some((s) => s.phase === 'unknown'),
    'dropped response did not retain original',
  );
  const original = unknown.providerSettingsSubmissions!.find((s) => s.phase === 'unknown')!;
  originals.push(original);
  counts.push(await app!.evaluate(() => (globalThis as ProviderFixtureGlobal).providerPhysical));
  assert.equal(counts[0]!.filter((x) => x.method === 'POST').length, 5 + models.length + 2);
  assert.equal(counts[0]!.filter((x) => x.path.includes('/host-mutations/')).length, 0);
  const persisted = await app!.evaluate(
    (_, { home, commandId }) => {
      const { DatabaseSync } = process.getBuiltinModule(
        'node:sqlite',
      ) as typeof import('node:sqlite');
      const db = new DatabaseSync(
        `${home}/.kite-code/unified-agent/default/desktop-private/data.sqlite`,
        { readOnly: true },
      );
      try {
        return {
          version: db.prepare('PRAGMA user_version').get()!.user_version,
          mcpRows: db.prepare('SELECT COUNT(*) AS count FROM mcp_intents').get()!.count,
          row: db
            .prepare('SELECT state FROM configuration_intents WHERE command_id=?')
            .get(commandId)?.state,
        };
      } finally {
        db.close();
      }
    },
    { home, commandId: original.commandId },
  );
  assert.equal(persisted.version, 12);
  assert.equal(persisted.mcpRows, 0);
  assert.equal(typeof persisted.row, 'string');
  const safeRow = JSON.parse(persisted.row as string);
  assert.equal(safeRow.input.commandId, original.commandId);
  assert.equal(safeRow.state.phase, 'unknown');
  assert.equal('secret' in safeRow.input, false);
  assert.equal(JSON.stringify(safeRow).includes('owned-fixture-'), false);
  stage('cold_safe_original', { commandId: original.commandId, version: persisted.version });
  await close();
  page = await launch();
  await select('a');
  const coldRoute = await page.evaluate(
    async () => await window.kiteNative!.request({ method: 'input.models.read', generation: 1 }),
  );
  assert.equal((coldRoute as { selectedModelId?: string }).selectedModelId, id('openai'));
  assert.equal(readConfiguration().modelId, id('compatible'));
  const before = Number(await (await fetch(`${control}/count`)).text());
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  await settingsUi.getByRole('button', { name: '查看结果', exact: true }).click();
  await until(
    state,
    (v) =>
      v.providerSettingsSubmissions?.find((s) => s.commandId === original.commandId)?.phase ===
      'applied',
    'cold original explicit lookup missing',
  );
  counts.push(await app!.evaluate(() => (globalThis as ProviderFixtureGlobal).providerPhysical));
  assert.equal(counts[1]!.filter((x) => x.method === 'POST').length, 0);
  assert.equal(
    counts[1]!.filter((x) => x.path === `/v1/host-mutations/${original.commandId}`).length,
    1,
  );
  assert.equal(Number(await (await fetch(`${control}/count`)).text()), before);
  await closeNativeSettingsPage(app!);
  await page
    .getByRole('region', { name: '下一轮模型选择' })
    .getByRole('button', { name: '模型：model-openai，思考程度：高', exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole('region', { name: '下一轮模型选择' })
      .getByRole('button', { name: '模型：model-openai，思考程度：高', exact: true })
      .count(),
    1,
  );
  // Only revoke this fixture's exact generated opaque references through the owned Service.
  const refs = models.flatMap((m) => (m.credentialRef ? [m.credentialRef] : []));
  // Capture authenticated transport with an explicit provider metadata GET during cold read.
  await app!.evaluate(async () => {
    const t = globalThis as ProviderFixtureGlobal;
    const existing = t.fetch;
    let transport: OwnedTransport | undefined;
    t.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const u = new URL(String(args[0]));
        if (u.pathname === '/v1/config/user/providers')
          transport = { base: u.origin, headers: args[1]?.headers };
        return existing(...args);
      },
      { preconnect: existing.preconnect },
    );
    t.cleanupTransport = () => transport;
  });
  settingsUi = await openNativeSettingsPage(app!, page);
  await settingsUi.getByRole('button', { name: '模型提供商', exact: true }).click();
  await settingsUi
    .getByRole('button', { name: 'Updated provider 的更多操作', exact: true })
    .waitFor();
  await app!.evaluate(
    async (_, { refs, storeId }) => {
      const t = (globalThis as ProviderFixtureGlobal).cleanupTransport();
      if (!t) throw Error('missing owned transport');
      for (const ref of refs) {
        const r = await fetch(`${t.base}/v1/credentials/${encodeURIComponent(ref)}/revoke`, {
          method: 'POST',
          headers: { ...t.headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            commandId: crypto.randomUUID(),
            expectedStoreId: storeId,
            credentialOwner: 'models',
          }),
        });
        if (!r.ok) throw Error(`owned credential cleanup ${r.status}`);
        const receipt = await r.json();
        if (receipt.state !== 'applied') throw Error('owned credential revoke not applied');
      }
    },
    { refs, storeId },
  );
  await close();
  writeFileSync(
    join(home!, 'provider-report.json'),
    JSON.stringify({
      pids,
      originals,
      runs,
      steers,
      counts,
      models,
      refsRevoked: refs.length,
    } satisfies ProviderReport),
  );
  stage('complete', {
    runs: runs.length,
    physicalSavePosts: counts[0]!.filter((request) => request.method === 'POST').length,
    explicitColdGets: counts[1]!.filter(
      (request) => request.path === `/v1/host-mutations/${original.commandId}`,
    ).length,
    refsRevoked: refs.length,
  });
} catch (error) {
  if (app)
    try {
      const configuration = readConfiguration();
      const refs = configuration.models.flatMap((m) => (m.credentialRef ? [m.credentialRef] : []));
      const root = await nativeRootPage(app, 3000);
      await root.evaluate(
        async () =>
          await window.kiteNative!.request({ method: 'settings.providers.read', generation: 1 }),
      );
      await app.evaluate(
        async (_, { refs, storeId }) => {
          const t = (globalThis as ProviderFixtureGlobal).ownedTransport;
          if (!t && refs.length) throw Error('missing owned cleanup transport');
          for (const ref of refs) {
            const response = await fetch(
              `${t!.base}/v1/credentials/${encodeURIComponent(ref)}/revoke`,
              {
                method: 'POST',
                headers: { ...t!.headers, 'content-type': 'application/json' },
                body: JSON.stringify({
                  commandId: crypto.randomUUID(),
                  expectedStoreId: storeId,
                  credentialOwner: 'models',
                }),
              },
            );
            const receipt = await response.json();
            if (!response.ok || receipt.state !== 'applied') throw Error('owned revoke failed');
          }
        },
        { refs, storeId },
      );
      stage('failed_fixture_owned_credentials_revoked', { count: refs.length });
    } catch (cleanup) {
      console.error('owned_cleanup_failure', String(cleanup));
    }
  if (app)
    try {
      console.error(
        'provider_actual_failure',
        JSON.stringify({
          visible: await (await nativeRootPage(app, 3000)).locator('body').innerText(),
        }),
      );
    } catch {}
  throw error;
} finally {
  if (childPid)
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  if (app) {
    const owned = app;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        owned.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            owned.process().kill('SIGKILL');
            resolve();
          }, 2000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
