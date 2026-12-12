import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeModelSettingsFacts, NativeSelection } from '../../../src/native-bridge';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

// Radix selects its layout effect at module load. Install a browser before loading the widget.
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
export const { NativeModelPicker, NativeModelSnapshots, nativeModelScope } = await import(
  '../../../src/native-model-picker'
);
Object.assign(globalThis, priorBootstrap);
bootstrap.window.close();

export function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    }),
    prior = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
    };
  const restoreLayout = prepareDesktopDom(dom);
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    value: () => null,
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { value: () => {} });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const element = dom.window.document.body,
    root = createRoot(dom.window.document.getElementById('root')!);
  const button = (name: string) =>
    [...element.querySelectorAll('button')].find(
      (entry) => entry.textContent === name || entry.getAttribute('aria-label') === name,
    )!;
  return {
    dom,
    element,
    root,
    button,
    click: async (name: string) =>
      act(async () => {
        const target =
          button(name) ??
          [...element.querySelectorAll<HTMLElement>('[role="tab"], [role="option"]')].find(
            (entry) => entry.textContent === name || entry.getAttribute('aria-label') === name,
          )!;
        expect(target).toBeDefined();
        if (target.getAttribute('role') === 'tab')
          target.dispatchEvent(
            new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }),
          );
        else target.click();
      }),
    async close() {
      await act(async () => root.unmount());
      // FocusScope schedules its unmount event on the next timer turn, before browser globals restore.
      await new Promise((resolve) => setTimeout(resolve, 0));
      restoreLayout();
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}
export const facts: NativeModelSettingsFacts = {
  kind: 'settings.models',
  observationId: 1,
  storeId: 'store',
  scope: 'user',
  canWrite: true,
  errors: [],
  defaultModelId: 'a',
  models: [
    {
      id: 'a',
      provider: 'openai',
      model: 'remote-a',
      enabled: true,
      configured: true,
      reasoningEffort: 'low',
      reasoningEffortChoices: ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'],
      diagnostics: [],
    },
    {
      id: 'b',
      provider: 'deepseek',
      model: 'remote-b',
      enabled: true,
      configured: true,
      reasoningEffortChoices: ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'],
      diagnostics: [],
    },
    {
      id: 'disabled',
      provider: 'openai',
      model: 'disabled',
      enabled: false,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'broken',
      provider: 'ollama',
      model: 'broken',
      enabled: true,
      configured: false,
      diagnostics: [],
    },
  ],
};
export const selected = (id: string, viewSelection = 1) =>
  ({ storeId: 'store', session: { id }, viewSelection }) as NativeSelection;

export function previousRun(
  effort: unknown,
  overrides: Partial<NativeSelection['runs'][number]> = {},
): NativeSelection['runs'][number] {
  return {
    id: 'last-run',
    sessionId: 's',
    originStoreId: 'store',
    originCommandId: 'last-command',
    status: 'completed',
    isActive: false,
    createdAt: 20,
    finishedAt: 21,
    reason: null,
    configuration: {
      modelId: 'a',
      snapshot: {
        version: 1,
        digest: 'f'.repeat(64),
        configuration: {
          models: [
            {
              id: 'a',
              provider: 'compatible',
              model: 'remote-a',
              options: effort === undefined ? {} : { reasoningEffort: effort },
            },
          ],
        },
      },
    },
    ...overrides,
  } as NativeSelection['runs'][number];
}
