import { expect, jest, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
} from '../../src/native-bridge';
import {
  advanceRecovery,
  deferred,
  facts,
  fixture,
  selected,
  setField,
} from './native-model-settings-dom/fixture';
import { registerRecoveryTests } from './native-model-settings-dom/recovery.cases';

registerRecoveryTests();

test('role settings save fast model, effort and purpose overrides through original model role operations', async () => {
  const current = structuredClone(facts);
  for (const model of current.models) {
    if (model.id === 'a' || model.id === 'b')
      model.reasoningEffortChoices = ['low', 'medium', 'high'];
  }
  current.modelRoles = {};
  const calls: import('../../src/native-bridge').NativeRequest[] = [];
  let submit = 0;
  const f = fixture(async (input) => {
    calls.push(input);
    if (input.method === 'settings.models.read') return structuredClone(current);
    if (input.method === 'settings.models.role') {
      submit++;
      current.modelRoles = input.value ? { fast: structuredClone(input.value) } : {};
      return {
        kind: 'settings.models.submission',
        commandId: `role-${submit}`,
        storeId: 'store',
        scope: 'user',
        observationId: 7,
        operation: { kind: 'modelRole', role: 'fast', value: structuredClone(input.value) },
        phase: 'applied',
      };
    }
    return null;
  });
  const roleRequests = () => calls.filter((call) => call.method === 'settings.models.role');
  const modelTrigger = (label: string) => {
    const trigger = [...f.element.querySelectorAll<HTMLButtonElement>('[data-model-trigger]')].find(
      (entry) => entry.getAttribute('aria-label')?.startsWith(`${label}：`),
    );
    expect(trigger).toBeDefined();
    return trigger!;
  };
  const click = async (element: HTMLElement) => {
    await act(async () => element.click());
  };
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const openModels = async (label: string, configured: boolean) => {
    await click(modelTrigger(label));
    if (configured) await click(f.element.querySelector<HTMLElement>('.model-effort-switch')!);
  };
  const chooseModel = async (label: string, provider: string, id: string) => {
    const configured =
      modelTrigger(label).getAttribute('aria-label') !== `${label}：跟随默认模型` &&
      modelTrigger(label).getAttribute('aria-label') !== `${label}：跟随快速模型`;
    await openModels(label, configured);
    const tab = [...f.element.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (entry) => entry.textContent === provider,
    );
    expect(tab).toBeDefined();
    await act(async () =>
      tab!.dispatchEvent(new f.dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 })),
    );
    const option = f.element.querySelector<HTMLElement>(`[aria-label="选择模型 ${id}"]`);
    expect(option).not.toBeNull();
    await click(option!);
  };
  try {
    await f.renderRole(selected('old'));
    expect(f.element.textContent).toContain('快速模型');
    expect(f.element.textContent).toContain(
      '用于会话标题与默认自动审批；未配置时跟随会话所选默认模型',
    );
    expect(f.element.querySelectorAll('[data-model-trigger]')).toHaveLength(3);
    expect(f.element.querySelector('[data-slot="select-trigger"]')).toBeNull();
    expect(modelTrigger('快速模型').textContent).toBe('跟随默认模型');
    expect(modelTrigger('自动审批模型').textContent).toBe('跟随默认模型');
    await chooseModel('快速模型', 'deepseek', 'b');
    expect(roleRequests().at(-1)).toEqual({
      method: 'settings.models.role',
      generation: 1,
      observationId: 7,
      role: 'fast',
      value: { model: 'b' },
    });
    const slider = f.element.querySelector<HTMLElement>('[role="slider"]');
    expect(slider).not.toBeNull();
    await act(async () =>
      slider!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      ),
    );
    expect(roleRequests().at(-1)).toEqual({
      method: 'settings.models.role',
      generation: 1,
      observationId: 7,
      role: 'fast',
      value: { model: 'b', reasoningEffort: 'high' },
    });
    await click(modelTrigger('快速模型'));
    await settle();
    await chooseModel('自动审批模型', 'openai', 'a');
    expect(roleRequests().at(-1)).toEqual({
      method: 'settings.models.role',
      generation: 1,
      observationId: 7,
      role: 'fast',
      value: { model: 'b', reasoningEffort: 'high', purposes: { autoApproval: { model: 'a' } } },
    });
    await click(modelTrigger('自动审批模型'));
    await settle();
    await openModels('快速模型', true);
    const follow = [...f.element.querySelectorAll<HTMLButtonElement>('.model-effort-inherit')].find(
      (entry) => entry.textContent === '跟随默认模型',
    );
    expect(follow).toBeDefined();
    await click(follow!);
    expect(roleRequests().at(-1)).toEqual({
      method: 'settings.models.role',
      generation: 1,
      observationId: 7,
      role: 'fast',
      value: null,
    });
  } finally {
    await f.close();
  }
});

for (const outcome of ['failed', 'unknown', 'continuation-conflict'] as const)
  test(`${outcome} clears unsent toggles without replay and preserves the original lookup or explicit read recovery`, async () => {
    const current = structuredClone(facts);
    const response = deferred<NativeModelSettingsSubmission>();
    const original: NativeModelSettingsSubmission = {
      kind: 'settings.models.submission',
      commandId: 'stopped-head',
      storeId: 'store',
      scope: 'user',
      observationId: 7,
      operation: { kind: 'enabled', modelId: 'c', enabled: true },
      phase: outcome === 'continuation-conflict' ? 'applied' : outcome,
      ...(outcome === 'failed' ? { error: 'configuration_conflict' } : {}),
    };
    const f = fixture(async (input) => {
      if (input.method === 'settings.models.read') {
        if (input.afterCommandId && outcome === 'continuation-conflict')
          throw Error('configuration_continuation_changed');
        return structuredClone(current);
      }
      if (input.method === 'settings.models.enabled') return response.promise;
      if (input.method === 'settings.models.lookup') return { ...original, phase: 'applied' };
      return null;
    });
    try {
      await f.render();
      await act(async () => {
        f.toggle('c').click();
        f.toggle('b').click();
        f.toggle('c').click();
      });
      if (outcome !== 'failed') current.models.find((model) => model.id === 'c')!.enabled = true;
      await act(async () => response.resolve(original));
      expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
      expect(f.toggle('c').getAttribute('aria-checked') === 'true').toBe(outcome !== 'failed');
      expect(f.toggle('b').disabled).toBe(true);
      expect(f.toggle('c').disabled).toBe(true);
      expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
      if (outcome === 'unknown') {
        expect(f.element.textContent).toContain('模型启用更改结果待确认');
        await act(async () => f.button('查看结果').click());
        expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toEqual([
          { method: 'settings.models.lookup', generation: 1, commandId: 'stopped-head' },
        ]);
      } else {
        if (outcome === 'continuation-conflict')
          expect(f.element.textContent).toContain('configuration_continuation_changed');
        await act(async () => f.button('刷新配置').click());
      }
      expect(f.toggle('b').disabled).toBe(false);
      expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
      expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

test('closing and immediately reopening settings reuses the active queue and delays close until detached work finishes', async () => {
  let current = structuredClone(facts);
  const responses = [
    deferred<NativeModelSettingsSubmission>(),
    deferred<NativeModelSettingsSubmission>(),
  ];
  let posts = 0,
    firstSaved = 0,
    reopenedSaved = 0,
    acquired = 0,
    released = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(current);
    if (input.method === 'settings.models.enabled') return responses[posts++]!.promise;
    return null;
  });
  const acquireWrite = () => {
    acquired++;
    return () => released++;
  };
  try {
    await f.render(selected('old'), [], {
      acquireWrite,
      onSaved: () => {
        firstSaved++;
      },
    });
    await act(async () => {
      f.toggle('c').click();
      f.toggle('b').click();
    });
    await f.hide();
    expect(f.calls.filter((input) => input.method === 'settings.models.close')).toHaveLength(0);
    await f.render(selected('old'), [], {
      acquireWrite,
      onSaved: () => {
        reopenedSaved++;
      },
    });
    expect(f.toggle('c').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').disabled).toBe(false);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(1);
    expect(acquired).toBe(1);
    await f.hide();
    for (const [index, modelId] of ['c', 'b'].entries()) {
      current = {
        ...current,
        observationId: 8 + index,
        models: current.models.map((model) =>
          model.id === modelId ? { ...model, enabled: modelId === 'c' } : model,
        ),
      };
      await act(async () =>
        responses[index]!.resolve({
          kind: 'settings.models.submission',
          commandId: `detached-${index}`,
          storeId: 'store',
          scope: 'user',
          observationId: 7 + index,
          operation: { kind: 'enabled', modelId, enabled: modelId === 'c' },
          phase: 'applied',
        }),
      );
    }
    expect(posts).toBe(2);
    expect(released).toBe(1);
    expect(firstSaved).toBe(0);
    expect(reopenedSaved).toBe(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.close')).toEqual([
      { method: 'settings.models.close', generation: 1 },
    ]);
    expect(
      f.calls
        .filter((input) => input.method === 'settings.models.read')
        .map((input) => input.afterCommandId),
    ).toEqual([undefined, 'detached-0', 'detached-1']);
  } finally {
    await f.close();
  }
});

test('closing an ordinary reader releases it immediately and a late response cannot overwrite or close a reopened view', async () => {
  const late = deferred<NativeModelSettingsFacts>();
  let reads = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read')
      return ++reads === 1 ? late.promise : { ...facts, observationId: 8 };
    return null;
  });
  try {
    await f.render(selected('old'));
    await f.hide();
    expect(f.calls).toEqual([
      { method: 'settings.models.read', generation: 1, scope: 'user' },
      { method: 'settings.models.close', generation: 1 },
    ]);
    await f.render(selected('old'));
    expect(reads).toBe(2);
    expect(f.toggle('c').disabled).toBe(false);
    await act(async () => late.resolve({ ...facts, defaultModelId: 'late-obsolete-default' }));
    expect(f.element.textContent).not.toContain('late-obsolete-default');
    expect(f.calls.filter((input) => input.method === 'settings.models.close')).toHaveLength(1);
    await act(async () => f.toggle('c').click());
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 8,
        modelId: 'c',
        enabled: true,
      },
    ]);
  } finally {
    await f.close();
  }
});

test('changing the selected identity discards the old unsent tail and never publishes its late facts into the new scope', async () => {
  const response = deferred<NativeModelSettingsSubmission>();
  let reads = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return { ...facts, observationId: ++reads + 6 };
    if (input.method === 'settings.models.enabled') return response.promise;
    return null;
  });
  try {
    await f.render(selected('old'));
    await act(async () => {
      f.toggle('c').click();
      f.toggle('b').click();
    });
    await f.render(selected('new'));
    const currentRow = f.toggle('c');
    expect(currentRow.getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    await act(async () =>
      response.resolve({
        kind: 'settings.models.submission',
        commandId: 'old-scope-head',
        storeId: 'store',
        scope: 'user',
        observationId: 7,
        operation: { kind: 'enabled', modelId: 'c', enabled: true },
        phase: 'applied',
      }),
    );
    expect(f.toggle('c')).toBe(currentRow);
    expect(currentRow.getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
    expect(f.calls.filter((input) => input.method === 'settings.models.close')).toHaveLength(0);
    expect(f.saved).toBe(1);
  } finally {
    await f.close();
  }
});

for (const foreign of [false, true])
  test(`${foreign ? 'foreign' : 'cold'} explicit lookup never resumes a queue or requires the original continuation proof`, async () => {
    const original: NativeModelSettingsSubmission = {
      kind: 'settings.models.submission',
      commandId: 'cold-original',
      storeId: foreign ? 'foreign-store' : 'store',
      scope: 'user',
      observationId: 2,
      operation: { kind: 'enabled', modelId: 'c', enabled: true },
      phase: 'unknown',
    };
    let reads = 0;
    const f = fixture(async (input) => {
      if (input.method === 'settings.models.read') {
        expect(input.afterCommandId).toBeUndefined();
        reads++;
        return structuredClone(facts);
      }
      if (input.method === 'settings.models.lookup') return { ...original, phase: 'applied' };
      return null;
    });
    try {
      await f.render(selected('old'), [original]);
      expect(f.toggle('c').disabled).toBe(!foreign);
      await act(async () => f.button('查看结果').click());
      expect(reads).toBe(foreign ? 1 : 2);
      expect(f.saved).toBe(foreign ? 0 : 1);
      expect(f.toggle('c').disabled).toBe(false);
      expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(0);
      expect(f.element.querySelector('[aria-label="待确认的模型更改"]')).toBeNull();
    } finally {
      await f.close();
    }
  });

test('a real same-scope unknown watcher stops the healthy queue before the immutable head returns', async () => {
  const response = deferred<NativeModelSettingsSubmission>();
  const original: NativeModelSettingsSubmission = {
    kind: 'settings.models.submission',
    commandId: 'watcher-head',
    storeId: 'store',
    scope: 'user',
    observationId: 7,
    operation: { kind: 'enabled', modelId: 'c', enabled: true },
    phase: 'unknown',
  };
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(facts);
    if (input.method === 'settings.models.enabled') return response.promise;
    return null;
  });
  try {
    await f.render();
    await act(async () => {
      f.toggle('c').click();
      f.toggle('b').click();
    });
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(false);
    await f.render(undefined, [original]);
    expect(f.toggle('b').disabled).toBe(true);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    await act(async () => response.resolve({ ...original, phase: 'applied' }));
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.toggle('b').disabled).toBe(false);
  } finally {
    await f.close();
  }
});

for (const peer of ['own-submitting', 'foreign-submitting', 'provider-submitting'] as const)
  test(`${peer} distinguishes this queue's normal submission from a genuine peer write`, async () => {
    let current = structuredClone(facts),
      posts = 0;
    const response = deferred<NativeModelSettingsSubmission>();
    const head: NativeModelSettingsSubmission = {
      kind: 'settings.models.submission',
      commandId: 'own-head',
      storeId: 'store',
      scope: 'user',
      observationId: 7,
      operation: { kind: 'enabled', modelId: 'c', enabled: true },
      phase: 'submitting',
    };
    const f = fixture(async (input) => {
      if (input.method === 'settings.models.read') return structuredClone(current);
      if (input.method === 'settings.models.enabled') {
        if (++posts === 1) return response.promise;
        return {
          ...head,
          commandId: 'second',
          observationId: input.observationId,
          operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
          phase: 'failed',
          error: 'fixture_second_finished',
        };
      }
      return null;
    });
    try {
      await f.render();
      await act(async () => {
        f.toggle('c').click();
        f.toggle('b').click();
      });
      await f.render(
        undefined,
        peer === 'provider-submitting'
          ? []
          : [
              {
                ...head,
                ...(peer === 'foreign-submitting'
                  ? {
                      commandId: 'peer-head',
                      operation: { kind: 'enabled' as const, modelId: 'b', enabled: false },
                    }
                  : {}),
              },
            ],
        { blocked: true, hardBlocked: peer === 'provider-submitting' },
      );
      expect(f.toggle('b').disabled).toBe(peer !== 'own-submitting');
      expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(peer !== 'own-submitting');
      current = {
        ...current,
        observationId: 8,
        models: current.models.map((model) =>
          model.id === 'c' ? { ...model, enabled: true } : model,
        ),
      };
      await act(async () => response.resolve({ ...head, phase: 'applied' }));
      expect(posts).toBe(peer === 'own-submitting' ? 2 : 1);
      if (peer !== 'own-submitting')
        expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    } finally {
      await f.close();
    }
  });

test('a provider detail with a large model list filters by name and retains focus, results, and position through one save', async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    ...facts.models[0]!,
    id: `route-${String(index).padStart(3, '0')}`,
    model: `remote-${index}`,
    enabled: index % 2 === 0,
  }));
  let current = { ...facts, defaultModelId: 'route-000', models: many };
  const response = deferred<NativeModelSettingsSubmission>();
  const f = fixture(
    async (input) => {
      if (input.method === 'settings.models.read') return structuredClone(current);
      if (input.method === 'settings.models.enabled') return response.promise;
      return null;
    },
    many.map((model) => model.id),
    true,
  );
  try {
    await f.render();
    const trigger = f.button('管理 服务一 的模型');
    expect(trigger.hasAttribute('aria-expanded')).toBe(false);
    expect(trigger.querySelector('.connection-models-action')).toBeNull();
    expect(trigger.textContent).toContain('30 / 60 个模型已启用');
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(0);
    await act(async () => trigger.click());
    const popup = f.element.querySelector('[aria-label="服务一 的模型管理"]')!;
    const viewport = f.element.querySelector<HTMLDivElement>('[aria-label="服务一 的模型列表"]')!;
    await act(async () => popup.querySelector<HTMLButtonElement>('.model-filter-trigger')!.click());
    const search = popup.querySelector<HTMLInputElement>('[aria-label="搜索 服务一 的模型"]')!;
    expect(viewport.classList.contains('scroll-fade-y')).toBe(true);
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(f.dom.window.document.activeElement === search).toBe(true);
    expect(
      [...popup.querySelectorAll('[role="switch"]')].map((node) => node.getAttribute('aria-label')),
    ).toEqual(many.map((model) => `启用模型 ${model.id}`));
    expect(f.toggle('route-000').disabled).toBe(false);
    viewport.scrollTop = 180;
    await act(async () => setField(f, '搜索 服务一 的模型', 'route-059'));
    expect(popup.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(popup.querySelector('[role="status"]')?.textContent).toBe('没有匹配的模型');
    expect(viewport.scrollTop).toBe(0);
    expect(trigger.textContent).toContain('30 / 60 个模型已启用');
    await act(async () => setField(f, '搜索 服务一 的模型', '  ReMoTe-5  '));
    expect(
      [...popup.querySelectorAll('[role="switch"]')].map((node) => node.getAttribute('aria-label')),
    ).toEqual([many[5]!, ...many.slice(50)].map((model) => `启用模型 ${model.id}`));
    expect(f.dom.window.document.activeElement === search).toBe(true);
    expect(f.calls).toEqual([{ method: 'settings.models.read', generation: 1, scope: 'user' }]);
    const row = f.toggle('route-059');
    viewport.scrollTop = 180;
    await act(async () => {
      row.focus();
      row.click();
    });
    expect(f.toggle('route-059') === row).toBe(true);
    expect(row.getAttribute('aria-checked') === 'true').toBe(true);
    expect(row.disabled).toBe(false);
    expect(f.dom.window.document.activeElement === row).toBe(true);
    expect(f.element.querySelector('.connection-models-viewport') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(180);
    expect(popup.querySelectorAll('[role="switch"]')).toHaveLength(11);
    expect(trigger.textContent).toContain('31 / 60 个模型已启用');
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 7,
        modelId: 'route-059',
        enabled: true,
      },
    ]);
    current = {
      ...current,
      observationId: 8,
      models: many.map((model) => (model.id === 'route-059' ? { ...model, enabled: true } : model)),
    };
    await act(async () =>
      response.resolve({
        kind: 'settings.models.submission',
        commandId: 'list-enable',
        storeId: 'store',
        scope: 'user',
        observationId: 7,
        operation: { kind: 'enabled', modelId: 'route-059', enabled: true },
        phase: 'applied',
      }),
    );
    expect(f.toggle('route-059') === row).toBe(true);
    expect(row.getAttribute('aria-checked') === 'true').toBe(true);
    expect(row.disabled).toBe(false);
    expect(f.dom.window.document.activeElement === row).toBe(true);
    expect(f.element.querySelector('.connection-models-viewport') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(180);
    expect(search.value).toBe('  ReMoTe-5  ');
    expect(popup.querySelectorAll('[role="switch"]')).toHaveLength(11);
    expect(f.saved).toBe(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
    await act(async () => trigger.click());
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(0);
    await act(async () => trigger.click());
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(60);
    expect(f.element.querySelector('.model-filter-trigger')?.hasAttribute('data-active')).toBe(
      false,
    );
    expect(f.toggle('route-059').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('default model search supports provider and ID matching without menu typeahead and preserves arrow and Escape navigation', async () => {
  const f = fixture(async (input) =>
    input.method === 'settings.models.read' ? structuredClone(facts) : null,
  );
  try {
    await f.render();
    await f.openMenu();
    const search = f.element.querySelector<HTMLInputElement>('[aria-label="搜索默认模型"]')!;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.dom.window.document.activeElement === search).toBe(true);
    await act(async () => {
      search.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'd', bubbles: true }));
      setField(f, '搜索默认模型', 'deepseek');
    });
    expect(f.dom.window.document.activeElement === search).toBe(true);
    expect(f.menuItem('a')).toBeNull();
    expect(f.menuItem('b')).not.toBeNull();
    expect(f.menuItem('c')).toBeNull();
    await act(async () =>
      search.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(f.dom.window.document.activeElement === f.menuItem('b')).toBe(true);
    await act(async () =>
      f.menuItem('b')!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'ArrowUp',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(f.dom.window.document.activeElement === search).toBe(true);
    const viewport = f.element.querySelector<HTMLDivElement>('.settings-model-menu-viewport')!;
    viewport.scrollTop = 80;
    await act(async () => setField(f, '搜索默认模型', 'no-match'));
    expect(viewport.scrollTop).toBe(0);
    expect(f.element.textContent).toContain('没有匹配的可用模型');
    expect(f.element.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
    await act(async () => setField(f, '搜索默认模型', 'b'));
    expect(f.menuItem('b')).not.toBeNull();
    expect(
      f.element.querySelector('.settings-model-menu-viewport')?.classList.contains('scroll-fade-y'),
    ).toBe(true);
    await act(async () =>
      search.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(f.element.querySelector('[aria-label="搜索默认模型"]')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.dom.window.document.activeElement === f.button('默认模型')).toBe(true);
    await f.openMenu();
    expect(f.menuItem('a')).not.toBeNull();
    expect(f.calls).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('connection summary waits for first facts and refresh retains the complete list and model viewport', async () => {
  const initial = deferred<NativeModelSettingsFacts>();
  const refreshing = deferred<NativeModelSettingsFacts>();
  let reads = 0;
  const f = fixture(
    async (input) =>
      input.method === 'settings.models.read'
        ? ++reads === 1
          ? initial.promise
          : refreshing.promise
        : null,
    ['a', 'b', 'c', 'broken'],
    true,
  );
  try {
    await f.render(selected('old'));
    const trigger = f.button('管理 服务一 的模型');
    expect(trigger.disabled).toBe(true);
    expect(
      trigger.querySelector('[data-slot="spinner"][aria-label="正在读取模型"]'),
    ).not.toBeNull();
    expect(trigger.textContent).not.toContain('0 个模型');
    await act(async () => initial.resolve(structuredClone(facts)));
    expect(trigger.disabled).toBe(false);
    expect(trigger.textContent).toContain('3 / 4 个模型已启用');
    await act(async () => trigger.click());
    const viewport = f.element.querySelector<HTMLDivElement>('.connection-models-viewport')!;
    viewport.scrollTop = 180;
    await f.render(selected('old'), [], { revision: 1 });
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(trigger.disabled).toBe(false);
    expect(f.element.querySelector('.connection-models-viewport') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(180);
    await act(async () => refreshing.resolve({ ...facts, observationId: 8 }));
    expect(viewport.scrollTop).toBe(180);
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(4);
    expect(trigger.textContent).toContain('3 / 4 个模型已启用');
    expect(reads).toBe(2);
    expect(f.calls.every((input) => input.method === 'settings.models.read')).toBe(true);
  } finally {
    await f.close();
  }
});

test('connection manager portals inside its settings dialog, closes only itself on Escape and keeps unknown tools read-only without another mutation', async () => {
  const f = fixture(
    async (input) => {
      if (input.method === 'settings.models.read') return structuredClone(facts);
      if (input.method === 'settings.models.enabled')
        return {
          kind: 'settings.models.submission',
          commandId: 'popover-unknown',
          storeId: 'store',
          scope: 'user',
          observationId: 7,
          operation: { kind: 'enabled', modelId: 'b', enabled: false },
          phase: 'unknown',
        };
      return null;
    },
    ['a', 'b', 'c', 'broken'],
    'dialog',
  );
  try {
    await f.render();
    const trigger = f.button('管理 服务一 的模型');
    const settings = f.element.querySelector('.desktop-settings')!;
    await act(async () => trigger.click());
    const popup = f.element.querySelector('[aria-label="服务一 的模型管理"]')!;
    expect(popup.tagName).toBe('ASIDE');
    expect(popup.querySelector('.connection-models-page')).not.toBeNull();
    expect(popup.closest('.desktop-settings') === settings).toBe(true);
    expect(popup.closest('.fixture-provider-card')).toBeNull();
    expect(popup.closest('.connection-models')).toBeNull();
    expect(popup.parentElement === f.element).toBe(false);
    await act(async () => popup.querySelector<HTMLButtonElement>('.model-filter-trigger')!.click());
    const search = popup.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(f.dom.window.document.activeElement === search).toBe(true);
    await act(async () => setField(f, '搜索 服务一 的模型', 'BROKEN'));
    expect(popup.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(popup.textContent).toContain('model_unconfigured');
    await act(async () =>
      search.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(popup.isConnected).toBe(true);
    await act(async () => {
      popup.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.element.querySelector('[aria-label="服务一 的模型管理"]')).toBeNull();
    expect(f.element.querySelector('.desktop-settings') === settings).toBe(true);
    expect(f.dom.window.document.activeElement === trigger).toBe(true);
    expect(f.calls).toHaveLength(1);
    await act(async () => trigger.click());
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(4);
    await act(async () => f.toggle('b').click());
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(f.element.querySelector('[aria-label="服务一 的模型管理"]')).not.toBeNull();
    expect(f.toggle('b').disabled).toBe(true);
    expect(f.element.textContent).toContain('模型禁用更改结果待确认');
    await act(async () => trigger.click());
    await act(async () => trigger.click());
    expect(f.toggle('b').disabled).toBe(true);
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(4);
    expect(f.element.querySelectorAll('[role="switch"]:disabled')).toHaveLength(4);
    await act(async () =>
      f.element.querySelector<HTMLButtonElement>('.model-filter-trigger')!.click(),
    );
    await act(async () => setField(f, '搜索 服务一 的模型', 'disabled'));
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(f.toggle('c').disabled).toBe(true);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 7,
        modelId: 'b',
        enabled: false,
      },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a provider detail stays open when an unrelated control is clicked and never saves', async () => {
  const f = fixture(
    async (input) => (input.method === 'settings.models.read' ? structuredClone(facts) : null),
    ['a', 'b'],
    'dialog',
  );
  try {
    await f.render();
    await act(async () => f.button('管理 服务一 的模型').click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const outside = f.button('外部设置按钮');
    await act(async () => {
      outside.dispatchEvent(
        new f.dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }),
      );
      outside.focus();
      outside.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.element.querySelector('[aria-label="服务一 的模型管理"]')).not.toBeNull();
    expect(f.element.querySelector('.desktop-settings')).not.toBeNull();
    expect(f.dom.window.document.activeElement === outside).toBe(true);
    await act(async () =>
      f.element.querySelector<HTMLButtonElement>('aside .right-sidebar-close')!.click(),
    );
    expect(f.element.querySelector('[aria-label="服务一 的模型管理"]')).toBeNull();
    expect(f.calls).toEqual([{ method: 'settings.models.read', generation: 1, scope: 'user' }]);
  } finally {
    await f.close();
  }
});

test('the default model can be disabled and re-enabled, including an all-disabled list, without an implicit default change', async () => {
  let current = structuredClone(facts);
  let count = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(current);
    if (input.method === 'settings.models.enabled') {
      current = {
        ...current,
        observationId: current.observationId + 1,
        models: current.models.map((model) =>
          model.id === input.modelId ? { ...model, enabled: input.enabled } : model,
        ),
      };
      return {
        kind: 'settings.models.submission',
        commandId: `enable-only-${++count}`,
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'applied',
      };
    }
    return null;
  });
  try {
    await f.render();
    const defaultRow = f.toggle('a');
    expect(defaultRow.disabled).toBe(false);
    expect(defaultRow.closest('label')?.getAttribute('title') ?? '').not.toContain('不可禁用');
    await act(async () => defaultRow.click());
    expect(defaultRow.getAttribute('aria-checked') === 'true').toBe(false);
    expect(defaultRow.disabled).toBe(false);
    expect(current.defaultModelId).toBe('a');
    expect(f.button('默认模型').textContent).toContain('a · 当前不可用');
    await act(async () => f.toggle('b').click());
    await act(async () => f.toggle('broken').click());
    expect(current.models.every((model) => !model.enabled)).toBe(true);
    expect(f.toggle('broken').disabled).toBe(true);
    expect(f.toggle('broken').title).toBe('配置不完整');
    await act(async () => f.toggle('broken').click());
    expect(f.element.querySelectorAll('[role="switch"]')).toHaveLength(4);
    expect(f.element.querySelectorAll('[role="switch"]:checked')).toHaveLength(0);
    expect(current.defaultModelId).toBe('a');
    expect(defaultRow.disabled).toBe(false);
    await act(async () => defaultRow.click());
    expect(f.toggle('a')).toBe(defaultRow);
    expect(defaultRow.getAttribute('aria-checked') === 'true').toBe(true);
    expect(current.defaultModelId).toBe('a');
    expect(f.calls.filter((input) => input.method === 'settings.models.default')).toHaveLength(0);
    expect(
      f.calls
        .filter((input) => input.method === 'settings.models.enabled')
        .map((input) => ({ modelId: input.modelId, enabled: input.enabled })),
    ).toEqual([
      { modelId: 'a', enabled: false },
      { modelId: 'b', enabled: false },
      { modelId: 'broken', enabled: false },
      { modelId: 'a', enabled: true },
    ]);
    expect(f.saved).toBe(4);
  } finally {
    await f.close();
  }
});

test('an unknown default-disable keeps its original intent, discards the queued tail and recovers only by original lookup', async () => {
  jest.useFakeTimers();
  let current = structuredClone(facts);
  const pending = deferred<NativeModelSettingsSubmission>();
  const original: NativeModelSettingsSubmission = {
    kind: 'settings.models.submission',
    commandId: 'unknown-default-disable',
    storeId: 'store',
    scope: 'user',
    observationId: 7,
    operation: { kind: 'enabled', modelId: 'a', enabled: false },
    phase: 'unknown',
  };
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(current);
    if (input.method === 'settings.models.enabled') return pending.promise;
    if (input.method === 'settings.models.lookup') {
      current = {
        ...current,
        observationId: 8,
        models: current.models.map((model) =>
          model.id === 'a' ? { ...model, enabled: false } : model,
        ),
      };
      return { ...original, phase: 'applied' };
    }
    return null;
  });
  try {
    await f.render();
    await act(async () => {
      f.toggle('a').click();
      f.toggle('b').click();
    });
    expect(f.toggle('a').getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(false);
    await act(async () => pending.resolve(original));
    expect(f.toggle('a').disabled).toBe(true);
    expect(f.toggle('a').getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    await act(async () => f.toggle('a').click());
    await advanceRecovery(250);
    expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toEqual([
      { method: 'settings.models.lookup', generation: 1, commandId: original.commandId },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 7,
        modelId: 'a',
        enabled: false,
      },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.default')).toHaveLength(0);
    expect(f.toggle('a').disabled).toBe(false);
    expect(f.toggle('a').getAttribute('aria-checked') === 'true').toBe(false);
    expect(f.toggle('b').getAttribute('aria-checked') === 'true').toBe(true);
    expect(current.defaultModelId).toBe('a');
    expect(f.saved).toBe(1);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});

test('model read failure reports once per episode, never for loading or success, and keeps no inline error with a host', async () => {
  jest.useFakeTimers();
  const messages: string[] = [];
  let unavailable = true;
  const f = fixture(async (input) => {
    if (input.method !== 'settings.models.read') return null;
    if (unavailable) throw Error('network_unavailable');
    return structuredClone(facts);
  });
  try {
    await f.render(undefined, [], { onError: (message) => messages.push(message) });
    expect(messages).toHaveLength(1);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
    await advanceRecovery(250);
    await advanceRecovery(1000);
    expect(messages).toHaveLength(1);
    await act(async () => f.button('刷新配置').click());
    expect(messages).toHaveLength(2);
    unavailable = false;
    await advanceRecovery(3000);
    expect(messages).toHaveLength(2);
    expect(f.toggle('c').disabled).toBe(false);
    unavailable = true;
    await act(async () => f.button('刷新配置').click());
    expect(messages).toHaveLength(3);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});

test('a model reader retired by selection changes cannot report its late error into the new view', async () => {
  let reject!: (cause: unknown) => void;
  let reads = 0;
  const messages: string[] = [];
  const f = fixture(async (input) => {
    if (input.method !== 'settings.models.read') return null;
    if (++reads === 1)
      return new Promise((_resolve, fail) => {
        reject = fail;
      });
    if (reads > 2) throw Error('network_unavailable');
    return structuredClone(facts);
  });
  try {
    await f.render(selected('old'), [], { onError: (message) => messages.push(message) });
    await f.render(selected('new'), [], { onError: (message) => messages.push(message) });
    await act(async () => reject(Error('network_unavailable')));
    expect(messages).toEqual([]);
    expect(f.toggle('c').disabled).toBe(false);
    await f.render(selected('old'), [], { onError: (message) => messages.push(message) });
    expect(messages).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('model cold unknown is not a Toast and its newly confirmed failure reports once without replay', async () => {
  jest.useFakeTimers();
  const messages: string[] = [];
  const original: NativeModelSettingsSubmission = {
    kind: 'settings.models.submission',
    commandId: 'cold-model-feedback',
    storeId: 'store',
    scope: 'user',
    observationId: 7,
    operation: { kind: 'enabled', modelId: 'c', enabled: true },
    phase: 'unknown',
  };
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(facts);
    if (input.method === 'settings.models.lookup')
      return { ...original, phase: 'failed', error: 'configuration_conflict' };
    return null;
  });
  try {
    await f.render(undefined, [original], { onError: (message) => messages.push(message) });
    expect(messages).toEqual([]);
    expect(f.button('查看结果').disabled).toBe(false);
    await advanceRecovery(250);
    expect(messages).toEqual(['模型更改未能完成，请查看当前配置后重试。']);
    await advanceRecovery(10000);
    expect(messages).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(0);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});

test('a confirmed model save followed by failed refresh reports only the read failure and never replays', async () => {
  const messages: string[] = [];
  let reads = 0;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') {
      if (++reads > 1) throw Error('configuration_continuation_changed');
      return structuredClone(facts);
    }
    if (input.method === 'settings.models.enabled')
      return {
        kind: 'settings.models.submission',
        commandId: 'saved-feedback',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'applied',
      };
    return null;
  });
  try {
    await f.render(undefined, [], { onError: (message) => messages.push(message) });
    await act(async () => f.toggle('c').click());
    expect(messages).toEqual(['已保存模型配置，但无法刷新当前状态。请勿重复提交。']);
    expect(f.saved).toBe(1);
    expect(f.toggle('c').getAttribute('aria-checked')).toBe('true');
    expect(f.toggle('c').disabled).toBe(true);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('closing model settings retires an outstanding read error callback', async () => {
  const messages: string[] = [];
  let reject!: (cause: unknown) => void;
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read')
      return new Promise((_resolve, fail) => {
        reject = fail;
      });
    return null;
  });
  try {
    await f.render(undefined, [], { onError: (message) => messages.push(message) });
    await f.hide();
    await act(async () => reject(Error('network_unavailable')));
    expect(messages).toEqual([]);
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('model in-flight reads keep the originating presentation reporter without callback-driven rereads', async () => {
  jest.useFakeTimers();
  let presentation = 1,
    reads = 0,
    rejected = 0;
  let reject!: (cause: unknown) => void;
  const messages: string[] = [];
  const reporter = (origin: number) => (message: string) => {
    if (presentation === origin) messages.push(message);
    else rejected++;
  };
  const first = reporter(1),
    second = reporter(2);
  const f = fixture(async (input) => {
    if (input.method !== 'settings.models.read') return null;
    if (++reads === 1)
      return new Promise((_resolve, fail) => {
        reject = fail;
      });
    throw Error('technical_error_should_not_be_shown');
  });
  try {
    await f.render(undefined, [], { onError: first });
    presentation = 2;
    await f.render(undefined, [], { onError: second });
    expect(reads).toBe(1);
    await act(async () => reject(Error('technical_error_should_not_be_shown')));
    expect(messages).toEqual([]);
    expect(rejected).toBe(1);
    await act(async () => f.button('刷新配置').click());
    expect(reads).toBe(2);
    expect(messages).toEqual(['暂时无法读取或更新模型配置，请稍后重新打开设置。']);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});

test('model unknown settled by the watcher reports the newly failed original once without lookup or mutation replay', async () => {
  jest.useFakeTimers();
  const messages: string[] = [];
  const original: NativeModelSettingsSubmission = {
    kind: 'settings.models.submission',
    commandId: 'watcher-feedback',
    storeId: 'store',
    scope: 'user',
    observationId: 7,
    operation: { kind: 'enabled', modelId: 'c', enabled: true },
    phase: 'unknown',
  };
  const f = fixture(async (input) =>
    input.method === 'settings.models.read' ? structuredClone(facts) : null,
  );
  const onError = (message: string) => messages.push(message);
  try {
    await f.render(undefined, [original], { onError });
    expect(messages).toEqual([]);
    const failed = { ...original, phase: 'failed' as const, error: 'configuration_conflict' };
    await f.render(undefined, [failed], { onError });
    expect(messages).toEqual(['模型更改未能完成，请查看当前配置后重试。']);
    await advanceRecovery(350);
    await f.render(undefined, [failed], { onError });
    expect(messages).toHaveLength(1);
    expect(f.element.querySelector('[aria-label="待确认的模型更改"]')).toBeNull();
    expect(
      f.calls.filter((input) =>
        ['settings.models.enabled', 'settings.models.lookup'].includes(input.method),
      ),
    ).toHaveLength(0);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});

test('model lost response discovers a failed original in state and reports it once without resubmitting', async () => {
  jest.useFakeTimers();
  const messages: string[] = [];
  const original: NativeModelSettingsSubmission = {
    kind: 'settings.models.submission',
    commandId: 'state-feedback',
    storeId: 'store',
    scope: 'user',
    observationId: 7,
    operation: { kind: 'enabled', modelId: 'c', enabled: true },
    phase: 'failed',
    error: 'configuration_conflict',
  };
  const f = fixture(async (input) => {
    if (input.method === 'settings.models.read') return structuredClone(facts);
    if (input.method === 'settings.models.enabled') throw Error('network_outcome_unknown');
    if (input.method === 'state')
      return {
        generation: 1,
        directory: { storeId: 'store', workspaces: [], sessions: [] },
        creationSubmissions: [],
        inputSubmissions: [],
        permissionSubmissions: [],
        interactionSubmissions: [],
        modelSettingsSubmissions: [original],
      };
    return null;
  });
  try {
    await f.render(undefined, [], { onError: (message) => messages.push(message) });
    await act(async () => f.toggle('c').click());
    expect(messages).toEqual(['模型更改结果未确认，请查看原操作结果，不要重复提交。']);
    await advanceRecovery(250);
    expect(messages).toEqual([
      '模型更改结果未确认，请查看原操作结果，不要重复提交。',
      '模型更改未能完成，请查看当前配置后重试。',
    ]);
    await advanceRecovery(10000);
    expect(messages).toHaveLength(2);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toHaveLength(0);
  } finally {
    jest.useRealTimers();
    await f.close();
  }
});
