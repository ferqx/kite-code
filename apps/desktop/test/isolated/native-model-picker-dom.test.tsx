import { expect, test } from 'bun:test';
import { act, useState } from 'react';
import type {
  NativeBridge,
  NativeModelSettingsFacts,
  NativeRequest,
  NativeSelection,
} from '../../src/native-bridge';
import { installNativeInputModality } from '../../src/native-input-modality';
import type { NativeModelChoice } from '../../src/native-model-picker';
import { registerChoicesTests } from './native-model-picker-dom/choices.cases';
import {
  facts,
  fixture,
  NativeModelPicker,
  nativeModelScope,
  previousRun,
  selected,
} from './native-model-picker-dom/fixture';

registerChoicesTests();

test('a provider restricts thinking for all of its models to the checked levels, including after a previous run outside that set', async () => {
  const f = fixture();
  const catalogue = structuredClone(facts);
  catalogue.selectedModelId = 'a';
  const connectionId = 'a'.repeat(64);
  catalogue.models[0]!.connectionId = connectionId;
  catalogue.models[1]!.connectionId = 'b'.repeat(64);
  catalogue.models.push({ ...catalogue.models[0]!, id: 'another', model: 'another' });
  catalogue.models.push({
    ...catalogue.models[1]!,
    id: 'capped',
    model: 'capped',
    reasoningEffort: 'medium',
    reasoningEffortChoices: ['max', 'medium', 'high'],
  });
  catalogue.providerEfforts = [
    { connectionId, choices: ['medium', 'xhigh'] },
    { connectionId: 'b'.repeat(64), choices: null },
  ];
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => catalogue };
  const prior = previousRun('max');
  const selection = { ...selected('s'), runs: [prior] };
  let resolved: NativeModelChoice | undefined;
  const chosen: NativeModelChoice[] = [];
  function Host() {
    const [value, setValue] = useState<NativeModelChoice>({});
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        selection={selection}
        value={value}
        onChange={(choice) => {
          chosen.push(choice);
          setValue(choice);
        }}
        onReady={(_ready, choice) => {
          resolved = choice;
        }}
      />
    );
  }
  try {
    await act(async () => f.root.render(<Host />));
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'medium' });
    expect(chosen).toHaveLength(0);
    expect(prior).toEqual(previousRun('max'));
    await f.click('模型：remote-a，思考程度：中');
    const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
    expect(slider.getAttribute('aria-valuemax')).toBe('1');
    await act(async () => {
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
    });
    expect(chosen).toEqual([{ modelId: 'a', reasoningEffort: 'xhigh' }]);
    expect(resolved).toEqual(chosen[0]);
    expect(f.element.querySelector('.effort-value')?.textContent).toBe('极高');
    await f.click('选择模型 another');
    expect(resolved).toEqual({ modelId: 'another', reasoningEffort: 'xhigh' });
    expect(f.element.querySelector('[role="slider"]')?.getAttribute('aria-valuemax')).toBe('1');
    await f.click('选择模型 b');
    expect(resolved).toEqual({ modelId: 'b', reasoningEffort: 'xhigh' });
    const { nativeTextIntent } = await import('../../src/native-input');
    expect(nativeTextIntent(selection, 'switch', 'next input', false, resolved)).toMatchObject({
      modelId: 'b',
      reasoningEffort: 'xhigh',
    });
    expect(f.element.querySelector('[role="slider"]')?.getAttribute('aria-valuemax')).toBe('5');
    await act(async () =>
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      ),
    );
    expect(resolved).toEqual({ modelId: 'b', reasoningEffort: 'ultar' });
    await f.click('选择模型 capped');
    expect(resolved).toEqual({ modelId: 'capped', reasoningEffort: 'max' });
    expect(slider.getAttribute('aria-valuetext')).toBe('Max');
    expect(nativeTextIntent(selection, 'capped', 'next input', false, resolved)).toMatchObject({
      modelId: 'capped',
      reasoningEffort: 'max',
    });
    await f.click('选择模型 b');
    expect(resolved).toEqual({ modelId: 'b', reasoningEffort: 'max' });
    await f.click('选择模型 a');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'xhigh' });
    expect(slider.getAttribute('aria-valuetext')).toBe('极高');
  } finally {
    await f.close();
  }
});

for (const source of [
  { protocol: 'chat-completions', provider: 'compatible', expected: 'Chat Completions' },
  { protocol: 'responses', provider: 'openai', expected: 'Responses' },
  { protocol: 'responses', provider: 'deepseek', expected: 'Responses' },
  { protocol: 'responses', provider: 'ollama', expected: 'Responses' },
  { protocol: undefined, provider: 'codex', expected: 'Responses' },
] as const)
  test(`the first actual Run limits only protocol family while same-family model and effort remain selectable (${source.expected}/${source.provider})`, async () => {
    const f = fixture();
    const family = source.expected === 'Responses' ? 'responses' : 'chat-completions';
    const opposite = family === 'responses' ? 'chat-completions' : 'responses';
    const catalogue: NativeModelSettingsFacts = {
      ...facts,

      selectedModelId: 'first',
      models: [
        {
          ...facts.models[0]!,
          id: 'first',
          provider: source.provider,
          model: 'first-model',
          protocol: family,
        },
        {
          ...facts.models[0]!,
          id: 'same',
          provider: source.provider,
          model: 'same-family-model',
          protocol: family,
        },
        { ...facts.models[0]!, id: 'opposite', model: 'opposite-family-model', protocol: opposite },
      ],
    };
    const first = previousRun('high', {
      id: 'first-actual-run',
      originStoreId: source.provider === 'codex' ? 'restored-origin-store' : 'store',
      status: source.provider === 'codex' ? 'cancelled' : 'completed',
      configuration: {
        modelId: 'first',
        snapshot: {
          version: 1,
          digest: 'a'.repeat(64),
          configuration: {
            models: [
              {
                id: 'first',
                provider: source.provider,
                model: 'first-model',
                ...(source.protocol ? { protocol: source.protocol } : {}),
              },
            ],
          },
        },
      },
    });
    const later = previousRun('low', {
      id: 'later-different-protocol',
      createdAt: 30,
      configuration: {
        modelId: 'opposite',
        snapshot: {
          version: 1,
          digest: 'b'.repeat(64),
          configuration: {
            models: [
              {
                id: 'opposite',
                provider: 'compatible',
                model: 'opposite-family-model',
                protocol: opposite,
              },
            ],
          },
        },
      },
    });
    const original = structuredClone(first);
    const calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return catalogue;
      },
    };
    let observed: NativeModelChoice = {},
      resolved: NativeModelChoice | undefined;
    function Host() {
      const [value, setValue] = useState<NativeModelChoice>({});
      observed = value;
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={{ ...selected('s'), runs: [first, later] }}
          value={value}
          onChange={setValue}
          onReady={(_ready, choice) => {
            resolved = choice;
          }}
        />
      );
    }
    try {
      await act(async () => f.root.render(<Host />));
      expect(resolved).toEqual({ modelId: 'first', reasoningEffort: 'low' });
      await f.click('模型：first-model，思考程度：轻度');
      expect(f.element.querySelectorAll('.model-selection-hint')).toHaveLength(1);
      expect(f.element.textContent).not.toContain('切换协议请新建会话');
      expect(
        f.element.querySelector('.model-search .model-selection-hint')?.getAttribute('aria-label'),
      ).toBe('仅显示当前对话可用的模型');
      expect(f.element.textContent).not.toContain('仅显示当前对话可用的模型');
      expect(f.element.querySelector('[aria-label="选择模型 opposite"]')).toBeNull();
      expect(f.element.querySelector('[aria-label="选择模型 same"]')).not.toBeNull();
      await f.click('选择模型 same');
      expect(resolved).toEqual({ modelId: 'same', reasoningEffort: 'low' });
      const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      await act(async () =>
        slider.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        ),
      );
      expect(observed).toEqual({ modelId: 'same', reasoningEffort: 'medium' });
      expect(resolved).toEqual(observed);
      expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('中');
      expect(first).toEqual(original);
      expect(calls).toEqual([{ method: 'input.models.read', generation: 1 }]);
    } finally {
      await f.close();
    }
  });

test('an admitted input without an actual Run does not limit protocol choice, including new-conversation preparation', async () => {
  const f = fixture();
  const catalogue: NativeModelSettingsFacts = {
    ...facts,
    selectedModelId: 'a',
    models: [
      { ...facts.models[0]!, protocol: 'chat-completions' },
      { ...facts.models[1]!, provider: 'compatible', protocol: 'responses' },
    ],
  };
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => catalogue };
  const render = (preparing = false) =>
    act(async () =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={{ ...selected('s', preparing ? 2 : 1), runs: [] }}
          preparing={preparing ? { storeId: 'store' } : undefined}
          value={{}}
          onChange={() => {}}
          onReady={() => {}}
        />,
      ),
    );
  try {
    for (const preparing of [false, true]) {
      await render(preparing);
      expect(f.element.textContent).not.toContain('切换协议请新建会话');
      const trigger = preparing ? '模型：选择模型' : '模型：remote-a，思考程度：轻度';
      await f.click(trigger);
      expect(f.element.querySelector('.model-selection-hint')).toBeNull();
      expect(f.element.querySelector('[aria-label="选择模型 b"]')).not.toBeNull();
      await f.click(trigger);
    }
  } finally {
    await f.close();
  }
});

test('an existing selected route of the other protocol stays unavailable without using the global default', async () => {
  const f = fixture();
  const catalogue: NativeModelSettingsFacts = {
    ...facts,
    selectedModelId: 'b',

    models: [
      { ...facts.models[0]!, protocol: 'chat-completions' },
      { ...facts.models[1]!, provider: 'compatible', protocol: 'responses' },
    ],
  };
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => catalogue };
  let ready = true,
    resolved: NativeModelChoice | undefined;
  function Host() {
    const [value, setValue] = useState<NativeModelChoice>({});
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        selection={{ ...selected('s'), runs: [previousRun('low')] }}
        value={value}
        onChange={setValue}
        onReady={(available, choice) => {
          ready = available;
          resolved = choice;
        }}
      />
    );
  }
  try {
    await act(async () => f.root.render(<Host />));
    expect(ready).toBe(false);
    expect(resolved).toBeUndefined();
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
    await f.click('模型：选择模型');
    expect(f.element.querySelector('[aria-label="选择模型 b"]')).toBeNull();
    await f.click('选择模型 a');
    expect(ready).toBe(true);
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'low' });
  } finally {
    await f.close();
  }
});

test('an unverified first Run blocks sending and does not infer its protocol from a later Run', async () => {
  const f = fixture();
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => facts };
  const original = previousRun('high');
  const firstCases = [
    { ...original, configuration: undefined },
    { ...original, sessionId: 'another-session' },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 1,
          digest: 'a'.repeat(64),
          configuration: { models: [{ id: 'a', protocol: 'responses' }] },
        },
      },
    },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 2,
          digest: 'a',
          configuration: { models: [{ id: 'a', protocol: 'responses' }] },
        },
      },
    },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 1,
          digest: 'a',
          configuration: {
            models: [
              { id: 'a', protocol: 'responses' },
              { id: 'a', protocol: 'responses' },
            ],
          },
        },
      },
    },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 1,
          digest: 'a',
          configuration: { models: [{ id: 'a', protocol: 'unknown-protocol' }] },
        },
      },
    },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 1,
          digest: 'a',
          configuration: { models: [{ id: 'a', provider: 'codex', protocol: 'chat-completions' }] },
        },
      },
    },
    {
      ...original,
      configuration: {
        modelId: 'a',
        snapshot: {
          version: 1,
          digest: 'a',
          configuration: { models: [{ id: 'a', provider: 'deepseek', protocol: 'unsupported' }] },
        },
      },
    },
  ];
  let ready = true,
    resolved: NativeModelChoice | undefined;
  try {
    for (const [index, first] of firstCases.entries()) {
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            selection={{
              ...selected('s', index + 1),
              runs: [first, previousRun('low', { id: 'later' })],
            }}
            value={{ modelId: 'a' }}
            onChange={() => {
              throw Error('unverified_run_must_not_change_model');
            }}
            onReady={(available, choice) => {
              ready = available;
              resolved = choice;
            }}
          />,
        ),
      );
      expect(ready).toBe(false);
      expect(resolved).toBeUndefined();
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-a');
      expect(f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled).toBe(
        true,
      );
      expect(f.element.querySelector('[role="alert"]')?.textContent).toBe(
        '无法确认此会话首次运行的模型协议，暂时无法发送。',
      );
    }
  } finally {
    await f.close();
  }
});

test.each([
  false,
  true,
])('a model without a configured effort displays and freezes medium before interaction (preparing: %s)', async (preparing) => {
  const f = fixture(),
    selection = { ...selected('s'), runs: [] },
    calls: NativeRequest[] = [],
    changes: NativeModelChoice[] = [];
  const doc = f.dom.window.document;
  const uninstall = installNativeInputModality(doc);
  const catalogue: NativeModelSettingsFacts = {
    ...facts,
    models: facts.models.map((model) => ({ ...model, reasoningEffort: undefined })),
  };
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (request) => {
      calls.push(request);
      return catalogue;
    },
  };
  let resolved: NativeModelChoice | undefined;
  function Host() {
    const [value, setValue] = useState<NativeModelChoice>({ modelId: 'a' });
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        selection={selection}
        preparing={preparing ? { storeId: 'store' } : undefined}
        value={value}
        onChange={(choice) => {
          changes.push(choice);
          setValue(choice);
        }}
        onReady={(_ready, choice) => {
          resolved = choice;
        }}
      />
    );
  }
  try {
    const { nativeTextIntent } = await import('../../src/native-input');
    await act(async () => f.root.render(<Host />));
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('中');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'medium' });
    expect(
      nativeTextIntent(selection, 'before-drag', 'first input', false, resolved),
    ).toMatchObject({ modelId: 'a', reasoningEffort: 'medium' });
    expect(changes).toEqual([]);
    await f.click('模型：remote-a，思考程度：中');
    const label = () => f.element.querySelector('.effort-value')?.textContent,
      slider = f.element.querySelector<HTMLElement>('[role="slider"]')!,
      rail = f.element.querySelector<HTMLElement>('.gem-slider')!;
    expect(label()).toBe('中');
    expect(slider.getAttribute('aria-valuetext')).toBe('中');
    expect(rail.dataset.unselected).toBeUndefined();
    expect(rail.querySelectorAll('.gem-ticks [data-passed="true"]')).toHaveLength(2);
    // The centers of the outer 26px thumbs are 120px apart.
    rail.getBoundingClientRect = () => new f.dom.window.DOMRect(-13, 0, 146, 32);
    Object.defineProperty(slider, 'offsetWidth', { value: 26 });
    Object.assign(rail, {
      setPointerCapture() {},
      hasPointerCapture: () => true,
      releasePointerCapture() {},
    });
    const pointer = (type: string, clientX: number) => {
      const event = new f.dom.window.MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX,
        clientY: 16,
      });
      Object.defineProperties(event, {
        pointerId: { value: 1 },
        pointerType: { value: 'mouse' },
      });
      rail.dispatchEvent(event);
    };
    let rebounds = 0;
    let cancellations = 0;
    Object.assign(slider, {
      animate() {
        rebounds++;
        return { cancel: () => cancellations++ };
      },
    });
    const search = f.element.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => search.focus());
    expect(search.dataset.inputModality).toBe('pointer');
    await act(async () => slider.focus());
    expect(search.hasAttribute('data-input-modality')).toBe(false);
    for (const stop of ['pointercancel', 'lostpointercapture']) {
      const before = rebounds;
      await act(async () => pointer('pointerdown', 24));
      for (const x of [22, 26]) {
        await act(async () => pointer('pointermove', x));
        expect(rail.style.getPropertyValue('--gem-drag')).toBe('0.2');
      }
      await act(async () => pointer('pointermove', 28));
      const eased = Number(rail.style.getPropertyValue('--gem-drag'));
      expect(eased).toBeGreaterThan(0.2);
      expect(eased).toBeLessThan(28 / 120);
      await act(async () => pointer('pointermove', 30));
      expect(rail.style.getPropertyValue('--gem-drag')).toBe('0.25');
      expect(rebounds).toBe(before);
      for (const x of [25, 27, 24, 22]) await act(async () => pointer('pointermove', x));
      expect(rebounds).toBe(before + 1);
      const cancelled = cancellations;
      await act(async () => pointer(stop, 22));
      expect(cancellations).toBe(cancelled + 1);
      expect(rail.style.getPropertyValue('--gem-drag')).toBe('');
    }
    expect(changes).toEqual([]);
    expect(label()).toBe('中');
    await act(async () => pointer('pointerdown', 0));
    await act(async () => pointer('pointerup', 0));
    expect(rebounds).toBe(3);
    expect(changes).toEqual([{ modelId: 'a', reasoningEffort: 'low' }]);
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'low' });
    expect(label()).toBe('轻度');
    expect(rail.dataset.unselected).toBeUndefined();
    await act(async () => {
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
    });
    expect(slider.dataset.inputModality).toBe('keyboard');
    expect(doc.documentElement.hasAttribute('data-input-modality')).toBe(false);
    await act(async () => pointer('pointerdown', 24));
    expect(doc.activeElement).toBe(slider);
    expect(slider.dataset.inputModality).toBe('pointer');
    expect(doc.documentElement.hasAttribute('data-input-modality')).toBe(false);
    await act(async () => pointer('pointerup', 24));
    expect(changes.at(-1)).toEqual({ modelId: 'a', reasoningEffort: 'medium' });
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'medium' });
    expect(label()).toBe('中');
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('中');
    expect(slider.getAttribute('aria-valuetext')).toBe('中');
    expect(changes).toHaveLength(2);
    await act(async () => pointer('pointerdown', 24));
    await act(async () => pointer('pointermove', 35));
    expect(changes).toHaveLength(2);
    await act(async () => pointer('pointermove', 37));
    expect(changes).toHaveLength(3);
    expect(slider.getAttribute('aria-valuenow')).toBe('2');
    await act(async () => pointer('pointermove', 44));
    await act(async () => pointer('pointerup', 44));
    expect(rail.style.getPropertyValue('--gem-drag')).toBe('');
    expect(changes.at(-1)).toEqual({ modelId: 'a', reasoningEffort: 'high' });
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'high' });
    expect(label()).toBe('高');
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('高');
    expect(slider.getAttribute('aria-valuetext')).toBe('高');
    expect(changes).toHaveLength(3);
    expect(nativeTextIntent(selection, 'after-drag', 'next input', false, resolved)).toMatchObject({
      kind: 'run.start',
      modelId: 'a',
      reasoningEffort: 'high',
    });
    expect(rail.querySelector('.gem-release')).not.toBeNull();
    await act(async () => {
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
    });
    expect(rail.querySelector('.gem-release')).toBeNull();
    expect(slider.getAttribute('aria-valuenow')).toBe('0');
    expect(label()).toBe('轻度');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'low' });
    expect(calls).toEqual([
      {
        method: preparing ? 'conversation.models.read' : 'input.models.read',
        generation: 1,
      },
    ]);
  } finally {
    uninstall();
    await f.close();
  }
});

test('the first paint restores the Session effort and hands the same value to the next input before any slider interaction', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [],
    changes: NativeModelChoice[] = [];
  const selection = {
    ...selected('s'),
    runs: [
      previousRun('low', { id: 'older', createdAt: 10 }),
      previousRun('max', { id: 'foreign-store', originStoreId: 'other', createdAt: 40 }),
      previousRun('high', { id: 'other-session', sessionId: 'other', createdAt: 30 }),
      previousRun('xhigh'),
    ],
  };
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (request) => {
      calls.push(request);
      return { ...facts, selectedModelId: 'a' };
    },
  };
  let observed: NativeModelChoice = {},
    resolved: NativeModelChoice | undefined;
  function Host() {
    const [value, setValue] = useState<NativeModelChoice>({});
    observed = value;
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        selection={selection}
        value={value}
        onChange={(choice) => {
          changes.push(choice);
          setValue(choice);
        }}
        onReady={(_ready, choice) => {
          resolved = choice;
        }}
      />
    );
  }
  try {
    await act(async () => f.root.render(<Host />));
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('极高');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'xhigh' });
    expect(observed).toEqual({});
    expect(changes).toEqual([]);
    const { nativeTextIntent } = await import('../../src/native-input');
    expect(
      nativeTextIntent(selection, 'next-command', 'next input', false, resolved),
    ).toMatchObject({
      kind: 'run.start',
      modelId: 'a',
      reasoningEffort: 'xhigh',
    });
    await f.click('模型：remote-a，思考程度：极高');
    expect(f.element.querySelector('.effort-value')?.textContent).toBe('极高');
    const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
    expect(slider.getAttribute('aria-valuetext')).toBe('极高');
    expect(slider.getAttribute('aria-valuenow')).toBe('3');
    expect(f.element.textContent).not.toContain('默认');
    expect(changes).toEqual([]);
    await act(async () => {
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
    });
    expect(observed).toEqual({ modelId: 'a', reasoningEffort: 'low' });
    expect(resolved).toEqual(observed);
    expect(f.element.querySelector('.effort-value')?.textContent).toBe('轻度');
    await act(async () => f.root.render(<Host />));
    expect(resolved?.reasoningEffort).toBe('low');
    expect(calls).toEqual([{ method: 'input.models.read', generation: 1 }]);
  } finally {
    await f.close();
  }
});

test('a sparse catalogue resolves a permitted default and includes it in the next input without interaction', async () => {
  const f = fixture();
  let resolved: NativeModelChoice | undefined;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async () => ({
      ...facts,
      selectedModelId: 'b',
      models: [{ ...facts.models[1]!, reasoningEffortChoices: ['high', 'ultar'] }],
    }),
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected('s')}
          value={{}}
          onChange={() => {
            throw Error('unexpected_user_change');
          }}
          onReady={(ready, choice) => {
            if (ready) resolved = choice;
          }}
        />,
      ),
    );
    expect(resolved).toEqual({ modelId: 'b', reasoningEffort: 'high' });
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('高');
  } finally {
    await f.close();
  }
});

test('selected routes use configured effort while foreign, stale and malformed history cannot supply Session effort', async () => {
  const f = fixture(),
    calls: NativeRequest[] = [],
    changes: NativeModelChoice[] = [];
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (request) => {
      calls.push(request);
      return { ...facts, selectedModelId: 'a' };
    },
  };
  let view = 0,
    resolved: NativeModelChoice | undefined;
  const render = (runs: NativeSelection['runs'], preparing = false) =>
    act(async () => {
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={{ ...selected('s', ++view), runs }}
          preparing={preparing ? { storeId: 'store' } : undefined}
          value={preparing ? { modelId: 'a' } : {}}
          onChange={(value) => changes.push(value)}
          onReady={(_ready, value) => {
            resolved = value;
          }}
        />,
      );
    });
  try {
    const histories: { runs: NativeSelection['runs']; available: boolean }[] = [
      { runs: [], available: true },
      { runs: [previousRun('max', { sessionId: 'foreign' })], available: false },
      { runs: [previousRun('max', { originStoreId: 'foreign' })], available: true },
      { runs: [previousRun('max', { configuration: { modelId: 'b' } })], available: false },
      {
        runs: [previousRun('max', { id: 'older', createdAt: 10 }), previousRun(undefined)],
        available: true,
      },
      { runs: [previousRun('provider-only')], available: true },
      {
        runs: [previousRun('max', { configuration: { modelId: 'a', snapshot: { version: 2 } } })],
        available: false,
      },
      {
        runs: [
          previousRun('max', {
            configuration: {
              modelId: 'a',
              snapshot: {
                version: 1,
                digest: 'f',
                configuration: {
                  models: [{ id: 'a', options: { reasoningEffort: 'max' } }, { id: 'a' }],
                },
              },
            },
          }),
        ],
        available: false,
      },
    ];
    for (const history of histories) {
      await render(history.runs);
      expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
      expect(resolved).toEqual(
        history.available ? { modelId: 'a', reasoningEffort: 'low' } : undefined,
      );
      if (!history.available)
        expect(f.element.querySelector('[role="alert"]')?.textContent).toContain(
          '无法确认此会话首次运行的模型协议',
        );
    }
    await render([previousRun('max')]);
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('Max');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'max' });
    await render([previousRun('max')], true);
    expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'low' });
    await f.click('模型：remote-a，思考程度：轻度');
    expect(f.element.querySelector('.effort-value')?.textContent).toBe('轻度');
    expect(f.element.querySelector('[role="slider"]')?.getAttribute('aria-valuetext')).toBe('轻度');
    expect(calls.at(-1)).toEqual({ method: 'conversation.models.read', generation: 1 });
    expect(changes).toEqual([]);
  } finally {
    await f.close();
  }
});

test('restored legacy effort remains usable and an unavailable saved level requires a supported replacement', async () => {
  const f = fixture();
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async () => ({
      ...facts,
      selectedModelId: 'a',
      models: [{ ...facts.models[0]!, reasoningEffortChoices: ['low', 'high'] }],
    }),
  };
  let ready = false,
    resolved: NativeModelChoice | undefined;
  function Host({ previous }: { previous: string }) {
    const [value, setValue] = useState<NativeModelChoice>({});
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        selection={{ ...selected('s'), runs: [previousRun(previous)] }}
        value={value}
        onChange={setValue}
        onReady={(isReady, choice) => {
          ready = isReady;
          resolved = choice;
        }}
      />
    );
  }
  try {
    for (const previous of ['none', 'minimal'] as const) {
      await act(async () => f.root.render(<Host key={previous} previous={previous} />));
      expect(ready).toBe(true);
      expect(resolved).toEqual({ modelId: 'a', reasoningEffort: previous });
      expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe(
        previous === 'none' ? '关闭' : 'minimal',
      );
    }
    await act(async () => f.root.render(<Host key="max" previous="max" />));
    expect(ready).toBe(false);
    expect(resolved).toBeUndefined();
    expect(f.element.textContent).toContain('原临时思考档位当前不可用');
    await f.click('模型：remote-a，思考程度：Max');
    const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
    await act(async () => {
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
    });
    expect(ready).toBe(true);
    expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'high' });
    expect(f.element.querySelector('.effort-value')?.textContent).toBe('高');
  } finally {
    await f.close();
  }
});

test('model read failures report one error episode and preserve readiness across profile changes without inline errors', async () => {
  const f = fixture();
  const errors: string[] = [];
  const onError = (message: string) => {
    errors.push(message);
  };
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => facts };
  let ready = true;
  const render = async (generation: number, error: string, revision = 'one') => {
    const scope = nativeModelScope(generation, undefined, { storeId: 'store' }, revision);
    await act(async () =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={generation}
          preparing={{ storeId: 'store' }}
          revision={revision}
          value={{}}
          onChange={() => {}}
          onReady={(value) => {
            ready = value;
          }}
          onError={onError}
          prepared={{
            key: scope.readKey,
            error,
            ...(error ? {} : { facts: { ...facts, selectedModelId: 'a' } }),
          }}
        />,
      ),
    );
  };
  try {
    await render(1, 'catalogue_failed');
    await render(1, 'catalogue_failed', 'two');
    expect(errors).toEqual(['暂时无法读取模型列表，请稍后再试。']);
    expect(ready).toBe(false);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
    await render(1, '', 'three');
    await render(1, 'catalogue_failed', 'four');
    expect(errors).toHaveLength(2);
    await render(2, 'catalogue_failed');
    expect(errors).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('selecting a model or effort never writes a recommendation for another conversation', async () => {
  const f = fixture();
  const errors: string[] = [];
  const pending: ((reason: Error) => void)[] = [];
  const report = (message: string) => {
    errors.push(message);
  };
  Object.defineProperty(f.dom.window, 'kiteNative', {
    value: {
      rememberRecommendedModel: () =>
        new Promise<void>((_resolve, reject) => {
          pending.push(reject);
        }),
    },
  });
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => facts };
  function Host({ generation }: { generation: number }) {
    const [value, setValue] = useState<NativeModelChoice>({});
    const scope = nativeModelScope(generation, undefined, { storeId: 'store' });
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={generation}
        preparing={{ storeId: 'store' }}
        value={value}
        onChange={setValue}
        onReady={() => {}}
        onError={report}
        prepared={{ key: scope.readKey, facts, error: '' }}
      />
    );
  }
  try {
    await act(async () => f.root.render(<Host generation={1} />));
    await f.click('模型：选择模型');
    await f.click('选择模型 a');
    expect(pending).toHaveLength(0);
    expect(errors).toEqual([]);
    expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-a');
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
    const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
    await act(async () =>
      slider.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      ),
    );
    expect(pending).toHaveLength(0);
    expect(errors).toHaveLength(0);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('model read failure deduplication ends on session revisit but not a background revision', async () => {
  const f = fixture();
  const errors: string[] = [];
  const onError = (message: string) => {
    errors.push(message);
  };
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => facts };
  const render = async (
    sessionId: string,
    viewSelection: number,
    revision: string,
    disabled = false,
  ) => {
    const selection = selected(sessionId, viewSelection);
    const scope = nativeModelScope(1, selection, undefined, revision);
    await act(async () =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selection}
          revision={revision}
          disabled={disabled}
          value={{}}
          onChange={() => {}}
          onReady={() => {}}
          onError={onError}
          prepared={{ key: scope.readKey, error: 'catalogue_failed' }}
        />,
      ),
    );
  };
  try {
    await render('a', 1, 'one');
    await render('a', 1, 'two');
    expect(errors).toHaveLength(1);
    await render('b', 2, 'one');
    expect(errors).toHaveLength(2);
    await render('a', 3, 'one');
    expect(errors).toHaveLength(3);
    await render('a', 3, 'two');
    expect(errors).toHaveLength(3);
    await render('a', 3, 'two', true);
    await render('a', 3, 'two');
    expect(errors).toHaveLength(4);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('the model picker lists the selected model without role labels', async () => {
  const f = fixture();
  const catalogue: NativeModelSettingsFacts = {
    ...facts,
    selectedModelId: 'a',
  };
  const bridge: NativeBridge = { watch: () => () => {}, request: async () => catalogue };
  const selection = selected('s');
  const scope = nativeModelScope(1, selection);
  try {
    await act(async () => {
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selection}
          value={{}}
          onChange={() => {}}
          onReady={() => {}}
          prepared={{ key: scope.readKey, facts: catalogue, error: '' }}
        />,
      );
    });
    const trigger = f.element.querySelector<HTMLElement>('[data-model-trigger]')!;
    await act(async () => {
      trigger.click();
    });
    expect(f.element.querySelector('.model-role-summary')).toBeNull();
    const badges = [...f.element.querySelectorAll('.model-role-badge')].map(
      (entry) => entry.textContent,
    );
    expect(badges).toEqual([]);
    expect(f.element.querySelector('[aria-label="选择模型 b"] .model-role-badge')).toBeNull();
  } finally {
    await f.close();
  }
});
