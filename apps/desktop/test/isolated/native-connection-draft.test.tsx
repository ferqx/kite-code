import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeModelSettingsSubmission } from '../../src/native-bridge';
import {
  configuration,
  effortOptions,
  fixture,
  press,
  windowOption,
} from './native-provider-model-settings-dom.fixture';

test('an editable connection cancels the whole draft or saves one exact upsert, never live model writes', async () => {
  const { providers, models } = configuration();
  const row = models.models[1]!;
  row.contextWindowEditable = true;
  row.contextWindowDefaultTokens = 262144;
  row.contextWindowTokens = 262144;
  models.providerEfforts = [{ connectionId: 'connection-b', choices: null }];
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        storeId: 'store',
        commandId: 'combined',
        phase: 'unknown',
        observationId: input.observationId,
        operation: input.operation,
      };
    return null;
  });
  try {
    await f.render();
    const page = await f.openModels('Same service', 1);
    expect(
      Array.from(page.querySelectorAll('.model-list-header span'), (el) => el.textContent),
    ).toEqual(['模型 ID', '别名', '上下文长度', '启用']);
    const save = () => f.button('保存提供商配置');
    const footerText = () => page.querySelector('.connection-save')!.textContent;
    const initialFooter = footerText();
    const rename = async (name: string, value: string) => {
      await f.edit(`编辑 ${name} 的别名`, value);
    };
    const change = async () => {
      await rename('same-model', '常用 x1');
      expect(f.field('编辑 same-model 的别名').value).toBe('常用 x1');
      expect(f.field('编辑 same-model 的模型 ID').value).toBe('same-model');

      await f.edit('编辑 same-model 的模型 ID', '');
      expect(save().disabled).toBe(true);
      await f.edit('编辑 same-model 的模型 ID', 'updated-id');
      await f.edit('提供商名称', 'Mixed');
      await act(async () => f.toggle('b').click());
      await windowOption(f, '自定义');
      const label = '自定义 same-model 的上下文长度';
      await f.edit(label, '192K');
      await press(f, f.field(label), 'Enter');
      const option = await effortOptions(f);
      await act(async () => option('高').click());
      await press(f, option('中'), 'Escape');
      await f.click('添加模型');
      await f.edit('模型名称', 'new-id');
      await rename('new-id', '备用');
      await f.click('添加模型');
      expect(page.querySelectorAll('[data-model-name]')).toHaveLength(2);
      expect(
        page.querySelectorAll('.settings-model-option > [role=switch] + .model-actions'),
      ).toHaveLength(3);
      await f.click('移除新行 2');
      expect(page.querySelectorAll('[data-model-name]')).toHaveLength(1);
      expect(f.field('模型名称').value).toBe('new-id');
      expect(save().disabled).toBe(false);
    };
    expect(save().disabled).toBe(true);
    await f.click('添加模型');
    await f.click('移除新行 1');
    expect(page.querySelector('[data-model-name]')).toBeNull();
    expect(save().disabled).toBe(true);
    await change();
    expect(footerText()).toBe(initialFooter);
    await f.click('取消');
    expect(f.field('提供商名称').value).toBe('Same service');
    expect(f.field('编辑 same-model 的模型 ID').value).toBe('same-model');
    expect(page.querySelector('.model-capacity')?.textContent).toContain('256K');
    expect(f.toggle('b').getAttribute('aria-checked')).toBe('true');
    expect(save().disabled).toBe(true);
    await f.click('添加模型');
    await f.click('移除新行 1');
    expect(page.querySelector('[data-model-name]')).toBeNull();
    expect(save().disabled).toBe(true);
    await change();
    expect(
      f.calls.filter(
        (i) =>
          i.method === 'settings.providers.save' ||
          i.method === 'settings.models.enabled' ||
          i.method === 'settings.models.contextWindow' ||
          i.method === 'settings.models.providerEfforts',
      ),
    ).toHaveLength(0);
    await f.click('保存提供商配置');
    const writes = f.calls.filter((i) => i.method === 'settings.providers.save');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.operation).toMatchObject({
      connectionId: 'connection-b',
      name: 'Mixed',
      modelNames: ['new-id'],
      initialModelSettings: [{ name: 'new-id', alias: '备用', enabled: true }],
      modelChanges: [
        {
          modelId: 'b',
          newName: 'updated-id',
          alias: '常用 x1',
          enabled: false,
          contextWindowTokens: 196608,
        },
      ],
      effortChoices: ['low', 'medium', 'xhigh', 'max', 'ultar'],
    });
    expect(save().disabled).toBe(true);
  } finally {
    await f.close();
  }
});
test('a sixty-model connection retains its reading state and submits the exact original route', async () => {
  const state = configuration();
  const routes = Array.from({ length: 60 }, (_, index) => ({
    id: `route-${String(index).padStart(3, '0')}`,
    provider: 'compatible',
    model: `Remote Model ${String(index).padStart(2, '0')}`,
    enabled: index % 2 === 0,
    configured: true,
    diagnostics: [],
  }));
  state.models.models = routes;
  state.models.defaultModelId = routes[0]!.id;
  state.models.observationId = 41;
  state.providers.providers[0]!.connections = [
    {
      ...state.providers.providers[0]!.connections[0]!,
      canWrite: false,
      name: 'Catalog service',
      modelIds: routes.map((model) => model.id),
      modelNames: routes.map((model) => model.model),
      defaultModelIds: [routes[0]!.id],
    },
  ];
  let original: NativeModelSettingsSubmission | undefined;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(state.providers);
    if (input.method === 'settings.models.read') return structuredClone(state.models);
    if (input.method === 'settings.models.enabled') {
      original = {
        kind: 'settings.models.submission',
        commandId: 'catalog-original',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
        phase: 'unknown',
      };
      return original;
    }
    if (input.method === 'settings.models.lookup') {
      state.models.models.find((model) => model.id === 'route-059')!.enabled = true;
      state.models.observationId++;
      state.providers.observationId++;
      return { ...original!, phase: 'applied' };
    }
    return null;
  });
  const switches = () => f.element.querySelectorAll('[role="switch"]');
  try {
    await f.render();
    const trigger = f.button('管理 Catalog service 的模型');
    expect(trigger.hasAttribute('aria-expanded')).toBe(false);
    expect(trigger.querySelector('.connection-models-action')).toBeNull();
    expect(trigger.textContent).toContain('30 / 60 个模型已启用');
    expect(switches()).toHaveLength(0);
    const popup = await f.openModels('Catalog service');
    expect(switches()).toHaveLength(60);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    await f.search();
    const search = popup.querySelector('[aria-label="搜索 Catalog service 的模型"]');
    expect(popup.querySelector('[aria-label="筛选 Catalog service 的模型"]')).toBeNull();
    const viewport = popup.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"][aria-label="Catalog service 的模型列表"]',
    )!;
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(search?.getAttribute('type')).toBe('search');
    expect(f.dom.window.document.activeElement === search).toBe(true);
    const reads = f.calls.length;
    // JSDOM has no layout; retain a non-zero observed scroll position through the state transitions.
    await act(async () => {
      viewport.scrollTop = 1440;
      viewport.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: true }));
    });
    expect(viewport.scrollTop).toBe(1440);
    expect(f.calls).toHaveLength(reads);
    const route = f.toggle('route-059');
    const row = route.closest('label');
    expect(route.getAttribute('aria-checked') === 'true').toBe(false);
    await act(async () => {
      route.focus({ preventScroll: true });
      route.click();
    });
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toEqual([
      {
        method: 'settings.models.enabled',
        generation: 1,
        observationId: 41,
        modelId: 'route-059',
        enabled: true,
      },
    ]);
    expect(switches()).toHaveLength(60);
    expect(f.toggle('route-059') === route).toBe(true);
    expect(route.closest('label') === row).toBe(true);
    expect(route.getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.dom.window.document.activeElement === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(f.toggle('route-059').disabled).toBe(true);
    expect(f.element.querySelector('.settings-model-current')).toBeNull();
    expect(f.calls.some((input) => input.method === 'settings.models.lookup')).toBe(false);
    expect(f.element.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
    expect(f.element.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(1);
    expect(f.button('管理 Catalog service 的模型') === trigger).toBe(true);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(popup.querySelector('[data-slot="scroll-area-viewport"]') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(switches()).toHaveLength(60);
    expect(f.toggle('route-059') === route).toBe(true);
    expect(f.toggle('route-059').disabled).toBe(true);
    const notice = f.element.querySelector('[aria-label="待确认的模型更改"]')!;
    await act(async () => notice.querySelector<HTMLButtonElement>('button')!.click());
    expect(f.calls.filter((input) => input.method === 'settings.models.lookup')).toEqual([
      { method: 'settings.models.lookup', generation: 1, commandId: 'catalog-original' },
    ]);
    expect(f.calls.filter((input) => input.method === 'settings.models.enabled')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.models.read')).toHaveLength(2);
    expect(f.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(2);
    expect(popup.querySelector('[data-slot="scroll-area-viewport"]') === viewport).toBe(true);
    expect(viewport.scrollTop).toBe(1440);
    expect(switches()).toHaveLength(60);
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(f.toggle('route-059') === route).toBe(true);
    expect(f.toggle('route-059').getAttribute('aria-checked') === 'true').toBe(true);
    expect(f.toggle('route-059').disabled).toBe(false);
    expect(trigger.textContent).toContain('31 / 60 个模型已启用');
    expect(f.saved).toBe(1);
  } finally {
    await f.close();
  }
});
