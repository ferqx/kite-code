import { expect, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeBridge,
  NativeProviderSubmission,
  NativeRequest,
} from '../../../src/native-bridge';
import { facts, fixture, NativeProviderSettings, unknownDeletionFixture } from './fixture';

export function registerDeletionTests() {
  for (const impact of ['default', 'schedule', 'both'] as const) {
    test(`Deletion shows a Toast after a native confirmation blocks a ${impact} reference`, async () => {
      const f = fixture(),
        state = structuredClone(facts),
        calls: NativeRequest[] = [];
      const connection = state.providers[2]!.connections[0]!;
      connection.name = '生产服务';
      connection.modelNames = ['model-a', 'model-b'];
      connection.modelIds = ['private-model-a', 'private-model-b'];
      if (impact !== 'schedule') connection.defaultModelIds = ['private-model-a'];
      if (impact !== 'default') connection.scheduledTaskNames = ['每日报告', '每周总结'];
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          calls.push(input);
          if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
          return input.method === 'settings.providers.read' ? structuredClone(state) : null;
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeProviderSettings
              panelHost={f.panelHost}
              bridge={bridge}
              generation={1}
              submissions={[]}
            />,
          ),
        );
        const origin = f.button('删除 生产服务');
        await f.click('删除 生产服务');
        expect(f.toast()).toBeNull();
        await f.decideRemoval(
          true,
          impact === 'schedule'
            ? 'provider_scheduled_model_in_use'
            : 'provider_default_model_in_use',
        );
        expect(f.toast()?.textContent).toContain(
          impact === 'schedule' ? '仍有定时任务使用此连接' : '请先在配置文件中改用其他默认模型',
        );
        expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
        expect(f.dom.window.document.activeElement).toBe(origin);
        expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
      } finally {
        await f.close();
      }
    });
  }

  test('Delete requires explicit confirmation, submits once without secret, refreshes list and focuses Add', async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    Object.assign(state.providers[2]!.connections[0]!, {
      name: '可删除服务',
      defaultModelIds: ['model-a'],
      roleModelIds: ['model-a'],
      scheduledTaskNames: ['每日报告'],
    });
    let release!: () => void;
    let applied = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        if (input.method === 'settings.providers.read') return structuredClone(state);
        if (input.method === 'settings.providers.save') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          state.providers[2]!.connections = state.providers[2]!.connections.filter(
            (entry) => entry.id !== input.operation.connectionId,
          );
          return {
            kind: 'settings.providers.submission',
            commandId: 'remove-once',
            storeId: 'store',
            observationId: 7,
            operation: input.operation,
            phase: 'applied',
            configurationState: 'published',
          };
        }
        return null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
            onSaved={() => {
              applied++;
            }}
          />,
        ),
      );
      await f.click('删除 可删除服务');
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      expect(f.field('API key')).toBeNull();
      expect(f.panelHost.querySelector('form')).toBeNull();
      expect(f.main.querySelector('[role="alertdialog"]')).toBeNull();
      await f.decideRemoval(false);
      expect(f.dom.window.document.activeElement).toBe(f.button('删除 可删除服务'));
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      await f.click('删除 可删除服务');
      await f.click('删除 可删除服务');
      expect(
        calls.filter((call) => call.method === 'settings.providers.remove.confirm'),
      ).toHaveLength(2);
      await f.decideRemoval(true);
      expect(calls.filter((call) => call.method === 'settings.providers.save')).toEqual([
        {
          method: 'settings.providers.save',
          generation: 1,
          observationId: 7,
          operation: {
            kind: 'remove',
            provider: 'compatible',
            connectionId: 'one',
            protocol: 'chat-completions',
            baseURL: 'https://one.invalid/v1',
            modelNames: [],
            credential: 'none',
          },
        },
      ]);
      expect(f.button('删除 可删除服务').getAttribute('aria-busy')).toBe('true');
      expect(
        f.button('删除 可删除服务').querySelector('[data-button-spinner][data-active]'),
      ).not.toBeNull();
      await act(async () => release());
      expect(applied).toBe(1);
      expect(f.panelHost.childElementCount).toBe(0);
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
      expect(f.main.querySelector('[aria-label="提供商列表"]')!.textContent).not.toContain(
        '可删除服务',
      );
      expect(f.main.textContent).not.toContain('已删除提供商。');
      expect(f.main.textContent).not.toContain('连接及其模型配置已删除，凭证库中的密钥保留。');
      expect(f.dom.window.document.activeElement === f.button('新增提供商')).toBe(true);
      expect(calls.filter((call) => call.method === 'settings.providers.read')).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  for (const outcome of ['failed', 'unknown'] as const) {
    test(`Delete ${outcome} uses a Toast and never chooses a fallback`, async () => {
      const f = fixture(),
        calls: NativeRequest[] = [];
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
          calls.push(input);
          if (input.method === 'settings.providers.read') return structuredClone(facts);
          if (input.method === 'settings.providers.save')
            return {
              kind: 'settings.providers.submission',
              commandId: 'remove-outcome',
              storeId: 'store',
              observationId: 7,
              operation: input.operation,
              phase: outcome,
              ...(outcome === 'failed' ? { error: 'configuration_conflict' } : {}),
            };
          return null;
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeProviderSettings
              panelHost={f.panelHost}
              bridge={bridge}
              generation={1}
              submissions={[]}
            />,
          ),
        );
        await f.click('删除 OpenAI-compatible 1');
        await f.decideRemoval(true);
        expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
        expect(f.toast()?.textContent).toContain(
          outcome === 'failed' ? '删除未能完成，请检查当前配置后重试。' : '删除结果未确认',
        );
        expect(calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
        expect(calls.every((call) => call.method.startsWith('settings.providers.'))).toBe(true);
      } finally {
        await f.close();
      }
    });
  }

  for (const outcome of ['applied', 'failed', 'unknown', 'throw'] as const) {
    test(`Late delete ${outcome} cannot close or overwrite a newer instance editor`, async () => {
      const f = fixture();
      let release!: () => void;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
          if (input.method === 'settings.providers.read') return structuredClone(facts);
          if (input.method === 'settings.providers.save') {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            if (outcome === 'throw') throw Error('late_delete_failed');
            return {
              kind: 'settings.providers.submission',
              commandId: 'late-delete',
              storeId: 'store',
              observationId: 7,
              operation: input.operation,
              phase: outcome,
              ...(outcome === 'failed' ? { error: 'late_delete_failed' } : {}),
            };
          }
          return null;
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeProviderSettings
              panelHost={f.panelHost}
              bridge={bridge}
              generation={1}
              submissions={[]}
            />,
          ),
        );
        await f.click('删除 OpenAI-compatible 1');
        await f.decideRemoval(true);
        await f.click('编辑 OpenAI-compatible 2');
        await act(async () => release());
        expect(f.panelHost.querySelector('form')!.getAttribute('aria-label')).toBe(
          'OpenAI-compatible 2 配置',
        );
        expect(f.field('提供商名称').value).toBe('OpenAI-compatible 2');
        expect(f.field('服务地址').value).toBe('https://two.invalid/v1');
        expect(f.panelHost.textContent).not.toContain('late_delete_failed');
        expect(f.panelHost.textContent).not.toContain('late-delete');
        expect(f.panelHost.textContent).not.toContain('已删除提供商');
        // A lost RPC result also protects later editors until its original intent is identified.
        expect(f.button('保存提供商配置').disabled).toBe(
          outcome === 'unknown' || outcome === 'throw',
        );
      } finally {
        await f.close();
      }
    });
  }

  test('Refresh removing an edited instance cannot turn stale form into a new writable connection', async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return input.method === 'settings.providers.read' ? structuredClone(state) : null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('编辑 OpenAI-compatible 1');
      state.providers[2]!.connections.shift();
      await f.click('刷新提供商配置');
      expect(f.panelHost.textContent).toContain('此提供商已不在最新配置中');
      expect(f.panelHost.querySelector('form')).toBeNull();
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      await f.click('返回列表');
      expect(f.panelHost.childElementCount).toBe(0);
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const dismissal of ['close', 'unmount', 'generation'] as const) {
    test(`An in-flight delete after ${dismissal} cannot reopen a dismissed rail or notify a replaced view`, async () => {
      const f = fixture();
      let release!: () => void;
      let applied = 0;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
          if (input.method === 'settings.providers.read') return structuredClone(facts);
          if (input.method === 'settings.providers.save') {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return {
              kind: 'settings.providers.submission',
              commandId: 'dismissed-delete',
              storeId: 'store',
              observationId: 7,
              operation: input.operation,
              phase: 'applied',
            };
          }
          return null;
        },
      };
      const editorControl = { current: null as { close: () => void } | null };
      const render = (generation: number) =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={generation}
            submissions={[]}
            onSaved={() => {
              applied++;
            }}
            editorControl={editorControl}
          />,
        );
      try {
        await act(async () => render(1));
        await f.click('删除 OpenAI-compatible 1');
        await f.decideRemoval(true);
        if (dismissal === 'close') {
          expect(editorControl.current).toBeNull();
          await f.click('编辑 OpenAI-compatible 2');
          await act(async () => editorControl.current?.close());
        } else if (dismissal === 'unmount') await act(async () => f.root.unmount());
        else await act(async () => render(2));
        await act(async () => release());
        expect(f.panelHost.childElementCount).toBe(0);
        expect(applied).toBe(dismissal === 'close' ? 1 : 0);
        expect(f.main.textContent).not.toContain('dismissed-delete');
        expect(f.main.textContent).not.toContain('已删除提供商。');
      } finally {
        await f.close();
      }
    });
  }

  test('Repeated Add submission is synchronously blocked while its original request is pending', async () => {
    const f = fixture(),
      calls: NativeRequest[] = [];
    let release!: () => void;
    let submitting!: NativeProviderSubmission;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        if (input.method === 'settings.providers.read') return structuredClone(facts);
        if (input.method === 'settings.providers.save') {
          submitting = {
            kind: 'settings.providers.submission',
            commandId: 'duplicate-add',
            storeId: 'store',
            observationId: input.observationId,
            operation: input.operation,
            phase: 'submitting',
          };
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return {
            ...submitting,
            phase: 'failed',
            error: 'configuration_conflict',
          };
        }
        return null;
      },
    };
    const render = (submissions: NativeProviderSubmission[] = []) =>
      f.root.render(
        <NativeProviderSettings
          panelHost={f.panelHost}
          bridge={bridge}
          generation={1}
          submissions={submissions}
        />,
      );
    try {
      await act(async () => render());
      await f.addPreset('Ollama');
      await f.addModels('fixture-model');
      await act(async () => {
        f.button('保存提供商配置').click();
        f.button('保存提供商配置').click();
      });
      expect(calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      await act(async () => render([submitting]));
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.button('保存提供商配置').getAttribute('aria-busy')).toBe('true');
      expect(
        f.button('保存提供商配置').querySelector('[data-button-spinner][data-active]'),
      ).not.toBeNull();
      expect(f.panelHost.querySelectorAll('.provider-notice')).toHaveLength(0);
      expect(f.toast()?.textContent).toBeUndefined();
      await act(async () => release());
      expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
      expect(
        f.button('保存提供商配置').querySelector('[data-button-spinner][data-active]'),
      ).toBeNull();
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.draftNames()).toEqual(['fixture-model']);
    } finally {
      await f.close();
    }
  });

  test('Refreshing an externally changed endpoint preserves the draft but cannot rebase it onto a newer write observation', async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        if (input.method === 'settings.providers.read') return structuredClone(state);
        if (input.method === 'settings.providers.save')
          return {
            kind: 'settings.providers.submission',
            commandId: 'safe-refresh',
            storeId: 'store',
            observationId: input.observationId,
            operation: input.operation,
            phase: 'failed',
            error: 'test_only_no_effect',
          };
        return null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'My label');
      await f.edit('模型名称', 'my-unsaved-model');
      state.observationId = 8;
      state.providers[2]!.connections[0]!.baseURL = 'https://externally-updated.invalid/v1';
      await f.click('刷新提供商配置');
      expect(f.field('提供商名称').value).toBe('My label');
      expect(f.field('模型名称').value).toBe('my-unsaved-model');
      expect(f.field('服务地址').value).toBe('https://one.invalid/v1');
      expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
      expect(f.panelHost.textContent).toContain('请从列表重新打开此提供商');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await act(async () => {
        f.panelHost
          .querySelector('form')!
          .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      await f.click('编辑 OpenAI-compatible 1');
      expect(f.field('服务地址').value).toBe('https://externally-updated.invalid/v1');
      expect(f.field('提供商名称').value).toBe('OpenAI-compatible 1');
      expect(f.field('模型名称').value).toBe('remote-one');
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.panelHost.textContent).not.toContain('已重新读取配置');
      await f.click('保存提供商配置');
      const saves = calls.filter((call) => call.method === 'settings.providers.save');
      expect(saves).toHaveLength(1);
      expect(saves[0]!.observationId).toBe(8);
      expect(saves[0]!.operation.baseURL).toBe('https://externally-updated.invalid/v1');
    } finally {
      await f.close();
    }
  });

  for (const changed of [
    'name',
    'protocol',
    'models',
    'modelIds',
    'credential',
    'default',
  ] as const) {
    test(`A changed ${changed} snapshot blocks an initialized draft until explicit reopening`, async () => {
      const f = fixture(),
        state = structuredClone(facts),
        calls: NativeRequest[] = [];
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (input) => {
          calls.push(input);
          return input.method === 'settings.providers.read' ? structuredClone(state) : null;
        },
      };
      try {
        await act(async () =>
          f.root.render(
            <NativeProviderSettings
              panelHost={f.panelHost}
              bridge={bridge}
              generation={1}
              submissions={[]}
            />,
          ),
        );
        await f.click('编辑 OpenAI-compatible 1');
        await f.edit('提供商名称', 'unsaved-label');
        const connection = state.providers[2]!.connections[0]!;
        state.observationId++;
        if (changed === 'name') connection.name = 'external-label';
        if (changed === 'protocol') connection.protocol = 'responses';
        if (changed === 'models') connection.modelNames = ['external-model'];
        if (changed === 'modelIds') connection.modelIds = ['external-model-id'];
        if (changed === 'credential') connection.hasCredential = false;
        if (changed === 'default') connection.defaultModelIds = ['new-default-model-id'];
        await f.click('刷新提供商配置');
        expect(f.field('提供商名称').value).toBe('unsaved-label');
        expect(f.button('保存提供商配置').disabled).toBe(true);
        expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
        await f.click('保存提供商配置');
        expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
        await f.click(`编辑 ${connection.name ?? 'OpenAI-compatible 1'}`);
        expect(f.button('保存提供商配置').disabled).toBe(false);
        expect(f.panelHost.textContent).not.toContain('已重新读取配置');
      } finally {
        await f.close();
      }
    });
  }

  test('Every new observation locks existing drafts even when credentials and public facts look unchanged; Add remains independent', async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        return input.method === 'settings.providers.read' ? structuredClone(state) : null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'unsaved-name');
      await f.edit('服务地址', 'https://draft-endpoint.invalid/v1');
      // A credential reference can change in the host without changing hasCredential or any public field.
      state.observationId++;
      await f.click('刷新提供商配置');
      expect(f.field('提供商名称').value).toBe('unsaved-name');
      expect(f.field('服务地址').value).toBe('https://draft-endpoint.invalid/v1');
      expect(f.field('凭据处理').textContent).toBe('保留已保存凭据');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.panelHost.textContent).toContain('已重新读取配置，当前草稿已保留');
      await act(async () => {
        f.panelHost
          .querySelector('form')!
          .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
      await f.click('编辑 OpenAI-compatible 1');
      expect(f.field('服务地址').value).toBe('https://one.invalid/v1');
      expect(f.button('保存提供商配置').disabled).toBe(false);
      await f.addPreset('OpenAI');
      await f.edit('提供商名称', 'new-connection');
      await f.edit('API key', 'explicit-new-secret');
      state.observationId++;
      await f.click('刷新提供商配置');
      expect(f.field('提供商名称').value).toBe('new-connection');
      expect(f.field('API key').value).toBe('explicit-new-secret');
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.panelHost.textContent).not.toContain('已重新读取配置');
    } finally {
      await f.close();
    }
  });

  test('A refreshed deletion confirmation requires a new native decision after the observation changes', async () => {
    const f = fixture(),
      state = structuredClone(facts),
      calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (input) => {
        calls.push(input);
        if (input.method === 'settings.providers.remove.confirm') return f.requestRemoval();
        return input.method === 'settings.providers.read' ? structuredClone(state) : null;
      },
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeProviderSettings
            panelHost={f.panelHost}
            bridge={bridge}
            generation={1}
            submissions={[]}
          />,
        ),
      );
      await f.click('删除 OpenAI-compatible 1');
      state.observationId++;
      await f.click('刷新提供商配置');
      await f.decideRemoval(true);
      expect(f.toast()?.textContent).toContain('配置已更新，请重新确认删除。');
      await f.click('删除 OpenAI-compatible 1');
      expect(
        calls.filter((call) => call.method === 'settings.providers.remove.confirm').at(-1),
      ).toMatchObject({ observationId: state.observationId });
      await f.decideRemoval(false);
      expect(calls.some((call) => call.method === 'settings.providers.save')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('Original unknown deletion confirmed by Main refreshes facts, closes its panel and never submits twice', async () => {
    const f = unknownDeletionFixture();
    try {
      await f.render();
      await f.remove();
      await f.click('查看结果');
      expect(f.manager.submissions[0]!.phase).toBe('applied');
      expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
      expect(f.main.textContent).not.toContain('Deleted connection');
      expect(f.panelHost.childElementCount).toBe(0);
      expect(f.button('确认删除提供商')).toBeUndefined();
      expect(f.button('查看结果')).toBeUndefined();
      expect(f.dom.window.document.activeElement).toBe(f.button('新增提供商'));
    } finally {
      await f.close();
    }
  });

  test('Confirmed unknown deletion keeps a refresh failure read-only and allows an explicit reread without another POST', async () => {
    let fail = true;
    const f = unknownDeletionFixture({
      beforeReread: async () => {
        if (fail) throw Error('configuration_unavailable');
      },
    });
    try {
      await f.render();
      await f.remove();
      await f.click('查看结果');
      expect(f.manager.submissions[0]!.phase).toBe('applied');
      expect(f.toast()?.textContent).toContain(
        '已删除，但无法刷新配置。请查看当前状态，不要重复提交。',
      );
      expect(f.button('删除 Deleted connection').getAttribute('aria-disabled')).toBe('true');
      await f.click('删除 Deleted connection');
      fail = false;
      await f.click('刷新提供商配置');
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
      expect(f.counts()).toEqual({ reads: 3, posts: 1, saved: 1 });
    } finally {
      await f.close();
    }
  });

  for (const stage of ['lookup', 'after-lookup read'] as const) {
    for (const next of [
      'same instance',
      'other instance',
      'close',
      'generation',
      'unmount',
    ] as const) {
      test(`Original deletion ${stage} cannot close, overwrite or refocus a later ${next}`, async () => {
        let release!: () => void;
        let pending = true;
        const wait = () => {
          if (!pending) return Promise.resolve();
          pending = false;
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        };
        const f = unknownDeletionFixture(
          stage === 'lookup' ? { beforeLookup: wait } : { beforeReread: wait },
        );
        try {
          await f.render();
          await f.remove();
          await f.click('查看结果');
          expect(f.counts().reads).toBe(stage === 'lookup' ? 1 : 2);
          if (next === 'unmount') await act(async () => f.root.render(null));
          else if (next === 'generation') await f.render(2);
          else if (next === 'close') await f.dismissRemoval();
          else {
            await f.dismissRemoval();
            await f.click(
              `编辑 ${next === 'same instance' ? 'Deleted connection' : 'Other connection'}`,
            );
            await f.edit('提供商名称', 'Keep this newer draft');
          }
          if (next === 'same instance' && stage === 'after-lookup read') f.button('关闭').focus();
          const focus = f.dom.window.document.activeElement;
          await act(async () => release());
          expect(f.manager.submissions[0]!.phase).toBe('applied');
          expect(f.counts().posts).toBe(1);
          if (next === 'same instance' && stage === 'after-lookup read') {
            expect(f.panelHost.querySelector('form')?.getAttribute('aria-label')).toBe(
              'Deleted connection 配置',
            );
            expect(f.button('保存提供商配置').disabled).toBe(true);
          } else if (next === 'same instance' || next === 'other instance') {
            expect(f.field('提供商名称').value).toBe('Keep this newer draft');
            expect(f.panelHost.querySelector('form')).not.toBeNull();
            expect(f.panelHost.textContent).not.toContain('已删除提供商。');
          } else expect(f.panelHost.childElementCount).toBe(0);
          expect(f.dom.window.document.activeElement).toBe(focus);
        } finally {
          await f.close();
        }
      });
    }
  }

  test('Querying an original deletion from another instance refreshes the list without closing that editor', async () => {
    const f = unknownDeletionFixture();
    try {
      await f.render();
      await f.remove();
      await f.dismissRemoval();
      await f.click('编辑 Other connection');
      await f.edit('提供商名称', 'Keep other draft');
      await f.click('查看结果');
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
      expect(f.field('提供商名称').value).toBe('Keep other draft');
      expect(f.panelHost.querySelector('form')).not.toBeNull();
      expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    } finally {
      await f.close();
    }
  });

  test('Querying an unknown deletion from the closed list refreshes it without reopening an editor', async () => {
    const f = unknownDeletionFixture();
    try {
      await f.render();
      await f.remove();
      await f.dismissRemoval();
      await f.click('查看结果');
      expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
      expect(f.panelHost.childElementCount).toBe(0);
      expect(f.main.textContent).not.toContain('已删除提供商。');
      expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    } finally {
      await f.close();
    }
  });
}
