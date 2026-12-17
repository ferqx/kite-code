import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useRef } from 'react';
import type {
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeSettingsRequestPort,
} from '../../../src/native-bridge';
import type {
  NativeMarketplaceBrowseState,
  PluginBackLink,
  PluginPageNavigation,
} from '../../../src/native-plugins-page';
import type {
  NativeSettingsPluginSession,
  NativeSettingsState,
} from '../../../src/native-settings-bridge';
import type { NativeInstalledPlugin, NativePluginInspection } from '../../../src/plugin-bridge';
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

export async function pluginActions(doc: Document, select?: string) {
  const trigger = doc.querySelector<HTMLButtonElement>('.plugin-entry [aria-label="更多操作"]')!;
  return selectAction(trigger, select);
}
export async function selectAction(trigger: HTMLButtonElement, select?: string) {
  const doc = trigger.ownerDocument;
  const KeyboardEvent = doc.defaultView!.KeyboardEvent;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const actions = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const names = actions.map((action) => action.textContent);
  await act(async () => {
    if (select) {
      const target = actions.find((item) => item.textContent === select);
      expect(target).toBeDefined();
      target!.click();
    } else {
      doc.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    }
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return names;
}

export async function settingsFixture(
  run: (fixture: {
    toasts: string[];
    render(workspaceId?: string, pluginMcpSessionId?: string, storeId?: string): Promise<void>;
    prepareProjects(key: string, revision?: number): Promise<void>;
    hide(): Promise<void>;
    closes(): number;
    back(): Promise<void>;
    backLink(): PluginBackLink | undefined;
    send: NativeRequest[];
    button(name: string, scope?: ParentNode): HTMLButtonElement;
    input(): HTMLInputElement;
    type(value: string): Promise<void>;
    doc: Document;
    emit(event: NativeEvent): Promise<void>;
  }) => Promise<void>,
  middleware?: (input: NativeRequest) => Promise<NativeResult | undefined>,
  seed: NativeInstalledPlugin[] = [],
  _inline = true,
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
  const { ErrorFeedbackContext } = await import('@kite-ai/ui/desktop');
  const toasts: string[] = [];
  const report = (message: string) => toasts.push(message);
  const { ProjectSkillsProvider } = await import('../../../src/project-skills-provider');
  const { NativePluginsPage } = await import('../../../src/native-plugins-page');
  const doc = dom.window.document;
  const root = createRoot(doc.querySelector('#root')!);
  const send: NativeRequest[] = [];
  let installed = seed;
  let activeStore = 'store';
  let closes = 0;
  let link: PluginBackLink | undefined;
  const navigation: { current: PluginPageNavigation | null } = { current: null };
  const onDetailChange = (next?: PluginBackLink) => {
    link = next;
  };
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
        case 'settings.skills.projects':
          return {
            kind: input.method,
            projects: [
              {
                id: 'a',
                name: 'kite-code',
                revision: 'a'.repeat(64),
                entries: [{ id: 'local', name: 'project-guide', enabled: true }],
              },
              { id: 'empty', name: 'empty', revision: 'a'.repeat(64), entries: [] },
              {
                id: 'b',
                name: 'demo',
                revision: 'a'.repeat(64),
                entries: [{ id: 'local', name: 'project-guide', enabled: true }],
              },
            ],
          };
        case 'settings.skills.open': {
          const storeId = activeStore;
          return {
            kind: 'settings.skills.page',
            readId: input.readId,
            scope: { generation: input.generation, storeId },
            page: {
              version: 1,
              storeId,
              scope: 'user',
              revision: 'b'.repeat(64),
              availability: 'available',
              reason: null,
              entries: [],
              nextAfterId: null,
              complete: true,
            },
          };
        }
        case 'settings.userMcp.read':
          return {
            kind: 'settings.userMcp',
            storeId: activeStore,
            observationId: 1,
            canWrite: true,
            errors: [],
            sources: [],
          };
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
      (b) =>
        !b.closest('[hidden]') && (b.textContent === name || b.getAttribute('aria-label') === name),
    )!;
  const input = () => doc.querySelector<HTMLInputElement>('input[id$="-repo"]')!;
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input(),
        value,
      );
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  let currentRevision = 0;
  function Harness({
    snapshot,
    showPlugins = true,
    directoryKey = 'projects',
    catalogueRevision = currentRevision,
  }: {
    snapshot: NativeSettingsState;
    showPlugins?: boolean;
    directoryKey?: string;
    catalogueRevision?: number;
  }) {
    const marketplaceBrowse = useRef<NativeMarketplaceBrowseState>(undefined);
    const close = () => {
      closes++;
    };
    const onReturnToSession = (scope: NativeSettingsPluginSession) => {
      expect(scope).toEqual({
        generation: snapshot.generation,
        expectedStoreId: snapshot.storeId!,
        workspaceId: snapshot.workspaceId!,
        sessionId: snapshot.pluginMcpSessionId!,
      });
      close();
    };

    return (
      <ErrorFeedbackContext value={report}>
        <ProjectSkillsProvider
          bridge={bridge}
          generation={snapshot.generation}
          storeId={snapshot.storeId}
          revision={0}
          directoryKey={directoryKey}
          catalogueRevision={catalogueRevision}
        >
          {showPlugins && (
            <NativePluginsPage
              key={JSON.stringify([snapshot.generation, snapshot.storeId])}
              bridge={bridge}
              state={snapshot}
              marketplaceBrowse={marketplaceBrowse}
              navigation={navigation}
              onDetailChange={onDetailChange}
              settingsOpen={false}
              onReturnToSession={onReturnToSession}
              onTryExample={onTryExample}
            />
          )}
        </ProjectSkillsProvider>
      </ErrorFeedbackContext>
    );
  }
  try {
    await run({
      toasts,
      send,
      button,
      input,
      type,
      doc,
      emit: (event) =>
        act(async () => {
          for (const listener of watchers) listener(event);
        }),
      closes: () => closes,
      back: () =>
        act(async () => {
          expect(link?.disabled).toBe(false);
          navigation.current!.back();
        }),
      backLink: () => link,
      prepareProjects: (key, revision = 0) =>
        act(async () => {
          currentRevision = revision;
          root.render(<Harness snapshot={state} showPlugins={false} directoryKey={key} />);
        }),
      hide: () => act(async () => root.render(<Harness snapshot={state} showPlugins={false} />)),
      render: (workspaceId, pluginMcpSessionId, storeId = state.storeId) =>
        act(async () => {
          activeStore = storeId!;
          root.render(
            <Harness
              snapshot={{
                ...state,
                storeId,
                workspaceId,
                pluginMcpSessionId,
              }}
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
  return [
    ...doc.querySelectorAll<HTMLButtonElement>(
      '.plugin-settings [aria-label="插件分类"] [role="tab"]',
    ),
  ].find((tab) => tab.textContent === name)!;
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
  const form = button.closest('form');
  expect(form?.closest('.native-management-dialog[role="dialog"]')).not.toBeNull();
  expect(scope?.closest('form')).toBe(form);
  expect(form?.querySelector('input')).toBeNull();
  expect(button.parentElement?.querySelectorAll('button')).toHaveLength(2);
  expect(button.form).toBe(form);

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
