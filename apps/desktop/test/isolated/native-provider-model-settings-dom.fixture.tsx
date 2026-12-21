import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeRequest,
  NativeSelection,
} from '../../src/native-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

// Import the real dropdown in a browser environment, as in the model settings tests.
const bootstrap = new JSDOM('<!doctype html><div></div>', { pretendToBeVisual: true });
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
const { createRoot } = await import('react-dom/client');
const { ErrorFeedbackContext } = await import('@kite-ai/ui/desktop');
const { NativeProviderModelSettings } = await import('../../src/native-provider-model-settings');
Object.assign(globalThis, bootstrapPrior);
bootstrap.window.close();

export function configuration() {
  const providers: NativeProviderSettingsFacts = {
    kind: 'settings.providers',
    observationId: 7,
    storeId: 'store',
    canWrite: true,
    errors: [],
    providers: [
      {
        id: 'compatible',
        label: 'Compatible',
        defaultBaseURL: 'https://same.invalid/v1',
        requiresCredential: false,
        connections: [
          {
            id: 'connection-a',
            name: 'Same service',
            baseURL: 'https://same.invalid/v1',
            hasCredential: true,
            modelNames: ['same-model'],
            modelIds: ['a'],
            defaultModelIds: ['a'],
            canWrite: true,
          },
          {
            id: 'connection-b',
            name: 'Same service',
            baseURL: 'https://same.invalid/v1',
            hasCredential: true,
            modelNames: ['same-model'],
            modelIds: ['b', 'a'],
            defaultModelIds: [],
            canWrite: true,
          },
        ],
      },
    ],
  };
  const models: NativeModelSettingsFacts = {
    kind: 'settings.models',
    observationId: 11,
    storeId: 'store',
    scope: 'user',
    canWrite: true,
    errors: [],
    defaultModelId: 'a',
    models: [
      {
        id: 'a',
        provider: 'compatible',
        model: 'same-model',
        enabled: true,
        configured: true,
        diagnostics: [],
      },
      {
        id: 'b',
        provider: 'compatible',
        model: 'same-model',
        enabled: true,
        configured: true,
        diagnostics: [],
      },
      {
        id: 'unmapped',
        provider: 'compatible',
        model: 'unmapped-model',
        enabled: false,
        configured: true,
        diagnostics: [],
      },
    ],
  };
  return { providers, models };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve: (value: T) => resolve(value),
  };
}

export function fixture(
  request: NativeBridge['request'],
  onModelWritingChange?: (writing: boolean) => void,
  report?: (message: string) => void,
) {
  const dom = new JSDOM(
    '<!doctype html><div id="settings" class="desktop-settings"><main id="root" class="settings-content"></main><div id="panel"></div></div>',
    {
      url: 'http://localhost',
      pretendToBeVisual: true,
    },
  );
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restoreLayout = prepareDesktopDom(dom);
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const element = dom.window.document.getElementById('settings')!;
  const panelHost = dom.window.document.getElementById('panel')!;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const calls: NativeRequest[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      return request(input);
    },
  };
  let saved = 0;
  const selection = {
    storeId: 'store',
    session: { id: 'selected', workspaceId: 'w' },
    viewSelection: 1,
  } as NativeSelection;
  const button = (name: string) =>
    [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.getAttribute('aria-label') === name || node.textContent === name,
    )!;
  const toggle = (id: string) =>
    element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="启用模型 ${id}"]`)!;
  const field = (name: string) =>
    element.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      `[aria-label="${name}"]`,
    )!;
  const render = (
    providerSubmissions: NativeProviderSubmission[] = [],
    modelSubmissions: NativeModelSettingsSubmission[] = [],
    selected = selection,
  ) =>
    act(async () =>
      root.render(
        <ErrorFeedbackContext value={report}>
          <NativeProviderModelSettings
            bridge={bridge}
            generation={1}
            selection={selected}
            storeId="store"
            providerSubmissions={providerSubmissions}
            modelSubmissions={modelSubmissions}
            onSaved={() => {
              saved++;
            }}
            onModelWritingChange={onModelWritingChange}
            panelHost={panelHost}
          />
        </ErrorFeedbackContext>,
      ),
    );
  async function openMenu(index = 0) {
    const trigger = element.querySelectorAll<HTMLButtonElement>(
      '.provider-instance .provider-more',
    )[index]!;
    await act(async () => {
      trigger.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    const menu = element.querySelector<HTMLElement>('.provider-action-menu')!;
    expect(menu).not.toBeNull();
    return menu;
  }
  return {
    dom,
    element,
    openMenu,
    search: async (directory = false) => {
      const trigger = (directory ? element : panelHost).querySelector<HTMLButtonElement>(
        '.model-filter-trigger',
      )!;
      if (trigger.getAttribute('aria-expanded') !== 'true') await act(async () => trigger.click());
    },
    removeSavedModel: async (name: string) => {
      const more = button('移除模型 ' + name);
      await act(async () => {
        more.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        );
      });
      await act(async () =>
        element
          .querySelector<HTMLElement>('[role="menuitem"][aria-label="移除模型 ' + name + '"]')!
          .click(),
      );
    },
    editConnection: async (index = 0) => {
      const menu = await openMenu(index);
      await act(async () => menu.querySelector<HTMLElement>('[aria-label^="编辑 "]')!.click());
    },
    panelHost,
    calls,
    bridge,
    button,
    toggle,
    field,
    render,
    hide: () => act(async () => root.render(null)),
    openModels: async (label: string, index = 0) => {
      const catalog = [...element.querySelectorAll<HTMLButtonElement>('button')].filter(
        (entry) => entry.getAttribute('aria-label') === `管理 ${label} 的模型`,
      )[index]!;
      expect(catalog.disabled).toBe(false);
      if (catalog.getAttribute('aria-current') !== 'page')
        await act(async () => {
          catalog.dispatchEvent(
            new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }),
          );
          catalog.click();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      const popup = element.querySelector<HTMLElement>(`aside[aria-label="${label} 的模型管理"]`)!;
      expect(popup).not.toBeNull();
      expect(panelHost.querySelectorAll('.connection-models-page')).toHaveLength(1);
      expect(popup.querySelector('[role="dialog"]:not(.connection-settings-popup)')).toBeNull();
      return popup;
    },
    get saved() {
      return saved;
    },
    click: (name: string) => act(async () => button(name).click()),
    edit: (name: string, value: string) =>
      act(async () => {
        const input = field(name);
        const prototype =
          input.tagName === 'TEXTAREA'
            ? dom.window.HTMLTextAreaElement.prototype
            : input.tagName === 'SELECT'
              ? dom.window.HTMLSelectElement.prototype
              : dom.window.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(
          new dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
        );
      }),
    async close() {
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      restoreLayout();
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}

export type Mounted = ReturnType<typeof fixture>;

export async function press(f: Mounted, node: Element, key: string) {
  await act(async () => {
    node.dispatchEvent(
      new f.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
}

export async function windowOption(f: Mounted, label: string) {
  const select = f.panelHost.querySelector('.settings-model-option [role=combobox]')!;
  await press(f, select, 'ArrowDown');
  const option = [...f.dom.window.document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (node) => node.textContent?.startsWith(label),
  );
  expect(option).toBeDefined();
  await press(f, option!, 'Enter');
  // Let the closing select restore focus before opening the effort menu.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(f.dom.window.document.querySelector('[role=option]')).toBeNull();
}

export async function effortOptions(f: Mounted) {
  await press(f, f.panelHost.querySelector('.model-effort-select')!, 'ArrowDown');
  return (label: string) =>
    [...f.element.querySelectorAll<HTMLElement>('[role=menuitemcheckbox]')].find(
      (n) => n.textContent === label,
    )!;
}
