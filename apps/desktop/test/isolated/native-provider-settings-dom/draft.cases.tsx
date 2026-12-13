import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../../src/native-bridge';
import { facts, fixture, NativeProviderSettings } from './fixture';

async function openDraft(f: ReturnType<typeof fixture>) {
  const requests: NativeRequest[] = [];
  let directory = Promise.withResolvers<NativeResult>();
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      requests.push(input);
      if (input.method === 'settings.providers.discover') {
        directory = Promise.withResolvers<NativeResult>();
        return directory.promise;
      }
      if (input.method === 'settings.providers.save')
        return {
          kind: 'settings.providers.submission',
          commandId: 'new-connection',
          storeId: facts.storeId,
          observationId: input.observationId,
          operation: input.operation,
          phase: 'applied',
        };
      return null;
    },
  };
  await act(async () =>
    f.root.render(
      <NativeProviderSettings
        bridge={bridge}
        generation={1}
        panelHost={f.panelHost}
        submissions={[]}
      />,
    ),
  );
  await f.click('新增提供商');
  return {
    requests,
    resolve: (modelNames: string[]) =>
      act(async () => directory.resolve({ kind: 'settings.providers.directory', modelNames })),
    fail: () =>
      act(async () =>
        directory.reject(Object.assign(Error(), { code: 'provider_discovery_auth_failed' })),
      ),
  };
}

export function registerDraftTests() {
  test('Add uses the provider model table and sends the final selection, windows and toggles in one create', async () => {
    const f = fixture();
    try {
      const { requests, resolve } = await openDraft(f);
      const content = f.panelHost;
      expect(content.textContent).not.toContain('连接设置');
      expect(content.querySelector('textarea')).toBeNull();
      expect(content.querySelector('.connection-models-toolbar')?.textContent).toContain(
        '0 / 0 已启用',
      );
      expect(f.field('搜索 OpenAI 的模型').getAttribute('placeholder')).toBe('搜索模型名称');
      expect(content.querySelector('.connection-models-columns')?.textContent).toContain(
        '上下文长度',
      );
      await f.edit('API key', 'fixture-key');
      await f.addModels('alpha\nbeta\nalpha\nwrong');
      expect(f.draftNames()).toEqual(['alpha', 'beta', 'wrong']);
      expect(f.dom.window.document.activeElement).toBe(f.button('添加模型'));
      expect(f.button('启用模型 alpha').getAttribute('aria-checked')).toBe('false');
      await f.click('启用模型 alpha');
      await f.edit('alpha 的上下文长度', '128K');
      await f.edit('beta 的上下文长度', '自定义…');
      await f.edit('自定义 beta 的上下文长度', '0');
      await f.click('确认 beta 的上下文长度');
      await f.click('保存提供商配置');
      expect(f.field('自定义 beta 的上下文长度').getAttribute('aria-invalid')).toBe('true');
      expect(requests).toEqual([]);
      await f.edit('自定义 beta 的上下文长度', '211111');
      await f.click('确认 beta 的上下文长度');
      await f.click('移除模型 wrong');
      await f.edit('搜索 OpenAI 的模型', 'BE');
      expect(f.draftNames()).toEqual(['beta']);
      await f.click('清空模型搜索');
      await f.click('更新模型列表');
      expect(f.button('更新模型列表').getAttribute('aria-busy')).toBe('true');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.draftNames()).toEqual(['alpha', 'beta']);
      await f.click('更新模型列表');
      await resolve(['beta', 'gamma', 'alpha', 'gamma']);
      expect(f.draftNames()).toEqual(['alpha', 'beta', 'gamma']);
      expect(f.button('启用模型 alpha').getAttribute('aria-checked')).toBe('true');
      expect(f.field('alpha 的上下文长度').textContent).toBe('128K');
      expect(f.field('beta 的上下文长度').getAttribute('title')).toBe('211,111 tokens');
      await f.click('启用模型 gamma');
      expect(content.querySelector('.connection-models-toolbar')?.textContent).toContain(
        '2 / 3 已启用',
      );
      expect(requests.map(({ method }) => method)).toEqual(['settings.providers.discover']);
      await f.click('保存提供商配置');
      expect(requests.filter(({ method }) => method === 'settings.providers.save')).toEqual([
        expect.objectContaining({
          secret: 'fixture-key',
          operation: expect.objectContaining({
            connectionId: null,
            modelNames: ['alpha', 'beta', 'gamma'],
            initialModelSettings: [
              { name: 'alpha', enabled: true, contextWindowTokens: 131072 },
              { name: 'beta', enabled: false, contextWindowTokens: 211111 },
              { name: 'gamma', enabled: true },
            ],
          }),
        }),
      ]);
      expect(requests.some(({ method }) => method.startsWith('settings.models.'))).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('An allowed preset can discover on save when its draft was never populated', async () => {
    const f = fixture();
    try {
      const { requests } = await openDraft(f);
      await f.edit('服务商预设', 'ollama');
      await f.click('添加模型');
      await f.edit('模型名称', 'discarded');
      await f.click('取消添加模型');
      expect(f.draftNames()).toEqual([]);
      expect(f.panelHost.textContent).toContain('留空时保存会查询');
      await f.click('保存提供商配置');
      expect(requests.filter((request) => request.method === 'settings.providers.save')).toEqual([
        expect.objectContaining({
          operation: expect.objectContaining({ provider: 'ollama', modelNames: [] }),
        }),
      ]);
      expect(requests.some(({ method }) => method === 'settings.providers.discover')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('New provider refresh can fail or be cancelled without committing credentials or replacing a changed draft', async () => {
    const f = fixture();
    try {
      const { requests, resolve, fail } = await openDraft(f);
      await f.click('更新模型列表');
      expect(f.dom.window.document.activeElement).toBe(f.field('API key'));
      expect(requests).toEqual([]);
      await f.edit('API key', 'fixture-key');
      await f.addModels('manual');
      await f.click('更新模型列表');
      await fail();
      expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toContain('检查 API key');
      expect(f.button('更新模型列表').getAttribute('aria-describedby')).toBe(
        f.panelHost.querySelector('[role="alert"]')!.id,
      );
      expect(f.draftNames()).toEqual(['manual']);
      expect(f.field('API key').value).toBe('fixture-key');
      await f.click('更新模型列表');
      expect(f.panelHost.querySelector('[role="alert"]')).toBeNull();
      await f.edit('服务商预设', 'deepseek');
      expect(requests.at(-1)).toMatchObject({ method: 'settings.providers.discover.cancel' });
      await resolve(['stale']);
      expect(f.draftNames()).toEqual([]);
      expect(f.field('API key').value).toBe('');
      await f.edit('API key', 'another-key');
      await f.addModels('remove-me');
      await f.click('移除模型 remove-me');
      await f.click('保存提供商配置');
      expect(f.dom.window.document.activeElement).toBe(f.field('模型名称'));
      expect(f.panelHost.querySelector('[role="alert"]')?.textContent).toContain(
        '请输入至少一个模型 ID',
      );
      await f.click('取消添加模型');
      await f.click('取消');
      expect(requests.some(({ method }) => method === 'settings.providers.save')).toBe(false);
      expect(f.panelHost.childElementCount).toBe(0);
    } finally {
      await f.close();
    }
  });
}
