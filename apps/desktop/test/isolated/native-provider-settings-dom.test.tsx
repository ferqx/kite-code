import { expect, test } from 'bun:test';
import type { AgentClient, HostMutation, ProviderSettingsRequest } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeProviderSettings as ProviderManager } from '../../electron/provider-settings';
import type {
  NativeBridge,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeRequest,
  NativeResult,
  NativeSelection,
  NativeSettingsEditorControl,
} from '../../src/native-bridge';
import { compatibleProviderPresets } from '../../src/native-provider-presets';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>');
const bootstrapPrior = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { NativeProviderSettings } = await import('../../src/native-provider-settings');
const { memoryPrivateData } = await import('../private-data.fixture');
Object.assign(globalThis, bootstrapPrior);
bootstrap.window.close();

function fixture() {
  const dom = new JSDOM('<div id="settings"><main id="root"></main><div id="panel"></div></div>', {
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom);
  // React's import-time event detection sees no browser in Bun; JSDOM has no legacy input-event hooks.
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const element = dom.window.document.getElementById('settings')!,
    main = dom.window.document.getElementById('root')!,
    panelHost = dom.window.document.getElementById('panel')!,
    root = createRoot(main);
  const button = (name: string) =>
    [...dom.window.document.querySelectorAll('button')].find(
      (entry) => entry.textContent === name || entry.getAttribute('aria-label') === name,
    )!;
  const field = <
    T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement,
  >(
    name: string,
  ) => element.querySelector<T>(`[aria-label="${name}"]`)!;
  async function openOptions(name: string) {
    await act(async () =>
      field(name).dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    expect(field(name).getAttribute('aria-expanded')).toBe('true');
    return [...dom.window.document.querySelectorAll<HTMLElement>('[role="option"]')];
  }
  async function optionLabels(name: string) {
    const items = await openOptions(name);
    const labels = items.map((item) => item.textContent);
    expect(items.length).toBeGreaterThan(0);
    await act(async () =>
      items[0]!.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    // Radix restores the trigger focus in its existing zero-delay unmount task.
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    return labels;
  }
  async function edit(name: string, value: string) {
    const control = field(name);
    if (control?.getAttribute('role') === 'combobox') {
      const labels: Record<string, Record<string, string>> = {
        服务商预设: {
          openai: 'OpenAI',
          deepseek: 'DeepSeek',
          compatible: '自定义服务商',
          ollama: 'Ollama',
          ...Object.fromEntries(compatibleProviderPresets.map(({ id, label }) => [id, label])),
        },
        'API 协议': { 'chat-completions': 'Chat Completions', responses: 'Responses' },
        凭据处理: { keep: '保留已保存凭据', replace: '保存新 API key', none: '不使用凭据' },
      };
      const label = labels[name]?.[value];
      expect(label).toBeDefined();
      const item = (await openOptions(name)).find((item) => item.textContent === label);
      expect(item).toBeDefined();
      await act(async () =>
        item!.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        ),
      );
      await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      return;
    }
    await act(async () => {
      const input = field<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(name);
      input.value = value;
      input.dispatchEvent(
        new dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
      );
    });
  }
  let removal: ReturnType<typeof Promise.withResolvers<NativeResult>> | undefined;
  return {
    dom,
    element,
    main,
    panelHost,
    root,
    button,
    field,
    edit,
    optionLabels,
    toast: () => dom.window.document.querySelector<HTMLElement>('.native-toast-card'),
    pending: () => main.querySelector<HTMLElement>('[aria-label="待确认的提供商更改"]'),
    requestRemoval: () => {
      if (removal) throw Error('duplicate confirmation');
      removal = Promise.withResolvers<NativeResult>();
      return removal.promise;
    },
    async decideRemoval(confirmed: boolean, code?: string) {
      const pending = removal!;
      removal = undefined;
      await act(async () => {
        if (code) pending.reject(Error(code));
        else pending.resolve(confirmed ? { kind: 'settings.providers.remove.confirmed' } : null);
      });
    },
    click: async (name: string) => {
      const target = button(name);
      const wasModal = !!target.closest('[role="alertdialog"]');
      await act(async () => target.click());
      if (wasModal && !dom.window.document.querySelector('[role="alertdialog"]'))
        await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    },
    async addPreset(name: string) {
      await act(async () => button('新增提供商').click());
      const presets: Record<string, string> = {
        OpenAI: 'openai',
        DeepSeek: 'deepseek',
        自定义服务商: 'compatible',
        Ollama: 'ollama',
      };
      const preset = presets[name];
      if (!preset) throw Error(`Unknown preset: ${name}`);
      await edit('服务商预设', preset);
    },
    async close() {
      await act(async () => root.unmount());
      await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      restoreDom();
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}
const facts: NativeProviderSettingsFacts = {
  kind: 'settings.providers',
  observationId: 7,
  storeId: 'store',
  canWrite: true,
  errors: [],
  providers: [
    {
      id: 'openai',
      label: 'OpenAI',
      defaultBaseURL: 'https://api.openai.com/v1',
      requiresCredential: true,
      connections: [],
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      defaultBaseURL: 'https://api.deepseek.com',
      requiresCredential: true,
      connections: [],
    },
    {
      id: 'compatible',
      label: 'OpenAI-compatible',
      defaultBaseURL: '',
      requiresCredential: false,
      connections: [
        {
          id: 'one',
          baseURL: 'https://one.invalid/v1',
          hasCredential: true,
          modelNames: ['remote-one'],
          canWrite: true,
        },
        {
          id: 'two',
          baseURL: 'https://two.invalid/v1',
          hasCredential: false,
          modelNames: ['remote-two'],
          canWrite: true,
        },
      ],
    },
    {
      id: 'ollama',
      label: 'Ollama',
      defaultBaseURL: 'http://localhost:11434/v1',
      requiresCredential: false,
      connections: [],
    },
    {
      id: 'codex',
      label: 'ChatGPT / Codex',
      defaultBaseURL: 'https://chatgpt.com/backend-api/codex',
      requiresCredential: false,
      connections: [],
    },
  ],
};

test('Provider settings show the automatic local Codex source without manual connection controls or a Codex preset', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  const state = structuredClone(facts);
  const codex = state.providers.find((provider) => provider.id === 'codex')!;
  codex.connections = [
    {
      id: 'local-codex',
      name: 'ChatGPT / Codex（本机）',
      baseURL: codex.defaultBaseURL,
      protocol: 'responses',
      hasCredential: true,
      modelNames: ['fixture-codex-model'],
      canWrite: false,
    },
  ];
  // Source order cannot turn the automatic connection into the default manual template.
  state.providers = [codex, ...state.providers.filter((provider) => provider.id !== 'codex')];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(state) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          submissions={[]}
          panelHost={f.panelHost}
        />,
      ),
    );
    const row = [...f.element.querySelectorAll('.provider-instance')].find((element) =>
      element.textContent?.includes('ChatGPT / Codex（本机）'),
    )!;
    expect(row).toBeDefined();
    expect(row.textContent).toContain('Responses');
    expect(row.textContent).toContain('自动接入');
    expect(row.textContent).toContain('由本机 Codex 登录管理');
    expect(row.querySelector('button')).toBeNull();
    expect(f.field('API key')).toBeNull();
    expect(f.field('服务地址')).toBeNull();
    await f.click('刷新提供商配置');
    expect(f.element.contains(row)).toBe(true);
    await f.click('新增提供商');
    expect(f.field('服务商预设').textContent).toBe('OpenAI');
    expect(await f.optionLabels('服务商预设')).toEqual([
      'OpenAI',
      'DeepSeek',
      ...compatibleProviderPresets.map(({ label }) => label),
      '自定义服务商',
      'Ollama',
    ]);
    expect(calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Provider form validates inline with focus, clears switched drafts and sends secret once; unknown locks across close and refresh', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  let original: NativeProviderSubmission | undefined;
  let applied = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.save') {
        original = {
          kind: 'settings.providers.submission',
          commandId: 'save-one',
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'unknown',
          credentialState: 'outcome_unknown',
          configurationState: 'not_attempted',
        };
        return original;
      }
      if (input.method === 'settings.providers.lookup')
        return {
          ...original!,
          phase: 'applied',
          credentialState: 'stored',
          configurationState: 'published',
        };
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
          onSaved={() => applied++}
        />,
      ),
    );
    expect(f.element.querySelectorAll('[aria-label="提供商列表"] li')).toHaveLength(2);
    await f.addPreset('OpenAI');
    expect(f.element.querySelector('form')!.noValidate).toBe(true);
    await f.edit('服务地址', 'not-a-url');
    await f.click('保存提供商配置');
    expect(f.dom.window.document.activeElement).toBe(f.field('服务地址'));
    expect(calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
    await f.edit('服务地址', 'https://openai.invalid/v1');
    await f.click('保存提供商配置');
    expect(f.dom.window.document.activeElement).toBe(f.field('API key'));
    await f.edit('API key', 'unsaved-secret');
    await f.edit('模型名称', 'unsaved-model');
    await f.edit('API 协议', 'responses');
    await f.edit('服务商预设', 'deepseek');
    expect(f.field('API key').value).toBe('');
    expect(f.field('模型名称').value).toBe('');
    expect(f.field('服务地址').value).toBe('https://api.deepseek.com');
    expect(f.field('API 协议')).toBeNull();
    await f.edit('服务商预设', 'openai');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    await f.edit('API key', 'saved-secret');
    await f.edit('模型名称', 'exact-a\nexact-b');
    await f.click('保存提供商配置');
    expect(f.field('API key').value).toBe('');
    expect(calls.filter((input) => input.method === 'settings.providers.save')).toEqual([
      {
        method: 'settings.providers.save',
        generation: 1,
        observationId: 7,
        operation: {
          kind: 'upsert',
          name: 'OpenAI',
          provider: 'openai',
          protocol: 'chat-completions',
          connectionId: null,
          baseURL: 'https://api.openai.com/v1',
          modelNames: ['exact-a', 'exact-b'],
          credential: 'replace',
        },
        secret: 'saved-secret',
      },
    ]);
    const origin = f.button('新增提供商');
    await f.click('关闭');
    expect(f.dom.window.document.activeElement).toBe(origin);
    await f.addPreset('OpenAI');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await f.click('刷新提供商配置');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(calls.filter((input) => input.method === 'settings.providers.lookup')).toHaveLength(0);
    expect(f.pending()?.textContent).toContain('OpenAI：保存结果待确认。');
    expect(f.element.textContent).not.toContain('save-one');
    expect(f.element.textContent).not.toContain('API key 保存结果待核实');
    expect(f.element.textContent).not.toContain('模型配置未保存；凭证保存结果单独显示');
    await f.click('查看结果');
    expect(calls.filter((input) => input.method === 'settings.providers.lookup')).toEqual([
      { method: 'settings.providers.lookup', generation: 1, commandId: 'save-one' },
    ]);
    expect(applied).toBe(1);
    expect(f.element.textContent).not.toContain('API key 已存入凭证库');
    expect(f.element.textContent).not.toContain('模型配置已保存，用于下一次新运行');
    expect(f.toast()).toBeNull();
    expect(f.element.textContent).not.toContain('已保存提供商配置。');
    expect(calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('Provider keeps distinct endpoint connection intent, discovery uses empty names and saved refresh failure is distinct', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  let reads = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') {
        if (++reads === 2) throw Error('configuration_unavailable');
        return facts;
      }
      if (input.method === 'settings.providers.save')
        return {
          kind: 'settings.providers.submission',
          commandId: 'existing',
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'applied',
        };
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(2);
    expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
    await f.click('编辑 OpenAI-compatible 2');
    expect(f.field('服务地址').value).toBe('https://two.invalid/v1');
    expect(f.field('凭据处理').textContent).toBe('不使用凭据');
    await f.edit('模型名称', '');
    await f.click('保存提供商配置');
    expect(calls.filter((input) => input.method === 'settings.providers.save')).toEqual([
      {
        method: 'settings.providers.save',
        generation: 1,
        observationId: 7,
        operation: {
          kind: 'upsert',
          name: 'OpenAI-compatible 2',
          provider: 'compatible',
          protocol: 'chat-completions',
          connectionId: 'two',
          baseURL: 'https://two.invalid/v1',
          modelNames: [],
          credential: 'none',
        },
      },
    ]);
    expect(f.toast()?.textContent).toContain('已保存，但无法刷新配置');
    expect(f.toast()?.textContent).toContain('不要重复提交');
    expect(f.element.textContent).not.toContain('applied');
  } finally {
    await f.close();
  }
});

test('late Provider reads cannot replace the selected Store and only its unknown submissions lock saves', async () => {
  const f = fixture();
  let release!: (value: NativeProviderSettingsFacts) => void;
  let reads = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') {
        if (++reads === 1)
          return new Promise((resolve) => {
            release = resolve;
          });
        return { ...facts, storeId: 'new' };
      }
      return null;
    },
  };
  const old: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'old',
    storeId: 'old',
    observationId: 1,
    operation: {
      provider: 'openai',
      connectionId: null,
      baseURL: '',
      modelNames: [],
      credential: 'replace',
    },
    phase: 'unknown',
  };
  const selection = (storeId: string) =>
    ({ storeId, session: { id: 's' }, viewSelection: 1 }) as NativeSelection;
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          selection={selection('old')}
          submissions={[old]}
        />,
      ),
    );
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={2}
          selection={selection('new')}
          submissions={[old]}
        />,
      ),
    );
    await act(async () => release({ ...facts, providers: [] }));
    expect(f.element.querySelectorAll('[aria-label="提供商列表"] li')).toHaveLength(2);
    await f.addPreset('Ollama');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.panelHost.textContent).not.toContain('原提交 old');
    expect(f.pending()?.textContent).toContain('OpenAI：保存结果待确认。');
    expect(f.pending()?.textContent).toContain('此更改来自先前的数据源。');
    expect(f.button('查看结果').disabled).toBe(false);
    await f.click('关闭');
    expect(f.element.textContent).not.toContain('原提交 old');
    expect(f.pending()?.textContent).toContain('OpenAI：保存结果待确认。');
  } finally {
    await f.close();
  }
});

test('Provider protocol defaults legacy connections, survives repeated save and edit, and resets across providers', async () => {
  const f = fixture();
  const saved: Extract<NativeRequest, { method: 'settings.providers.save' }>[] = [];
  const state = structuredClone(facts);
  const compatible = state.providers.find((provider) => provider.id === 'compatible')!;
  compatible.connections.push({
    ...compatible.connections[0]!,
    id: 'responses-one',
    protocol: 'responses',
    modelNames: ['responses-model'],
  });
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(state);
      if (input.method === 'settings.providers.save') {
        saved.push(input);
        const provider = state.providers.find((entry) => entry.id === input.operation.provider)!;
        const existing = provider.connections.find(
          (entry) => entry.id === input.operation.connectionId,
        );
        const connection = {
          id: existing?.id ?? `new-${saved.length}`,
          name: input.operation.name,
          baseURL: input.operation.baseURL,
          protocol: input.operation.protocol ?? ('chat-completions' as const),
          hasCredential: input.operation.credential !== 'none',
          modelNames: input.operation.modelNames,
          canWrite: true,
        };
        if (existing) Object.assign(existing, connection);
        else provider.connections.push(connection);
        return {
          kind: 'settings.providers.submission',
          commandId: `save-${saved.length}`,
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'applied',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    expect(f.main.querySelector('.provider-instance')!.textContent).toContain('Chat Completions');
    await f.click('编辑 OpenAI-compatible 3');
    expect(f.field('API 协议').textContent).toBe('Responses');
    expect(f.field('模型名称').value).toBe('responses-model');
    await f.click('保存提供商配置');
    expect(f.panelHost.querySelector('form')).toBeNull();
    await f.click('编辑 OpenAI-compatible 1');
    await f.click('编辑 OpenAI-compatible 3');
    expect(f.field('提供商名称').value).toBe('OpenAI-compatible 3');
    expect(f.field('API 协议').textContent).toBe('Responses');
    await f.click('保存提供商配置');
    expect(saved.map((entry) => entry.operation.connectionId)).toEqual([
      'responses-one',
      'responses-one',
    ]);
    expect(saved.every((entry) => entry.operation.protocol === 'responses')).toBe(true);
    await f.click('编辑 OpenAI-compatible 1');
    await f.click('编辑 OpenAI-compatible 3');
    expect(f.field('API 协议').textContent).toBe('Responses');
    await f.addPreset('自定义服务商');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    await f.edit('API 协议', 'responses');
    await f.edit('服务地址', 'https://new.invalid/v1');
    await f.edit('模型名称', 'new-model');
    await f.click('保存提供商配置');
    expect(saved.at(-1)!.operation.protocol).toBe('responses');
    expect(f.panelHost.querySelector('form')).toBeNull();
    await f.click('编辑 OpenAI-compatible 1');
    await f.click('编辑 自定义服务商');
    expect(f.field('提供商名称').value).toBe('自定义服务商');
    await f.addPreset('DeepSeek');
    expect(f.field('API 协议')).toBeNull();
    await f.addPreset('Ollama');
    expect(f.field('API 协议')).toBeNull();
    await f.edit('模型名称', 'local-model');
    await f.click('保存提供商配置');
    expect(saved.at(-1)!.operation.protocol).toBeUndefined();
    await f.addPreset('OpenAI');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    await f.edit('API 协议', 'responses');
    await f.edit('服务地址', 'invalid');
    await f.click('保存提供商配置');
    expect(saved).toHaveLength(4);
    expect(f.dom.window.document.activeElement).toBe(f.field('服务地址'));
    await f.edit('服务地址', 'https://api.openai.com/v1');
    await f.click('保存提供商配置');
    expect(saved).toHaveLength(4);
    expect(f.dom.window.document.activeElement).toBe(f.field('API key'));
    expect(f.field('API 协议').textContent).toBe('Responses');
  } finally {
    await f.close();
  }
});

test('Provider instance rows expose configuration state and selected editing, with named sections and accessible field help', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    expect(f.element.querySelectorAll('.provider-instance')).toHaveLength(2);
    expect(f.button('新增提供商').getAttribute('aria-expanded')).toBe('false');
    expect(f.main.querySelector('.provider-instance')!.textContent).toContain('已配置');
    expect(f.main.querySelector('.provider-instance')!.textContent).toContain('1 个模型');
    expect(f.element.querySelector('form')).toBeNull();
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.button('编辑 OpenAI-compatible 1').getAttribute('aria-expanded')).toBe('true');
    expect(f.element.querySelectorAll('form section[aria-labelledby]')).toHaveLength(3);
    for (const section of f.element.querySelectorAll('form section[aria-labelledby]')) {
      expect(
        f.dom.window.document.getElementById(section.getAttribute('aria-labelledby')!)?.textContent,
      ).toBeTruthy();
    }
    expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
    expect(f.field('API key')).toBeNull();
    await f.edit('凭据处理', 'replace');
    expect(f.field<HTMLInputElement>('API key').type).toBe('password');
    for (const label of ['API 协议', '服务地址', 'API key', '模型名称']) {
      const control = f.field(label);
      expect(
        f.dom.window.document.getElementById(control.getAttribute('aria-describedby')!)
          ?.textContent,
      ).toBeTruthy();
    }
    await f.edit('服务地址', 'invalid');
    await f.click('保存提供商配置');
    const error = f.dom.window.document.getElementById(
      f.field('服务地址').getAttribute('aria-describedby')!,
    );
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent).toContain('HTTP 或 HTTPS');
    await f.addPreset('Ollama');
    expect(f.button('编辑 OpenAI-compatible 1').getAttribute('aria-expanded')).toBe('false');
    expect(f.button('新增提供商').getAttribute('aria-expanded')).toBe('true');
    expect(f.field('API 协议')).toBeNull();
    expect(f.field('凭据处理').textContent).toBe('不使用凭据');
    await f.click('关闭');
    expect(f.dom.window.document.activeElement === f.button('新增提供商')).toBe(true);
    expect(f.element.querySelector('form')).toBeNull();
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Provider editor portals into the sibling rail; cancel and close clear drafts without replacing the list', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(facts) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    const cards = [...f.main.querySelectorAll('.provider-instance')];
    const origin = f.button('新增提供商');
    expect(f.main.parentElement).toBe(f.panelHost.parentElement);
    expect(f.main.contains(f.panelHost)).toBe(false);
    for (const dismiss of ['取消', '关闭']) {
      await f.addPreset('OpenAI');
      const sidebar = f.panelHost.querySelector('aside.right-sidebar')!;
      expect(sidebar.getAttribute('aria-label')).toBe('OpenAI 配置');
      expect(sidebar.id).toBe(origin.getAttribute('aria-controls')!);
      expect(origin.getAttribute('aria-expanded')).toBe('true');
      expect(f.panelHost.querySelectorAll('form')).toHaveLength(1);
      expect(f.main.querySelector('form')).toBeNull();
      expect(f.main.querySelector('.has-editor')).toBeNull();
      expect([...f.main.querySelectorAll('.provider-instance')]).toEqual(cards);
      expect(f.dom.window.document.activeElement).toBe(f.field('服务商预设'));
      expect(f.field('API key').value).toBe('');
      expect(f.field('模型名称').value).toBe('');
      await f.edit('API key', `unsaved-${dismiss}`);
      await f.edit('模型名称', 'unsaved-model');
      await f.edit('服务地址', 'https://draft.invalid/v1');
      await f.click(dismiss);
      expect(f.panelHost.childElementCount).toBe(0);
      expect([...f.main.querySelectorAll('.provider-instance')]).toEqual(cards);
      expect(f.dom.window.document.activeElement).toBe(origin);
      expect(origin.getAttribute('aria-expanded')).toBe('false');
      expect(origin.hasAttribute('aria-controls')).toBe(false);
    }
    await f.addPreset('OpenAI');
    expect(f.field('API key').value).toBe('');
    expect(f.field('模型名称').value).toBe('');
    expect(f.field('服务地址').value).toBe('https://api.openai.com/v1');
    expect(calls.filter((call) => call.method === 'settings.providers.close')).toHaveLength(2);
    expect(calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(1);
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Provider editor detects unsaved changes and defers dismissal to the settings host', async () => {
  const f = fixture();
  const calls: NativeRequest[] = [];
  const bridge = {
    request: async (input: NativeRequest) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(facts) : null;
    },
  };
  const editorControl = { current: null as NativeSettingsEditorControl | null };
  const requested: boolean[] = [];
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
          editorControl={editorControl}
          onRequestEditorClose={() => {
            requested.push(editorControl.current?.hasUnsavedChanges?.() ?? false);
          }}
        />,
      ),
    );
    await f.addPreset('OpenAI');
    const guard = editorControl.current!;
    expect(guard.hasUnsavedChanges?.()).toBe(false);
    await f.edit('模型名称', 'draft-model');
    expect(editorControl.current).toBe(guard);
    expect(guard.hasUnsavedChanges?.()).toBe(true);
    await f.click('取消');
    expect(requested).toEqual([true]);
    expect(f.field('模型名称').value).toBe('draft-model');
    await f.edit('模型名称', '');
    expect(guard.hasUnsavedChanges?.()).toBe(false);
    await act(async () => guard.close());
    expect(editorControl.current).toBeNull();
    expect(f.dom.window.document.activeElement).toBe(f.button('新增提供商'));
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Provider save failure stays in the rail with its non-secret draft and actionable error', async () => {
  const f = fixture();
  const saves: Extract<NativeRequest, { method: 'settings.providers.save' }>[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.save') {
        saves.push(input);
        return {
          kind: 'settings.providers.submission',
          commandId: 'failed-save',
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'failed',
          error: 'configuration_conflict',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.addPreset('OpenAI');
    await f.edit('服务地址', 'https://failed.invalid/v1');
    await f.edit('API key', 'one-attempt-secret');
    await f.edit('模型名称', 'draft-model');
    const form = f.panelHost.querySelector('form');
    await f.click('保存提供商配置');
    expect(f.panelHost.querySelector('form')).toBe(form);
    expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
    expect(f.main.querySelector('[role="alert"]')).toBeNull();
    expect(f.field('服务地址').value).toBe('https://failed.invalid/v1');
    expect(f.field('模型名称').value).toBe('draft-model');
    expect(f.field('API key').value).toBe('');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.toast()?.getAttribute('role')).toBe('alert');
    await f.click('关闭提示');
    expect(f.toast()).toBeNull();
    expect(f.panelHost.querySelector('form')).toBe(form);
    await f.click('保存提供商配置');
    expect(f.field('API key').value).toBe('');
    expect(saves).toHaveLength(1);
    expect(saves[0]!.secret).toBe('one-attempt-secret');
  } finally {
    await f.close();
  }
});

test('Provider successful save refreshes the list, closes the rail and restores focus to Add', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  let applied = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(state);
      if (input.method === 'settings.providers.save') {
        state.providers[0]!.connections.push({
          id: 'saved-openai',
          name: input.operation.name,
          baseURL: input.operation.baseURL,
          protocol: input.operation.protocol,
          modelNames: input.operation.modelNames,
          hasCredential: true,
          canWrite: true,
        });
        return {
          kind: 'settings.providers.submission',
          commandId: 'applied-save',
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'applied',
          credentialState: 'stored',
          configurationState: 'published',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
          onSaved={() => applied++}
        />,
      ),
    );
    const origin = f.button('新增提供商');
    await f.addPreset('OpenAI');
    await f.edit('API key', 'saved-once-secret');
    await f.edit('模型名称', 'saved-model');
    await f.click('保存提供商配置');
    expect(applied).toBe(1);
    expect(calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
    expect(calls.filter((call) => call.method === 'settings.providers.close')).toHaveLength(1);
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(3);
    expect(f.button('编辑 OpenAI')).not.toBe(origin);
    expect(f.button('编辑 OpenAI').closest('.provider-instance')!.textContent).toContain(
      '1 个模型',
    );
    expect(f.dom.window.document.activeElement).toBe(origin);
    expect(f.main.textContent).not.toContain('已保存提供商配置。');
    expect(f.main.textContent).not.toContain('applied-save');
    await f.click('编辑 OpenAI');
    expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
    expect(f.field('API key')).toBeNull();
    expect(f.field('模型名称').value).toBe('saved-model');
  } finally {
    await f.close();
  }
});

for (const staleResult of ['success', 'failure'] as const) {
  test(`Provider close during refresh unlocks a new read and ignores stale ${staleResult}`, async () => {
    const f = fixture();
    let reads = 0;
    let release!: (value: NativeProviderSettingsFacts) => void;
    let reject!: (cause: Error) => void;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        if (input.method === 'settings.providers.read') {
          if (++reads === 2)
            return new Promise<NativeProviderSettingsFacts>((resolve, fail) => {
              release = resolve;
              reject = fail;
            });
          return structuredClone(facts);
        }
        return null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.click('刷新提供商配置');
      expect(reads).toBe(2);
      expect(f.button('刷新提供商配置').disabled).toBe(true);
      await f.click('关闭');
      expect(f.panelHost.childElementCount).toBe(0);
      expect(f.button('刷新提供商配置').disabled).toBe(false);
      await f.click('刷新提供商配置');
      expect(reads).toBe(3);
      await f.click('编辑 OpenAI-compatible 1');
      await act(async () => {
        if (staleResult === 'success') release({ ...facts, canWrite: false, providers: [] });
        else reject(Error('stale_read_failed'));
      });
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
      expect(f.panelHost.querySelector('form')?.getAttribute('aria-label')).toBe(
        'OpenAI-compatible 1 配置',
      );
      expect(f.field('服务地址').value).toBe('https://one.invalid/v1');
      expect(f.button('刷新提供商配置').disabled).toBe(false);
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.element.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await f.close();
    }
  });
}

for (const pendingStage of ['save', 'after-save read'] as const) {
  for (const nextProvider of ['same', 'different'] as const) {
    test(`Provider ${pendingStage} completion cannot close or rebind a ${nextProvider}-provider editor opened meanwhile`, async () => {
      const f = fixture(),
        refreshed = structuredClone(facts);
      const initial = structuredClone(facts);
      const other = {
        id: 'deepseek-connection',
        name: 'DeepSeek',
        baseURL: 'https://api.deepseek.com',
        hasCredential: false,
        modelNames: [],
        canWrite: true,
      };
      initial.providers[1]!.connections.push(other);
      refreshed.providers[1]!.connections.push(other);
      let reads = 0,
        applied = 0;
      let submitted!: NativeProviderSubmission;
      let releaseSave!: (value: NativeProviderSubmission) => void;
      let releaseRead!: (value: NativeProviderSettingsFacts) => void;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          if (input.method === 'settings.providers.read') {
            if (++reads > 1 && pendingStage === 'after-save read')
              return new Promise<NativeProviderSettingsFacts>((resolve) => {
                releaseRead = resolve;
              });
            return structuredClone(initial);
          }
          if (input.method === 'settings.providers.save') {
            Object.assign(refreshed.providers[2]!.connections[0]!, {
              protocol: input.operation.protocol,
              modelNames: input.operation.modelNames,
            });
            submitted = {
              kind: 'settings.providers.submission',
              commandId: 'late-applied-save',
              storeId: 'store',
              observationId: 7,
              operation: input.operation,
              phase: 'applied',
            };
            if (pendingStage === 'save')
              return new Promise<NativeProviderSubmission>((resolve) => {
                releaseSave = resolve;
              });
            return submitted;
          }
          return null;
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeProviderSettings
              panelHost={f.panelHost}
              bridge={bridge}
              generation={1}
              submissions={[]}
              onSaved={() => applied++}
            />,
          ),
        );
        await f.click('编辑 OpenAI-compatible 1');
        await f.edit('API 协议', 'responses');
        await f.edit('模型名称', 'saved-old-editor-model');
        await f.click('保存提供商配置');
        expect(f.button('保存提供商配置').disabled).toBe(true);
        expect(reads).toBe(pendingStage === 'save' ? 1 : 2);
        const trigger = nextProvider === 'same' ? '编辑 OpenAI-compatible 1' : '编辑 DeepSeek';
        await f.click(trigger);
        expect(f.field('模型名称').value).toBe(nextProvider === 'same' ? 'remote-one' : '');
        await act(async () => {
          if (pendingStage === 'save') releaseSave(submitted);
          else releaseRead(refreshed);
        });
        expect(applied).toBe(1);
        expect(f.panelHost.querySelector('form')?.getAttribute('aria-label')).toBe(
          nextProvider === 'same' ? 'OpenAI-compatible 1 配置' : 'DeepSeek 配置',
        );
        expect(f.button(trigger).getAttribute('aria-expanded')).toBe('true');
        expect(f.field('服务地址').value).toBe(
          nextProvider === 'same' ? 'https://one.invalid/v1' : 'https://api.deepseek.com',
        );
        expect(f.field('模型名称').value).toBe(nextProvider === 'same' ? 'remote-one' : '');
        if (nextProvider === 'same') {
          expect(f.field('提供商名称').value).toBe('OpenAI-compatible 1');
          expect(f.field('API 协议').textContent).toBe('Chat Completions');
          expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
        } else {
          expect(f.field('API key').value).toBe('');
          expect(f.field('提供商名称').value).toBe('DeepSeek');
        }
        const changedDraft = pendingStage === 'after-save read' && nextProvider === 'same';
        expect(f.button('保存提供商配置').disabled).toBe(changedDraft);
        if (changedDraft)
          expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
        expect(f.panelHost.textContent).not.toContain('late-applied-save');
        expect(f.panelHost.textContent).not.toContain('已保存提供商配置。');
        expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(3);
        await f.click('关闭');
        expect(f.main.textContent).not.toContain('late-applied-save');
      } finally {
        await f.close();
      }
    });
  }
}

test('Provider closing an active refresh cannot restore the old write observation on reopen', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  let reads = 0;
  let release!: (value: NativeProviderSettingsFacts) => void;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') {
        if (++reads === 2)
          return new Promise<NativeProviderSettingsFacts>((resolve) => {
            release = resolve;
          });
        return structuredClone(facts);
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    await f.click('刷新提供商配置');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await f.click('关闭');
    await f.click('编辑 OpenAI-compatible 1');
    expect(reads).toBe(2);
    expect(f.button('刷新提供商配置').disabled).toBe(false);
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.toast()).toBeNull();
    expect(f.main.textContent).toContain('当前配置只读。');
    await f.click('保存提供商配置');
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    await act(async () => release(structuredClone(facts)));
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await f.click('刷新提供商配置');
    expect(reads).toBe(3);
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.toast()?.textContent ?? '').not.toContain('当前配置不可写，请检查配置诊断。');
  } finally {
    await f.close();
  }
});

test('Provider hides submission history and technical identities, but unknown stays queryable across every editor', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  let completeLookup = false;
  const applied: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: '7bd966f8-511a-4d69-b8b5-1d490a8356dd',
    storeId: 'private-store-id',
    observationId: 7,
    operation: {
      name: 'Historical applied service',
      provider: 'ollama',
      connectionId: null,
      baseURL: 'http://localhost:11434/v1',
      modelNames: ['historical-private-model'],
      credential: 'none',
    },
    phase: 'applied',
    credentialState: 'stored',
    configurationState: 'published',
  };
  const failed: NativeProviderSubmission = {
    ...applied,
    commandId: 'd8c91df0-e959-41bd-aed0-b533c9509ee1',
    operation: { ...applied.operation, name: 'Historical failed service' },
    phase: 'failed',
    error: 'historical_private_error',
  };
  const submitting: NativeProviderSubmission = {
    ...applied,
    commandId: 'c2ccbb9a-69ae-456e-9998-eb1df869f036',
    operation: { ...applied.operation, name: 'Historical submitting service' },
    phase: 'submitting',
  };
  const unknown: NativeProviderSubmission = {
    ...applied,
    commandId: '43c2ab5f-81f4-48a9-997a-b758a71b0fd2',
    storeId: 'store',
    operation: {
      ...applied.operation,
      name: 'Pending OpenAI service',
      provider: 'openai',
      baseURL: 'https://api.openai.com/v1',
      credential: 'replace',
    },
    phase: 'unknown',
    credentialState: 'outcome_unknown',
    configurationState: 'outcome_unknown',
  };
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.lookup')
        return { ...unknown, phase: completeLookup ? 'applied' : 'unknown' };
      return null;
    },
  };
  const assertNoHistory = () => {
    expect(f.element.querySelector('[aria-label="提供商原提交"]')).toBeNull();
    expect(f.element.querySelector('details')).toBeNull();
    for (const hidden of [
      '提供商提交结果',
      '技术详情',
      '原 Store',
      'private-store-id',
      'Historical applied service',
      'Historical failed service',
      'Historical submitting service',
      'historical_private_error',
      'historical-private-model',
      'API key 已存入凭证库',
      '模型配置已保存，用于下一次新运行',
      applied.commandId,
      failed.commandId,
      submitting.commandId,
      unknown.commandId,
    ])
      expect(f.element.textContent).not.toContain(hidden);
    expect(f.button('返回列表查看未决提交')).toBeUndefined();
  };
  const assertUnknown = () => {
    const notice = f.pending()!;
    expect(f.toast()).toBeNull();
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain('Pending OpenAI service：保存结果待确认。');
    expect(notice.querySelectorAll('button')).toHaveLength(1);
    expect(notice.querySelector('button')!.textContent).toBe('查看结果');
    expect(f.button('查看结果').disabled).toBe(false);
    assertNoHistory();
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[applied, failed, submitting, unknown]}
        />,
      ),
    );
    assertUnknown();
    await f.addPreset('DeepSeek');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    assertUnknown();
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.field('服务商预设')).toBeNull();
    expect(f.button('保存提供商配置').disabled).toBe(true);
    assertUnknown();
    expect(f.button('删除 OpenAI-compatible 1').getAttribute('aria-disabled')).toBe('true');
    await f.click('删除 OpenAI-compatible 1');
    expect(calls.some((call) => call.method === 'settings.providers.remove.confirm')).toBe(false);
    assertUnknown();
    await f.addPreset('DeepSeek');
    completeLookup = true;
    await f.click('查看结果');
    const lookups = calls.filter((call) => call.method === 'settings.providers.lookup');
    expect(lookups.length).toBeGreaterThan(0);
    // Background recovery may also inspect the original while switching editors.
    expect(
      lookups.every((call) => call.generation === 1 && call.commandId === unknown.commandId),
    ).toBe(true);
    expect(f.toast()).toBeNull();
    expect(f.button('保存提供商配置').disabled).toBe(false);
    assertNoHistory();
    await f.click('关闭');
    expect(f.toast()).toBeNull();
    assertNoHistory();
  } finally {
    await f.close();
  }
});

test('Empty provider list opens the actual Add form with a shared preset select that resets each draft', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  for (const provider of state.providers) provider.connections = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(state) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    expect(f.main.querySelectorAll('[aria-label="提供商列表"] li')).toHaveLength(0);
    expect(f.main.textContent).toContain('尚未添加提供商');
    for (const label of ['OpenAI', 'DeepSeek', 'Ollama', '自定义服务商'])
      expect(f.main.textContent).not.toContain(label);
    await f.click('添加第一个提供商');
    const form = f.panelHost.querySelector('form');
    const select = f.field<HTMLButtonElement>('服务商预设');
    expect(form).not.toBeNull();
    expect(select.getAttribute('role')).toBe('combobox');
    expect(select.dataset.slot).toBe('select-trigger');
    expect(select.textContent).toBe('OpenAI');
    expect(await f.optionLabels('服务商预设')).toEqual([
      'OpenAI',
      'DeepSeek',
      ...compatibleProviderPresets.map(({ label }) => label),
      '自定义服务商',
      'Ollama',
    ]);
    expect(f.panelHost.querySelectorAll('.provider-preset')).toHaveLength(0);
    expect(f.button('更换预设')).toBeUndefined();
    expect(f.button('选择 OpenAI')).toBeUndefined();
    expect(f.dom.window.document.activeElement).toBe(select);
    expect(f.field('提供商名称').value).toBe('OpenAI');
    expect(f.field('服务地址').value).toBe('https://api.openai.com/v1');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    for (const [id, label, url, credential] of [
      ['deepseek', 'DeepSeek', 'https://api.deepseek.com', 'replace'],
      ['openai', 'OpenAI', 'https://api.openai.com/v1', 'replace'],
      ['ollama', 'Ollama', 'http://localhost:11434/v1', 'none'],
      ['compatible', '自定义服务商', '', 'none'],
      ['openai', 'OpenAI', 'https://api.openai.com/v1', 'replace'],
    ]) {
      await f.edit('提供商名称', 'unsaved-name');
      await f.edit('服务地址', 'https://unsaved.invalid/v1');
      await f.edit('凭据处理', 'replace');
      await f.edit('API key', 'unsaved-secret');
      await f.edit('模型名称', 'unsaved-model');
      if (f.field('API 协议')) await f.edit('API 协议', 'responses');
      await f.edit('服务商预设', id!);
      expect(f.panelHost.querySelector('form')).toBe(form);
      expect(f.field('服务商预设')).toBe(select);
      expect(f.dom.window.document.activeElement).toBe(select);
      expect(f.field('提供商名称').value).toBe(label!);
      expect(f.field('服务地址').value).toBe(url!);
      expect(f.field('凭据处理').textContent).toBe(
        credential === 'replace' ? '保存新 API key' : '不使用凭据',
      );
      expect(f.field('API key')?.value ?? '').toBe('');
      expect(f.field('模型名称').value).toBe('');
      if (id === 'openai' || id === 'compatible')
        expect(f.field('API 协议').textContent).toBe('Chat Completions');
      else expect(f.field('API 协议')).toBeNull();
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(0);
    }
    await f.click('取消');
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.dom.window.document.activeElement).toBe(f.button('添加第一个提供商'));
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Named API and plan templates reset credentials, then save only the chosen compatible route', async () => {
  const f = fixture();
  const calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      calls.push(input);
      if (input.method === 'settings.providers.save') {
        return {
          kind: 'settings.providers.submission',
          commandId: 'plan-save',
          observationId: input.observationId,
          storeId: facts.storeId,
          operation: input.operation,
          phase: 'applied',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          panelHost={f.panelHost}
          submissions={[]}
        />,
      ),
    );
    await f.click('新增提供商');
    await f.edit('服务商预设', 'mimo-api');
    expect(f.field('提供商名称').value).toBe('小米 MiMo · 按量 API');
    expect(f.field('服务地址').value).toBe('https://api.xiaomimimo.com/v1');
    expect(f.field('API 协议').textContent).toBe('Responses');
    expect(f.panelHost.textContent).toContain('按量 API key（sk-）');
    await f.edit('API key', 'sk-fixture');
    await f.edit('模型名称', 'mimo-v2.6-pro');
    await f.edit('服务商预设', 'mimo-token-plan');
    expect(f.field('提供商名称').value).toBe('小米 MiMo · Token Plan');
    expect(f.field('服务地址').value).toBe('https://token-plan-cn.xiaomimimo.com/v1');
    expect(f.field('API 协议').textContent).toBe('Responses');
    expect(f.panelHost.textContent).toContain('个人（tp-）或团队（ttp-）');
    expect(f.field('API key').value).toBe('');
    expect(f.field('模型名称').value).toBe('');
    await f.edit('服务商预设', 'minimax-api');
    expect(f.field('服务地址').value).toBe('https://api.minimax.cn/v1');
    expect(f.panelHost.textContent).toContain('留空时保存会查询');
    await f.edit('服务商预设', 'minimax-m-plan');
    expect(f.field('服务地址').value).toBe('https://api.minimax.cn/v1');
    expect(f.panelHost.textContent).toContain('使用 MiniMax 中国站的订阅 key');
    expect(f.panelHost.textContent).not.toContain('留空时保存会查询');
    await f.edit('服务商预设', 'kimi-api');
    expect(f.field('服务地址').value).toBe('https://api.moonshot.cn/v1');
    expect(f.field('API 协议').textContent).toBe('Chat Completions');
    await f.edit('API key', 'api-fixture');
    await f.edit('模型名称', 'kimi-open-model');
    await f.edit('服务商预设', 'kimi-code');
    expect(f.field('服务地址').value).toBe('https://api.kimi.com/coding/v1');
    expect(f.field('API 协议').textContent).toBe('Responses');
    expect(f.field('API key').value).toBe('');
    expect(f.field('模型名称').value).toBe('');
    expect(await f.optionLabels('凭据处理')).toEqual(['保存新 API key']);
    await f.edit('API key', 'plan-fixture');
    await f.click('保存提供商配置');
    expect(calls).toHaveLength(0);
    expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toBe(
      '请输入至少一个模型 ID。',
    );
    expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
    await f.edit('模型名称', 'k3');
    await f.click('保存提供商配置');
    expect(calls.filter(({ method }) => method === 'settings.providers.save')).toEqual([
      {
        method: 'settings.providers.save',
        generation: 1,
        observationId: facts.observationId,
        operation: {
          kind: 'upsert',
          name: 'Kimi Code · 会员套餐',
          provider: 'compatible',
          connectionId: null,
          baseURL: 'https://api.kimi.com/coding/v1',
          protocol: 'responses',
          modelNames: ['k3'],
          credential: 'replace',
        },
        secret: 'plan-fixture',
      },
    ]);
    expect(f.field('API key')?.value ?? '').toBe('');
  } finally {
    await f.close();
  }
});

test('Provider directory keeps the draft across failure and selects exact IDs without replaying stale reads', async () => {
  const f = fixture();
  const calls: NativeRequest[] = [];
  let finish!: (value: { kind: 'settings.providers.directory'; modelNames: string[] }) => void;
  let fail!: (error: Error) => void;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      calls.push(input);
      if (input.method === 'settings.providers.discover')
        return new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
      if (input.method === 'settings.providers.save')
        return {
          kind: 'settings.providers.submission',
          commandId: 'directory-save',
          storeId: facts.storeId,
          observationId: input.observationId,
          operation: input.operation,
          phase: 'applied',
        };
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          panelHost={f.panelHost}
          submissions={[]}
        />,
      ),
    );
    await f.click('新增提供商');
    await f.click('获取模型目录');
    expect(f.dom.window.document.activeElement).toBe(f.field('API key'));
    expect(calls).toEqual([]);
    await f.edit('API key', 'fixture-key');
    await f.edit('模型名称', 'manual-id');
    await f.click('获取模型目录');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await f.click('正在获取…');
    expect(calls).toHaveLength(1);
    await act(async () => fail(Object.assign(Error(), { code: 'provider_discovery_auth_failed' })));
    expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toContain('检查 API key');
    expect(f.field('模型名称').value).toBe('manual-id');
    expect(f.field('API key').value).toBe('fixture-key');
    await f.click('获取模型目录');
    await f.edit('服务地址', 'https://example.invalid/v1');
    expect(calls.at(-1)).toMatchObject({
      method: 'settings.providers.discover.cancel',
      readId: (calls.at(-2) as { readId: string }).readId,
    });
    await act(async () =>
      finish({ kind: 'settings.providers.directory', modelNames: ['stale-id'] }),
    );
    expect(f.panelHost.textContent).not.toContain('stale-id');
    await f.click('获取模型目录');
    expect(calls.at(-1)).toMatchObject({
      method: 'settings.providers.discover',
      operation: { baseURL: 'https://example.invalid/v1' },
      secret: 'fixture-key',
    });
    await act(async () =>
      finish({ kind: 'settings.providers.directory', modelNames: ['alpha', 'beta'] }),
    );
    expect(f.panelHost.textContent).toContain('获取到 2 个模型');
    const list = f.panelHost.querySelector('[aria-label="服务商模型目录"]')!;
    const boxes = [...list.querySelectorAll<HTMLInputElement>('input')];
    expect(boxes.map((box) => box.checked)).toEqual([false, false]);
    await act(async () => boxes[1]!.click());
    expect(f.field('模型名称').value).toBe('manual-id\nbeta');
    expect(f.panelHost.querySelector('[aria-label="服务商模型目录"]')).toBe(list);
    await f.click('保存提供商配置');
    expect(calls.filter(({ method }) => method === 'settings.providers.save')).toEqual([
      expect.objectContaining({
        operation: expect.objectContaining({ modelNames: ['manual-id', 'beta'] }),
      }),
    ]);
    expect(f.panelHost.querySelector('form')).toBeNull();
  } finally {
    await f.close();
  }
});

test('Named instances of one preset remain separate even at the same endpoint; edit keeps exact identity', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    saves: Extract<NativeRequest, { method: 'settings.providers.save' }>[] = [];
  for (const provider of state.providers) provider.connections = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(state);
      if (input.method === 'settings.providers.save') {
        saves.push(input);
        const provider = state.providers.find((entry) => entry.id === input.operation.provider)!;
        const existing = provider.connections.find(
          (entry) => entry.id === input.operation.connectionId,
        );
        const entry = {
          id: existing?.id ?? `private-instance-${saves.length}`,
          name: input.operation.name,
          baseURL: input.operation.baseURL,
          modelNames: input.operation.modelNames,
          protocol: input.operation.protocol,
          hasCredential: true,
          canWrite: true,
        };
        if (existing) Object.assign(existing, entry);
        else provider.connections.push(entry);
        return {
          kind: 'settings.providers.submission',
          commandId: `named-${saves.length}`,
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'applied',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    for (const name of ['研发服务', '个人服务']) {
      await f.addPreset('DeepSeek');
      await f.edit('提供商名称', '');
      await f.click('保存提供商配置');
      expect(f.dom.window.document.activeElement).toBe(f.field('提供商名称'));
      await f.edit('提供商名称', name);
      await f.edit('API key', `fixture-secret-${name}`);
      await f.edit('模型名称', 'deepseek-chat');
      await f.click('保存提供商配置');
    }
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
    expect(saves.map((save) => save.operation.connectionId)).toEqual([null, null]);
    expect(new Set(saves.map((save) => save.operation.baseURL)).size).toBe(1);
    expect(f.main.querySelector('[aria-label="提供商列表"]')!.textContent).not.toContain(
      'private-instance',
    );
    await f.click('编辑 个人服务');
    expect(f.field('提供商名称').value).toBe('个人服务');
    expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
    await f.edit('提供商名称', '个人服务改名');
    await f.click('保存提供商配置');
    expect(saves.at(-1)!.operation.connectionId).toBe('private-instance-2');
    expect(saves.at(-1)!.operation.name).toBe('个人服务改名');
    expect(saves.at(-1)!.secret).toBeUndefined();
    expect(f.button('编辑 研发服务')).toBeDefined();
    expect(f.button('编辑 个人服务改名')).toBeDefined();
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

for (const impact of ['default', 'schedule', 'both'] as const) {
  test(`Deletion shows a Toast after a native confirmation blocks a ${impact} reference`, async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const connection = state.providers[2]!.connections[0]!;
    connection.name = '生产服务';
    connection.modelNames = ['model-a', 'model-b'];
    connection.modelIds = ['private-model-a', 'private-model-b'];
    if (impact !== 'schedule') connection.defaultModelIds = ['private-model-a'];
    if (impact !== 'default') connection.scheduledTaskNames = ['每日报告', '每周总结'];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        return input.method === 'settings.providers.read' ? structuredClone(state) : null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      const origin = f.button('删除 生产服务');
      await f.click('删除 生产服务');
      expect(f.toast()).toBeNull();
      await f.decideRemoval(
        true,
        impact === 'schedule' ? 'provider_scheduled_model_in_use' : 'provider_default_model_in_use',
      );
      expect(f.toast()?.textContent).toContain(
        impact === 'schedule' ? '仍有定时任务使用此连接' : '请先在配置文件中改用其他默认模型',
      );
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      expect(f.dom.window.document.activeElement).toBe(origin);
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
    } finally {
      await f.close();
    }
  });
}

test('Delete requires explicit confirmation, submits once without secret, refreshes list and focuses Add', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  state.providers[2]!.connections[0]!.name = '可删除服务';
  let release!: () => void;
  let applied = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
      if (input.method === 'settings.providers.read') return structuredClone(state);
      if (input.method === 'settings.providers.save') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        state.providers[2]!.connections = state.providers[2]!.connections.filter(
          (entry) => entry.id !== input.operation.connectionId,
        );
        return {
          kind: 'settings.providers.submission',
          commandId: 'remove-once',
          storeId: 'store',
          observationId: 7,
          operation: input.operation,
          phase: 'applied',
          configurationState: 'published',
        };
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
          onSaved={() => applied++}
        />,
      ),
    );
    await f.click('删除 可删除服务');
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    expect(f.field('API key')).toBeNull();
    expect(f.panelHost.querySelector('form')).toBeNull();
    expect(f.main.querySelector('[role="alertdialog"]')).toBeNull();
    await f.decideRemoval(false);
    expect(f.dom.window.document.activeElement).toBe(f.button('删除 可删除服务'));
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    await f.click('删除 可删除服务');
    await f.click('删除 可删除服务');
    expect(
      calls.filter((call) => call.method === 'settings.providers.remove.confirm'),
    ).toHaveLength(2);
    await f.decideRemoval(true);
    expect(calls.filter((call) => call.method === 'settings.providers.save')).toEqual([
      {
        method: 'settings.providers.save',
        generation: 1,
        observationId: 7,
        operation: {
          kind: 'remove',
          provider: 'compatible',
          connectionId: 'one',
          protocol: 'chat-completions',
          baseURL: 'https://one.invalid/v1',
          modelNames: [],
          credential: 'none',
        },
      },
    ]);
    expect(f.button('删除 可删除服务').getAttribute('aria-busy')).toBe('true');
    expect(
      f.button('删除 可删除服务').querySelector('[data-button-spinner][data-active]'),
    ).not.toBeNull();
    await act(async () => release());
    expect(applied).toBe(1);
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.main.querySelector('[aria-label="提供商列表"]')!.textContent).not.toContain(
      '可删除服务',
    );
    expect(f.main.textContent).not.toContain('已删除提供商。');
    expect(f.main.textContent).not.toContain('连接及其模型配置已删除，凭证库中的密钥保留。');
    expect(f.dom.window.document.activeElement === f.button('新增提供商')).toBe(true);
    expect(calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

for (const outcome of ['failed', 'unknown'] as const) {
  test(`Delete ${outcome} uses a Toast and never chooses a fallback`, async () => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        calls.push(input);
        if (input.method === 'settings.providers.read') return structuredClone(facts);
        if (input.method === 'settings.providers.save')
          return {
            kind: 'settings.providers.submission',
            commandId: 'remove-outcome',
            storeId: 'store',
            observationId: 7,
            operation: input.operation,
            phase: outcome,
            ...(outcome === 'failed' ? { error: 'configuration_conflict' } : {}),
          };
        return null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('删除 OpenAI-compatible 1');
      await f.decideRemoval(true);
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
      expect(f.toast()?.textContent).toContain(
        outcome === 'failed' ? '删除未能完成，请检查当前配置后重试。' : '删除结果未确认',
      );
      expect(calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      expect(calls.every((call) => call.method.startsWith('settings.providers.'))).toBe(true);
    } finally {
      await f.close();
    }
  });
}

for (const outcome of ['applied', 'failed', 'unknown', 'throw'] as const) {
  test(`Late delete ${outcome} cannot close or overwrite a newer instance editor`, async () => {
    const f = fixture();
    let release!: () => void;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        if (input.method === 'settings.providers.read') return structuredClone(facts);
        if (input.method === 'settings.providers.save') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          if (outcome === 'throw') throw Error('late_delete_failed');
          return {
            kind: 'settings.providers.submission',
            commandId: 'late-delete',
            storeId: 'store',
            observationId: 7,
            operation: input.operation,
            phase: outcome,
            ...(outcome === 'failed' ? { error: 'late_delete_failed' } : {}),
          };
        }
        return null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('删除 OpenAI-compatible 1');
      await f.decideRemoval(true);
      await f.click('编辑 OpenAI-compatible 2');
      await act(async () => release());
      expect(f.panelHost.querySelector('form')!.getAttribute('aria-label')).toBe(
        'OpenAI-compatible 2 配置',
      );
      expect(f.field('提供商名称').value).toBe('OpenAI-compatible 2');
      expect(f.field('服务地址').value).toBe('https://two.invalid/v1');
      expect(f.panelHost.textContent).not.toContain('late_delete_failed');
      expect(f.panelHost.textContent).not.toContain('late-delete');
      expect(f.panelHost.textContent).not.toContain('已删除提供商');
      // A lost RPC result also protects later editors until its original intent is identified.
      expect(f.button('保存提供商配置').disabled).toBe(
        outcome === 'unknown' || outcome === 'throw',
      );
    } finally {
      await f.close();
    }
  });
}

test('Refresh removing an edited instance cannot turn stale form into a new writable connection', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(state) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    state.providers[2]!.connections.shift();
    await f.click('刷新提供商配置');
    expect(f.panelHost.textContent).toContain('此提供商已不在最新配置中');
    expect(f.panelHost.querySelector('form')).toBeNull();
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    await f.click('返回列表');
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const dismissal of ['close', 'unmount', 'generation'] as const) {
  test(`An in-flight delete after ${dismissal} cannot reopen a dismissed rail or notify a replaced view`, async () => {
    const f = fixture();
    let release!: () => void;
    let applied = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        if (input.method === 'settings.providers.read') return structuredClone(facts);
        if (input.method === 'settings.providers.save') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return {
            kind: 'settings.providers.submission',
            commandId: 'dismissed-delete',
            storeId: 'store',
            observationId: 7,
            operation: input.operation,
            phase: 'applied',
          };
        }
        return null;
      },
    };
    const editorControl = { current: null as { close: () => void } | null };
    const render = (generation: number) =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={generation}
          submissions={[]}
          onSaved={() => applied++}
          editorControl={editorControl}
        />,
      );
    try {
      await act(async () => render(1));
      await f.click('删除 OpenAI-compatible 1');
      await f.decideRemoval(true);
      if (dismissal === 'close') {
        expect(editorControl.current).toBeNull();
        await f.click('编辑 OpenAI-compatible 2');
        await act(async () => editorControl.current?.close());
      } else if (dismissal === 'unmount') await act(async () => f.root.unmount());
      else await act(async () => render(2));
      await act(async () => release());
      expect(f.panelHost.childElementCount).toBe(0);
      expect(applied).toBe(dismissal === 'close' ? 1 : 0);
      expect(f.main.textContent).not.toContain('dismissed-delete');
      expect(f.main.textContent).not.toContain('已删除提供商。');
    } finally {
      await f.close();
    }
  });
}

test('Repeated Add submission is synchronously blocked while its original request is pending', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [];
  let release!: () => void;
  let submitting!: NativeProviderSubmission;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.save') {
        submitting = {
          kind: 'settings.providers.submission',
          commandId: 'duplicate-add',
          storeId: 'store',
          observationId: input.observationId,
          operation: input.operation,
          phase: 'submitting',
        };
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          ...submitting,
          phase: 'failed',
          error: 'configuration_conflict',
        };
      }
      return null;
    },
  };
  const render = (submissions: NativeProviderSubmission[] = []) =>
    f.root.render(
      <NativeProviderSettings
        panelHost={f.panelHost}
        bridge={bridge}
        generation={1}
        submissions={submissions}
      />,
    );
  try {
    await act(async () => render());
    await f.addPreset('Ollama');
    await f.edit('模型名称', 'fixture-model');
    await act(async () => {
      f.button('保存提供商配置').click();
      f.button('保存提供商配置').click();
    });
    expect(calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
    await act(async () => render([submitting]));
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.button('保存提供商配置').getAttribute('aria-busy')).toBe('true');
    expect(
      f.button('保存提供商配置').querySelector('[data-button-spinner][data-active]'),
    ).not.toBeNull();
    expect(f.panelHost.querySelectorAll('.provider-notice')).toHaveLength(0);
    expect(f.toast()?.textContent).toBeUndefined();
    await act(async () => release());
    expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
    expect(
      f.button('保存提供商配置').querySelector('[data-button-spinner][data-active]'),
    ).toBeNull();
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.field('模型名称').value).toBe('fixture-model');
  } finally {
    await f.close();
  }
});

test('Refreshing an externally changed endpoint preserves the draft but cannot rebase it onto a newer write observation', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.read') return structuredClone(state);
      if (input.method === 'settings.providers.save')
        return {
          kind: 'settings.providers.submission',
          commandId: 'safe-refresh',
          storeId: 'store',
          observationId: input.observationId,
          operation: input.operation,
          phase: 'failed',
          error: 'test_only_no_effect',
        };
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    await f.edit('提供商名称', 'My label');
    await f.edit('模型名称', 'my-unsaved-model');
    state.observationId = 8;
    state.providers[2]!.connections[0]!.baseURL = 'https://externally-updated.invalid/v1';
    await f.click('刷新提供商配置');
    expect(f.field('提供商名称').value).toBe('My label');
    expect(f.field('模型名称').value).toBe('my-unsaved-model');
    expect(f.field('服务地址').value).toBe('https://one.invalid/v1');
    expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
    expect(f.panelHost.textContent).toContain('请从列表重新打开此提供商');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    await act(async () => {
      f.panelHost
        .querySelector('form')!
        .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.field('服务地址').value).toBe('https://externally-updated.invalid/v1');
    expect(f.field('提供商名称').value).toBe('OpenAI-compatible 1');
    expect(f.field('模型名称').value).toBe('remote-one');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.panelHost.textContent).not.toContain('已重新读取配置');
    await f.click('保存提供商配置');
    const saves = calls.filter((call) => call.method === 'settings.providers.save');
    expect(saves).toHaveLength(1);
    expect(saves[0]!.observationId).toBe(8);
    expect(saves[0]!.operation.baseURL).toBe('https://externally-updated.invalid/v1');
  } finally {
    await f.close();
  }
});

for (const changed of [
  'name',
  'protocol',
  'models',
  'modelIds',
  'credential',
  'default',
] as const) {
  test(`A changed ${changed} snapshot blocks an initialized draft until explicit reopening`, async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return input.method === 'settings.providers.read' ? structuredClone(state) : null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'unsaved-label');
      const connection = state.providers[2]!.connections[0]!;
      state.observationId++;
      if (changed === 'name') connection.name = 'external-label';
      if (changed === 'protocol') connection.protocol = 'responses';
      if (changed === 'models') connection.modelNames = ['external-model'];
      if (changed === 'modelIds') connection.modelIds = ['external-model-id'];
      if (changed === 'credential') connection.hasCredential = false;
      if (changed === 'default') connection.defaultModelIds = ['new-default-model-id'];
      await f.click('刷新提供商配置');
      expect(f.field('提供商名称').value).toBe('unsaved-label');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
      await f.click('保存提供商配置');
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      await f.click(`编辑 ${connection.name ?? 'OpenAI-compatible 1'}`);
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.panelHost.textContent).not.toContain('已重新读取配置');
    } finally {
      await f.close();
    }
  });
}

test('Every new observation locks existing drafts even when credentials and public facts look unchanged; Add remains independent', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return input.method === 'settings.providers.read' ? structuredClone(state) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('编辑 OpenAI-compatible 1');
    await f.edit('提供商名称', 'unsaved-name');
    await f.edit('服务地址', 'https://draft-endpoint.invalid/v1');
    // A credential reference can change in the host without changing hasCredential or any public field.
    state.observationId++;
    await f.click('刷新提供商配置');
    expect(f.field('提供商名称').value).toBe('unsaved-name');
    expect(f.field('服务地址').value).toBe('https://draft-endpoint.invalid/v1');
    expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
    await act(async () => {
      f.panelHost
        .querySelector('form')!
        .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.field('服务地址').value).toBe('https://one.invalid/v1');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    await f.addPreset('OpenAI');
    await f.edit('提供商名称', 'new-connection');
    await f.edit('API key', 'explicit-new-secret');
    state.observationId++;
    await f.click('刷新提供商配置');
    expect(f.field('提供商名称').value).toBe('new-connection');
    expect(f.field('API key').value).toBe('explicit-new-secret');
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.panelHost.textContent).not.toContain('已重新读取配置');
  } finally {
    await f.close();
  }
});

test('A refreshed deletion confirmation requires a new native decision after the observation changes', async () => {
  const f = fixture(),
    state = structuredClone(facts),
    calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
      return input.method === 'settings.providers.read' ? structuredClone(state) : null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={[]}
        />,
      ),
    );
    await f.click('删除 OpenAI-compatible 1');
    state.observationId++;
    await f.click('刷新提供商配置');
    await f.decideRemoval(true);
    expect(f.toast()?.textContent).toContain('配置已更新，请重新确认删除。');
    await f.click('删除 OpenAI-compatible 1');
    expect(
      calls.filter((call) => call.method === 'settings.providers.remove.confirm').at(-1),
    ).toMatchObject({ observationId: state.observationId });
    await f.decideRemoval(false);
    expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});

function unknownDeletionFixture(
  options: {
    beforeLookup?: () => Promise<void>;
    beforeReread?: () => Promise<void>;
    dropSubmitReply?: boolean;
  } = {},
) {
  const editorControl = { current: null as { close: () => void } | null };
  const f = fixture(),
    calls: NativeRequest[] = [];
  const state = structuredClone(facts);
  const data = memoryPrivateData();
  state.providers[2]!.connections[0]!.id = 'a'.repeat(64);
  state.providers[2]!.connections[0]!.name = 'Deleted connection';
  state.providers[2]!.connections[1]!.name = 'Other connection';
  const readSet = {
    userEtag: 'b'.repeat(64),
    workspaceEtag: null,
    explicitDigest: 'c'.repeat(64),
    effectiveDigest: 'd'.repeat(64),
  };
  let removed = false,
    reads = 0,
    posts = 0,
    saved = 0;
  let submitted!: ProviderSettingsRequest;
  const receipt = (status: 'applied' | 'outcome_unknown'): HostMutation => ({
    commandId: submitted.commandId,
    originStoreId: 'store',
    scope: 'user',
    ifMatch: submitted.expectedReadSet.userEtag,
    kind: 'provider_settings.update',
    providerSettings: {
      expectedReadSet: submitted.expectedReadSet,
      operation: submitted.operation,
    },
    state: status,
    receipt:
      status === 'applied'
        ? {
            status: 'applied',
            etag: 'e'.repeat(64),
            credentialState: 'unchanged',
            configurationState: 'published',
          }
        : {
            status: 'outcome_unknown',
            code: 'network_outcome_unknown',
            credentialState: 'unchanged',
            configurationState: 'outcome_unknown',
          },
  });
  const manager = new ProviderManager(
    {
      getProviderSettings: async () => {
        if (++reads > 1) await options.beforeReread?.();
        const view = structuredClone(state);
        if (removed) view.providers[2]!.connections.shift();
        return { ...view, readSet };
      },
      updateProviderSettings: async (input: ProviderSettingsRequest) => {
        submitted = input;
        posts++;
        removed = true;
        return receipt('outcome_unknown');
      },
      getHostMutation: async () => {
        await options.beforeLookup?.();
        return receipt('applied');
      },
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store' }),
    () => {},
    data,
  );
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
      if (input.method === 'settings.providers.read') return manager.read();
      if (input.method === 'settings.providers.save') {
        const result = await manager.submit(input.observationId, input.operation, input.secret);
        if (options.dropSubmitReply) throw Error('network_outcome_unknown');
        return result;
      }
      if (input.method === 'state')
        return {
          generation: 1,
          directory: { storeId: 'store', sessions: [], workspaces: [] },
          creationSubmissions: [],
          inputSubmissions: [],
          permissionSubmissions: [],
          interactionSubmissions: [],
          providerSettingsSubmissions: manager.submissions,
        };
      if (input.method === 'settings.providers.lookup') return manager.lookup(input.commandId);
      if (input.method === 'settings.providers.close') manager.cancelRead();
      return null;
    },
  };
  return {
    ...f,
    calls,
    manager,
    counts: () => ({ reads, posts, saved }),
    async close() {
      try {
        await f.close();
      } finally {
        data.close();
      }
    },
    async render(generation = 1) {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={generation}
            submissions={[]}
            onSaved={() => saved++}
            editorControl={editorControl}
          />,
        ),
      );
    },
    async dismissRemoval() {
      expect(editorControl.current).toBeNull();
      await f.click('编辑 Other connection');
      await act(async () => editorControl.current?.close());
    },
    async remove() {
      await f.click('删除 Deleted connection');
      await f.decideRemoval(true);
      expect(manager.submissions[0]!.phase).toBe('unknown');
    },
  };
}

test('Original unknown deletion confirmed by Main refreshes facts, closes its panel and never submits twice', async () => {
  const f = unknownDeletionFixture();
  try {
    await f.render();
    await f.remove();
    await f.click('查看结果');
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.main.textContent).not.toContain('Deleted connection');
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.button('确认删除提供商')).toBeUndefined();
    expect(f.button('查看结果')).toBeUndefined();
    expect(f.dom.window.document.activeElement).toBe(f.button('新增提供商'));
  } finally {
    await f.close();
  }
});

test('Confirmed unknown deletion keeps a refresh failure read-only and allows an explicit reread without another POST', async () => {
  let fail = true;
  const f = unknownDeletionFixture({
    beforeReread: async () => {
      if (fail) throw Error('configuration_unavailable');
    },
  });
  try {
    await f.render();
    await f.remove();
    await f.click('查看结果');
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.toast()?.textContent).toContain(
      '已删除，但无法刷新配置。请查看当前状态，不要重复提交。',
    );
    expect(f.button('删除 Deleted connection').getAttribute('aria-disabled')).toBe('true');
    await f.click('删除 Deleted connection');
    fail = false;
    await f.click('刷新提供商配置');
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.counts()).toEqual({ reads: 3, posts: 1, saved: 1 });
  } finally {
    await f.close();
  }
});

for (const stage of ['lookup', 'after-lookup read'] as const) {
  for (const next of [
    'same instance',
    'other instance',
    'close',
    'generation',
    'unmount',
  ] as const) {
    test(`Original deletion ${stage} cannot close, overwrite or refocus a later ${next}`, async () => {
      let release!: () => void;
      let pending = true;
      const wait = () => {
        if (!pending) return Promise.resolve();
        pending = false;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      };
      const f = unknownDeletionFixture(
        stage === 'lookup' ? { beforeLookup: wait } : { beforeReread: wait },
      );
      try {
        await f.render();
        await f.remove();
        await f.click('查看结果');
        expect(f.counts().reads).toBe(stage === 'lookup' ? 1 : 2);
        if (next === 'unmount') await act(async () => f.root.render(null));
        else if (next === 'generation') await f.render(2);
        else if (next === 'close') await f.dismissRemoval();
        else {
          await f.dismissRemoval();
          await f.click(
            `编辑 ${next === 'same instance' ? 'Deleted connection' : 'Other connection'}`,
          );
          await f.edit('提供商名称', 'Keep this newer draft');
        }
        if (next === 'same instance' && stage === 'after-lookup read') f.button('关闭').focus();
        const focus = f.dom.window.document.activeElement;
        await act(async () => release());
        expect(f.manager.submissions[0]!.phase).toBe('applied');
        expect(f.counts().posts).toBe(1);
        if (next === 'same instance' && stage === 'after-lookup read') {
          expect(f.panelHost.querySelector('form')?.getAttribute('aria-label')).toBe(
            'Deleted connection 配置',
          );
          expect(f.button('保存提供商配置').disabled).toBe(true);
        } else if (next === 'same instance' || next === 'other instance') {
          expect(f.field('提供商名称').value).toBe('Keep this newer draft');
          expect(f.panelHost.querySelector('form')).not.toBeNull();
          expect(f.panelHost.textContent).not.toContain('已删除提供商。');
        } else expect(f.panelHost.childElementCount).toBe(0);
        expect(f.dom.window.document.activeElement).toBe(focus);
      } finally {
        await f.close();
      }
    });
  }
}

test('Querying an original deletion from another instance refreshes the list without closing that editor', async () => {
  const f = unknownDeletionFixture();
  try {
    await f.render();
    await f.remove();
    await f.dismissRemoval();
    await f.click('编辑 Other connection');
    await f.edit('提供商名称', 'Keep other draft');
    await f.click('查看结果');
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.field('提供商名称').value).toBe('Keep other draft');
    expect(f.panelHost.querySelector('form')).not.toBeNull();
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
  } finally {
    await f.close();
  }
});

test('Querying an unknown deletion from the closed list refreshes it without reopening an editor', async () => {
  const f = unknownDeletionFixture();
  try {
    await f.render();
    await f.remove();
    await f.dismissRemoval();
    await f.click('查看结果');
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.panelHost.childElementCount).toBe(0);
    expect(f.main.textContent).not.toContain('已删除提供商。');
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
  } finally {
    await f.close();
  }
});

function providerRecoveryClock() {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  let serial = 500000;
  const timers = new Map<ReturnType<typeof setTimeout>, { delay: number; callback: () => void }>();
  globalThis.setTimeout = ((
    callback: (...args: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    if ([250, 1000, 3000, 10000].includes(delay ?? 0)) {
      const id = ++serial as unknown as ReturnType<typeof setTimeout>;
      timers.set(id, { delay: delay!, callback: () => callback(...args) });
      return id;
    }
    return originalSet(callback, delay, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    if (!timers.delete(id)) originalClear(id);
  }) as typeof clearTimeout;
  return {
    get delays() {
      return [...timers.values()].map((timer) => timer.delay);
    },
    async fire() {
      const first = timers.entries().next().value;
      expect(first).not.toBeUndefined();
      timers.delete(first![0]);
      await act(async () => {
        first![1].callback();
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
function recoveryProvider(
  request: NativeBridge['request'],
  initial: NativeProviderSubmission[] = [],
  onError?: (message: string) => void,
) {
  const f = fixture();
  const calls: NativeRequest[] = [];
  let saved = 0,
    recovered = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return request(input);
    },
  };
  const selection = {
    storeId: 'store',
    session: { id: 'current' },
    viewSelection: 1,
  } as NativeSelection;
  return {
    ...f,
    calls,
    get saved() {
      return saved;
    },
    get recovered() {
      return recovered;
    },
    render: (
      selected = selection,
      submissions = initial,
      relay?: { transport: NativeBridge['request']; retentionKey: object },
    ) =>
      act(async () =>
        f.root.render(
          <NativeProviderSettings
            bridge={
              relay
                ? {
                    request: async (input) => {
                      calls.push(input);
                      return relay.transport(input);
                    },
                  }
                : bridge
            }
            retentionKey={relay?.retentionKey}
            generation={1}
            selection={selected}
            submissions={submissions}
            panelHost={f.panelHost}
            onSaved={() => saved++}
            onRecovered={() => recovered++}
            onError={onError}
          />,
        ),
      ),
  };
}

test('Provider recovery backs off one GET at a time, preserves the visible error during retry and clears it only after fresh facts', async () => {
  const clock = providerRecoveryClock();
  let reads = 0,
    reject!: (cause: unknown) => void;
  const held = new Promise<NativeProviderSettingsFacts>((_resolve, fail) => {
    reject = fail;
  });
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    if (++reads === 1) throw Error('network_unavailable');
    if (reads === 2) return held;
    return { ...facts, observationId: 8 };
  });
  try {
    await f.render();
    expect(clock.delays).toEqual([250]);
    expect(f.toast()?.textContent).toContain('暂时无法读取提供商配置');
    const error = f.toast()!.textContent;
    await clock.fire();
    expect(clock.delays).toEqual([]);
    expect(reads).toBe(2);
    expect(f.toast()!.textContent).toBe(error);
    await f.render();
    expect(reads).toBe(2);
    await act(async () => reject(Error('network_unavailable')));
    expect(clock.delays).toEqual([1000]);
    await clock.fire();
    expect(reads).toBe(3);
    expect(f.main.querySelector('[role="alert"]')).toBeNull();
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
    expect(f.recovered).toBe(1);
    expect(f.saved).toBe(0);
    expect(clock.delays).toEqual([]);
    expect(f.calls.every((input) => input.method === 'settings.providers.read')).toBe(true);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider diagnostic recovery caps polling while accurate readonly and authority failures never manufacture write eligibility', async () => {
  const clock = providerRecoveryClock();
  let fixed = false,
    reads = 0;
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    reads++;
    return fixed
      ? { ...facts, observationId: 9 }
      : { ...facts, canWrite: false, errors: ['invalid_jsonc'] };
  });
  try {
    await f.render();
    for (const delay of [250, 1000, 3000, 10000, 10000]) {
      expect(clock.delays).toEqual([delay]);
      await clock.fire();
      expect(f.main.textContent).toContain('invalid_jsonc');
      expect(f.recovered).toBe(0);
    }
    fixed = true;
    await clock.fire();
    expect(reads).toBe(7);
    expect(f.recovered).toBe(1);
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
  for (const result of [
    'readonly',
    'configuration_storage_unavailable',
    'capability_unavailable',
    'permission_denied',
    'authorization_denied',
    'connection_not_admitted',
    'connection_identity_mismatch',
    'connection_superseded',
  ]) {
    const timer = providerRecoveryClock();
    const page = recoveryProvider(async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (result !== 'readonly') throw Error(result);
      return { ...facts, canWrite: false };
    });
    try {
      await page.render();
      expect(timer.delays).toEqual([]);
      expect(page.calls).toHaveLength(1);
      if (result === 'readonly') {
        await page.click('编辑 OpenAI-compatible 1');
        expect(page.button('保存提供商配置').disabled).toBe(true);
      } else expect(page.main.querySelectorAll('.provider-instance')).toHaveLength(0);
      expect(page.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(
        0,
      );
    } finally {
      await page.close();
      timer.close();
    }
  }
});

for (const terminal of ['applied', 'failed'] as const) {
  test(`cold Provider ${terminal} is automatically checked only by original ID and fresh GET without closing or rebasing a newer editor`, async () => {
    const clock = providerRecoveryClock();
    const original: NativeProviderSubmission = {
      kind: 'settings.providers.submission',
      commandId: 'cold-original',
      storeId: 'store',
      observationId: 4,
      operation: {
        kind: 'upsert',
        provider: 'compatible',
        connectionId: 'one',
        baseURL: 'https://one.invalid/v1',
        modelNames: ['remote-one'],
        credential: 'keep',
      },
      phase: 'unknown',
    };
    let reads = 0,
      lookups = 0;
    const f = recoveryProvider(
      async (input) => {
        if (input.method === 'settings.providers.read') {
          reads++;
          // Peer observations expire when the original receipt settles, before
          // this directory reread can finish (or fail).
          if (reads > 1) expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
          return { ...facts, observationId: reads === 1 ? 7 : 8 };
        }
        if (input.method === 'settings.providers.lookup') {
          lookups++;
          expect(input.commandId).toBe('cold-original');
          return {
            ...original,
            phase: terminal,
            ...(terminal === 'failed' ? { error: 'configuration_conflict' } : {}),
          };
        }
        return null;
      },
      [original, { ...original, commandId: 'foreign', storeId: 'foreign' }],
    );
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Keep newer draft');
      await f.edit('凭据处理', 'replace');
      await f.edit('API key', 'never-resubmit-this');
      const form = f.panelHost.querySelector('form');
      const focus = f.field('提供商名称');
      focus.focus();
      expect(clock.delays).toEqual([250]);
      await clock.fire();
      expect(lookups).toBe(1);
      expect(reads).toBe(2);
      expect(f.panelHost.querySelector('form') === form).toBe(true);
      expect(f.field('提供商名称').value).toBe('Keep newer draft');
      expect(f.field('API key').value).toBe('never-resubmit-this');
      expect(f.dom.window.document.activeElement === focus).toBe(true);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.panelHost.textContent).toContain('当前草稿已保留');
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
      expect(f.recovered).toBe(terminal === 'failed' ? 1 : 0);
      expect(clock.delays).toEqual([]);
      expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(0);
      await f.render();
      expect(lookups).toBe(1);
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

test('a rejected Provider save recovers fresh facts without replay, changing its old draft basis or emitting saved', async () => {
  const clock = providerRecoveryClock();
  let reads = 0;
  const f = recoveryProvider(async (input) => {
    if (input.method === 'settings.providers.read')
      return { ...facts, observationId: ++reads === 1 ? 7 : 8 };
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        commandId: 'failed-once',
        storeId: 'store',
        observationId: input.observationId,
        operation: input.operation,
        phase: 'failed',
        error: 'configuration_conflict',
      };
    return null;
  });
  try {
    await f.render();
    await f.click('编辑 OpenAI-compatible 1');
    await f.edit('提供商名称', 'Keep failed draft');
    await f.click('保存提供商配置');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
    expect(f.toast()?.textContent).not.toContain('configuration_conflict');
    await clock.fire();
    expect(f.saved).toBe(0);
    expect(f.recovered).toBe(1);
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.field('提供商名称').value).toBe('Keep failed draft');
    expect(f.panelHost.textContent).toContain('当前草稿已保留');
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
    await f.click('关闭');
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.button('保存提供商配置').disabled).toBe(false);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider automatic work is cancelled across scope changes and unmount, including a delayed retry response', async () => {
  const clock = providerRecoveryClock();
  let reads = 0,
    resolve!: (value: NativeProviderSettingsFacts) => void;
  const late = new Promise<NativeProviderSettingsFacts>((done) => {
    resolve = done;
  });
  const changed = { ...structuredClone(facts), observationId: 20, storeId: 'other' };
  changed.providers[2]!.connections = [
    { ...changed.providers[2]!.connections[0]!, name: 'Other store source' },
  ];
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    if (++reads === 1) throw Error('network_unavailable');
    return reads === 2 ? late : changed;
  });
  try {
    await f.render();
    await clock.fire();
    await f.render({
      storeId: 'other',
      session: { id: 'other' },
      viewSelection: 2,
    } as NativeSelection);
    expect(f.main.textContent).toContain('Other store source');
    await act(async () => resolve(facts));
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.main.textContent).toContain('Other store source');
    expect(f.recovered).toBe(0);
    expect(clock.delays).toEqual([]);
    expect(reads).toBe(3);
  } finally {
    await f.close();
    clock.close();
  }
  const timer = providerRecoveryClock();
  const page = recoveryProvider(async () => {
    throw Error('network_unavailable');
  });
  try {
    await page.render();
    expect(timer.delays).toEqual([250]);
    await act(async () => page.root.render(null));
    expect(timer.delays).toEqual([]);
    expect(page.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(
      1,
    );
  } finally {
    await page.close();
    timer.close();
  }
});

test('automatic original-ID lookup settles the actual Main unknown deletion without redoing any mutation or closing its panel', async () => {
  const clock = providerRecoveryClock();
  const f = unknownDeletionFixture();
  try {
    await f.render();
    await f.remove();
    const original = f.manager.submissions[0]!.commandId;
    expect(clock.delays).toEqual([250]);
    await clock.fire();
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    expect(f.calls.filter((input) => input.method === 'settings.providers.lookup')).toEqual([
      { method: 'settings.providers.lookup', generation: 1, commandId: original },
    ]);
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.button('删除 Deleted connection')).toBeUndefined();
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
});

test('a lost Provider RPC result with no watcher discovers only its actual Main intent and looks up its original ID without replay', async () => {
  const clock = providerRecoveryClock();
  const f = unknownDeletionFixture({ dropSubmitReply: true });
  try {
    await f.render();
    await f.remove();
    const original = f.manager.submissions[0]!;
    expect(f.calls.some((call) => call.method === 'settings.providers.lookup')).toBe(false);
    expect(f.button('删除 Deleted connection').getAttribute('aria-disabled')).toBe('true');
    await clock.fire();
    expect(f.calls.filter((call) => call.method === 'state')).toEqual([
      { method: 'state', generation: 1 },
    ]);
    expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
      { method: 'settings.providers.lookup', generation: 1, commandId: original.commandId },
    ]);
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.button('删除 Deleted connection')).toBeUndefined();
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
});

for (const mismatch of [
  'absent',
  'foreign',
  'operation',
  'observation',
  'no-id',
  'ambiguous',
] as const) {
  test(`a lost Provider RPC cannot unlock from a fresh ordinary GET or a ${mismatch} state record`, async () => {
    const clock = providerRecoveryClock();
    let sent: NativeProviderSubmission | undefined;
    let reads = 0;
    const f = recoveryProvider(async (input) => {
      if (input.method === 'settings.providers.read') {
        reads++;
        return structuredClone(facts);
      }
      if (input.method === 'settings.providers.save') {
        sent = {
          kind: 'settings.providers.submission',
          commandId: 'actual-original',
          storeId: 'store',
          observationId: input.observationId,
          operation: structuredClone(input.operation),
          phase: 'applied',
        };
        throw Error('network_outcome_unknown');
      }
      if (input.method === 'state') {
        const entry = structuredClone(sent!);
        if (mismatch === 'foreign') entry.storeId = 'other-store';
        if (mismatch === 'operation') entry.operation.credential = 'none';
        if (mismatch === 'observation') entry.observationId++;
        if (mismatch === 'no-id') entry.commandId = '';
        return {
          generation: 1,
          directory: { storeId: 'store', workspaces: [], sessions: [] },
          creationSubmissions: [],
          inputSubmissions: [],
          permissionSubmissions: [],
          interactionSubmissions: [],
          providerSettingsSubmissions:
            mismatch === 'absent'
              ? []
              : mismatch === 'ambiguous'
                ? [entry, { ...entry, commandId: 'other-original' }]
                : [entry],
        };
      }
      return null;
    });
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Unconfirmed original');
      await f.click('保存提供商配置');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await f.click('刷新提供商配置');
      expect(reads).toBe(2);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.toast()?.textContent).toContain('结果未确认');
      await clock.fire();
      expect(reads).toBe(2);
      expect(f.calls.filter((call) => call.method === 'state')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.saved).toBe(0);
      expect(f.recovered).toBe(0);
      expect(clock.delays).toEqual([1000]);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

for (const code of ['configuration_observation_changed', 'native_settings_not_dispatched']) {
  test(`a definite pre-dispatch rejection (${code}) recovers by ordinary GET without waiting for an intent that was never created`, async () => {
    const clock = providerRecoveryClock();
    let reads = 0;
    const f = recoveryProvider(async (input) => {
      if (input.method === 'settings.providers.read')
        return { ...facts, observationId: ++reads === 1 ? 7 : 8 };
      if (input.method === 'settings.providers.save') throw Object.assign(Error(code), { code });
      return null;
    });
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Original stale draft');
      await f.click('保存提供商配置');
      await clock.fire();
      expect(reads).toBe(2);
      expect(f.calls.filter((call) => call.method === 'state')).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toHaveLength(0);
      expect(f.recovered).toBe(1);
      expect(f.saved).toBe(0);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await f.click('关闭');
      await f.click('编辑 OpenAI-compatible 1');
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

for (const [closeBeforeReply, remountTransport] of [
  [false, false],
  [true, false],
  [true, true],
] as const) {
  test(`a Provider RPC with no watcher retains only its original correlation across settings close ${closeBeforeReply ? 'before' : 'after'} the lost reply${remountTransport ? ' with a new instance-bound relay' : ''}`, async () => {
    const clock = providerRecoveryClock();
    let original: NativeProviderSubmission | undefined;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const request: NativeBridge['request'] = async (input) => {
      if (input.method === 'settings.providers.save') originalTransportWrites++;
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.save') {
        original = {
          kind: 'settings.providers.submission',
          commandId: 'closed-original',
          storeId: 'store',
          observationId: input.observationId,
          operation: structuredClone(input.operation),
          phase: 'unknown',
        };
        if (closeBeforeReply) await gate;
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
    };
    const retentionKey = {};
    let originalTransportWrites = 0;
    const f = recoveryProvider(request);
    try {
      await f.render(
        undefined,
        undefined,
        remountTransport ? { transport: request, retentionKey } : undefined,
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Original sent name');
      await f.edit('凭据处理', 'replace');
      await f.edit('API key', 'never-retain-this-key');
      await f.click('保存提供商配置');
      await act(async () => f.root.render(null));
      await act(async () => release());
      expect(clock.delays).toEqual([]);
      await f.render(
        undefined,
        undefined,
        remountTransport
          ? {
              retentionKey,
              transport: async (input) => {
                if (input.method === 'settings.providers.save') throw Error('unexpected_replay');
                return request(input);
              },
            }
          : undefined,
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('凭据处理', 'replace');
      expect(f.field('API key').value).toBe('');
      expect(f.field('提供商名称').value).toBe('OpenAI-compatible 1');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await clock.fire();
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
        { method: 'settings.providers.lookup', generation: 1, commandId: 'closed-original' },
      ]);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      expect(f.saved).toBe(1);
      expect(originalTransportWrites).toBe(1);
      expect(clock.delays).toEqual([]);
      expect(f.field('API key').value).toBe('');
    } finally {
      release();
      await f.close();
      clock.close();
    }
  });
}

test('Provider delegates one failure per read episode and explicit retries without a second Toast host', async () => {
  const clock = providerRecoveryClock();
  const messages: string[] = [];
  let unavailable = true;
  const f = recoveryProvider(
    async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (unavailable) throw Error('network_unavailable');
      return structuredClone(facts);
    },
    [],
    (message) => messages.push(message),
  );
  try {
    await f.render();
    expect(messages).toEqual(['暂时无法读取提供商配置，请稍后重新打开设置。']);
    expect(f.toast()).toBeNull();
    expect(f.main.querySelector('[role="alert"]')).toBeNull();
    await clock.fire();
    await clock.fire();
    expect(messages).toHaveLength(1);
    await f.click('刷新提供商配置');
    expect(messages).toHaveLength(2);
    unavailable = false;
    await clock.fire();
    expect(clock.delays).toEqual([]);
    expect(messages).toHaveLength(2);
    unavailable = true;
    await f.click('刷新提供商配置');
    expect(messages).toHaveLength(3);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider field validation stays inline, directory RPC errors use the parent and late closed reads stay silent', async () => {
  const f = fixture();
  const messages: string[] = [];
  let reject!: (cause: unknown) => void;
  let held = false;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.discover') {
        if (held)
          return new Promise((_resolve, fail) => {
            reject = fail;
          });
        throw Error('provider_authentication_failed');
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          submissions={[]}
          panelHost={f.panelHost}
          onError={(message) => messages.push(message)}
        />,
      ),
    );
    await f.addPreset('OpenAI');
    await f.edit('服务地址', 'invalid');
    await f.click('获取模型目录');
    expect(messages).toEqual([]);
    expect(f.field('服务地址').getAttribute('aria-invalid')).toBe('true');
    expect(f.panelHost.querySelector('[role="alert"]')).not.toBeNull();
    await f.edit('服务地址', 'https://provider.example/v1');
    await f.edit('API key', 'fixture-secret');
    await f.click('获取模型目录');
    expect(messages).toHaveLength(1);
    expect(f.panelHost.querySelector('[role="alert"]')).toBeNull();
    expect(f.toast()).toBeNull();
    await f.click('获取模型目录');
    expect(messages).toHaveLength(2);
    held = true;
    await f.click('获取模型目录');
    await f.click('关闭');
    await act(async () => reject(Error('provider_authentication_failed')));
    expect(messages).toHaveLength(2);
    expect(f.panelHost.childElementCount).toBe(0);
  } finally {
    await f.close();
  }
});

test('Provider cold pending retains its query without a Toast and a newly confirmed failure reports once', async () => {
  const clock = providerRecoveryClock();
  const messages: string[] = [];
  const original: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'pending-feedback',
    storeId: 'store',
    observationId: facts.observationId,
    phase: 'unknown',
    operation: {
      provider: 'openai',
      name: 'Pending service',
      connectionId: null,
      baseURL: 'https://provider.example/v1',
      modelNames: ['model'],
      credential: 'none',
    },
  };
  const f = recoveryProvider(
    async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.lookup')
        return { ...original, phase: 'failed', error: 'configuration_conflict' };
      return null;
    },
    [original],
    (message) => messages.push(message),
  );
  try {
    await f.render();
    expect(messages).toEqual([]);
    expect(f.toast()).toBeNull();
    expect(f.pending()?.textContent).toContain('Pending service：保存结果待确认。');
    expect(f.button('查看结果').disabled).toBe(false);
    await clock.fire();
    expect(messages).toEqual(['提供商更改未能完成，请查看当前配置后重试。']);
    await f.render();
    expect(messages).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(0);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider in-flight read keeps its originating reporter when only presentation scope changes', async () => {
  const clock = providerRecoveryClock();
  const f = fixture();
  let presentation = 1,
    reads = 0,
    rejected = 0;
  let reject!: (cause: unknown) => void;
  const messages: string[] = [];
  const reporter = (origin: number) => (message: string) => {
    if (presentation === origin) messages.push(message);
    else rejected++;
  };
  const first = reporter(1),
    second = reporter(2);
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (++reads === 1)
        return new Promise((_resolve, fail) => {
          reject = fail;
        });
      throw Error('technical_error_should_not_be_shown');
    },
  };
  const render = (onError: (message: string) => void) =>
    act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          submissions={[]}
          panelHost={f.panelHost}
          onError={onError}
        />,
      ),
    );
  try {
    await render(first);
    presentation = 2;
    await render(second);
    expect(reads).toBe(1);
    await act(async () => reject(Error('technical_error_should_not_be_shown')));
    expect(messages).toEqual([]);
    expect(rejected).toBe(1);
    await f.click('刷新提供商配置');
    expect(reads).toBe(2);
    expect(messages).toEqual(['暂时无法读取提供商配置，请稍后重新打开设置。']);
    expect(messages.join()).not.toContain('technical_error');
  } finally {
    await f.close();
    clock.close();
  }
});
