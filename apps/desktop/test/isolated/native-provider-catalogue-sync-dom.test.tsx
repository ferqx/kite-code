import { expect, test } from 'bun:test';
import { act } from 'react';
import { configuration, deferred, fixture } from './native-provider-model-settings-dom.fixture';

test('catalogue success waits for the matching model read, then the imported row can be enabled', async () => {
  const { providers, models } = configuration();
  const item = providers.providers[0]!.connections[1]!;
  const slow = deferred<void>();
  let imported = false;
  let held = false;
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') {
      if (imported && !held) {
        held = true;
        await slow.promise;
      }
      return structuredClone(models);
    }
    if (input.method === 'settings.providers.discover')
      return { kind: 'settings.providers.directory', modelNames: ['fresh-model'] };
    if (input.method === 'settings.providers.save') {
      imported = true;
      item.modelIds!.push('fresh');
      item.modelNames.push('fresh-model');
      models.models.push({
        ...models.models[1]!,
        id: 'fresh',
        model: 'fresh-model',
        enabled: false,
      });
      providers.observationId++;
      models.observationId++;
      return {
        kind: 'settings.providers.submission',
        commandId: 'refresh-fresh',
        storeId: 'store',
        observationId: input.observationId,
        phase: 'applied',
        operation: input.operation,
      };
    }
    if (input.method === 'settings.models.enabled') {
      models.models.find((model) => model.id === input.modelId)!.enabled = input.enabled;
      models.observationId++;
      return {
        kind: 'settings.models.submission',
        commandId: 'enable-fresh',
        storeId: 'store',
        scope: 'user',
        observationId: input.observationId,
        phase: 'applied',
        operation: { kind: 'enabled', modelId: input.modelId, enabled: input.enabled },
      };
    }
    return null;
  });
  try {
    await f.render();
    const detail = await f.openModels('Same service', 1);
    await f.click('更新模型列表');
    expect(held).toBe(false);
    expect(f.field('模型名称').value).toBe('fresh-model');
    const submit = f.click('保存提供商配置');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(held).toBe(true);
    expect(f.button('保存提供商配置').getAttribute('aria-busy')).toBe('true');
    expect(detail.querySelectorAll('.provider-model-add-row')).toHaveLength(1);
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.toggle('fresh')).toBeNull();
    slow.resolve();
    await submit;
    expect(f.toggle('fresh').getAttribute('aria-checked')).toBe('false');
    await act(async () => f.toggle('fresh').click());
    expect(f.toggle('fresh').getAttribute('aria-checked')).toBe('true');
    expect(f.calls.some((i) => i.method === 'settings.models.enabled')).toBe(false);
    expect(f.button('保存提供商配置').disabled).toBe(false);
    expect(f.saved).toBe(1);
  } finally {
    slow.resolve();
    await f.close();
  }
});

test('refresh leaves both ID and alias editable on imported and saved rows until cancelled', async () => {
  const { providers, models } = configuration();
  const f = fixture(async (input) => {
    if (input.method === 'settings.providers.read') return structuredClone(providers);
    if (input.method === 'settings.models.read') return structuredClone(models);
    if (input.method === 'settings.providers.discover')
      return {
        kind: 'settings.providers.directory',
        modelNames: ['fresh-1', 'fresh-2', 'fresh-3', 'same-model'],
      };
    return null;
  });
  try {
    await f.render();
    const page = await f.openModels('Same service', 1);
    await f.click('更新模型列表');
    expect(page.querySelectorAll('.provider-model-add-row')).toHaveLength(3);
    for (const row of page.querySelectorAll('.settings-model-option')) {
      expect(row.querySelectorAll('input')).toHaveLength(2);
    }
    await f.edit('编辑 same-model 的模型 ID', 'renamed');
    await f.edit('编辑 same-model 的别名', '常用');
    await f.edit('模型名称', 'first');
    await f.edit('编辑 first 的别名', '新模型');
    expect(f.field('编辑 same-model 的模型 ID').value).toBe('renamed');
    expect(f.field('编辑 first 的别名').value).toBe('新模型');
    await f.click('取消');
    expect(page.querySelectorAll('.provider-model-add-row')).toHaveLength(0);
    expect(f.field('编辑 same-model 的模型 ID').value).toBe('same-model');
    expect(f.calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});
