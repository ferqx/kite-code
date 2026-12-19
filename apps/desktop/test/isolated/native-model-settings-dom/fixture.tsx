import { expect, jest } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useRef, useState } from 'react';
import type {
  NativeBridge,
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeRequest,
  NativeSelection,
  NativeSettingsEditorControl,
} from '../../../src/native-bridge';
import type { NativeModelSettingsProps } from '../../../src/native-model-settings';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

// Radix chooses its layout effect when imported; use a browser for the real dropdown.
const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const priorBootstrap = {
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
const { Dialog, DialogContent, DialogTitle, DialogDescription } = await import(
  '@kite-ai/ui/desktop'
);
const {
  NativeModelSettings,
  NativeDefaultModelSettings,
  NativeModelSettingsRows,
  useNativeModelSettings,
} = await import('../../../src/native-model-settings');
const { NativeConnectionModels } = await import('../../../src/native-connection-models');
const { NativeModelRoleSettings } = await import('../../../src/native-model-role-settings');
Object.assign(globalThis, priorBootstrap);
bootstrap.window.close();

export const facts: NativeModelSettingsFacts = {
  kind: 'settings.models',
  observationId: 7,
  storeId: 'store',
  scope: 'user',
  canWrite: true,
  errors: [],
  defaultModelId: 'a',
  selectedModelId: 'b',
  models: [
    {
      id: 'a',
      provider: 'openai',
      model: 'remote-a',
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'b',
      provider: 'deepseek',
      model: 'remote-b',
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'c',
      provider: 'deepseek',
      model: 'disabled-c',
      enabled: false,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'broken',
      provider: 'openai',
      model: 'broken',
      enabled: true,
      configured: false,
      diagnostics: ['model_unconfigured'],
    },
  ],
};
export const selected = (id: string) =>
  ({ storeId: 'store', session: { id }, viewSelection: id === 'old' ? 1 : 2 }) as NativeSelection;
export function deferred<T>() {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve: (value: T) => resolve(value),
  };
}
function ModelParts(props: NativeModelSettingsProps & { modelIds: readonly string[] }) {
  const state = useNativeModelSettings(props);
  return (
    <section aria-label="组合模型设置">
      <NativeDefaultModelSettings state={state} />
      <NativeModelSettingsRows state={state} modelIds={props.modelIds} />
    </section>
  );
}
function ManagedModels(props: NativeModelSettingsProps & { modelIds: readonly string[] }) {
  const state = useNativeModelSettings(props);
  return (
    <>
      <NativeDefaultModelSettings state={state} />
      <NativeConnectionModels state={state} modelIds={props.modelIds} label="服务一" />
    </>
  );
}
function ManagedModelDialog(props: NativeModelSettingsProps & { modelIds: readonly string[] }) {
  const [open, setOpen] = useState(true);
  const [detail, setDetail] = useState(false);
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const editorControl = useRef<NativeSettingsEditorControl | null>(null);
  const state = useNativeModelSettings(props);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="desktop-settings"
        aria-label="设置测试"
        onEscapeKeyDown={(event) => {
          if (editorControl.current) {
            event.preventDefault();
            editorControl.current.close();
          }
        }}
      >
        <DialogTitle>设置</DialogTitle>
        <DialogDescription>提供商模型管理</DialogDescription>
        <div className="fixture-provider-card">
          <NativeDefaultModelSettings state={state} />
          <NativeConnectionModels
            state={state}
            modelIds={props.modelIds}
            label="服务一"
            management={{
              open: detail,
              onOpenChange: setDetail,
              panelHost,
              editorControl,
              mark: null,
            }}
          />
        </div>
        <div ref={setPanelHost} />
        <button type="button" aria-label="外部设置按钮">
          其他设置
        </button>
      </DialogContent>
    </Dialog>
  );
}
function RolePart(props: NativeModelSettingsProps) {
  const state = useNativeModelSettings(props);
  return <NativeModelRoleSettings state={state} />;
}
export function fixture(
  request: NativeBridge['request'],
  modelIds?: readonly string[],
  manager: boolean | 'dialog' = false,
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restoreLayout = prepareDesktopDom(dom);
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { value: () => {} });
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    value: () => null,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const element = dom.window.document.body,
    root = createRoot(dom.window.document.getElementById('root')!);
  const calls: NativeRequest[] = [];
  let bridgeAvailable = true;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      calls.push(input);
      if (!bridgeAvailable) throw Error('native_generation_changed');
      return request(input);
    },
  };
  let saved = 0;
  const button = (name: string) =>
    [...element.querySelectorAll('button')].find(
      (entry) => entry.getAttribute('aria-label') === name || entry.textContent === name,
    )!;
  const toggle = (id: string) =>
    element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="启用模型 ${id}"]`)!;
  const menuItem = (id: string) =>
    element.querySelector<HTMLElement>(`[role="menuitemradio"][aria-label="设为默认 ${id}"]`);
  return {
    dom,
    element,
    calls,
    button,
    toggle,
    menuItem,
    get saved() {
      return saved;
    },
    render: (
      selection?: NativeSelection,
      submissions: NativeModelSettingsSubmission[] = [],
      options: Partial<NativeModelSettingsProps> = {},
    ) =>
      act(async () => {
        const Component =
          manager === 'dialog'
            ? ManagedModelDialog
            : manager
              ? ManagedModels
              : modelIds
                ? ModelParts
                : NativeModelSettings;
        root.render(
          <Component
            bridge={bridge}
            generation={1}
            selection={selection}
            submissions={submissions}
            onSaved={() => {
              saved++;
            }}
            {...options}
            modelIds={modelIds ?? []}
          />,
        );
      }),
    openMenu: () =>
      act(async () => {
        button('默认模型').dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        );
      }),
    renderRole: (
      selection?: NativeSelection,
      submissions: NativeModelSettingsSubmission[] = [],
      options: Partial<NativeModelSettingsProps> = {},
    ) =>
      act(async () => {
        root.render(
          <RolePart
            bridge={bridge}
            generation={1}
            selection={selection}
            submissions={submissions}
            {...options}
          />,
        );
      }),
    choose: (id: string) =>
      act(async () => {
        const item = menuItem(id);
        expect(item).not.toBeNull();
        item!.click();
      }),
    hide: () => act(async () => root.render(null)),
    async close() {
      await act(async () => root.unmount());
      bridgeAvailable = false;
      await new Promise((resolve) => setTimeout(resolve, 0));
      restoreLayout();
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}

export function setField(f: ReturnType<typeof fixture>, label: string, value: string) {
  const field = f.element.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(f.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
    field,
    value,
  );
  field.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
}

export async function advanceRecovery(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}
