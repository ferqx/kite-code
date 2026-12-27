import { expect, test } from 'bun:test';
import { resources } from '@kite-ai/i18n';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  NativeBridge,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeRequest,
  NativeSelection,
  NativeSettingsEditorControl,
} from '../../../src/native-bridge';
import {
  compatibleProviderBrands,
  compatibleProviderPresets,
} from '../../../src/native-provider-presets';
import { facts, fixture, NativeProviderSettings, providerRecoveryClock } from './fixture';

export function registerConnectionsTests() {
  test('model groups reuse directory marks across localized Codex labels and provider presets', async () => {
    const { ProviderMark, renderModelProviderIcon } = await import(
      '../../../src/native-provider-mark'
    );
    const codex = renderToStaticMarkup(<ProviderMark provider="codex" />);
    for (const { settings } of Object.values(resources)) {
      expect(renderToStaticMarkup(renderModelProviderIcon(settings.chatgptCodexLocal))).toBe(codex);
    }
    for (const { id, label } of compatibleProviderPresets) {
      expect(renderToStaticMarkup(renderModelProviderIcon(label))).toBe(
        renderToStaticMarkup(<ProviderMark provider="compatible" presetId={id} />),
      );
    }
    expect(renderModelProviderIcon('ChatGPT / Codex Team Gateway')).toBeNull();
  });

  test('model templates have one directory brand, stable IDs and safe defaults for keys and account-specific URLs', () => {
    const brands = compatibleProviderBrands.map(([brand]) => brand);
    const ids = compatibleProviderPresets.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(brands).size).toBe(brands.length);
    for (const brand of brands) expect(ids.some((id) => id.startsWith(`${brand}-`))).toBe(true);
    for (const preset of compatibleProviderPresets) {
      expect(brands.filter((brand) => preset.id.startsWith(`${brand}-`))).toHaveLength(1);
      if (!preset.baseURL) {
        expect(preset.addressExample).toStartWith('https://');
        expect(preset.manualModel).toBe(true);
        continue;
      }
      const url = new URL(preset.baseURL);
      expect(url.username + url.password + url.search + url.hash).toBe('');
      expect(url.protocol).toBe(preset.optionalCredential ? 'http:' : 'https:');
      if (preset.optionalCredential) expect(url.hostname).toBe('localhost');
    }
  });

  test('Provider settings show the automatic local Codex source without manual connection controls or a Codex preset', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    const state = structuredClone(facts);
    const codex = state.providers.find((provider) => provider.id === 'codex')!;
    codex.connections = [
      {
        id: 'local-codex',
        credentialReadiness: 'available',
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
    // Only the explicit lookup settles this scenario, even if the DOM takes over 250 ms.
    const recovery = providerRecoveryClock();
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
            onSaved={() => {
              applied++;
            }}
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
      await f.addModels('unsaved-model');
      expect(f.field('API 协议').tagName).toBe('OUTPUT');
      await f.edit('服务商预设', 'deepseek');
      expect(f.field('API key').value).toBe('');
      expect(f.draftNames()).toEqual([]);
      expect(f.field('服务地址').value).toBe('https://api.deepseek.com');
      expect(f.field('API 协议').textContent).toBe('Chat Completions');
      await f.edit('API 协议', 'responses');
      await f.edit('服务商预设', 'openai');
      expect(f.field('API 协议').textContent).toBe('Responses');
      await f.edit('API key', 'saved-secret');
      await f.addModels('exact-a\nexact-b');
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
            protocol: 'responses',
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
      recovery.close();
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
      await f.addModels('new-model');
      await f.click('保存提供商配置');
      expect(saved.at(-1)!.operation.protocol).toBe('responses');
      expect(f.panelHost.querySelector('form')).toBeNull();
      await f.click('编辑 OpenAI-compatible 1');
      await f.click('编辑 自定义服务商');
      expect(f.field('提供商名称').value).toBe('自定义服务商');
      await f.addPreset('DeepSeek');
      expect(f.field('API 协议').textContent).toBe('Chat Completions');
      await f.edit('API 协议', 'responses');
      await f.addPreset('Ollama');
      expect(f.field('API 协议').textContent).toBe('Chat Completions');
      await f.edit('API 协议', 'responses');
      await f.addModels('local-model');
      await f.click('保存提供商配置');
      expect(saved.at(-1)!.operation.protocol).toBe('responses');
      await f.addPreset('OpenAI');
      expect(f.field('API 协议').textContent).toBe('Responses');
      expect(f.field('API 协议').tagName).toBe('OUTPUT');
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
      expect(f.element.querySelectorAll('form section[aria-labelledby]')).toHaveLength(2);
      expect(f.element.querySelector('form section[aria-label="提供商连接"]')).not.toBeNull();
      expect(f.element.textContent).not.toContain('连接设置');
      for (const section of f.element.querySelectorAll('form section[aria-labelledby]')) {
        expect(
          f.dom.window.document.getElementById(section.getAttribute('aria-labelledby')!)
            ?.textContent,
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
      expect(f.field('API 协议').getAttribute('role')).toBe('combobox');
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
        expect(f.draftNames()).toEqual([]);
        await f.edit('API key', `unsaved-${dismiss}`);
        await f.addModels('unsaved-model');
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
      expect(f.draftNames()).toEqual([]);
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
      await f.addModels('draft-model');
      expect(editorControl.current).toBe(guard);
      expect(guard.hasUnsavedChanges?.()).toBe(true);
      await f.click('取消');
      expect(requested).toEqual([true]);
      expect(f.draftNames()).toEqual(['draft-model']);
      await f.click('移除模型 draft-model');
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
      await f.addModels('draft-model');
      const form = f.panelHost.querySelector('form');
      await f.click('保存提供商配置');
      expect(f.panelHost.querySelector('form')).toBe(form);
      expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
      expect(f.main.querySelector('[role="alert"]')).toBeNull();
      expect(f.field('服务地址').value).toBe('https://failed.invalid/v1');
      expect(f.draftNames()).toEqual(['draft-model']);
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
            onSaved={() => {
              applied++;
            }}
          />,
        ),
      );
      const origin = f.button('新增提供商');
      await f.addPreset('OpenAI');
      await f.edit('API key', 'saved-once-secret');
      await f.addModels('saved-model');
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
                onSaved={() => {
                  applied++;
                }}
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
      expect(f.field('API 协议').textContent).toBe('Responses');
      for (const [id, label, url, credential] of [
        ['deepseek', 'DeepSeek', 'https://api.deepseek.com', 'replace'],
        ['openai', 'OpenAI', 'https://api.openai.com/v1', 'replace'],
        ['ollama', 'Ollama', 'http://localhost:11434/v1', 'none'],
        ['qianfan-api', '百度千帆（文心）', 'https://qianfan.baidubce.com/v2', 'replace'],
        ['lmstudio-local', 'LM Studio', 'http://localhost:1234/v1', 'none'],
        ['perplexity-api', 'Perplexity', 'https://api.perplexity.ai/v1', 'replace'],
        ['vllm-local', 'vLLM', 'http://localhost:8000/v1', 'none'],
        ['cloudflare-api', 'Cloudflare Workers AI', '', 'replace'],
        ['compatible', '自定义服务商', '', 'none'],
        ['openai', 'OpenAI', 'https://api.openai.com/v1', 'replace'],
      ]) {
        await f.edit('提供商名称', 'unsaved-name');
        await f.edit('服务地址', 'https://unsaved.invalid/v1');
        if (f.field('凭据处理')) await f.edit('凭据处理', 'replace');
        await f.edit('API key', 'unsaved-secret');
        await f.addModels('unsaved-model');
        if (f.field('API 协议')?.getAttribute('role') === 'combobox')
          await f.edit('API 协议', 'responses');
        await f.edit('服务商预设', id!);
        expect(f.panelHost.querySelector('form')).toBe(form);
        expect(f.field('服务商预设')).toBe(select);
        expect(f.dom.window.document.activeElement).toBe(select);
        expect(f.field('提供商名称').value).toBe(label!);
        expect(f.field('服务地址').value).toBe(url!);
        if (credential === 'replace') {
          expect(f.field('凭据处理')).toBeNull();
          expect(f.field<HTMLInputElement>('API key').type).toBe('password');
        } else expect(f.field('凭据处理').textContent).toBe('不使用凭据');
        expect(f.field('API key')?.value ?? '').toBe('');
        expect(f.draftNames()).toEqual([]);
        expect(f.field('API 协议').textContent).toBe(
          id === 'openai' || id === 'perplexity-api' ? 'Responses' : 'Chat Completions',
        );
        expect(f.field('API 协议').tagName).toBe(id === 'openai' ? 'OUTPUT' : 'BUTTON');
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
      await f.addModels('mimo-v2.6-pro');
      await f.edit('服务商预设', 'mimo-token-plan');
      expect(f.field('提供商名称').value).toBe('小米 MiMo · Token Plan');
      expect(f.field('服务地址').value).toBe('https://token-plan-cn.xiaomimimo.com/v1');
      expect(f.field('API 协议').textContent).toBe('Responses');
      expect(f.panelHost.textContent).toContain('个人（tp-）或团队（ttp-）');
      expect(f.field('API key').value).toBe('');
      expect(f.draftNames()).toEqual([]);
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
      await f.addModels('kimi-open-model');
      await f.edit('服务商预设', 'kimi-code');
      expect(f.field('服务地址').value).toBe('https://api.kimi.com/coding/v1');
      expect(f.field('API 协议').textContent).toBe('Responses');
      expect(f.field('API key').value).toBe('');
      expect(f.draftNames()).toEqual([]);
      expect(f.field('凭据处理')).toBeNull();
      expect(f.field<HTMLInputElement>('API key').type).toBe('password');
      await f.edit('API key', 'plan-fixture');
      await f.click('保存提供商配置');
      expect(calls).toHaveLength(0);
      expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toBe(
        '请输入至少一个模型 ID。',
      );
      expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
      await f.edit('模型名称', 'k3');
      await f.click('添加模型');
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

  test('Provider directory keeps the draft across failure and ignores stale reads without replaying', async () => {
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
      await f.click('添加模型');
      expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
      expect(calls).toEqual([]);
      await f.edit('模型名称', 'manual-id');
      await f.click('添加模型');
      expect(f.draftNames()).toEqual(['manual-id']);
      expect(calls).toEqual([]);
      await f.edit('API key', 'fixture-key');
      await f.click('更新模型列表');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.button('更新模型列表').getAttribute('aria-busy')).toBe('true');
      await f.click('更新模型列表');
      expect(calls).toHaveLength(1);
      await act(async () =>
        fail(Object.assign(Error(), { code: 'provider_discovery_auth_failed' })),
      );
      expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toContain('检查 API key');
      expect(f.draftNames()).toEqual(['manual-id']);
      expect(f.field('API key').value).toBe('fixture-key');
      await f.click('更新模型列表');
      await f.edit('服务地址', 'https://example.invalid/v1');
      expect(calls.at(-1)).toMatchObject({
        method: 'settings.providers.discover.cancel',
        readId: (calls.at(-2) as { readId: string }).readId,
      });
      await act(async () =>
        finish({ kind: 'settings.providers.directory', modelNames: ['stale-id'] }),
      );
      expect(f.draftNames()).toEqual(['manual-id']);
      await f.click('更新模型列表');
      expect(calls.at(-1)).toMatchObject({
        method: 'settings.providers.discover',
        operation: { baseURL: 'https://example.invalid/v1' },
        secret: 'fixture-key',
      });
      await act(async () =>
        finish({
          kind: 'settings.providers.directory',
          modelNames: ['manual-id', 'alpha', 'beta'],
        }),
      );
      expect(f.draftNames()).toEqual(['manual-id', 'alpha', 'beta']);
      expect(f.button('保存提供商配置').disabled).toBe(false);
      await f.click('保存提供商配置');
      expect(calls.filter(({ method }) => method === 'settings.providers.save')).toEqual([
        expect.objectContaining({
          operation: expect.objectContaining({ modelNames: ['manual-id', 'alpha', 'beta'] }),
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
        await f.addModels('deepseek-chat');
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
}
