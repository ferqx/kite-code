import { expect, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeRequest,
  NativeSelection,
} from '../../src/native-bridge';
import { nativeModelToggleQueue } from '../../src/native-model-toggle-queue';
import {
  configuration,
  deferred,
  effortOptions,
  fixture,
  press,
  windowOption,
} from './native-provider-model-settings-dom.fixture';

test('one settings surface assigns same-name same-endpoint connections by exact model IDs once and retains unmapped models', async () => {
  const state = configuration();
  const f = fixture(async (input) =>
    input.method === 'settings.providers.read'
      ? structuredClone(state.providers)
      : input.method === 'settings.models.read'
        ? structuredClone(state.models)
        : null,
  );
  try {
    await f.render();
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(
      f.element.querySelectorAll('button[aria-label^="管理 "][aria-label$=" 的模型"]'),
    ).toHaveLength(3);
    const connections = [...f.element.querySelectorAll('.provider-instance')];
    expect(connections).toHaveLength(2);
    const first = await f.openModels('Same service', 0);
    expect(first.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(first.querySelector('[aria-label="启用模型 a"]')).not.toBeNull();
    expect(connections[0]!.contains(first)).toBe(false);
    expect(f.element.querySelector('.settings-content')!.contains(first)).toBe(false);
    const second = await f.openModels('Same service', 1);
    expect(first.isConnected).toBe(false);
    expect(second.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(second.querySelector('[aria-label="启用模型 b"]')).not.toBeNull();
    expect(second.querySelector('[aria-label="启用模型 a"]')).toBeNull();
    const other = await f.openModels('其他模型');
    expect(second.isConnected).toBe(false);
    expect(other.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(other.querySelector('[aria-label="启用模型 unmapped"]')).not.toBeNull();
    expect(f.toggle('unmapped').closest('.provider-instance')).toBeNull();
    expect(f.element.textContent).toContain('其他模型');
    expect(f.element.querySelector('.settings-model-current')).toBeNull();
    expect(f.element.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
    expect(f.element.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(
      f.element.querySelectorAll(
        '[aria-label="默认模型"], [aria-label="选择默认模型"], [aria-label="搜索默认模型"], [aria-label^="设为默认 "]',
      ),
    ).toHaveLength(0);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(1);
    expect(
      f.calls.some((input) =>
        ['settings.providers.save', 'settings.models.default', 'settings.models.enabled'].includes(
          input.method,
        ),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('one searchable directory puts configured connections first and opens a matching plan without saving or discovering', async () => {
  const { providers, models } = configuration();
  const [first, second] = providers.providers[0]!.connections;
  first!.name = '只读连接';
  first!.canWrite = false;
  second!.name = '工作连接';
  second!.modelNames = ['solo-model'];
  models.models[1]!.model = 'solo-model';
  const f = fixture(async (input) =>
    input.method === 'settings.providers.read'
      ? structuredClone(providers)
      : input.method === 'settings.models.read'
        ? structuredClone(models)
        : null,
  );
  try {
    await f.render();
    expect(f.element.querySelector('[role=tablist]')).toBeNull();
    expect(
      [...f.element.querySelectorAll('.provider-instance .provider-card-name')].map(
        (n) => n.textContent,
      ),
    ).toEqual(['工作连接', '只读连接']);
    expect(f.element.querySelectorAll('[aria-label="添加 Kimi"]')).toHaveLength(1);
    await f.edit('搜索提供商或模型', 'Kimi Code');
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(0);
    await f.click('添加 Kimi');
    expect(f.field('服务商预设').textContent).toBe('Kimi Code · 会员套餐');
    expect(f.field('服务地址').value).toBe('https://api.kimi.com/coding/v1');
    expect(f.field('API key').value).toBe('');
    await f.click('取消');
    expect(f.field('搜索提供商或模型').value).toBe('Kimi Code');
    expect(f.dom.window.document.activeElement).toBe(f.button('添加 Kimi'));
    await f.edit('搜索提供商或模型', ' SOlO-Model ');
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(1);
    const popup = await f.openModels('工作连接');
    expect(popup.querySelectorAll('[role=switch]')).toHaveLength(1);
    expect(f.toggle('b')).not.toBeNull();
    expect(f.field('搜索 工作连接 的模型').value).toBe(' SOlO-Model ');
    expect(
      f.calls
        .map(({ method }) => method)
        .filter((method) => !method.endsWith('.close'))
        .sort(),
    ).toEqual(['settings.models.read', 'settings.providers.read']);
  } finally {
    await f.close();
  }
});

test('a single-model card adds one editable row with name, context and enable state without asking for credentials', async () => {
  const { models, providers } = configuration();
  const connection = providers.providers[0]!.connections[1]!;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.save') {
      connection.modelIds!.push('new');
      connection.modelNames.push('new-model');
      models.models.push({
        ...models.models[1]!,
        id: 'new',
        model: 'new-model',
        enabled: true,
        contextWindowTokens: 131072,
        contextWindowDefaultTokens: 131072,
        contextWindowEditable: true,
      });
      providers.observationId++;
      models.observationId++;
      return {
        kind: 'settings.providers.submission',
        commandId: 'added',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'applied',
        operation: input.operation,
      };
    }
    return null;
  });
  try {
    await f.render();
    const page = await f.openModels('Same service', 1);
    expect(page.querySelectorAll('.settings-model-option')).toHaveLength(1);
    expect(page.querySelectorAll('form')).toHaveLength(1);
    expect(f.field('服务地址').value).toBe('https://same.invalid/v1');
    expect(f.field('提供商名称').value).toBe('Same service');
    expect(page.textContent).not.toContain('编辑连接');
    expect(page.querySelector('.provider-save')).toBeNull();
    await f.edit('搜索 Same service 的模型', 'same');
    await f.click('添加模型');
    expect(f.field('API key')).toBeNull();
    expect(f.field('服务地址').matches(':disabled')).toBe(true);
    expect(f.field('模型名称').value).toBe('');
    const rows = [...page.querySelectorAll('.settings-model-option')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute('aria-label')).toBe('新模型');
    expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
    expect(rows[0]!.textContent).toContain('256K');
    expect(page.querySelector('[aria-label="启用新模型"]')!.getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(f.toggle('b').matches(':disabled')).toBe(true);
    await windowOption(f, '128K');
    await f.edit('模型名称', 'new-model');
    await act(async () => {
      page.querySelector<HTMLElement>('[role=switch][aria-label="启用新模型"]')!.click();
    });
    await press(f, f.field('模型名称'), 'Enter');
    const saves = f.calls.filter((r) => r.method === 'settings.providers.save');
    expect(saves).toHaveLength(1);
    expect(saves[0]!.operation).toEqual({
      kind: 'upsert',
      name: 'Same service',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: 'https://same.invalid/v1',
      protocol: 'chat-completions',
      credential: 'keep',
      modelNames: ['new-model'],
      initialModelSettings: [{ name: 'new-model', enabled: true, contextWindowTokens: 131072 }],
    });
    expect(f.calls.some((input) => input.method === 'settings.providers.discover')).toBe(false);
    expect(f.field('搜索 Same service 的模型').value).toBe('');
    expect(f.toggle('new').getAttribute('aria-checked')).toBe('true');
    expect(f.toggle('b').getAttribute('aria-checked')).toBe('true');
    expect(f.toggle('a')).toBeNull();
  } finally {
    await f.close();
  }
});

test('the new model row validates empty, duplicate and invalid window values before saving and cancels cleanly', async () => {
  const { models, providers } = configuration();
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    return null;
  });
  try {
    await f.render();
    const page = await f.openModels('Same service');
    const originalName = f.field('提供商名称').value;
    await f.click('添加模型');
    expect(page.querySelectorAll('.provider-model-add-row')).toHaveLength(1);
    await f.click('添加模型');
    expect(page.querySelector('.provider-model-add-row [role="alert"]')?.textContent).toBe(
      '请输入模型名称。',
    );
    expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
    await f.edit('模型名称', '   ');
    await f.click('添加模型');
    expect(page.querySelector('.provider-model-add-row [role="alert"]')?.textContent).toBe(
      '请输入模型名称。',
    );
    await f.edit('模型名称', 'same-model');
    await f.click('添加模型');
    expect(page.querySelector('.provider-model-add-row [role="alert"]')?.textContent).toBe(
      '该模型已存在。',
    );
    expect(f.calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
    await f.edit('模型名称', 'valid-model');
    await f.edit('提供商名称', 'Unsaved name');
    await windowOption(f, '自定义');
    await f.edit('自定义 新模型 的上下文长度', '0');
    await press(f, f.field('自定义 新模型 的上下文长度'), 'Enter');
    await f.click('添加模型');
    expect(f.field('自定义 新模型 的上下文长度').getAttribute('aria-invalid')).toBe('true');
    expect(f.calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
    expect(f.field('提供商名称').value).toBe('Unsaved name');
    await f.click('取消');
    expect(page.querySelector('.provider-model-add-row')).toBeNull();
    expect(f.field('模型名称')).toBeNull();
    expect(f.field('提供商名称').value).toBe(originalName);
    expect(f.toggle('a').matches(':disabled')).toBe(false);
  } finally {
    await f.close();
  }
});

test('the new model rows stage multiple distinct names and preferences into one connection save', async () => {
  const { models, providers } = configuration();
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        commandId: 'batch-added',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'applied',
        operation: input.operation,
      };
    return null;
  });
  try {
    await f.render();
    const page = await f.openModels('Same service', 1);
    await f.click('添加模型');
    await f.edit('模型名称', 'first-new');
    await windowOption(f, '128K');
    await act(async () => {
      page.querySelector<HTMLElement>('[role=switch][aria-label="启用新模型"]')!.click();
    });
    await f.click('添加一行');
    expect(page.querySelectorAll('.provider-model-add-row')).toHaveLength(2);
    expect(f.dom.window.document.activeElement).toBe(f.field('模型名称 2'));
    await f.edit('模型名称 2', 'first-new');
    await f.click('添加模型');
    expect(f.calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
    const second = page.querySelector<HTMLElement>(
      '.provider-model-add-row[aria-label="新模型 2"]',
    )!;
    expect(second.querySelector('[role="alert"]')?.textContent).toBe('该模型已存在。');
    expect(f.dom.window.document.activeElement).toBe(f.field('模型名称 2'));
    await f.edit('模型名称 2', 'second-new');
    await act(async () => {
      page.querySelector<HTMLElement>('[role=switch][aria-label="启用新模型 2"]')!.click();
    });
    await f.click('添加模型');
    const saves = f.calls.filter((input) => input.method === 'settings.providers.save');
    expect(saves).toHaveLength(1);
    expect(saves[0]!.operation).toEqual({
      kind: 'upsert',
      name: 'Same service',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: 'https://same.invalid/v1',
      protocol: 'chat-completions',
      credential: 'keep',
      modelNames: ['first-new', 'second-new'],
      initialModelSettings: [
        { name: 'first-new', enabled: true, contextWindowTokens: 131072 },
        { name: 'second-new', enabled: true },
      ],
    });
    expect(page.querySelector('.provider-model-add-row')).toBeNull();
  } finally {
    await f.close();
  }
});

test('an existing connection removes a model row through one exact upsert without closing the list', async () => {
  const { models, providers } = configuration();
  const connection = providers.providers[0]!.connections[0]!;
  connection.modelNames = ['alpha', 'beta'];
  connection.modelIds = ['a', 'b'];
  connection.defaultModelIds = ['a'];
  providers.providers[0]!.connections = [connection];
  models.models = [
    {
      id: 'a',
      provider: 'compatible',
      model: 'alpha',
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'b',
      provider: 'compatible',
      model: 'beta',
      enabled: false,
      configured: true,
      diagnostics: [],
    },
  ];
  const results: string[] = [];
  const f = fixture(
    async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(providers);
      if (input.method === 'settings.models.read') return structuredClone(models);
      if (input.method === 'settings.providers.save') {
        connection.modelNames = ['alpha'];
        connection.modelIds = ['a'];
        models.models = models.models.filter((model) => model.id !== 'b');
        providers.observationId++;
        models.observationId++;
        return {
          kind: 'settings.providers.submission',
          commandId: 'removed-beta',
          storeId: 'store',
          observationId: input.observationId,
          phase: 'applied',
          operation: input.operation,
        };
      }
      return null;
    },
    undefined,
    (message) => results.push(message),
  );
  try {
    await f.render();
    const page = await f.openModels('Same service');
    expect(f.toggle('a')).not.toBeNull();
    expect(f.toggle('b')).not.toBeNull();
    await f.click('移除模型 beta');
    const saves = f.calls.filter((input) => input.method === 'settings.providers.save');
    expect(saves).toEqual([
      {
        method: 'settings.providers.save',
        generation: 1,
        observationId: 7,
        operation: {
          kind: 'upsert',
          provider: 'compatible',
          connectionId: 'connection-a',
          baseURL: 'https://same.invalid/v1',
          modelNames: [],
          removeModelNames: ['beta'],
          credential: 'keep',
        },
      },
    ]);
    expect(results).toEqual(['模型已移除']);
    expect(page.isConnected).toBe(true);
    expect(f.toggle('a')).not.toBeNull();
    expect(f.toggle('b')).toBeNull();
    expect(page.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('a rejected model removal keeps the row and shows an actionable message', async () => {
  const { models, providers } = configuration();
  const connection = providers.providers[0]!.connections[0]!;
  connection.modelNames = ['alpha', 'beta'];
  connection.modelIds = ['a', 'b'];
  connection.defaultModelIds = ['a'];
  providers.providers[0]!.connections = [connection];
  models.models = [
    {
      id: 'a',
      provider: 'compatible',
      model: 'alpha',
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'b',
      provider: 'compatible',
      model: 'beta',
      enabled: false,
      configured: true,
      diagnostics: [],
    },
  ];
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        commandId: 'blocked-alpha',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'failed',
        operation: input.operation,
        error: 'provider_default_model_in_use',
      };
    return null;
  });
  try {
    await f.render();
    await f.openModels('Same service');
    await f.click('移除模型 alpha');
    expect(f.toggle('a')).not.toBeNull();
    expect(f.toggle('b')).not.toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast-card')?.textContent).toContain(
      '该模型是当前默认模型，请先切换默认模型后再删除。',
    );
  } finally {
    await f.close();
  }
});

test('refresh discovers once per explicit click, appends only unseen IDs, leaves missing and manual models alone, and cancels on back', async () => {
  const { providers, models } = configuration();
  const item = providers.providers[0]!.connections[1]!;
  item.protocol = 'responses';
  const { id, enabled, model } = models.models[1]!;
  const waiting = deferred<void>();
  const late = deferred<void>();
  let calls = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.discover') {
      calls++;
      if (calls === 1) {
        await waiting.promise;
        throw Object.assign(Error(), { code: 'provider_discovery_auth_failed' });
      }
      if (calls === 4) await late.promise;
      return {
        kind: 'settings.providers.directory',
        modelNames: calls === 4 ? ['late-model'] : ['new-1', 'new-1'],
      };
    }
    if (input.method === 'settings.providers.save') {
      item.modelIds!.push('route-new');
      item.modelNames.push('new-1');
      models.models.push({ ...models.models[1]!, id: 'route-new', model: 'new-1', enabled: false });
      providers.observationId++;
      models.observationId++;
      return {
        kind: 'settings.providers.submission',
        commandId: 'refresh',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'applied',
        operation: input.operation,
      };
    }
    return null;
  });
  const saves = () => f.calls.filter((input) => input.method === 'settings.providers.save');
  try {
    await f.render();
    const detail = await f.openModels('Same service', 1);
    const viewport = detail.querySelector('.connection-models-viewport')!;
    expect(calls).toBe(0);
    expect(detail.querySelectorAll('form')).toHaveLength(1);
    const field = f.field('提供商名称');
    await f.edit('提供商名称', '临时名称');
    expect(f.button('更新模型列表').disabled).toBe(true);
    expect(f.button('添加模型').disabled).toBe(true);
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.panelHost.querySelectorAll('aside')).toHaveLength(1);
    expect(viewport.isConnected).toBe(true);
    await f.click('取消');
    expect(f.field('提供商名称') === field).toBe(true);
    expect(field.value).toBe('Same service');
    expect(f.button('更新模型列表').disabled).toBe(false);
    expect(saves()).toHaveLength(0);
    await f.edit('搜索 Same service 的模型', 'same');
    await f.click('更新模型列表');
    await f.click('更新模型列表');
    expect(calls).toBe(1);
    expect(f.button('更新模型列表').getAttribute('aria-busy')).toBe('true');
    await act(async () => waiting.resolve());
    expect(detail.querySelector('[role=alert]')?.textContent).toContain('检查 API key');
    expect(saves()).toHaveLength(0);
    await f.click('更新模型列表');
    expect(saves()).toHaveLength(1);
    expect(saves()[0]!.operation).toEqual({
      kind: 'upsert',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: item.baseURL,
      protocol: 'responses',
      credential: 'keep',
      modelNames: ['new-1'],
    });
    expect(saves()[0]).not.toHaveProperty('secret');
    expect(detail.textContent).toContain('新增 1 个模型');
    expect(detail.querySelector('[role=alert]')).toBeNull();
    expect(f.field('搜索 Same service 的模型').value).toBe('same');
    expect(viewport.isConnected).toBe(true);
    await f.click('清空模型搜索');
    expect(f.toggle('route-new').getAttribute('aria-checked')).toBe('false');
    expect(f.toggle(id).getAttribute('aria-checked')).toBe(String(enabled));
    expect(detail.textContent).toContain(model!);
    await f.click('更新模型列表');
    expect(detail.textContent).toContain('已是最新');
    expect(saves()).toHaveLength(1);
    await f.click('更新模型列表');
    await f.click('关闭');
    const read = f.calls.filter((input) => input.method === 'settings.providers.discover').at(-1)!;
    expect(f.calls.at(-1)).toMatchObject({
      method: 'settings.providers.discover.cancel',
      readId: read.readId,
    });
    await act(async () => late.resolve());
    expect(saves()).toHaveLength(1);
    expect(detail.isConnected).toBe(false);
  } finally {
    waiting.resolve();
    late.resolve();
    await f.close();
  }
});

test('the provider table edits an exact disabled route, coalesces checked levels and preserves filter, scroll and focus', async () => {
  const { providers, models } = configuration();
  const model = models.models[1]!;
  model.enabled = false;
  models.providerEfforts = [
    { connectionId: 'connection-a', choices: null },
    { connectionId: 'connection-b', choices: null },
  ];
  model.contextWindowTokens = 262144;
  model.contextWindowEditable = true;
  model.contextWindowDefaultTokens = 262144;
  model.reasoningEffortChoices = ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'];
  const held = deferred<void>();
  let writes = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (
      input.method === 'settings.models.contextWindow' ||
      input.method === 'settings.models.providerEfforts'
    ) {
      writes++;
      await held.promise;
      if (input.method === 'settings.models.contextWindow')
        model.contextWindowTokens = input.contextWindowTokens ?? 262144;
      else
        models.providerEfforts!.find(
          (entry) => entry.connectionId === input.connectionId,
        )!.choices = input.choices;
      models.observationId++;
      providers.observationId++;
      return {
        kind: 'settings.models.submission',
        commandId: `save-settings-${writes}`,
        scope: 'user',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'applied',
        operation:
          input.method === 'settings.models.contextWindow'
            ? {
                kind: 'contextWindow',
                modelId: input.modelId,
                contextWindowTokens: input.contextWindowTokens,
              }
            : { kind: 'providerEfforts', connectionId: input.connectionId, choices: input.choices },
      };
    }
    return null;
  });
  const saves = () =>
    f.calls.filter(
      (r) =>
        r.method === 'settings.models.contextWindow' ||
        r.method === 'settings.models.providerEfforts',
    );
  try {
    await f.render();
    const page = await f.openModels('Same service', 1);
    expect(page.textContent).toContain('256K');
    expect(page.textContent).not.toMatch(/最大输出|温度|Top P|全局默认|采样/);
    expect(page.querySelectorAll('form')).toHaveLength(1);
    await f.edit('搜索 Same service 的模型', 'same-');
    const viewport = page.querySelector<HTMLElement>('.connection-models-viewport')!;
    viewport.scrollTop = 315;
    await windowOption(f, '128K');
    expect(saves()).toHaveLength(1);
    expect(page.querySelector('.model-capacity')?.textContent).toBe('128K');
    const option = await effortOptions(f);
    for (const label of ['轻度', '极高', 'Max', 'Ultar'])
      await act(async () => option(label).click());
    expect(page.querySelectorAll('.model-effort-select')).toHaveLength(1);
    expect(viewport.querySelector('.model-effort-select')).toBeNull();
    expect(page.querySelector('.model-effort-select')!.textContent).toBe('思考强度中、高');
    expect(option('高').getAttribute('aria-checked')).toBe('true');
    expect(option('极高').getAttribute('aria-checked')).toBe('false');
    expect(writes).toBe(1);
    expect(f.toggle('b').disabled).toBe(false);
    await act(async () => held.resolve());
    expect(f.field('搜索 Same service 的模型').value).toBe('same-');
    expect(viewport.isConnected && viewport.scrollTop === 315).toBe(true);
    expect(f.toggle('b').getAttribute('aria-checked')).toBe('false');
    expect(saves()).toEqual([
      {
        method: 'settings.models.contextWindow',
        generation: 1,
        observationId: 11,
        modelId: 'b',
        contextWindowTokens: 131072,
      },
      {
        method: 'settings.models.providerEfforts',
        generation: 1,
        observationId: 12,
        connectionId: 'connection-b',
        choices: ['medium', 'high'],
      },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.read').slice(1)).toEqual([
      {
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
        afterCommandId: 'save-settings-1',
      },
      {
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
        afterCommandId: 'save-settings-2',
      },
    ]);
    await act(async () => option('中').click());
    expect(option('高').getAttribute('aria-disabled')).toBe('true');
    await act(async () =>
      f.element.querySelector<HTMLElement>('.model-effort-menu [role=menuitem]')!.click(),
    );
    expect(saves().at(-1)).toMatchObject({ connectionId: 'connection-b', choices: null });
    await press(f, option('高'), 'Escape');
    await windowOption(f, '256K');
    expect(saves().at(-1)).toMatchObject({ modelId: 'b', contextWindowTokens: null });
    expect(page.isConnected).toBe(true);
    expect(
      f.calls.some(
        (input) =>
          input.method === 'settings.models.default' || input.method === 'settings.models.enabled',
      ),
    ).toBe(false);
  } finally {
    held.resolve();
    await f.close();
  }
});

test('a custom window validates in the row, keeps the rejected value for correction, and supports Enter and Escape', async () => {
  const { models, providers } = configuration();
  const model = models.models[0]!;
  model.reasoningEffortChoices = ['medium', 'high'];
  model.contextWindowEditable = true;
  model.contextWindowDefaultTokens = 131072;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.models.contextWindow') {
      if (input.contextWindowTokens === 1024)
        throw Object.assign(new Error('model_input_budget_empty'), {
          code: 'model_input_budget_empty',
        });
      model.contextWindowTokens = 200000;
      models.observationId++;
      return {
        kind: 'settings.models.submission',
        commandId: 'fixed-window',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        phase: 'applied',
        operation: {
          kind: 'contextWindow',
          modelId: 'a',
          contextWindowTokens: input.contextWindowTokens,
        },
      };
    }
    return null;
  });
  const custom = '自定义 same-model 的上下文长度';
  const saves = () => f.calls.filter((r) => r.method === 'settings.models.contextWindow');
  try {
    await f.render();
    const detail = await f.openModels('Same service');
    await windowOption(f, '自定义');
    await f.edit(custom, '1234');
    await press(f, f.field(custom), 'Escape');
    expect(f.field(custom)).toBeNull();
    expect(saves()).toHaveLength(0);
    await windowOption(f, '自定义');
    await f.edit(custom, '0');
    await press(f, f.field(custom), 'Enter');
    expect(f.field(custom).getAttribute('aria-invalid')).toBe('true');
    expect(saves()).toHaveLength(0);
    await f.edit(custom, '1K');
    await press(f, f.field(custom), 'Enter');
    expect(detail.querySelector('[role=alert]')?.textContent).toContain('上下文太短');
    expect(saves()).toHaveLength(1);
    await windowOption(f, '自定义');
    expect(f.field(custom).value).toBe('1024');
    await f.edit(custom, '200000');
    await press(f, f.field(custom), 'Enter');
    expect(detail.querySelector('[role=alert]')).toBeNull();
    expect(saves().at(-1)).toMatchObject({ contextWindowTokens: 200000 });
    expect(detail.querySelector('.model-capacity')?.textContent).toBe('200,000');
    expect(detail.isConnected).toBe(true);
  } finally {
    await f.close();
  }
});

test('model parameters awaiting an original result block re-submission and only query the existing command', async () => {
  const { providers, models } = configuration();
  const model = models.models[0]!;
  model.contextWindowEditable = true;
  model.contextWindowDefaultTokens = 262144;
  const clock = providerSyncClock();
  let original: NativeModelSettingsSubmission | undefined;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.models.contextWindow') {
      original = {
        kind: 'settings.models.submission',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        commandId: 'original-parameters',
        phase: 'unknown',
        operation: {
          kind: 'contextWindow',
          modelId: input.modelId,
          contextWindowTokens: input.contextWindowTokens,
        },
      };
      return original;
    }
    if (input.method === 'settings.models.lookup') {
      models.observationId++;
      model.contextWindowTokens = 1048576;
      return { ...original!, phase: 'applied' };
    }
    return null;
  });
  try {
    await f.render();
    const popup = await f.openModels('Same service');
    expect(f.field('温度')).toBeNull();
    await windowOption(f, '1M');
    expect(f.panelHost.textContent).toContain('上下文长度更改结果待确认');
    expect(popup.querySelector('.model-capacity')?.textContent).toBe('1M');
    expect(popup.querySelector<HTMLButtonElement>('.model-capacity')?.disabled).toBe(true);
    await clock.fire();
    expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toEqual([
      { method: 'settings.models.lookup', commandId: 'original-parameters', generation: 1 },
    ]);
    expect(
      f.calls.filter((input) => input.method === 'settings.models.contextWindow'),
    ).toHaveLength(1);
    expect(f.panelHost.querySelectorAll('form')).toHaveLength(1);
    expect(f.element.querySelector('.model-capacity')?.textContent).toBe('1M');
  } finally {
    await f.close();
    clock.close();
  }
});

test('models arriving before connection facts do not flash as unassigned rows', async () => {
  const state = configuration();
  const reading = deferred<NativeProviderSettingsFacts>();
  const f = fixture(async (input) =>
    input.method === 'settings.providers.read'
      ? reading.promise
      : input.method === 'settings.models.read'
        ? structuredClone(state.models)
        : null,
  );
  try {
    await f.render();
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(f.element.querySelector('.provider-other-models')).toBeNull();
    await act(async () => reading.resolve(state.providers));
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(
      (await f.openModels('Same service', 0)).querySelector('[aria-label="启用模型 a"]'),
    ).not.toBeNull();
    expect(
      (await f.openModels('Same service', 1)).querySelector('[aria-label="启用模型 b"]'),
    ).not.toBeNull();
    expect(
      (await f.openModels('其他模型')).querySelector('[aria-label="启用模型 unmapped"]'),
    ).not.toBeNull();
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a provider save synchronously excludes a peer model write and each applied change refreshes both exact configurations', async () => {
  const state = configuration();
  const saving = deferred<NativeProviderSubmission>();
  let savedProvider: NativeProviderSubmission | undefined;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.providers.save') {
      savedProvider = {
        kind: 'settings.providers.submission',
        commandId: 'provider-save',
        storeId: 'store',
        observationId: input.observationId,
        operation: input.operation,
        phase: 'applied',
      };
      return saving.promise;
    }
    if (input.method === 'settings.models.enabled') {
      state.models.models.find((model) => model.id === input.modelId)!.enabled = input.enabled;
      state.models.observationId++;
      state.providers.observationId++;
      return {
        kind: 'settings.models.submission',
        commandId: 'model-save',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'applied',
      };
    }
    return null;
  });
  try {
    await f.render();
    const detail = await f.openModels('Same service');
    const viewport = detail.querySelector('.connection-models-viewport')!;
    await f.click('添加模型');
    await f.edit('模型名称', 'new-route');
    expect(detail.isConnected && viewport.isConnected).toBe(true);
    await act(async () => {
      f.button('添加模型').click();
      f.toggle('a').click();
    });
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(0);
    expect(f.toggle('a').disabled).toBe(true);
    const deleteButton = (await f.openMenu()).querySelector<HTMLElement>('[aria-label^="删除 "]')!;
    expect(deleteButton.getAttribute('aria-disabled')).toBe('true');
    await act(async () => deleteButton.click());
    expect(f.calls.some((input) => input.method === 'settings.providers.remove.confirm')).toBe(
      false,
    );
    state.providers.providers[0]!.connections[0]!.modelIds = ['a', 'new-route'];
    state.providers.providers[0]!.connections[0]!.modelNames.push('new-route');
    state.models.models.push({
      id: 'new-route',
      provider: 'compatible',
      model: 'new-route',
      configured: true,
      enabled: true,
      diagnostics: [],
    });
    state.models.observationId++;
    state.providers.observationId++;
    await act(async () => saving.resolve(savedProvider!));
    await f.openModels('Same service', 0);
    expect(f.toggle('new-route')).not.toBeNull();
    expect(f.panelHost.querySelectorAll('form')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(2);
    await f.openModels('Same service', 1);
    await act(async () => {
      f.toggle('b').click();
      f.panelHost
        .querySelector('form')!
        .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(f.panelHost.querySelector('.provider-save')).toBeNull();
    await f.openModels('Same service', 1);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(false);
    await f.openModels('Same service', 0);
    expect(f.toggle('a').disabled).toBe(false);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(3);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(3);
    expect(f.saved).toBe(2);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: state.models.observationId - 1,
        modelId: 'b',
        enabled: false,
      },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
  } finally {
    saving.resolve(savedProvider!);
    await f.close();
  }
});

for (const owner of ['provider', 'model'] as const) {
  test(`an unknown ${owner} change locks both settings areas until its original lookup applies without a second mutation`, async () => {
    const state = configuration();
    const clock = providerSyncClock();
    state.models.models[0]!.enabled = false;
    let providerSubmission: NativeProviderSubmission | undefined;
    let modelSubmission: NativeModelSettingsSubmission | undefined;
    const writing: boolean[] = [];
    const query = deferred<void>();
    const f = fixture(
      async (input) => {
        if (input.method === 'settings.providers.read') return structuredClone(state.providers);
        if (input.method === 'settings.models.read') return structuredClone(state.models);
        if (input.method === 'settings.providers.save') {
          providerSubmission = {
            kind: 'settings.providers.submission',
            commandId: 'original-provider',
            storeId: 'store',
            observationId: input.observationId,
            operation: input.operation,
            phase: 'unknown',
            credentialState: 'outcome_unknown',
            configurationState: 'outcome_unknown',
          };
          return providerSubmission;
        }
        if (input.method === 'settings.models.enabled') {
          modelSubmission = {
            kind: 'settings.models.submission',
            commandId: 'original-model',
            storeId: 'store',
            scope: 'user',
            observationId: input.observationId,
            operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
            phase: 'unknown',
          };
          return modelSubmission;
        }
        if (input.method === 'settings.providers.lookup') {
          state.providers.observationId++;
          state.models.observationId++;
          return { ...providerSubmission!, phase: 'applied', configurationState: 'published' };
        }
        if (input.method === 'settings.models.lookup') {
          await query.promise;
          state.models.models.find((model) => model.id === 'a')!.enabled = true;
          state.providers.observationId++;
          state.models.observationId++;
          return { ...modelSubmission!, phase: 'applied' };
        }
        return null;
      },
      (busy) => {
        writing.push(busy);
      },
    );
    const editFirst = () => f.edit('提供商名称', 'Connection draft');
    try {
      await f.render();
      await f.openModels('Same service');
      if (owner === 'provider') {
        await editFirst();
        await f.openModels('Same service');
        await f.click('保存提供商配置');
      } else await act(async () => f.toggle('a').click());
      // Keeping this detail open must not authorize a peer write.
      await f.openModels('Same service');
      // The local response must lock peers before a later Native state observation arrives.
      expect(f.toggle('a').disabled).toBe(true);
      // Main may still publish the original unknown observation after a terminal local lookup.
      await f.render(
        providerSubmission ? [providerSubmission] : [],
        modelSubmission ? [modelSubmission] : [],
      );
      if (owner === 'model') await editFirst();
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await f.click('关闭');
      await f.openModels('Same service');
      await editFirst();
      expect(f.button('保存提供商配置').disabled).toBe(true);
      const pendingNotice = () =>
        owner === 'provider'
          ? f.element.querySelector('[aria-label="待确认的提供商更改"]')
          : f.element.querySelector('[aria-label="待确认的模型更改"]');
      const notice = pendingNotice()!;
      expect(notice).not.toBeNull();
      expect(f.calls.some((input) => input.method.endsWith('.lookup'))).toBe(false);
      const writesBeforeLookup = writing.length;
      await act(async () => notice.querySelector<HTMLButtonElement>('button')!.click());
      if (owner === 'model') {
        expect(writing.length).toBe(writesBeforeLookup);
        expect(writing.at(-1)).toBe(false);
        expect(f.toggle('a').disabled).toBe(true);
        await act(async () => query.resolve());
      }
      const lookups = f.calls.filter(
        (input) =>
          input.method === `settings.${owner === 'provider' ? 'providers' : 'models'}.lookup`,
      );
      expect(lookups).toEqual([
        {
          method: owner === 'provider' ? 'settings.providers.lookup' : 'settings.models.lookup',
          generation: 1,
          commandId: owner === 'provider' ? 'original-provider' : 'original-model',
        },
      ]);
      await f.openModels('Same service');
      expect(f.toggle('a').disabled).toBe(false);
      expect(pendingNotice()).toBeNull();
      expect(
        f.calls.filter(
          (input) =>
            input.method === 'settings.providers.save' ||
            input.method === 'settings.models.enabled',
        ),
      ).toHaveLength(1);
      expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(2);
      expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
      expect(f.saved).toBe(1);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

test('a failed peer refresh has no recovery button and reopening settings reads without repeating the save', async () => {
  const state = configuration();
  let modelReads = 0;
  const recovery = deferred<NativeModelSettingsFacts>();
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') {
      if (++modelReads === 2) throw Error('peer_model_read_unavailable');
      if (modelReads === 3) return recovery.promise;
      return structuredClone(state.models);
    }
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        commandId: 'saved-once',
        storeId: 'store',
        observationId: input.observationId,
        operation: input.operation,
        phase: 'applied',
      };
    return null;
  });
  try {
    await f.render();
    await f.openModels('其他模型');
    await f.editConnection();
    await f.edit('提供商名称', 'Connection edit');
    await f.click('保存提供商配置');
    expect(f.panelHost.querySelectorAll('form')).toHaveLength(1);
    await f.openModels('其他模型');
    expect(f.toggle('unmapped').disabled).toBe(true);
    expect(f.element.textContent).toContain('暂时无法读取或更新模型配置，请稍后重新打开设置。');
    expect(f.element.textContent).not.toContain('peer_model_read_unavailable');
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
    expect(f.saved).toBe(1);
    expect(f.element.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(f.element.querySelector('.provider-read-recovery')).toBeNull();
    await f.hide();
    await f.render();
    expect(modelReads).toBe(3);
    await act(async () => recovery.resolve(structuredClone(state.models)));
    expect(f.element.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    await f.openModels('其他模型');
    expect(f.toggle('unmapped').disabled).toBe(false);
    expect(modelReads).toBe(3);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(3);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(3);
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
    expect(f.saved).toBe(1);
  } finally {
    recovery.resolve(structuredClone(state.models));
    await f.close();
  }
});

test('continuous toggles keep peer rows interactive through model continuation and provider flush, with fresh serial observations', async () => {
  const state = configuration();
  state.models.models.push({
    id: 'c',
    model: 'model-c',
    enabled: false,
    configured: true,
    diagnostics: [],
  });
  state.providers.providers[0]!.connections[1]!.modelIds!.push('c');
  const post = deferred<NativeModelSettingsSubmission>();
  const continuation = deferred<NativeModelSettingsFacts>();
  const peer = deferred<NativeProviderSettingsFacts>();
  let first: Extract<NativeRequest, { method: 'settings.models.enabled' }> | undefined;
  let headReleased = false;
  let posts = 0,
    continuations = 0,
    flushes = 0;
  const publish = (
    input: Extract<NativeRequest, { method: 'settings.models.enabled' }>,
    id: string,
  ): NativeModelSettingsSubmission => {
    state.models.models.find((model) => model.id === input.modelId)!.enabled = input.enabled;
    state.models.observationId++;
    state.providers.observationId++;
    return {
      kind: 'settings.models.submission',
      commandId: id,
      storeId: 'store',
      scope: 'user',
      observationId: input.observationId,
      operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
      phase: 'applied',
    };
  };
  const releaseFirst = () => {
    if (first && !headReleased) {
      headReleased = true;
      post.resolve(publish(first, 'continuous-1'));
    }
  };
  const writing: boolean[] = [];
  const f = fixture(
    async (input) => {
      if (input.method === 'settings.providers.read') {
        if (posts && ++flushes === 1) return peer.promise;
        return structuredClone(state.providers);
      }
      if (input.method === 'settings.models.read') {
        if (input.afterCommandId && ++continuations === 1) return continuation.promise;
        return structuredClone(state.models);
      }
      if (input.method === 'settings.models.enabled') {
        posts++;
        if (posts === 1) {
          first = input;
          return post.promise;
        }
        return publish(input, `continuous-${posts}`);
      }
      return null;
    },
    (active) => writing.push(active),
  );
  try {
    await f.render();
    expect(writing).toEqual([false]);
    await f.editConnection(1);
    const popup = await f.openModels('Same service', 1);
    const b = f.toggle('b'),
      c = f.toggle('c');
    await act(async () => b.click());
    expect(posts).toBe(1);
    expect(writing).toEqual([false, true]);
    expect(b.getAttribute('aria-checked') === 'true').toBe(false);
    expect(b.disabled).toBe(false);
    expect(c.disabled).toBe(false);
    await act(async () => b.click());
    await act(async () => c.click());
    expect(b.getAttribute('aria-checked') === 'true').toBe(true);
    expect(c.getAttribute('aria-checked') === 'true').toBe(true);
    expect(posts).toBe(1);
    expect(f.button('更新模型列表').disabled).toBe(true);
    await act(async () => releaseFirst());
    expect(continuations).toBe(1);
    expect(b.getAttribute('aria-checked') === 'true').toBe(true); // Old confirmed false must not cover the newer intent.
    expect(b.disabled).toBe(false);
    expect(c.disabled).toBe(false);
    await act(async () => b.click()); // Collapse the unsent compensation back to applied false.
    expect(b.getAttribute('aria-checked') === 'true').toBe(false);
    expect(posts).toBe(1);
    await act(async () => continuation.resolve(structuredClone(state.models)));
    expect(posts).toBe(2);
    expect(flushes).toBe(1);
    expect(writing).toEqual([false, true]);
    expect(c.getAttribute('aria-checked') === 'true').toBe(true);
    expect(b.disabled).toBe(false);
    expect(c.disabled).toBe(false);
    expect(f.button('更新模型列表').disabled).toBe(true);
    await act(async () => b.click()); // The peer GET must not interrupt a new intent.
    expect(b.getAttribute('aria-checked') === 'true').toBe(true);
    expect(posts).toBe(2);
    await act(async () => peer.resolve(structuredClone(state.providers)));
    expect(posts).toBe(3);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 11,
        modelId: 'b',
        enabled: false,
      },
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 12,
        modelId: 'c',
        enabled: true,
      },
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 13,
        modelId: 'b',
        enabled: true,
      },
    ]);
    expect(
      f.calls.filter((input) => input.method === 'settings.models.read' && input.afterCommandId),
    ).toEqual([
      {
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
        afterCommandId: 'continuous-1',
      },
      {
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
        afterCommandId: 'continuous-2',
      },
      {
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
        afterCommandId: 'continuous-3',
      },
    ]);
    expect(f.toggle('b')).toBe(b);
    expect(f.toggle('c')).toBe(c);
    expect(popup.querySelectorAll('[role="switch"]')).toHaveLength(2);
    expect(
      b.getAttribute('aria-checked') === 'true' && c.getAttribute('aria-checked') === 'true',
    ).toBe(true);
    expect(b.disabled || c.disabled).toBe(false);
    expect(state.models.models.find((model) => model.id === 'b')!.enabled).toBe(true);
    expect(state.models.models.find((model) => model.id === 'c')!.enabled).toBe(true);
    expect(f.saved).toBe(2);
    expect(writing).toEqual([false, true, false]);
    // An untouched connection follows the new observation, ready for its first edit.
    expect(f.panelHost.querySelector('[role="alert"]')).toBeNull();
    await f.edit('提供商名称', 'Fresh name');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
  } finally {
    peer.resolve(structuredClone(state.providers));
    continuation.resolve(structuredClone(state.models));
    releaseFirst();
    await f.close();
  }
});

test('a sixty-model connection retains its reading state and submits the exact original route', async () => {
  const state = configuration();
  const routes = Array.from({ length: 60 }, (_, index) => ({
    id: `route-${String(index).padStart(3, '0')}`,
    provider: 'compatible',
    model: `Remote Model ${String(index).padStart(2, '0')}`,
    enabled: index % 2 === 0,
    configured: true,
    diagnostics: [],
  }));
  state.models.models = routes;
  state.models.defaultModelId = routes[0]!.id;
  state.models.observationId = 41;
  state.providers.providers[0]!.connections = [
    {
      ...state.providers.providers[0]!.connections[0]!,
      name: 'Catalog service',
      modelIds: routes.map((model) => model.id),
      modelNames: routes.map((model) => model.model),
      defaultModelIds: [routes[0]!.id],
    },
  ];
  let original: NativeModelSettingsSubmission | undefined;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.models.enabled') {
      original = {
        kind: 'settings.models.submission',
        commandId: 'catalog-original',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'unknown',
      };
      return original;
    }
    if (input.method === 'settings.models.lookup') {
      state.models.models.find((model) => model.id === 'route-059')!.enabled = true;
      state.models.observationId++;
      state.providers.observationId++;
      return { ...original!, phase: 'applied' };
    }
    return null;
  });
  const switches = () => f.element.querySelectorAll('[role="switch"]');
  try {
    await f.render();
    const trigger = f.button('管理 Catalog service 的模型');
    expect(trigger.hasAttribute('aria-expanded')).toBe(false);
    expect(trigger.querySelector('.connection-models-action')).toBeNull();
    expect(trigger.textContent).toContain('30 / 60 个模型已启用');
    expect(switches()).toHaveLength(0);
    const popup = await f.openModels('Catalog service');
    expect(switches()).toHaveLength(60);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    const search = popup.querySelector('[aria-label="搜索 Catalog service 的模型"]');
    expect(popup.querySelector('[aria-label="筛选 Catalog service 的模型"]')).toBeNull();
    const viewport = popup.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"][aria-label="Catalog service 的模型列表"]',
    )!;
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(search?.getAttribute('type')).toBe('search');
    expect(f.dom.window.document.activeElement === search).toBe(true);
    const reads = f.calls.length;
    // JSDOM has no layout; retain a non-zero observed scroll position through the state transitions.
    await act(async () => {
      viewport.scrollTop = 1440;
      viewport.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: true }));
    });
    expect(viewport.scrollTop).toBe(1440);
    expect(f.calls).toHaveLength(reads);
    const route = f.toggle('route-059');
    const row = route.closest('label');
    expect(route.getAttribute('aria-checked') === 'true').toBe(false);
    await act(async () => {
      route.focus({ preventScroll: true });
      route.click();
    });
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 41,
        modelId: 'route-059',
        enabled: true,
      },
    ]);
    expect(switches()).toHaveLength(60);
    expect(f.toggle('route-059') === route).toBe(true);
    expect(route.closest('label') === row).toBe(true);
    expect(route.getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.dom.window.document.activeElement === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(f.toggle('route-059').disabled).toBe(true);
    expect(f.element.querySelector('.settings-model-current')).toBeNull();
    expect(f.calls.some((input) => input.method === 'settings.models.lookup')).toBe(false);
    expect(f.element.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
    expect(f.element.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(1);
    expect(f.button('管理 Catalog service 的模型') === trigger).toBe(true);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(popup.querySelector('[data-slot="scroll-area-viewport"]') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(switches()).toHaveLength(60);
    expect(f.toggle('route-059') === route).toBe(true);
    expect(f.toggle('route-059').disabled).toBe(true);
    const notice = f.element.querySelector('[aria-label="待确认的模型更改"]')!;
    await act(async () => notice.querySelector<HTMLButtonElement>('button')!.click());
    expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toEqual([
      { method: 'settings.models.lookup', generation: 1, commandId: 'catalog-original' },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(2);
    expect(popup.querySelector('[data-slot="scroll-area-viewport"]') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(switches()).toHaveLength(60);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(f.toggle('route-059') === route).toBe(true);
    expect(f.toggle('route-059').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.toggle('route-059').disabled).toBe(false);
    expect(trigger.textContent).toContain('31 / 60 个模型已启用');
    expect(f.saved).toBe(1);
  } finally {
    await f.close();
  }
});

test('failed provider flush preserves applied model results and lets the accepted model queue continue', async () => {
  const state = configuration();
  const flush = deferred<void>();
  let posts = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') {
      if (posts) {
        await flush.promise;
        throw new Error('peer_model_read_unavailable');
      }
      return structuredClone(state.providers);
    }
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.models.enabled') {
      posts++;
      state.models.models.find((model) => model.id === input.modelId)!.enabled = input.enabled;
      state.models.observationId++;
      return {
        kind: 'settings.models.submission',
        commandId: 'applied-before-flush-failure',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'applied',
      };
    }
    return null;
  });
  try {
    await f.render();
    await f.openModels('Same service', 1);
    const b = f.toggle('b');
    await act(async () => b.click());
    expect(posts).toBe(1);
    expect(b.getAttribute('aria-checked') === 'true').toBe(false);
    expect(b.disabled).toBe(false);
    await act(async () => b.click());
    expect(b.getAttribute('aria-checked') === 'true').toBe(true);
    expect(posts).toBe(1);
    await act(async () => flush.resolve());
    expect(posts).toBe(2);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.toggle('b').disabled).toBe(false);
    expect(state.models.models.find((model) => model.id === 'b')!.enabled).toBe(true);
    expect(f.saved).toBe(2);
    expect(f.dom.window.document.querySelector('.native-toast-card')).toBeNull();
    expect(f.dom.window.document.querySelector('[role="alert"]')?.textContent).toContain(
      '暂时无法读取提供商配置',
    );
  } finally {
    flush.resolve();
    await f.close();
  }
});

function providerSyncClock() {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  let serial = 800000;
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  globalThis.setTimeout = ((
    callback: (...args: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    if ([250, 1000, 3000, 10000].includes(delay ?? 0)) {
      const id = ++serial as unknown as ReturnType<typeof setTimeout>;
      timers.set(id, () => callback(...args));
      return id;
    }
    return originalSet(callback, delay, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    if (!timers.delete(id)) originalClear(id);
  }) as typeof clearTimeout;
  return {
    get pending() {
      return timers.size;
    },
    async fire() {
      const next = timers.entries().next().value;
      expect(next).not.toBeUndefined();
      timers.delete(next![0]);
      await act(async () => {
        next![1]();
        await Promise.resolve();
      });
    },
    close() {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
      timers.clear();
    },
  };
}

test('a model publication forces a newer Provider GET instead of borrowing an older automatic retry or rebasing a later draft', async () => {
  const clock = providerSyncClock();
  const state = configuration();
  const stale = deferred<NativeProviderSettingsFacts>();
  let reads = 0,
    posts = 0;
  let captured!: NativeProviderSettingsFacts;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') {
      reads++;
      if (reads === 2) throw Error('peer_model_read_unavailable');
      if (reads === 3) {
        captured = structuredClone(state.providers);
        return stale.promise;
      }
      return structuredClone(state.providers);
    }
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.models.enabled') {
      posts++;
      state.models.models.find((model) => model.id === input.modelId)!.enabled = input.enabled;
      state.models.observationId++;
      if (posts === 2) {
        state.providers.providers[0]!.connections[1]!.name = 'Newest snapshot';
        state.providers.observationId = 20;
      }
      return {
        kind: 'settings.models.submission',
        commandId: `model-publication-${posts}`,
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'applied',
      };
    }
    return null;
  });
  try {
    await f.render();
    await f.openModels('Same service', 1);
    const row = f.toggle('b');
    await act(async () => row.click());
    expect(posts).toBe(1);
    expect(row.getAttribute('aria-checked') === 'true').toBe(false);
    expect(row.disabled).toBe(false);
    expect(reads).toBe(2);
    expect(f.dom.window.document.querySelector('.native-toast-card')).toBeNull();
    expect(f.dom.window.document.querySelector('[role="alert"]')?.textContent).toContain(
      '暂时无法读取提供商配置',
    );
    expect(clock.pending).toBe(1);
    await clock.fire();
    expect(reads).toBe(3);
    expect(clock.pending).toBe(0);
    expect(f.dom.window.document.querySelector('[role="alert"]')?.textContent).toContain(
      '暂时无法读取提供商配置',
    );
    expect(row.disabled).toBe(false);
    await act(async () => row.click());
    expect(posts).toBe(2);
    expect(reads).toBe(4);
    expect(f.dom.window.document.body.textContent).not.toContain('暂时无法读取提供商配置');
    expect(f.toggle('b') === row).toBe(true);
    expect(row.getAttribute('aria-checked') === 'true').toBe(true);
    expect(row.disabled).toBe(false);
    expect(
      f.dom.window.document.querySelector('.native-toast-card')?.textContent ?? '',
    ).not.toContain('peer_model_read_unavailable');
    expect(f.element.textContent).toContain('Newest snapshot');
    expect(f.saved).toBe(2);
    await f.editConnection();
    await f.edit('提供商名称', 'Keep latest draft');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    await act(async () => stale.resolve(captured));
    expect(f.field('提供商名称').value).toBe('Keep latest draft');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.element.textContent).toContain('Newest snapshot');
    expect(reads).toBe(4);
    expect(posts).toBe(2);
    expect(clock.pending).toBe(0);
  } finally {
    stale.resolve(captured ?? state.providers);
    await f.close();
    clock.close();
  }
});

test('a retained Provider request without an original ID hard-blocks ready model facts while the reopened Provider read is still pending', async () => {
  const state = configuration();
  const clock = providerSyncClock();
  const heldRead = deferred<void>();
  let hold = false;
  let original: NativeProviderSubmission | undefined;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') {
      if (hold) await heldRead.promise;
      return structuredClone(state.providers);
    }
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.providers.save') {
      original = {
        kind: 'settings.providers.submission',
        commandId: 'retained-provider-original',
        storeId: 'store',
        observationId: input.observationId,
        operation: structuredClone(input.operation),
        phase: 'unknown',
      };
      throw Error('network_outcome_unknown');
    }
    if (input.method === 'state')
      return {
        generation: 1,
        directory: { storeId: 'store', workspaces: [], sessions: [] },
        creationSubmissions: [],
        inputSubmissions: [],
        permissionSubmissions: [],
        interactionSubmissions: [],
        providerSettingsSubmissions: [original!],
      };
    if (input.method === 'settings.providers.lookup') return { ...original!, phase: 'applied' };
    return null;
  });
  try {
    await f.render();
    await f.editConnection();
    await f.edit('提供商名称', 'Original request');
    await f.click('保存提供商配置');
    await f.hide();
    hold = true;
    await f.render();
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(2);
    const queue = nativeModelToggleQueue(f.bridge, 1, '1/store/selected/1', 'store');
    expect(queue.getSnapshot().facts?.models.find((model) => model.id === 'b')).toBeDefined();
    // Exercise the real queue behind this mounted Wrapper while its Provider
    // facts do not yet exist: the retained sent Store must still own the lock.
    await act(async () =>
      queue.toggle({
        method: 'settings.models.enabled',
        generation: 1,
        observationId: state.models.observationId,
        modelId: 'b',
        enabled: false,
      }),
    );
    expect(f.calls.filter((call) => call.method === 'settings.models.enabled')).toHaveLength(0);
    await act(async () => heldRead.resolve());
    await f.openModels('Same service', 1);
    expect(f.toggle('b').disabled).toBe(true);
    await act(async () => f.toggle('b').click());
    expect(f.calls.filter((call) => call.method === 'settings.models.enabled')).toHaveLength(0);
    await clock.fire();
    expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
      {
        method: 'settings.providers.lookup',
        generation: 1,
        commandId: 'retained-provider-original',
      },
    ]);
    expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
    expect(f.toggle('b').disabled).toBe(false);
    expect(f.saved).toBe(1);
  } finally {
    heldRead.resolve();
    await f.close();
    clock.close();
  }
});

test('a model mutation without a result or watcher blocks peer provider writes until its original is known', async () => {
  const state = configuration();
  const originalState = deferred<null>();
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.models.enabled') throw Error('network_outcome_unknown');
    if (input.method === 'state') return originalState.promise;
    return null;
  });
  try {
    await f.render();
    await f.editConnection();
    expect(f.panelHost.querySelector('.provider-save')).toBeNull();
    await f.openModels('Same service');
    await act(async () => f.toggle('a').click());
    expect(f.toggle('a').disabled).toBe(true);
    await f.edit('提供商名称', 'Draft while waiting');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await f.click('保存提供商配置');
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(0);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.saved).toBe(0);
  } finally {
    nativeModelToggleQueue(f.bridge, 1, '1/store/selected/1', 'store').detach(true);
    originalState.resolve(null);
    await f.close();
  }
});

for (const terminal of ['applied', 'failed'] as const) {
  test(`a reopened cold Provider ${terminal} watcher refreshes both peers once without replaying or rebasing a draft`, async () => {
    const state = configuration();
    const clock = providerSyncClock();
    const lookup = deferred<NativeProviderSubmission>();
    const original: NativeProviderSubmission = {
      kind: 'settings.providers.submission',
      commandId: 'closed-view-original',
      storeId: 'store',
      observationId: 4,
      operation: {
        kind: 'remove',
        provider: 'compatible',
        connectionId: 'connection-b',
        baseURL: 'https://same.invalid/v1',
        modelNames: [],
        credential: 'none',
      },
      phase: 'unknown',
    };
    const f = fixture(async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(state.providers);
      if (input.method === 'settings.models.read') return structuredClone(state.models);
      if (input.method === 'settings.providers.lookup') return lookup.promise;
      return null;
    });
    try {
      await f.render([original]);
      await clock.fire();
      await f.hide();
      await f.render([original]);
      await f.editConnection();
      await f.edit('提供商名称', 'Keep this newer draft');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(2);
      state.providers.observationId++;
      state.models.observationId++;
      if (terminal === 'applied') {
        state.providers.providers[0]!.connections.pop();
        state.models.models = state.models.models.filter((model) => model.id !== 'b');
      }
      await act(async () => lookup.resolve({ ...original, phase: terminal }));
      // Main's terminal watcher reaches the new component, not the closed lookup owner.
      await f.render([{ ...original, phase: terminal }]);
      expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(3);
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(3);
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
      expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(
        terminal === 'applied' ? 1 : 2,
      );
      expect(f.field('提供商名称').value).toBe('Keep this newer draft');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.element.querySelector('[aria-label="待确认的提供商更改"]')).toBeNull();
      await f.render([{ ...original, phase: terminal }]);
      expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(3);
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(3);
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
        { method: 'settings.providers.lookup', generation: 1, commandId: original.commandId },
      ]);
      expect(
        f.calls.some((call) =>
          [
            'settings.providers.save',
            'settings.models.enabled',
            'settings.models.default',
          ].includes(call.method),
        ),
      ).toBe(false);
      expect(clock.pending).toBe(0);
    } finally {
      lookup.resolve({ ...original, phase: terminal });
      await f.close();
      clock.close();
    }
  });
}

test('a terminal Provider watcher supersedes an older GET and never accepts its late facts', async () => {
  const state = configuration();
  const clock = providerSyncClock();
  const oldRead = deferred<NativeProviderSettingsFacts>();
  const original: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'watcher-before-read',
    storeId: 'store',
    observationId: 4,
    operation: {
      kind: 'remove',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: 'https://same.invalid/v1',
      modelNames: [],
      credential: 'none',
    },
    phase: 'unknown',
  };
  let reads = 0;
  const before = structuredClone(state.providers);
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') {
      if (++reads === 1) return oldRead.promise;
      return structuredClone(state.providers);
    }
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    return null;
  });
  try {
    await f.render([original]);
    state.providers.providers[0]!.connections.pop();
    state.providers.observationId++;
    state.models.models = state.models.models.filter((model) => model.id !== 'b');
    state.models.observationId++;
    await f.render([{ ...original, phase: 'applied' }]);
    expect(reads).toBe(2);
    expect(f.saved).toBe(1);
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(2);
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(1);
    await act(async () => oldRead.resolve(before));
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(reads).toBe(2);
    expect(f.saved).toBe(1);
    expect(clock.pending).toBe(0);
  } finally {
    oldRead.resolve(before);
    await f.close();
    clock.close();
  }
});

test('foreign, mismatched and stale-view Provider terminals cannot start a recovery read or notify peers', async () => {
  const state = configuration();
  const clock = providerSyncClock();
  const original: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'current-original',
    storeId: 'store',
    observationId: 4,
    operation: {
      kind: 'remove',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: 'https://same.invalid/v1',
      modelNames: [],
      credential: 'none',
    },
    phase: 'unknown',
  };
  const f = fixture(async (input) =>
    input.method === 'settings.providers.read'
      ? structuredClone(state.providers)
      : input.method === 'settings.models.read'
        ? structuredClone(state.models)
        : null,
  );
  try {
    await f.render([original]);
    await f.render([
      original,
      { ...original, commandId: 'foreign-original', storeId: 'other-store', phase: 'applied' },
    ]);
    await f.openModels('Same service', 1);
    expect(f.toggle('b').disabled).toBe(true);
    expect(f.saved).toBe(0);
    expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(1);
    for (const mismatch of [
      { ...original, observationId: 5, phase: 'applied' as const },
      {
        ...original,
        operation: { ...original.operation, connectionId: 'connection-a' },
        phase: 'applied' as const,
      },
    ]) {
      await f.render([original]);
      await f.render([mismatch]);
      expect(f.saved).toBe(0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(1);
    }
    await f.render([original]);
    await f.render([{ ...original, phase: 'applied' }], [], {
      storeId: 'store',
      session: { id: 'new-session', workspaceId: 'w' },
      viewSelection: 2,
    } as NativeSelection);
    // Only the new identity's ordinary initial observations are allowed.
    expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(2);
    expect(f.saved).toBe(0);
    expect(
      f.calls.some((call) => call.method.endsWith('.lookup') || call.method.endsWith('.save')),
    ).toBe(false);
  } finally {
    await f.close();
    clock.close();
  }
});

test('a terminal Provider watcher survives a lost reply from the active automatic lookup', async () => {
  const state = configuration();
  const clock = providerSyncClock();
  let reject!: (reason: Error) => void;
  const lookup = new Promise<NativeProviderSubmission>((_resolve, fail) => {
    reject = fail;
  });
  const original: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'watcher-before-lost-reply',
    storeId: 'store',
    observationId: 4,
    operation: {
      kind: 'remove',
      provider: 'compatible',
      connectionId: 'connection-b',
      baseURL: 'https://same.invalid/v1',
      modelNames: [],
      credential: 'none',
    },
    phase: 'unknown',
  };
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.providers.lookup') return lookup;
    return null;
  });
  try {
    await f.render([original]);
    await clock.fire();
    state.providers.providers[0]!.connections.pop();
    state.providers.observationId++;
    state.models.models = state.models.models.filter((model) => model.id !== 'b');
    state.models.observationId++;
    await f.render([{ ...original, phase: 'applied' }]);
    expect(f.saved).toBe(0);
    await act(async () => reject(Error('network_outcome_unknown')));
    expect(f.saved).toBe(1);
    expect(f.calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(2);
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toHaveLength(1);
    expect(
      f.calls.some((call) =>
        ['settings.providers.save', 'settings.models.enabled', 'settings.models.default'].includes(
          call.method,
        ),
      ),
    ).toBe(false);
    expect(clock.pending).toBe(0);
  } finally {
    reject(Error('network_outcome_unknown'));
    await f.close();
    clock.close();
  }
});
