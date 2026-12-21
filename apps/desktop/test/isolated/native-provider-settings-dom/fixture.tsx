import { expect } from 'bun:test';
import type { AgentClient, HostMutation, ProviderSettingsRequest } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeProviderSettings as ProviderManager } from '../../../electron/provider-settings';
import type {
  NativeBridge,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeRequest,
  NativeResult,
  NativeSelection,
} from '../../../src/native-bridge';
import { compatibleProviderPresets } from '../../../src/native-provider-presets';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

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
export const { NativeProviderSettings } = await import('../../../src/native-provider-settings');
const { memoryPrivateData } = await import('../../private-data.fixture');
Object.assign(globalThis, bootstrapPrior);
bootstrap.window.close();

export function fixture() {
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
        '服务商预设': {
          openai: 'OpenAI',
          deepseek: 'DeepSeek',
          compatible: '自定义服务商',
          ollama: 'Ollama',
          ...Object.fromEntries(compatibleProviderPresets.map(({ id, label }) => [id, label])),
        },
        'API 协议': { 'chat-completions': 'Chat Completions', responses: 'Responses' },
        '凭据处理': { keep: '保留已保存凭据', replace: '保存新 API key', none: '不使用凭据' },
      };
      const label = name.endsWith('的上下文长度') ? value : labels[name]?.[value];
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
    async addModels(value: string) {
      for (const name of value
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean)) {
        await act(async () => button('添加模型').click());
        await edit('模型名称', name);
        await act(async () => button('添加模型').click());
      }
    },
    draftNames: () =>
      [
        ...element.querySelectorAll<HTMLInputElement>(
          '.provider-create-body .connection-model-name input',
        ),
      ].map((entry) => entry.value),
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
        '自定义服务商': 'compatible',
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
export const facts: NativeProviderSettingsFacts = {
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

export function unknownDeletionFixture(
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
  state.providers[2]!.connections[0]!.modelIds = ['route-one'];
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
            onSaved={() => {
              saved++;
            }}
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

export function providerRecoveryClock() {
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
export function recoveryProvider(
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
            onSaved={() => {
              saved++;
            }}
            onRecovered={() => recovered++}
            onError={onError}
          />,
        ),
      ),
  };
}
