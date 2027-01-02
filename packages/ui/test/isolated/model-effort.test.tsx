import { afterAll, afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(dom.window, 'ResizeObserver', {
  configurable: true,
  value: TestResizeObserver,
});
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: () => {},
});
dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(() => callback(0), 0);
dom.window.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle);
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLFormElement: dom.window.HTMLFormElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  MutationObserver: dom.window.MutationObserver,
  DOMRect: dom.window.DOMRect,
  getComputedStyle: dom.window.getComputedStyle,
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
let root: import('react-dom/client').Root | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});
const { createRoot } = await import('react-dom/client');
const { effortForModelSwitch, ModelEffortSelector } = await import(
  '../../src/desktop/ModelEffortSelector'
);

test('model switches keep the nearest supported effort at or below the current level', () => {
  const choices = ['max', 'low', 'high'];
  expect(effortForModelSwitch('ultar', choices)).toBe('max');
  expect(effortForModelSwitch('xhigh', choices)).toBe('high');
  expect(effortForModelSwitch('high', choices)).toBe('high');
  expect(effortForModelSwitch('low', ['medium', 'high'])).toBeUndefined();
  expect(effortForModelSwitch(undefined, choices)).toBeUndefined();
});

async function render(element: React.ReactNode) {
  root = createRoot(document.body);
  await act(() => root!.render(element));
}
async function click(element: HTMLElement | null) {
  if (!element) throw new Error('Expected a clickable selector element');
  await act(async () => {
    element.click();
  });
}
async function openSelector() {
  await click(document.querySelector('[data-model-trigger]'));
  expect(document.querySelector('.model-effort-popover')).not.toBeNull();
}

test('separate controls open a grouped model list and a sparse effort menu independently', async () => {
  const modelChanges: string[] = [];
  const effortChanges: string[] = [];
  const models = [
    { id: 'a', provider: 'OpenAI', name: 'Same name' },
    {
      id: 'b',
      provider: 'Gateway',
      name: 'Same name',
      reasoningEffortChoices: ['low', 'high'] as const,
    },
  ];
  const props = {
    model: models[1],
    models,
    reasoningEffort: 'low',
    onModelChange: (_provider: string, _name: string, id?: string) => modelChanges.push(id!),
    onReasoningEffortChange: (effort: string) => effortChanges.push(effort),
  };
  await render(<ModelEffortSelector {...props} mode="model" />);
  expect(document.querySelector('[data-model-trigger]')!.getAttribute('aria-label')).toBe(
    '模型：Same name',
  );
  expect(document.querySelector('.model-effort-summary')).toBeNull();
  await openSelector();
  expect(document.querySelector('.model-effort-panel')).toBeNull();
  expect(document.querySelectorAll('fieldset.model-group')).toHaveLength(2);
  expect(document.activeElement).toBe(document.querySelector('[role="combobox"]'));
  expect(document.querySelector('[aria-label="选择模型 b"]')?.getAttribute('aria-selected')).toBe(
    'true',
  );
  await click(document.querySelector('[aria-label="选择模型 a"]'));
  expect(modelChanges).toEqual(['a']);
  expect(document.querySelector('.model-effort-popover')).toBeNull();
  expect(effortChanges).toEqual([]);

  await act(() => root!.render(<ModelEffortSelector {...props} mode="effort" />));
  expect(document.querySelector('[data-model-trigger]')).toBeNull();
  expect(document.querySelector('[data-effort-trigger]')!.textContent).toBe('轻度');
  await press(document.querySelector('[data-effort-trigger]')!, 'Enter');
  expect(document.querySelector('.model-effort-popover')).toBeNull();
  expect(document.querySelector('[role="slider"]')).toBeNull();
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(items.map((item) => item.textContent)).toEqual(['轻度', '高']);
  expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  expect(items.every((item) => item.classList.contains('selection-option'))).toBe(true);
  await click(items[1]!);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(effortChanges).toEqual(['high']);
  expect(modelChanges).toEqual(['a']);
});

async function press(target: Element, key: string, isComposing = false) {
  await act(async () => {
    target.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        isComposing,
      }),
    );
  });
}

async function filter(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      text,
    );
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('Home reuses the open model list and the next model selection sees the new effort', async () => {
  const models = [
    { id: 'a', provider: 'Lab', name: 'First' },
    { id: 'b', provider: 'Lab', name: 'Second' },
  ];
  let renders = 0;
  const providerIcon = () => {
    renders++;
    return null;
  };
  const choices: string[] = [];
  function Host() {
    const [effort, setEffort] = useState('high');
    return (
      <ModelEffortSelector
        model={models[0]}
        models={models}
        renderProviderIcon={providerIcon}
        reasoningEffort={effort}
        onReasoningEffortChange={setEffort}
        onModelChange={(_, name) => choices.push(`${name}:${effort}`)}
      />
    );
  }
  await render(<Host />);
  await openSelector();
  const before = renders;
  expect(before).toBeGreaterThan(0);
  await press(document.querySelector('[role="slider"]')!, 'Home');
  expect(renders).toBe(before);
  await click(document.querySelector('[aria-label="选择模型 b"]'));
  expect(choices).toEqual(['Second:low']);
});

test('the first click shows all provider groups and the slider, including duplicate display names', async () => {
  const selected: Array<[string, string]> = [];
  const models = [
    { provider: 'OpenAI', name: 'shared-model' },
    { provider: 'Gateway', name: 'shared-model' },
    { provider: 'OpenAI', name: 'another-model' },
  ];
  await render(
    <ModelEffortSelector
      model={models[0]}
      models={models}
      onModelChange={(provider, name) => selected.push([provider, name])}
      onReasoningEffortChange={() => {}}
    />,
  );
  await openSelector();
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
  expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
  expect(document.querySelectorAll('[data-provider-scroll]')).toHaveLength(0);
  expect(document.querySelectorAll('[data-model-scroll]')).toHaveLength(1);
  expect(document.querySelectorAll('fieldset.model-group')).toHaveLength(2);
  expect(document.querySelectorAll('[role="option"].selection-option')).toHaveLength(3);
  const slider = document.querySelector('[role="slider"]');
  expect(slider?.getAttribute('aria-label')).toBe('思考程度');
  const heading = document.querySelector('.model-effort-heading')!;
  expect(heading.querySelector('svg[aria-hidden="true"] + span')?.textContent).toBe('思考程度');
  const compactIcon = document.querySelector('[data-model-trigger] .pill-select-leading svg');
  expect(heading.querySelector('svg')?.isEqualNode(compactIcon)).toBe(true);
  expect(heading.querySelector('.effort-value')?.textContent).toBe('中');
  expect(heading.nextElementSibling?.contains(slider)).toBe(true);
  expect(document.querySelector('.gem-facets')).not.toBeNull();
  expect(slider?.querySelectorAll('.gem-kite[aria-hidden="true"] path')).toHaveLength(4);
  await click(document.querySelector('[aria-label="Gateway"] [role="option"]'));
  expect(selected).toEqual([['Gateway', 'shared-model']]);
  expect(document.querySelector('[role="slider"]') === slider).toBe(true);
});

test('search by provider, alias and original ID preserves exact targets and supports Escape, IME and Enter', async () => {
  const selected: string[] = [];
  const models = [
    { provider: 'ChatGPT', name: '助手', originalName: 'gpt-5.4', id: 'main' },
    { provider: 'Lab', name: '助手', originalName: 'model-fast', id: 'lab:fast' },
    { provider: 'Lab', name: '助手', originalName: 'model-slow', id: 'lab:slow' },
  ];
  await render(
    <ModelEffortSelector models={models} onModelChange={(_p, _m, id) => selected.push(id!)} />,
  );
  await openSelector();
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map((item) => item.textContent);
  expect(input).not.toBeNull();
  expect(document.querySelector('[role="slider"]')).toBeNull();
  await filter(input, 'nomatch');
  expect(options()).toEqual([]);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('没有匹配的模型');
  await press(input, 'Enter');
  await press(input, 'Escape');
  expect(input.value).toBe('');
  expect(options()).toHaveLength(3);
  await filter(input, 'LAB 助手');
  expect(options()).toEqual(['助手 · lab:fast', '助手 · lab:slow']);
  await press(input, 'ArrowDown');
  await press(input, 'Escape');
  expect(input.value).toBe('');
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  await press(input, 'Enter');
  expect(selected).toEqual([]);
  await filter(input, 'lab:slow');
  expect(options()).toEqual(['助手 · lab:slow']);
  await filter(input, 'GPT54');
  expect(options()).toEqual(['助手']);
  await press(input, 'Enter', true);
  expect(selected).toEqual([]);
  await click(document.querySelector('[aria-label="清空筛选"]'));
  expect(document.activeElement).toBe(input);
  await filter(input, 'lab');
  await press(input, 'ArrowDown');
  expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toBe(
    '助手 · lab:slow',
  );
  await press(input, 'Enter');
  expect(selected).toEqual(['lab:slow']);
  expect(document.querySelector('.model-effort-popover')).toBeNull();
  await openSelector();
  expect(options()).toHaveLength(3);
  await press(document.querySelector('[role="combobox"]')!, 'Escape');
  expect(document.querySelector('.model-effort-popover')).toBeNull();
});

test('selecting the same model preserves the effort and showing one level needs no second control', async () => {
  const model = {
    id: 'one',
    name: 'Only',
    provider: 'Lab',
    reasoningEffortChoices: ['high'] as const,
  };
  const changes: string[] = [];
  await render(
    <ModelEffortSelector
      model={model}
      models={[model]}
      onModelChange={(_, name) => changes.push(name)}
      onReasoningEffortChange={(effort) => changes.push(effort)}
    />,
  );
  await openSelector();
  await click(document.querySelector('[aria-label="选择模型 one"]'));
  expect(changes).toEqual([]);
  expect(document.querySelector('.model-effort-summary')?.textContent).toBe('高');
  expect(document.querySelector('.effort-value')?.textContent).toBe('高');
  expect(document.querySelector('.model-effort-panel button, [role="slider"]')).toBeNull();
});

test('the highest available stop changes when the connection adds or removes Ultar', async () => {
  const model = { provider: 'Lab', name: 'model' };
  const changes: string[] = [];
  const selector = (choices: readonly ('low' | 'max' | 'ultar')[], effort = 'max') => (
    <ModelEffortSelector
      model={model}
      models={[{ ...model, reasoningEffortChoices: choices }]}
      reasoningEffort={effort}
      onModelChange={() => {}}
      onReasoningEffortChange={(value) => changes.push(value)}
    />
  );
  await render(selector(['max', 'low']));
  await openSelector();
  const rail = document.querySelector('.gem-slider')!;
  expect(rail.getAttribute('data-maximum')).toBe('true');
  await act(() => root!.render(selector(['low', 'max', 'ultar'])));
  expect(rail.getAttribute('data-maximum')).toBe('false');
  expect(document.querySelector('.effort-value')?.textContent).toBe('Max');
  await act(() => root!.render(selector(['low', 'max', 'ultar'], 'ultar')));
  expect(rail.getAttribute('data-maximum')).toBe('true');
  await act(() => root!.render(selector(['low', 'max'], 'ultar')));
  expect(rail.getAttribute('data-unselected')).toBe('true');
  expect(rail.getAttribute('data-maximum')).toBe('false');
  expect(changes).toEqual([]);
});

test('configured effort stays visible and a missing configuration resolves to medium immediately', async () => {
  const changes: string[] = [];
  const props = {
    model: { provider: 'OpenAI', name: 'model' },
    models: [{ provider: 'OpenAI', name: 'model' }],
    onModelChange: () => {},
    onReasoningEffortChange: (value: string) => changes.push(value),
  };
  await render(<ModelEffortSelector {...props} reasoningEffort="legacy-extra" />);
  await openSelector();
  expect(document.querySelector('.effort-value')?.textContent).toBe('legacy-extra');
  expect(document.querySelector('.gem-kite, .gem-ticks [data-current="true"]')).toBeNull();
  expect(document.querySelector('[role="slider"]')?.getAttribute('aria-valuetext')).toBe(
    'legacy-extra',
  );
  await act(() => root!.render(<ModelEffortSelector {...props} reasoningEffort={undefined} />));
  expect(document.querySelector('.effort-value')?.textContent).toBe('中');
  expect(document.querySelector('.model-effort-summary')?.textContent).toBe('中');
  expect(document.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toBe(
    '模型：model，思考程度：中',
  );
  expect(document.body.textContent).not.toContain('默认');
  expect(document.querySelector('[role="slider"]')?.getAttribute('aria-valuetext')).toBe('中');
  expect(document.querySelector('[role="slider"]')?.getAttribute('aria-valuenow')).toBe('1');
  expect(document.body.textContent).not.toContain('未指定');
  expect(changes).toEqual([]);
  await act(() =>
    root!.render(
      <ModelEffortSelector
        {...props}
        models={[{ ...props.models[0]!, reasoningEffort: 'high' }]}
      />,
    ),
  );
  expect(document.querySelector('.model-effort-summary')?.textContent).toBe('高');
  expect(document.querySelector('.effort-value')?.textContent).toBe('高');
  await act(() => root!.render(<ModelEffortSelector {...props} reasoningEffort="low" />));
  expect(document.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
  expect(document.querySelector('.effort-value')?.textContent).toBe('轻度');
  expect(changes).toEqual([]);
});

test('every selected model offers effort adjustment without capability metadata; missing routes require selection', async () => {
  let chosenEffort: string | undefined;
  const props = {
    model: { provider: 'DeepSeek', name: 'chat' },
    models: [{ provider: 'DeepSeek', name: 'chat' }],
    onModelChange: () => {},
    onReasoningEffortChange: (effort: string) => {
      chosenEffort = effort;
    },
  };
  await render(<ModelEffortSelector {...props} />);
  await openSelector();
  const slider = document.querySelector('[role="slider"]')!;
  expect(slider).not.toBeNull();
  await act(() => {
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(chosenEffort).toBe('ultar');
  expect(document.querySelector('.model-group [role="option"]')).not.toBeNull();
  await click(document.querySelector('[data-model-trigger]'));

  await act(() =>
    root!.render(<ModelEffortSelector {...props} model={{ provider: 'missing', name: 'chat' }} />),
  );
  await openSelector();
  expect(document.querySelector('[role="slider"]')).toBeNull();
  expect(document.querySelector('.model-effort-panel')).toBeNull();
  expect(document.querySelector('[role="option"]')?.textContent).toBe('chat');
  expect(document.querySelector('[aria-selected="true"]')).toBeNull();
});

test.each([
  'Home',
  'ArrowLeft',
  'ArrowDown',
  'PageDown',
])('the default medium slider moves once with %s and keeps all displayed values aligned', async (key) => {
  const changes: string[] = [];
  const model = { provider: 'Gateway', name: 'model' };
  function Host() {
    const [effort, setEffort] = useState<string>();
    return (
      <ModelEffortSelector
        model={model}
        models={[model]}
        reasoningEffort={effort}
        onModelChange={() => {}}
        onReasoningEffortChange={(value) => {
          changes.push(value);
          setEffort(value);
        }}
      />
    );
  }
  await render(<Host />);
  await openSelector();
  const slider = document.querySelector('[role="slider"]')!;
  expect(changes).toEqual([]);
  expect(document.querySelector('.gem-slider')?.hasAttribute('data-unselected')).toBe(false);
  expect(document.querySelectorAll('.gem-ticks [data-passed="true"]')).toHaveLength(2);
  expect(document.querySelector('.gem-ticks [data-current="true"]:nth-child(2)')).not.toBeNull();
  expect(document.querySelector('.effort-value')?.textContent).toBe('中');
  await act(() =>
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })),
  );
  expect(changes).toEqual(['low']);
  expect(document.querySelector('.gem-slider')?.hasAttribute('data-unselected')).toBe(false);
  expect(document.querySelector('.effort-value')?.textContent).toBe('轻度');
  expect(document.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
  expect(slider.getAttribute('aria-valuetext')).toBe('轻度');
  expect(document.querySelector('.gem-ticks [data-current="true"]:first-child')).not.toBeNull();
  await act(() =>
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })),
  );
  expect(changes).toEqual(['low']);
});

test('the availability tooltip stays after the clear button without changing the model or effort', async () => {
  const changes: string[] = [];
  let selectedEffort: string | undefined;
  await render(
    <ModelEffortSelector
      model={{ id: 'current', provider: 'OpenAI', name: 'current-model' }}
      models={[
        { id: 'current', provider: 'OpenAI', name: 'current-model' },
        { id: 'another', provider: 'OpenAI', name: 'another-model' },
      ]}
      onModelChange={(_provider, name) => changes.push(name)}
      onReasoningEffortChange={(effort) => {
        selectedEffort = effort;
      }}
      modelSelectionHint="仅显示当前对话可用的模型"
    />,
  );
  expect(document.body.textContent).not.toContain('仅显示当前对话可用的模型');
  await openSelector();
  const hint = document.querySelector<HTMLButtonElement>('.model-search .model-selection-hint')!;
  const input = document.querySelector<HTMLInputElement>('.model-search input')!;
  expect(hint.getAttribute('aria-label')).toBe('仅显示当前对话可用的模型');
  expect(hint.previousElementSibling).toBe(input);
  expect(document.body.textContent).not.toContain('仅显示当前对话可用的模型');
  await filter(input, 'another');
  const heading = document.querySelector('.model-effort-heading')!;
  expect(heading.textContent).toBe('思考程度中');
  const clear = document.querySelector<HTMLButtonElement>('[aria-label="清空筛选"]')!;
  expect(clear.nextElementSibling).toBe(hint);
  await act(async () => hint.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('仅显示当前对话可用的模型');
  expect(input.value).toBe('another');
  await click(clear);
  expect(heading.textContent).toBe('思考程度中');
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(hint.previousElementSibling).toBe(input);
  expect(changes).toEqual([]);
  expect(selectedEffort).toBeUndefined();
  const slider = document.querySelector('[role="slider"]')!;
  await act(() =>
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true })),
  );
  expect(selectedEffort).toBe('ultar');
  await click(document.querySelector('[aria-label="选择模型 another"]'));
  expect(changes).toEqual(['another-model']);
  expect(document.querySelectorAll('.model-selection-hint')).toHaveLength(1);
});

test('an inherited target opens the grouped list, ports into its container and can clear an explicit choice', async () => {
  const host = document.createElement('div');
  const inherited: string[] = [];
  const modelChanges: string[] = [];
  const models = [{ id: 'a', provider: 'OpenAI', name: 'model-a' }];
  function Host() {
    const [model, setModel] = useState<{ id: string; provider: string; name: string }>();
    return (
      <ModelEffortSelector
        label="快速模型"
        container={host}
        side="bottom"
        model={model}
        models={models}
        inherit={{
          label: '跟随默认模型',
          selected: !model,
          onSelect: () => {
            inherited.push('follow');
            setModel(undefined);
          },
        }}
        onModelChange={(_provider, _name, id) => {
          modelChanges.push(id!);
          setModel(models[0]);
        }}
        onReasoningEffortChange={() => {}}
      />
    );
  }
  try {
    await render(<Host />);
    document.body.appendChild(host);
    const trigger = document.querySelector('[data-model-trigger]')!;
    expect(trigger.getAttribute('aria-label')).toBe('快速模型：跟随默认模型');
    await openSelector();
    expect(host.querySelector('.model-effort-popover')).not.toBeNull();
    expect(document.querySelector('.model-effort-popover')?.getAttribute('data-side')).toBe(
      'bottom',
    );
    expect(document.body.querySelector(':scope > .model-effort-popover')).toBeNull();
    expect(document.querySelector('.model-effort-panel')).toBeNull();
    const inherit = host.querySelector<HTMLButtonElement>('.model-effort-inherit')!;
    expect(inherit.textContent).toBe('跟随默认模型');
    expect(inherit.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('fieldset.model-group')).toHaveLength(1);
    await click(host.querySelector('[aria-label="选择模型 a"]'));
    expect(modelChanges).toEqual(['a']);
    expect(document.querySelector('.model-effort-panel')).not.toBeNull();
    const clear = host.querySelector<HTMLButtonElement>('.model-effort-inherit')!;
    expect(clear.getAttribute('aria-pressed')).toBe('false');
    await click(clear);
    expect(inherited).toEqual(['follow']);
    expect(document.querySelector('.model-effort-popover')).toBeNull();
    expect(trigger.getAttribute('aria-label')).toBe('快速模型：跟随默认模型');
  } finally {
    host.remove();
  }
});
