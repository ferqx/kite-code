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
    expect(held).toBe(true);
    expect(f.button('更新模型列表').getAttribute('aria-busy')).toBe('true');
    expect(detail.textContent).toContain('正在读取模型');
    expect(detail.textContent).not.toContain('新增 1 个模型');
    expect(f.toggle('fresh')).toBeNull();
    await act(async () => slow.resolve());
    expect(detail.textContent).toContain('新增 1 个模型');
    expect(f.toggle('fresh').getAttribute('aria-checked')).toBe('false');
    await act(async () => f.toggle('fresh').click());
    expect(f.toggle('fresh').getAttribute('aria-checked')).toBe('true');
    expect(f.calls.find((input) => input.method === 'settings.models.enabled')).toMatchObject({
      observationId: 12,
      modelId: 'fresh',
      enabled: true,
    });
    expect(f.saved).toBe(2);
  } finally {
    slow.resolve();
    await f.close();
  }
});
