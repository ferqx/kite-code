import { expect, test } from 'bun:test';
import { act, useState } from 'react';
import type {
  NativeBridge,
  NativeModelSettingsFacts,
  NativeRequest,
} from '../../../src/native-bridge';
import type { NativeModelChoice, NativeModelPresentation } from '../../../src/native-model-picker';
import {
  readNativeRecommendedModel,
  rememberNativeRecommendedModel,
} from '../../../src/native-model-preference';
import {
  facts,
  fixture,
  NativeModelPicker,
  NativeModelSnapshots,
  nativeModelScope,
  previousRun,
  selected,
} from './fixture';

export function registerChoicesTests() {
  test('an unselected picker stays at its placeholder across configuration default changes until the user chooses an exact route', async () => {
    const f = fixture(),
      changes: NativeModelChoice[] = [],
      ready: [boolean, NativeModelChoice | undefined][] = [];
    let defaultModelId = 'a';
    const calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return {
          ...facts,
          defaultModelId,
          models: facts.models.map((m) => (m.id === 'b' ? { ...m, alias: '编程助手' } : m)),
        };
      },
    };
    function Host({ revision }: { revision: string }) {
      const [value, setValue] = useState<NativeModelChoice>({});
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected('fresh')}
          revision={revision}
          value={value}
          onChange={(choice) => {
            changes.push(choice);
            setValue(choice);
          }}
          onReady={(available, choice) => ready.push([available, choice])}
        />
      );
    }
    try {
      await act(async () => f.root.render(<Host revision="one" />));
      const trigger = f.element.querySelector('[data-model-trigger]');
      expect(trigger?.textContent).toBe('选择模型');
      expect(ready.at(-1)).toEqual([false, undefined]);
      expect(f.element.querySelector('.model-effort-summary')).toBeNull();
      expect(f.element.querySelector('[role="alert"]')).toBeNull();
      defaultModelId = 'b';
      await act(async () => f.root.render(<Host revision="two" />));
      expect(f.element.querySelector('[data-model-trigger]')).toBe(trigger);
      expect(trigger?.textContent).toBe('选择模型');
      expect(ready.at(-1)).toEqual([false, undefined]);
      expect(changes).toEqual([]);
      await f.click('模型：选择模型');
      await f.click('选择模型，当前 未选择');
      await f.click('deepseek');
      await f.click('选择模型 b');
      expect(trigger?.textContent).toContain('编程助手');
      expect(changes).toEqual([{ modelId: 'b' }]);
      expect(ready.at(-1)).toEqual([true, { modelId: 'b', reasoningEffort: 'medium' }]);
      defaultModelId = 'a';
      await act(async () => f.root.render(<Host revision="three" />));
      expect(ready.at(-1)).toEqual([true, { modelId: 'b', reasoningEffort: 'medium' }]);
      expect(changes).toHaveLength(1);
      expect(calls).toEqual(
        Array.from({ length: 3 }, () => ({ method: 'input.models.read', generation: 1 })),
      );
    } finally {
      await f.close();
    }
  });

  test('settled model presentation distinguishes an unselected display, a valid choice and actual read or route failures', async () => {
    const f = fixture();
    let presentation: NativeModelPresentation | undefined,
      ready = false;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => {
        throw Error('unexpected_read');
      },
    };
    try {
      for (const [index, selectedModelId] of [undefined, 'a', 'missing'].entries()) {
        const selection = selected('s', index + 1);
        const scope = nativeModelScope(1, selection);
        await act(async () =>
          f.root.render(
            <NativeModelPicker
              bridge={bridge}
              generation={1}
              selection={selection}
              value={{}}
              onChange={() => {}}
              prepared={{ key: scope.readKey, facts: { ...facts, selectedModelId }, error: '' }}
              onReady={(available, _choice, value) => {
                ready = available;
                presentation = value;
              }}
            />,
          ),
        );
        expect(presentation?.settled).toBe(true);
        expect(ready).toBe(selectedModelId === 'a');
        expect(presentation?.display !== undefined).toBe(selectedModelId !== 'missing');
        expect(presentation?.display?.model?.id).toBe(selectedModelId === 'a' ? 'a' : undefined);
      }
      const selection = selected('s', 4);
      const scope = nativeModelScope(1, selection);
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            selection={selection}
            value={{}}
            onChange={() => {}}
            prepared={{ key: scope.readKey, error: 'catalogue_failed' }}
            onReady={(available, _choice, value) => {
              ready = available;
              presentation = value;
            }}
          />,
        ),
      );
      expect(ready).toBe(false);
      expect(presentation).toEqual({ settled: true, display: undefined });
      expect(f.element.textContent).toContain('模型目录不可用：catalogue_failed');
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            preview={{}}
            value={{}}
            onChange={() => {}}
            onReady={(available, _choice, value) => {
              ready = available;
              presentation = value;
            }}
          />,
        ),
      );
      expect(ready).toBe(false);
      expect(presentation).toEqual({ settled: false, display: undefined });
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
      expect(f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled).toBe(
        true,
      );
    } finally {
      await f.close();
    }
  });

  test('a prepared new-conversation picker ignores the old Session route and configuration default until explicitly selected', async () => {
    const f = fixture(),
      changes: NativeModelChoice[] = [],
      ready: [boolean, NativeModelChoice | undefined][] = [],
      calls: NativeRequest[] = [];
    const selection = { ...selected('old'), runs: [previousRun('max')] },
      preparing = { storeId: 'store' },
      scope = nativeModelScope(1, selection, preparing);
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return null;
      },
    };
    function Host() {
      const [value, setValue] = useState<NativeModelChoice>({});
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selection}
          preparing={preparing}
          prepared={{ key: scope.readKey, facts: { ...facts, selectedModelId: 'b' }, error: '' }}
          value={value}
          onChange={(choice) => {
            changes.push(choice);
            setValue(choice);
          }}
          onReady={(available, choice) => ready.push([available, choice])}
        />
      );
    }
    try {
      await act(async () => f.root.render(<Host />));
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
      expect(f.element.querySelector('.model-effort-summary')).toBeNull();
      expect(ready.at(-1)).toEqual([false, undefined]);
      expect(changes).toEqual([]);
      expect(calls).toEqual([]);
      await f.click('模型：选择模型');
      await f.click('选择模型，当前 未选择');
      await f.click('选择模型 a');
      expect(changes).toEqual([{ modelId: 'a' }]);
      expect(ready.at(-1)).toEqual([true, { modelId: 'a', reasoningEffort: 'low' }]);
      expect(calls).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('saved Session routes remain isolated while old Runs without a saved route keep the placeholder', async () => {
    const f = fixture(),
      ready: [boolean, NativeModelChoice | undefined][] = [];
    let target = 'saved';
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => ({
        ...facts,
        defaultModelId: target === 'fresh' ? 'a' : 'b',
        selectedModelId: target === 'saved' ? 'b' : undefined,
      }),
    };
    const render = async (id: string, view: number) => {
      target = id;
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            selection={{
              ...selected(id, view),
              runs: id === 'legacy' ? [previousRun('max', { sessionId: id })] : [],
            }}
            value={{}}
            onChange={() => {
              throw Error('unexpected_automatic_choice');
            }}
            onReady={(available, choice) => ready.push([available, choice])}
          />,
        ),
      );
    };
    try {
      await render('saved', 1);
      expect(ready.at(-1)).toEqual([true, { modelId: 'b', reasoningEffort: 'medium' }]);
      await render('legacy', 2);
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
      expect(ready.at(-1)).toEqual([false, undefined]);
      await render('fresh', 3);
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
      expect(ready.at(-1)).toEqual([false, undefined]);
      await render('saved', 4);
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('remote-b中');
      expect(ready.at(-1)).toEqual([true, { modelId: 'b', reasoningEffort: 'medium' }]);
    } finally {
      await f.close();
    }
  });

  test('browser preference storage keeps model and effort together, isolates Stores, and leaves invalid bytes untouched', async () => {
    const f = fixture();
    try {
      expect(await readNativeRecommendedModel('store')).toBeUndefined();
      await rememberNativeRecommendedModel('store', { modelId: 'a', reasoningEffort: 'high' });
      const storage = f.dom.window.localStorage,
        key = storage.key(0)!;
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'a',
        reasoningEffort: 'high',
      });
      expect(await readNativeRecommendedModel('other')).toBeUndefined();
      await rememberNativeRecommendedModel('other', { modelId: 'b', reasoningEffort: 'low' });
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'a',
        reasoningEffort: 'high',
      });
      for (const raw of [
        'broken',
        '{"modelId":"a","reasoningEffort":"invalid"}',
        '{"modelId":"a","extra":true}',
        'x'.repeat(1025),
      ]) {
        storage.setItem(key, raw);
        expect(await readNativeRecommendedModel('store')).toBeUndefined();
        expect(storage.getItem(key)).toBe(raw);
      }
      await rememberNativeRecommendedModel('store', { modelId: 'a' });
      expect(await readNativeRecommendedModel('store')).toEqual({ modelId: 'a' });
    } finally {
      await f.close();
    }
  });

  test('host preferences import an available old origin once and then survive empty browser storage', async () => {
    const f = fixture();
    try {
      await rememberNativeRecommendedModel('store', { modelId: 'b', reasoningEffort: 'high' });
      const saved = new Map<string, import('../../../src/native-bridge').NativeRecommendedModel>();
      let writes = 0;
      Object.defineProperty(f.dom.window, 'kiteNative', {
        value: {
          readRecommendedModel: async (storeId: string) => saved.get(storeId) ?? null,
          rememberRecommendedModel: async (
            storeId: string,
            choice: import('../../../src/native-bridge').NativeRecommendedModel,
          ) => {
            writes++;
            saved.set(storeId, choice);
          },
        },
      });
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'b',
        reasoningEffort: 'high',
      });
      expect(writes).toBe(1);
      f.dom.window.localStorage.clear();
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'b',
        reasoningEffort: 'high',
      });
      expect(writes).toBe(1);
      expect(await readNativeRecommendedModel('other')).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  test.each([
    'browser',
    'host',
  ])('unavailable %s storage still permits a current choice and reports that remembering failed', async (storage) => {
    const f = fixture();
    let resolved: NativeModelChoice | undefined;
    Object.defineProperty(f.dom.window, 'localStorage', {
      get() {
        throw Error('storage_denied');
      },
    });
    if (storage === 'host')
      Object.defineProperty(f.dom.window, 'kiteNative', {
        value: {
          readRecommendedModel: async () => {
            throw Error('storage_denied');
          },
          rememberRecommendedModel: async () => {
            throw Error('storage_denied');
          },
        },
      });
    const bridge: NativeBridge = { watch: () => () => {}, request: async () => facts };
    function Host() {
      const [value, setValue] = useState<NativeModelChoice>({});
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          preparing={{ storeId: 'store' }}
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
      expect(resolved).toBeUndefined();
      await f.click('模型：选择模型');
      await f.click('选择模型，当前 未选择');
      await f.click('选择模型 a');
      const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      await act(async () => {
        slider.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
        );
      });
      expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'ultar' });
      expect(f.element.querySelector('[role="alert"]')?.textContent).toBe(
        '未能记住推荐模型与思考程度，请重新选择。',
      );
    } finally {
      await f.close();
    }
  });

  test('remembered recommendations update cached new-conversation labels while fresh reads still qualify sending', () => {
    const snapshots = new NativeModelSnapshots();
    const preparing = nativeModelScope(1, undefined, { storeId: 'store' });
    snapshots.set(preparing, {
      ...facts,
      recommendedModel: { modelId: 'a', reasoningEffort: 'low' },
    });
    snapshots.recommend(nativeModelScope(1, selected('existing')), {
      modelId: 'b',
      reasoningEffort: 'high',
    });
    expect(snapshots.get(preparing)?.recommendedModel).toEqual({
      modelId: 'b',
      reasoningEffort: 'high',
    });
    snapshots.recommend(nativeModelScope(2, selected('existing')), { modelId: 'a' });
    expect(snapshots.get(preparing)?.recommendedModel).toEqual({
      modelId: 'b',
      reasoningEffort: 'high',
    });
  });

  test.each([
    [undefined, undefined, undefined],
    [{ modelId: 'b' }, 'b', 'medium'],
    [{ modelId: 'b', reasoningEffort: 'high' }, 'b', 'high'],
    [{ modelId: 'disabled', reasoningEffort: 'high' }, undefined, undefined],
    [{ modelId: 'missing', reasoningEffort: 'high' }, undefined, undefined],
  ] as const)('new conversations restore only a valid explicit recommendation and otherwise keep the placeholder: %j', async (recommendedModel, modelId, reasoningEffort) => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    let resolved: NativeModelChoice | undefined;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return { ...facts, defaultModelId: 'b', recommendedModel } as NativeModelSettingsFacts;
      },
    };
    try {
      if (recommendedModel) await rememberNativeRecommendedModel('store', recommendedModel);
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            preparing={{ storeId: 'store' }}
            value={{}}
            onChange={() => {}}
            onReady={(_ready, choice) => {
              resolved = choice;
            }}
          />,
        ),
      );
      expect(resolved).toEqual(
        modelId ? { modelId, ...(reasoningEffort ? { reasoningEffort } : {}) } : undefined,
      );
      if (!modelId)
        expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
      expect(calls).toEqual([{ method: 'conversation.models.read', generation: 1 }]);
      expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe(
        reasoningEffort === 'high' ? '高' : reasoningEffort === 'medium' ? '中' : undefined,
      );
    } finally {
      await f.close();
    }
  });

  test('a global recommendation is saved before sending, restored on a new conversation, and never overrides an existing Session', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    let resolved: NativeModelChoice | undefined;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return { ...facts, selectedModelId: 'a' };
      },
    };
    function Host({ fresh, identity }: { fresh: boolean; identity: string }) {
      const [value, setValue] = useState<NativeModelChoice>({});
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          preparing={fresh ? { storeId: 'store' } : undefined}
          selection={fresh ? undefined : selected(identity)}
          value={value}
          onChange={setValue}
          onReady={(_ready, choice) => {
            resolved = choice;
          }}
        />
      );
    }
    try {
      await act(async () => f.root.render(<Host key="old" fresh={false} identity="old" />));
      await f.click('模型：remote-a，思考程度：轻度');
      await f.click('选择模型，当前 openai / remote-a');
      await f.click('deepseek');
      await f.click('选择模型 b');
      const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      await act(async () => {
        slider.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
        );
      });
      const recommendation = await readNativeRecommendedModel('store');
      expect(recommendation).toEqual({ modelId: 'b', reasoningEffort: 'ultar' });
      await act(async () => f.root.render(<Host key="new" fresh={true} identity="project-b" />));
      expect(resolved).toEqual(recommendation);
      expect(f.element.querySelector('.model-effort-summary')?.textContent).toBe('Ultar');
      await act(async () =>
        f.root.render(<Host key="existing" fresh={false} identity="existing" />),
      );
      expect(resolved).toEqual({ modelId: 'a', reasoningEffort: 'low' });
      expect(calls.every((call) => call.method.endsWith('.models.read'))).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('picker filters disabled routes, preserves transient effort through observer rerenders, and model change clears it', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [],
      ready: boolean[] = [],
      changes: NativeModelChoice[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return { ...facts, selectedModelId: 'a' };
      },
    };
    const resolved: (NativeModelChoice | undefined)[] = [];
    let observed: NativeModelChoice = {};
    function Host({ revision }: { revision?: string }) {
      const [value, setValue] = useState<NativeModelChoice>({});
      observed = value;
      return (
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected('s')}
          revision={revision}
          value={value}
          onChange={(choice) => {
            changes.push(choice);
            setValue(choice);
          }}
          onReady={(value, choice) => {
            ready.push(value);
            resolved.push(choice);
          }}
        />
      );
    }
    try {
      await act(async () => f.root.render(<Host />));
      expect(ready.at(-1)).toBe(true);
      expect(changes).toHaveLength(0);
      expect(resolved.at(-1)).toEqual({ modelId: 'a', reasoningEffort: 'low' });
      await f.click('模型：remote-a，思考程度：轻度');
      const effort = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      expect(effort.getAttribute('aria-valuemin')).toBe('0');
      expect(effort.getAttribute('aria-valuemax')).toBe('5');
      expect(f.button('配置默认')).toBeUndefined();
      expect(f.button('关闭思考')).toBeUndefined();
      await act(async () => {
        effort.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
      });
      await act(async () => {
        effort.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
      });
      expect(observed).toEqual({ modelId: 'a', reasoningEffort: 'high' });
      expect(resolved.at(-1)).toEqual({ modelId: 'a', reasoningEffort: 'high' });
      await act(async () => f.root.render(<Host />));
      expect(observed.reasoningEffort).toBe('high');
      expect(calls).toHaveLength(1);
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'a',
        reasoningEffort: 'high',
      });
      await f.click('选择模型，当前 openai / remote-a');
      expect(f.element.querySelector('[aria-label="选择模型 disabled"]')).toBeNull();
      expect(f.element.querySelector('[aria-label="选择模型 broken"]')).toBeNull();
      expect(f.element.querySelectorAll('[data-provider-scroll]').length).toBe(1);
      expect(f.element.querySelectorAll('[data-model-scroll]')).toHaveLength(1);
      await f.click('deepseek');
      await f.click('选择模型 b');
      expect(observed).toEqual({ modelId: 'b' });
      expect(await readNativeRecommendedModel('store')).toEqual({
        modelId: 'b',
        reasoningEffort: 'medium',
      });
      expect(resolved.at(-1)).toEqual({ modelId: 'b', reasoningEffort: 'medium' });
      const deepseekEffort = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      expect(deepseekEffort).not.toBeNull();
      expect(f.button('关闭思考')).toBeUndefined();
      await act(async () => {
        deepseekEffort.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
        );
      });
      expect(observed).toEqual({ modelId: 'b', reasoningEffort: 'ultar' });
      expect(resolved.at(-1)).toEqual({ modelId: 'b', reasoningEffort: 'ultar' });
      expect(ready.at(-1)).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('ordinary pending catalogue reads keep a compact busy control and genuine failures remain visible', async () => {
    const f = fixture(),
      ready: boolean[] = [];
    let rejectRead!: (cause: Error) => void;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () =>
        new Promise((_resolve, reject) => {
          rejectRead = reject;
        }),
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            preparing={{ storeId: 'store' }}
            value={{}}
            onChange={() => {
              throw Error('unexpected_model_change');
            }}
            onReady={(value) => ready.push(value)}
          />,
        ),
      );
      const picker = f.element.querySelector('[aria-label="下一轮模型选择"]')!;
      expect(picker.getAttribute('aria-busy')).toBe('true');
      expect(picker.querySelector('[role="status"]')).toBeNull();
      expect(picker.querySelector<HTMLButtonElement>('[data-model-trigger]')!.disabled).toBe(true);
      expect(ready.at(-1)).toBe(false);
      await act(async () => rejectRead(Error('model_catalogue_unavailable')));
      expect(picker.hasAttribute('aria-busy')).toBe(false);
      expect(picker.querySelector('[role="alert"]')?.textContent).toContain('模型目录不可用');
      expect(ready.at(-1)).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('new-conversation admission retries an interrupted catalogue once, and never publishes a transient error or grants cached send eligibility', async () => {
    const f = fixture();
    const errors: string[] = [];
    const requests: {
      resolve(value: NativeModelSettingsFacts): void;
      reject(reason: Error): void;
    }[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: (request) => {
        expect(request.method).toBe('conversation.models.read');
        return new Promise((resolve, reject) => requests.push({ resolve, reject }));
      },
    };
    let ready = false;
    const render = (disabled: boolean) =>
      act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            preparing={{ storeId: 'store' }}
            value={{ modelId: 'a' }}
            disabled={disabled}
            onChange={() => {}}
            onReady={(next) => {
              ready = next;
            }}
            onError={(message) => errors.push(message)}
          />,
        ),
      );
    const waitForRetry = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
    try {
      await render(true);
      expect(requests).toHaveLength(0);
      await render(false);
      await act(async () => requests[0]!.reject(Error('native_generation_changed')));
      expect(ready).toBe(false);
      expect(errors).toEqual([]);
      expect(f.element.querySelector('[data-model-picker]')?.getAttribute('aria-busy')).toBe(
        'true',
      );
      await waitForRetry();
      expect(requests).toHaveLength(2);
      await act(async () => requests[1]!.resolve(facts));
      expect(ready).toBe(true);
      expect(errors).toEqual([]);

      await render(true);
      await render(false);
      expect(ready).toBe(false);
      await act(async () => requests[2]!.reject(Error('network_outcome_unknown')));
      await waitForRetry();
      expect(requests).toHaveLength(4);
      await act(async () => requests[3]!.reject(Error('network_outcome_unknown')));
      expect(errors).toEqual(['暂时无法读取模型列表，请稍后再试。']);
      expect(ready).toBe(false);
      await waitForRetry();
      expect(requests).toHaveLength(4);
    } finally {
      await f.close();
    }
  });

  test('renewed preparation admission does not reuse a suspended read, retry a foreign Store, or issue a delayed GET after navigation', async () => {
    const f = fixture();
    const requests: {
      resolve(value: NativeModelSettingsFacts): void;
      reject(reason: Error): void;
    }[] = [];
    const errors: string[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    };
    let ready = false;
    const render = (disabled: boolean) =>
      act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            preparing={{ storeId: 'store' }}
            value={{ modelId: 'a' }}
            disabled={disabled}
            onChange={() => {}}
            onReady={(next) => {
              ready = next;
            }}
            onError={(message) => errors.push(message)}
          />,
        ),
      );
    try {
      await render(false);
      await render(true);
      await render(false);
      expect(requests).toHaveLength(2);
      await act(async () => requests[0]!.resolve(facts));
      expect(ready).toBe(false);
      expect(errors).toEqual([]);
      await act(async () => requests[1]!.resolve({ ...facts, storeId: 'foreign' }));
      expect(ready).toBe(false);
      expect(errors).toEqual(['暂时无法读取模型列表，请稍后再试。']);

      await render(true);
      await render(false);
      await act(async () => requests[2]!.reject(Error('connection_superseded')));
      await render(true);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      expect(requests).toHaveLength(3);
      expect(errors).toHaveLength(1);
      expect(ready).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('returning to a cached Session retains its model button while rereading, and late catalogues cannot replace the next Session', async () => {
    const f = fixture(),
      ready: boolean[] = [],
      changes: NativeModelChoice[] = [];
    let id = 'a',
      hold = false,
      release: (() => void) | undefined;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => {
        const original = id;
        if (hold) {
          hold = false;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return { ...facts, selectedModelId: original };
      },
    };
    const render = (target: string, view: number, generation = 1) => {
      id = target;
      return act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={generation}
            selection={selected(target, view)}
            value={{}}
            onChange={(value) => changes.push(value)}
            onReady={(value) => ready.push(value)}
          />,
        ),
      );
    };
    try {
      await render('a', 1);
      const button = f.element.querySelector('[data-model-trigger]');
      await render('b', 2);
      expect(f.element.querySelector('[data-model-trigger]')).toBe(button);
      expect(button?.textContent).toContain('remote-b');
      hold = true;
      await render('a', 3);
      expect(f.element.querySelector('[data-model-trigger]')).toBe(button);
      expect(button?.textContent).toContain('remote-a');
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(ready.at(-1)).toBe(false);
      await render('b', 4);
      expect(button?.textContent).toContain('remote-b');
      await act(async () => release!());
      expect(button?.textContent).toContain('remote-b');
      expect(ready.at(-1)).toBe(true);
      hold = true;
      await render('a', 5, 2);
      expect(button?.textContent).toBe('选择模型');
      expect(ready.at(-1)).toBe(false);
      await act(async () => release!());
      expect(button?.textContent).toContain('remote-a');
      expect(changes).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('explicit missing selection after configuration refresh stays unavailable without switching to default', async () => {
    const f = fixture(),
      ready: boolean[] = [],
      changes: NativeModelChoice[] = [];
    let reads = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => {
        return ++reads === 1
          ? facts
          : {
              ...facts,
              models: facts.models.map((model) =>
                model.id === 'a' ? { ...model, enabled: false } : model,
              ),
              defaultModelId: 'b',
            };
      },
    };
    const render = (revision: string) =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected('s')}
          revision={revision}
          value={{ modelId: 'a', reasoningEffort: 'high' }}
          onChange={(choice) => changes.push(choice)}
          onReady={(value) => ready.push(value)}
        />,
      );
    try {
      await act(async () => render('one'));
      expect(ready.at(-1)).toBe(true);
      await act(async () => render('two'));
      expect(ready.at(-1)).toBe(false);
      const picker = f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')!;
      expect(picker.textContent).toBe('选择模型');
      expect(picker.disabled).toBe(false);
      expect(f.element.querySelector('[role="alert"]')).toBeNull();
      expect(changes).toHaveLength(0);
      expect(reads).toBe(2);
    } finally {
      await f.close();
    }
  });

  test('pending catalogue preparation shares only exact page, revision and bridge identity and never caches a settled read', async () => {
    const snapshots = new NativeModelSnapshots();
    const requests: {
      resolve: (value: NativeModelSettingsFacts) => void;
      reject: (cause: Error) => void;
    }[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    };
    const selection = selected('s');
    const first = snapshots.prepare(bridge, 1, selection, undefined, 'one'),
      duplicate = snapshots.prepare(bridge, 1, selection, undefined, 'one');
    expect(requests).toHaveLength(1);
    requests[0]!.resolve(facts);
    const a = await first,
      b = await duplicate;
    expect(a).toEqual(b);
    a.facts!.models[0]!.enabled = false;
    expect(b.facts!.models[0]!.enabled).toBe(true);

    const old = snapshots.prepare(bridge, 1, selection, undefined, 'one');
    const revised = snapshots.prepare(bridge, 1, selection, undefined, 'two');
    expect(requests).toHaveLength(3);
    requests[1]!.reject(Error('native_request_failed'));
    expect((await old).error).toBe('native_request_failed');
    const revisedDuplicate = snapshots.prepare(bridge, 1, selection, undefined, 'two');
    expect(requests).toHaveLength(3);
    requests[2]!.resolve(facts);
    expect((await revised).error).toBe('');
    expect(await revisedDuplicate).toEqual(await revised);

    const otherPage = snapshots.prepare(bridge, 1, selected('other'), undefined, 'two'),
      current = snapshots.prepare(bridge, 1, selection, undefined, 'two'),
      replacement = snapshots.prepare({ ...bridge }, 1, selection, undefined, 'two');
    expect(requests).toHaveLength(6);
    for (const request of requests.slice(3)) request.resolve(facts);
    await Promise.all([otherPage, current, replacement]);
  });

  test('a readonly cached model display never reads, changes preferences or qualifies sending, and preserves the catalogue cache', async () => {
    const f = fixture(),
      snapshots = new NativeModelSnapshots(),
      calls: NativeRequest[] = [],
      ready: boolean[] = [];
    const selection = selected('a');
    const scope = nativeModelScope(1, selection);
    snapshots.set(scope, { ...facts, selectedModelId: 'a' });
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return { ...facts, selectedModelId: 'a' };
      },
    };
    const render = (preview: boolean) =>
      act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            snapshots={snapshots}
            selection={preview ? undefined : selection}
            preview={
              preview
                ? {
                    model: { id: 'b', provider: 'deepseek', name: 'Cached B' },
                    reasoningEffort: 'high',
                  }
                : undefined
            }
            value={{}}
            onReady={(value) => ready.push(value)}
            onChange={() => {
              throw Error('cached_model_cannot_change');
            }}
          />,
        ),
      );
    try {
      await render(true);
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('Cached B');
      expect(f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled).toBe(
        true,
      );
      expect(ready.at(-1)).toBe(false);
      expect(calls).toEqual([]);
      expect(snapshots.get(scope)?.selectedModelId).toBe('a');
      await act(async () =>
        f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click(),
      );
      expect(f.element.querySelector('[role="dialog"]') === null).toBe(true);
      await render(false);
      expect(calls).toHaveLength(1);
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-a');
      expect(ready.at(-1)).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('a first-send label keeps the same trigger while the session independently verifies the model', async () => {
    for (const failed of [false, true]) {
      const f = fixture();
      const ready: boolean[] = [];
      const calls: NativeRequest[] = [];
      let finish!: () => void;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          calls.push(input);
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          if (failed) throw Error('model_catalogue_unavailable');
          return { ...facts, selectedModelId: 'a' };
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeModelPicker
              bridge={bridge}
              generation={1}
              selection={selected('new')}
              handoffDisplay={{
                model: { id: 'b', provider: 'deepseek', name: 'First model' },
                reasoningEffort: 'high',
              }}
              value={{}}
              onReady={(value) => ready.push(value)}
              onChange={() => {
                throw Error('unverified_model_change');
              }}
            />,
          ),
        );
        const trigger = f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')!;
        expect(calls).toHaveLength(1);
        expect(trigger.textContent).toContain('First model');
        expect(trigger.disabled).toBe(true);
        expect(ready.at(-1)).toBe(false);
        await act(async () => finish());
        expect(f.element.querySelector('[data-model-trigger]') === trigger).toBe(true);
        expect(trigger.textContent).not.toContain('First model');
        expect(ready.at(-1)).toBe(!failed);
        if (failed)
          expect(f.element.querySelector('[role="alert"]')?.textContent).toContain(
            '模型目录不可用',
          );
        else expect(trigger.textContent).toContain('remote-a');
      } finally {
        await f.close();
      }
    }
  });

  test('an inactive picker retains display without reading and discards both late failures and late successes', async () => {
    for (const failed of [true, false]) {
      const f = fixture(),
        snapshots = new NativeModelSnapshots(),
        ready: boolean[] = [],
        errors: string[] = [];
      const selection = selected('s');
      snapshots.set(nativeModelScope(1, selection), { ...facts, selectedModelId: 'a' });
      let reads = 0,
        resolve!: (value: NativeModelSettingsFacts) => void,
        reject!: (cause: Error) => void;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async () => {
          reads++;
          return new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          });
        },
      };
      const render = (disabled: boolean) =>
        act(async () =>
          f.root.render(
            <NativeModelPicker
              bridge={bridge}
              generation={1}
              selection={selection}
              snapshots={snapshots}
              disabled={disabled}
              value={{}}
              onChange={() => {}}
              onReady={(value) => ready.push(value)}
              onError={(message) => {
                errors.push(message);
              }}
            />,
          ),
        );
      try {
        await render(true);
        expect(reads).toBe(0);
        expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-a');
        expect(ready.at(-1)).toBe(false);
        await render(false);
        expect(reads).toBe(1);
        await render(true);
        await act(async () => {
          if (failed) reject(Error('native_request_failed'));
          else resolve({ ...facts, selectedModelId: 'b' });
        });
        expect(f.element.textContent).not.toContain('模型目录不可用');
        expect(errors).toEqual([]);
        expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-a');
        expect(ready.at(-1)).toBe(false);
        await render(false);
        expect(reads).toBe(2);
        expect(ready.at(-1)).toBe(false);
        await act(async () => resolve({ ...facts, selectedModelId: 'a' }));
        expect(ready.at(-1)).toBe(true);
        await render(true);
        await render(false);
        expect(reads).toBe(3);
        expect(ready.at(-1)).toBe(false);
        await act(async () => reject(Error('model_catalogue_unavailable')));
        expect(f.element.textContent).not.toContain('模型目录不可用');
        expect(errors).toEqual(['暂时无法读取模型列表，请稍后再试。']);
        expect(ready.at(-1)).toBe(false);
        await render(true);
        await render(false);
        await act(async () => resolve({ ...facts, selectedModelId: 'a' }));
        expect(f.element.textContent).not.toContain('模型目录不可用');
        expect(ready.at(-1)).toBe(true);
      } finally {
        await f.close();
      }
    }
  });

  test('picker rejects late scope facts and preserves configured none without extra actions', async () => {
    const f = fixture(),
      ready: boolean[] = [],
      changes: NativeModelChoice[] = [];
    let release!: (value: NativeModelSettingsFacts) => void,
      reads = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => {
        if (++reads === 1)
          return new Promise((resolve) => {
            release = resolve;
          });
        return {
          ...facts,
          selectedModelId: 'a',
          models: [
            {
              ...facts.models[0]!,
              model: 'current',
              reasoningEffort: 'none',
              reasoningEffortChoices: ['none', 'low'],
            },
          ],
        };
      },
    };
    const render = (id: string) =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected(id, id === 'old' ? 1 : 2)}
          value={{}}
          onChange={(choice) => changes.push(choice)}
          onReady={(value) => ready.push(value)}
        />,
      );
    try {
      await act(async () => render('old'));
      expect(ready.at(-1)).toBe(false);
      await act(async () => render('new'));
      expect(ready.at(-1)).toBe(true);
      await act(async () =>
        release({ ...facts, models: [{ ...facts.models[0]!, model: 'old-route' }] }),
      );
      expect(f.element.textContent).toContain('current');
      expect(f.element.textContent).not.toContain('old-route');
      await f.click('模型：current，思考程度：关闭');
      expect(f.element.querySelector('[role="slider"]')).toBeNull();
      expect(f.button('轻度')).toBeDefined();
      expect(f.button('配置默认')).toBeUndefined();
      expect(f.button('关闭思考')).toBeUndefined();
      expect(changes).toEqual([]);
      await f.click('轻度');
      expect(changes).toEqual([{ modelId: 'a', reasoningEffort: 'low' }]);
    } finally {
      await f.close();
    }
  });

  test('picker honors durable Session route before global default and does not replace a missing durable route', async () => {
    const f = fixture(),
      ready: boolean[] = [];
    let reads = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () =>
        ++reads === 1
          ? { ...facts, selectedModelId: 'b' }
          : { ...facts, selectedModelId: 'missing' },
    };
    const render = (revision: string) =>
      f.root.render(
        <NativeModelPicker
          bridge={bridge}
          generation={1}
          selection={selected('s')}
          revision={revision}
          value={{}}
          onChange={() => {
            throw Error('unexpected_default_change');
          }}
          onReady={(value) => ready.push(value)}
        />,
      );
    try {
      await act(async () => render('one'));
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toContain('remote-b');
      expect(ready.at(-1)).toBe(true);
      await act(async () => render('two'));
      const picker = f.element.querySelector<HTMLButtonElement>('[data-model-trigger]')!;
      expect(picker.textContent).toBe('选择模型');
      expect(picker.disabled).toBe(false);
      expect(f.element.querySelector('[role="alert"]')).toBeNull();
      expect(ready.at(-1)).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('same-provider duplicate names retain exact route IDs; sparse effort changes stay transient and model changes clear them', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    const routes: NativeModelSettingsFacts = {
      ...facts,
      selectedModelId: 'second',
      models: ['first', 'second'].map((id) => ({
        ...facts.models[0]!,
        id,
        model: 'same-name',
        reasoningEffort: 'high',
        reasoningEffortChoices: ['none', 'low', 'high', 'ultar'],
      })),
    };
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return routes;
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
          selection={selected('s')}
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
      expect(resolved).toEqual({ modelId: 'second', reasoningEffort: 'high' });
      await f.click('模型：same-name，思考程度：高');
      await f.click('选择模型，当前 openai / same-name');
      const entries = [...f.element.querySelectorAll('[role="option"]')];
      expect(entries.map((entry) => entry.textContent)).toEqual([
        'same-name · first',
        'same-name · second',
      ]);
      expect(entries[0]!.querySelector('[aria-label="当前模型"]')).toBeNull();
      expect(entries[1]!.querySelector('[aria-label="当前模型"]')).not.toBeNull();
      await f.click('选择模型 first');
      expect(observed).toEqual({ modelId: 'first' });
      expect(resolved).toEqual({ modelId: 'first', reasoningEffort: 'high' });
      const slider = f.element.querySelector<HTMLElement>('[role="slider"]')!;
      expect(slider.getAttribute('aria-valuemax')).toBe('2');
      const key = async (key: string) =>
        act(async () => {
          slider.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
        });
      await key('Home');
      expect(observed).toEqual({ modelId: 'first', reasoningEffort: 'low' });
      await key('ArrowRight');
      expect(observed.reasoningEffort).toBe('high');
      await key('ArrowRight');
      expect(observed.reasoningEffort).toBe('ultar');
      expect(f.element.querySelector('.effort-value')?.textContent).toBe('Ultar');
      expect(f.button('关闭思考')).toBeUndefined();
      expect(f.button('配置默认')).toBeUndefined();
      await f.click('选择模型，当前 openai / same-name');
      await f.click('选择模型 second');
      expect(observed).toEqual({ modelId: 'second' });
      expect(resolved).toEqual({ modelId: 'second', reasoningEffort: 'high' });
      expect(f.element.querySelector('.effort-value')?.textContent).toBe('高');
      expect(calls).toEqual([{ method: 'input.models.read', generation: 1 }]);
    } finally {
      await f.close();
    }
  });

  test('prepared scopes paint their final route immediately and publish readiness even when the route is unchanged, without duplicate reads', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [],
      ready: unknown[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return null;
      },
    };
    const render = (id: string, view: number) =>
      act(async () => {
        const selection = selected(id, view),
          scope = nativeModelScope(1, selection, undefined, 'settings');
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            selection={selection}
            revision="settings"
            value={{}}
            prepared={{ key: scope.readKey, facts: { ...facts, selectedModelId: 'a' }, error: '' }}
            onChange={() => {
              throw Error('unexpected choice');
            }}
            onReady={(value, choice) => ready.push([id, value, choice?.modelId])}
          />,
        );
      });
    try {
      await render('a', 1);
      const button = f.element.querySelector('[data-model-trigger]');
      await render('b', 2);
      expect(f.element.querySelector('[data-model-trigger]')).toBe(button);
      expect(button?.textContent).toBe('remote-a轻度');
      expect(ready).toEqual([
        ['a', true, 'a'],
        ['b', true, 'a'],
      ]);
      expect(calls).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('a prepared catalogue from another Store cannot qualify the current picker', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [],
      ready: boolean[] = [];
    const selection = selected('current'),
      scope = nativeModelScope(1, selection);
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        calls.push(request);
        return { ...facts, selectedModelId: 'b' };
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeModelPicker
            bridge={bridge}
            generation={1}
            selection={selection}
            value={{}}
            prepared={{ key: scope.readKey, facts: { ...facts, storeId: 'foreign' }, error: '' }}
            onChange={() => {
              throw Error('unexpected choice');
            }}
            onReady={(value) => ready.push(value)}
          />,
        ),
      );
      expect(f.element.querySelector('[data-model-trigger]')?.textContent).toBe('remote-b中');
      expect(calls).toEqual([{ method: 'input.models.read', generation: 1 }]);
      expect(ready[0]).toBe(false);
      expect(ready.at(-1)).toBe(true);
    } finally {
      await f.close();
    }
  });
}
