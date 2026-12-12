import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useRef, useState } from 'react';
import type {
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeSettingsRequestPort,
} from '../../../src/native-bridge';
import type { NativeMarketplaceBrowseState } from '../../../src/native-plugin-marketplace';
import type {
  NativePluginSettingsRoute,
  NativeSettingsState,
} from '../../../src/native-settings-bridge';
import type {
  NativeInstalledPlugin,
  NativeMarketplaceResult,
  NativePluginInspection,
} from '../../../src/plugin-bridge';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

export const repo = 'GoogleChrome/modern-web-guidance';
export const inspection: NativePluginInspection = {
  inspectionId: 'inspection',
  source: `https://github.com/${repo}`,
  revision: 'a'.repeat(40),
  manifest: {
    name: 'modern-web-guidance',
    version: '1.0.2',
    author: { name: 'Google Chrome' },
  },
  skills: [
    { name: 'modern-web-guidance', description: 'Web', path: 'skills/modern-web-guidance' },
    { name: 'chrome-extensions', description: 'Extensions', path: 'skills/chrome-extensions' },
  ],
  mcp: [{ name: 'fixture', transport: 'stdio', available: false }],
  diagnostics: [],
};
export const plugin: NativeInstalledPlugin = {
  source: inspection.source,
  revision: inspection.revision,
  manifest: inspection.manifest,
  skills: inspection.skills,
  mcp: inspection.mcp,
  diagnostics: [],
  pluginId: 'package',
  enabled: true,
};

export const shopEntry = {
  id: 'registry:io.example/weather',
  sourceId: 'registry',
  name: 'Weather',
  description: 'Weather forecasts',
  componentTypes: ['mcp'],
} as const;
export const shopFacts: NativeMarketplaceResult = {
  kind: 'settings.plugins.marketplace',
  sources: [{ id: 'registry', name: 'MCP Registry', builtin: true, enabled: true }],
  entries: [shopEntry],
  failures: [],
  total: 1,
};

export const marketplaceCard = (button: HTMLButtonElement) => button.closest('li')!;

export async function settingsFixture(
  run: (fixture: {
    render(
      workspaceId?: string,
      pluginMcpSessionId?: string,
      language?: 'zh' | 'en',
      storeId?: string,
    ): Promise<void>;
    hide(): Promise<void>;
    closes(): number;
    send: NativeRequest[];
    button(name: string, scope?: ParentNode): HTMLButtonElement;
    menu(name: string): Promise<void>;
    input(): HTMLInputElement;
    type(value: string): Promise<void>;
    doc: Document;
    emit(event: NativeEvent): Promise<void>;
  }) => Promise<void>,
  middleware?: (input: NativeRequest) => Promise<NativeResult | undefined>,
  seed: NativeInstalledPlugin[] = [],
  inline = false,
  onTryExample?: (text: string) => void,
  observeProgress = false,
) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreDom = prepareDesktopDom(dom);
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT'),
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const { NativeSettingsWorkspace } = await import('../../../src/native-settings-workspace');
  const { NativePluginsPage } = await import('../../../src/native-plugins-page');
  const doc = dom.window.document;
  const root = createRoot(doc.querySelector('#root')!);
  const send: NativeRequest[] = [];
  let installed = seed;
  let closes = 0;
  const watchers = new Set<(event: NativeEvent) => void>();
  const bridge: NativeSettingsRequestPort = {
    ...(observeProgress
      ? {
          watch(listener: (event: NativeEvent) => void) {
            watchers.add(listener);
            return () => watchers.delete(listener);
          },
        }
      : {}),
    async request(input) {
      send.push(input);
      if (middleware) {
        const result = await middleware(input);
        if (result !== undefined) return result;
      }
      switch (input.method) {
        case 'settings.plugins.list':
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.inspect':
          return { kind: 'settings.plugins.inspection', inspection };
        case 'settings.plugins.install':
          installed = [plugin];
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.remove':
          installed = [];
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.skill.register':
          return { kind: 'settings.plugins.skill.registered' };
        default:
          return null;
      }
    },
  };
  const state: NativeSettingsState = {
    instanceId: 'settings',
    generation: 1,
    storeId: 'store',
    canReadWebSearch: false,
    windowsShell: false,
    editor: 'vscode',
    appearance: 'light',
    theme: 'light',
  };
  const button = (name: string, scope = doc as ParentNode) =>
    [...scope.querySelectorAll('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    )!;
  const menu = async (name: string) => {
    const trigger = button(
      '添加',
      doc.querySelector('.plugin-settings > .native-settings-heading')!,
    );
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () =>
      [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === name)!
        .click(),
    );
  };
  const input = () => doc.querySelector<HTMLInputElement>('input[placeholder="组织/仓库"]')!;
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input(),
        value,
      );
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  function Harness({
    snapshot,
    language,
    showPlugins = true,
  }: {
    snapshot: NativeSettingsState;
    language?: 'zh' | 'en';
    showPlugins?: boolean;
  }) {
    const [route, setRoute] = useState<NativePluginSettingsRoute>();
    const marketplaceBrowse = useRef<NativeMarketplaceBrowseState>(undefined);
    const close = () => {
      closes++;
      setRoute(undefined);
    };
    const settings = (
      <NativeSettingsWorkspace
        bridge={bridge}
        state={{ ...snapshot, pluginRoute: route }}
        onClose={close}
        onReturnToSession={(scope) => {
          expect(scope).toEqual({
            generation: snapshot.generation,
            expectedStoreId: snapshot.storeId!,
            workspaceId: snapshot.workspaceId!,
            sessionId: snapshot.pluginMcpSessionId!,
          });
          close();
        }}
        onThemeChange={() => {}}
        onEditorChange={() => {}}
        onSaved={() => {}}
      />
    );
    return inline ? (
      <>
        {showPlugins && (
          <NativePluginsPage
            key={JSON.stringify([snapshot.generation, snapshot.storeId])}
            bridge={bridge}
            state={snapshot}
            marketplaceBrowse={marketplaceBrowse}
            language={language}
            settingsOpen={!!route}
            onOpenSettings={(target) =>
              setRoute({
                generation: snapshot.generation,
                storeId: snapshot.storeId!,
                workspaceId: snapshot.workspaceId,
                target,
              })
            }
            onTryExample={onTryExample}
          />
        )}
        {route && settings}
      </>
    ) : (
      settings
    );
  }
  try {
    await run({
      send,
      button,
      menu,
      input,
      type,
      doc,
      emit: (event) =>
        act(async () => {
          for (const listener of watchers) listener(event);
        }),
      closes: () => closes,
      hide: () => act(async () => root.render(<Harness snapshot={state} showPlugins={false} />)),
      render: (workspaceId, pluginMcpSessionId, language, storeId = state.storeId) =>
        act(async () => {
          root.render(
            <Harness
              snapshot={{
                ...state,
                storeId,
                workspaceId,
                pluginMcpSessionId,
              }}
              language={language}
            />,
          );
        }),
    });
  } finally {
    await act(async () => root.unmount());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    restoreDom();
    Object.assign(globalThis, previous);
    dom.window.close();
  }
}

const activateTab = (tab: HTMLButtonElement) =>
  act(async () => {
    const { MouseEvent } = tab.ownerDocument.defaultView!;
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
export const press = (button: HTMLButtonElement) =>
  button.getAttribute('role') === 'tab' ? activateTab(button) : act(async () => button.click());

export function settingsTab(doc: Document, name: string) {
  return [...doc.querySelectorAll<HTMLButtonElement>('[aria-label="插件分类"] [role="tab"]')].find(
    (tab) => tab.textContent === name,
  )!;
}

export function searchMarketplace(doc: Document, value: string) {
  return act(async () => {
    const input = doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')!;
    const window = doc.defaultView!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

export const expectInstallScope = (button: HTMLButtonElement, text: string) => {
  const document = button.ownerDocument;
  const scope = document.getElementById(button.getAttribute('aria-describedby')!);
  expect(scope?.textContent).toBe(text);
  const footer = button.closest<HTMLElement>('footer.right-sidebar-editor-footer');
  const body = footer?.previousElementSibling;
  expect(scope?.closest('footer')).toBe(footer);
  expect(body?.classList.contains('right-sidebar-editor-body')).toBe(true);
  expect(body?.querySelector('input')).not.toBeNull();
  expect(footer?.querySelectorAll('button')).toHaveLength(1);
  expect(button.form).toBe(footer?.closest('form.right-sidebar-editor') ?? null);

  expect(
    (scope!.compareDocumentPosition(button) &
      document.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING) !==
      0,
  ).toBe(true);
};

export const managedServer = 'mcp-example';
export const remotePlugin: NativeInstalledPlugin = {
  ...plugin,
  mcp: [{ name: 'Docs', transport: 'streamable-http', serverId: managedServer, available: true }],
};
export const mcpFacts = {
  kind: 'settings.plugins.mcp',
  serverId: managedServer,
  observationId: 4,
  admitted: false,
  canWrite: true,
  canConnect: false,
  loginAllowed: false,
  credentialPresent: false,
  reason: 'mcp_project_approval_pending',
  submissions: [],
} as const;
