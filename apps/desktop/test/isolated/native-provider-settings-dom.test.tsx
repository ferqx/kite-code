import { expect, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeBridge,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeSelection,
} from '../../src/native-bridge';
import { registerConnectionsTests } from './native-provider-settings-dom/connections.cases';
import { registerDeletionTests } from './native-provider-settings-dom/deletion.cases';
import { registerDraftTests } from './native-provider-settings-dom/draft.cases';
import {
  facts,
  fixture,
  NativeProviderSettings,
  providerRecoveryClock,
  recoveryProvider,
  unknownDeletionFixture,
} from './native-provider-settings-dom/fixture';

registerConnectionsTests();
registerDraftTests();
registerDeletionTests();

test('Provider recovery backs off one GET at a time, preserves the visible error during retry and clears it only after fresh facts', async () => {
  const clock = providerRecoveryClock();
  let reads = 0,
    reject!: (cause: unknown) => void;
  const held = new Promise<NativeProviderSettingsFacts>((_resolve, fail) => {
    reject = fail;
  });
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    if (++reads === 1) throw Error('network_unavailable');
    if (reads === 2) return held;
    return { ...facts, observationId: 8 };
  });
  try {
    await f.render();
    expect(clock.delays).toEqual([250]);
    const readAlert = () => f.main.querySelector('[role="alert"]')?.textContent;
    expect(f.toast()).toBeNull();
    expect(readAlert()).toContain('暂时无法读取提供商配置');
    const error = readAlert();
    await clock.fire();
    expect(clock.delays).toEqual([]);
    expect(reads).toBe(2);
    expect(readAlert()).toBe(error);
    await f.render();
    expect(reads).toBe(2);
    await act(async () => reject(Error('network_unavailable')));
    expect(clock.delays).toEqual([1000]);
    await clock.fire();
    expect(reads).toBe(3);
    expect(f.main.querySelector('[role="alert"]')).toBeNull();
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(2);
    expect(f.recovered).toBe(1);
    expect(f.saved).toBe(0);
    expect(clock.delays).toEqual([]);
    expect(f.calls.every((input) => input.method === 'settings.providers.read')).toBe(true);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider diagnostic recovery caps polling while accurate readonly and authority failures never manufacture write eligibility', async () => {
  const clock = providerRecoveryClock();
  let fixed = false,
    reads = 0;
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    reads++;
    return fixed
      ? { ...facts, observationId: 9 }
      : { ...facts, canWrite: false, errors: ['invalid_jsonc'] };
  });
  try {
    await f.render();
    for (const delay of [250, 1000, 3000, 10000, 10000]) {
      expect(clock.delays).toEqual([delay]);
      await clock.fire();
      expect(f.main.textContent).toContain('提供商配置不可用，请检查配置后重新打开设置。');
      expect(f.main.textContent).not.toContain('invalid_jsonc');
      expect(f.recovered).toBe(0);
    }
    fixed = true;
    await clock.fire();
    expect(reads).toBe(7);
    expect(f.recovered).toBe(1);
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
  for (const result of [
    'readonly',
    'configuration_storage_unavailable',
    'capability_unavailable',
    'permission_denied',
    'authorization_denied',
    'connection_not_admitted',
    'connection_identity_mismatch',
    'connection_superseded',
  ]) {
    const timer = providerRecoveryClock();
    const page = recoveryProvider(async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (result !== 'readonly') throw Error(result);
      return { ...facts, canWrite: false };
    });
    try {
      await page.render();
      expect(timer.delays).toEqual([]);
      expect(page.calls).toHaveLength(1);
      if (result === 'readonly') {
        await page.click('编辑 OpenAI-compatible 1');
        expect(page.button('保存提供商配置').disabled).toBe(true);
      } else expect(page.main.querySelectorAll('.provider-instance')).toHaveLength(0);
      expect(page.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(
        0,
      );
    } finally {
      await page.close();
      timer.close();
    }
  }
});

for (const terminal of ['applied', 'failed'] as const) {
  test(`cold Provider ${terminal} is automatically checked only by original ID and fresh GET without closing or rebasing a newer editor`, async () => {
    const clock = providerRecoveryClock();
    const original: NativeProviderSubmission = {
      kind: 'settings.providers.submission',
      commandId: 'cold-original',
      storeId: 'store',
      observationId: 4,
      operation: {
        kind: 'upsert',
        provider: 'compatible',
        connectionId: 'one',
        baseURL: 'https://one.invalid/v1',
        modelNames: ['remote-one'],
        credential: 'keep',
      },
      phase: 'unknown',
    };
    let reads = 0,
      lookups = 0;
    const f = recoveryProvider(
      async (input) => {
        if (input.method === 'settings.providers.read') {
          reads++;
          // Peer observations expire when the original receipt settles, before
          // this directory reread can finish (or fail).
          if (reads > 1) expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
          return { ...facts, observationId: reads === 1 ? 7 : 8 };
        }
        if (input.method === 'settings.providers.lookup') {
          lookups++;
          expect(input.commandId).toBe('cold-original');
          return {
            ...original,
            phase: terminal,
            ...(terminal === 'failed' ? { error: 'configuration_conflict' } : {}),
          };
        }
        return null;
      },
      [original, { ...original, commandId: 'foreign', storeId: 'foreign' }],
    );
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Keep newer draft');
      await f.edit('凭据处理', 'replace');
      await f.edit('API key', 'never-resubmit-this');
      const form = f.panelHost.querySelector('form');
      const focus = f.field('提供商名称');
      focus.focus();
      expect(clock.delays).toEqual([250]);
      await clock.fire();
      expect(lookups).toBe(1);
      expect(reads).toBe(2);
      expect(f.panelHost.querySelector('form') === form).toBe(true);
      expect(f.field('提供商名称').value).toBe('Keep newer draft');
      expect(f.field('API key').value).toBe('never-resubmit-this');
      expect(f.dom.window.document.activeElement === focus).toBe(true);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.panelHost.textContent).toContain('当前草稿已保留');
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
      expect(f.recovered).toBe(terminal === 'failed' ? 1 : 0);
      expect(clock.delays).toEqual([]);
      expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(0);
      await f.render();
      expect(lookups).toBe(1);
      expect(f.saved).toBe(terminal === 'applied' ? 1 : 0);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

test('a rejected Provider save recovers fresh facts without replay, changing its old draft basis or emitting saved', async () => {
  const clock = providerRecoveryClock();
  let reads = 0;
  const f = recoveryProvider(async (input) => {
    if (input.method === 'settings.providers.read')
      return { ...facts, observationId: ++reads === 1 ? 7 : 8 };
    if (input.method === 'settings.providers.save')
      return {
        kind: 'settings.providers.submission',
        commandId: 'failed-once',
        storeId: 'store',
        observationId: input.observationId,
        operation: input.operation,
        phase: 'failed',
        error: 'configuration_conflict',
      };
    return null;
  });
  try {
    await f.render();
    await f.click('编辑 OpenAI-compatible 1');
    await f.edit('提供商名称', 'Keep failed draft');
    await f.click('保存提供商配置');
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.toast()?.textContent).toContain('保存未能完成，请检查当前配置后重试。');
    expect(f.toast()?.textContent).not.toContain('configuration_conflict');
    await clock.fire();
    expect(f.saved).toBe(0);
    expect(f.recovered).toBe(1);
    expect(f.button('保存提供商配置').disabled).toBe(true);
    expect(f.field('提供商名称').value).toBe('Keep failed draft');
    expect(f.panelHost.textContent).toContain('当前草稿已保留');
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(1);
    await f.click('关闭');
    await f.click('编辑 OpenAI-compatible 1');
    expect(f.button('保存提供商配置').disabled).toBe(false);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider automatic work is cancelled across scope changes and unmount, including a delayed retry response', async () => {
  const clock = providerRecoveryClock();
  let reads = 0,
    resolve!: (value: NativeProviderSettingsFacts) => void;
  const late = new Promise<NativeProviderSettingsFacts>((done) => {
    resolve = done;
  });
  const changed = { ...structuredClone(facts), observationId: 20, storeId: 'other' };
  changed.providers[2]!.connections = [
    { ...changed.providers[2]!.connections[0]!, name: 'Other store source' },
  ];
  const f = recoveryProvider(async (input) => {
    if (input.method !== 'settings.providers.read') return null;
    if (++reads === 1) throw Error('network_unavailable');
    return reads === 2 ? late : changed;
  });
  try {
    await f.render();
    await clock.fire();
    await f.render({
      storeId: 'other',
      session: { id: 'other' },
      viewSelection: 2,
    } as NativeSelection);
    expect(f.main.textContent).toContain('Other store source');
    await act(async () => resolve(facts));
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.main.textContent).toContain('Other store source');
    expect(f.recovered).toBe(0);
    expect(clock.delays).toEqual([]);
    expect(reads).toBe(3);
  } finally {
    await f.close();
    clock.close();
  }
  const timer = providerRecoveryClock();
  const page = recoveryProvider(async () => {
    throw Error('network_unavailable');
  });
  try {
    await page.render();
    expect(timer.delays).toEqual([250]);
    await act(async () => page.root.render(null));
    expect(timer.delays).toEqual([]);
    expect(page.calls.filter((input) => input.method === 'settings.providers.read')).toHaveLength(
      1,
    );
  } finally {
    await page.close();
    timer.close();
  }
});

test('automatic original-ID lookup settles the actual Main unknown deletion without redoing any mutation or closing its panel', async () => {
  const clock = providerRecoveryClock();
  const f = unknownDeletionFixture();
  try {
    await f.render();
    await f.remove();
    const original = f.manager.submissions[0]!.commandId;
    expect(clock.delays).toEqual([250]);
    await clock.fire();
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    expect(f.calls.filter((input) => input.method === 'settings.providers.lookup')).toEqual([
      { method: 'settings.providers.lookup', generation: 1, commandId: original },
    ]);
    expect(f.main.querySelectorAll('.provider-instance')).toHaveLength(1);
    expect(f.button('删除 Deleted connection')).toBeUndefined();
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
});

test('a lost Provider RPC result with no watcher discovers only its actual Main intent and looks up its original ID without replay', async () => {
  const clock = providerRecoveryClock();
  const f = unknownDeletionFixture({ dropSubmitReply: true });
  try {
    await f.render();
    await f.remove();
    const original = f.manager.submissions[0]!;
    expect(f.calls.some((call) => call.method === 'settings.providers.lookup')).toBe(false);
    expect(f.button('删除 Deleted connection').getAttribute('aria-disabled')).toBe('true');
    await clock.fire();
    expect(f.calls.filter((call) => call.method === 'state')).toEqual([
      { method: 'state', generation: 1 },
    ]);
    expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
      { method: 'settings.providers.lookup', generation: 1, commandId: original.commandId },
    ]);
    expect(f.counts()).toEqual({ reads: 2, posts: 1, saved: 1 });
    expect(f.manager.submissions[0]!.phase).toBe('applied');
    expect(f.button('删除 Deleted connection')).toBeUndefined();
    expect(clock.delays).toEqual([]);
  } finally {
    await f.close();
    clock.close();
  }
});

for (const mismatch of [
  'absent',
  'foreign',
  'operation',
  'observation',
  'no-id',
  'ambiguous',
] as const) {
  test(`a lost Provider RPC cannot unlock from a fresh ordinary GET or a ${mismatch} state record`, async () => {
    const clock = providerRecoveryClock();
    let sent: NativeProviderSubmission | undefined;
    let reads = 0;
    const f = recoveryProvider(async (input) => {
      if (input.method === 'settings.providers.read') {
        reads++;
        return structuredClone(facts);
      }
      if (input.method === 'settings.providers.save') {
        sent = {
          kind: 'settings.providers.submission',
          commandId: 'actual-original',
          storeId: 'store',
          observationId: input.observationId,
          operation: structuredClone(input.operation),
          phase: 'applied',
        };
        throw Error('network_outcome_unknown');
      }
      if (input.method === 'state') {
        const entry = structuredClone(sent!);
        if (mismatch === 'foreign') entry.storeId = 'other-store';
        if (mismatch === 'operation') entry.operation.credential = 'none';
        if (mismatch === 'observation') entry.observationId++;
        if (mismatch === 'no-id') entry.commandId = '';
        return {
          generation: 1,
          directory: { storeId: 'store', workspaces: [], sessions: [] },
          creationSubmissions: [],
          inputSubmissions: [],
          permissionSubmissions: [],
          interactionSubmissions: [],
          providerSettingsSubmissions:
            mismatch === 'absent'
              ? []
              : mismatch === 'ambiguous'
                ? [entry, { ...entry, commandId: 'other-original' }]
                : [entry],
        };
      }
      return null;
    });
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Unconfirmed original');
      await f.click('保存提供商配置');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await f.click('刷新提供商配置');
      expect(reads).toBe(2);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.toast()?.textContent).toContain('结果未确认');
      await clock.fire();
      expect(reads).toBe(2);
      expect(f.calls.filter((call) => call.method === 'state')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      expect(f.saved).toBe(0);
      expect(f.recovered).toBe(0);
      expect(clock.delays).toEqual([1000]);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

for (const code of ['configuration_observation_changed', 'native_settings_not_dispatched']) {
  test(`a definite pre-dispatch rejection (${code}) recovers by ordinary GET without waiting for an intent that was never created`, async () => {
    const clock = providerRecoveryClock();
    let reads = 0;
    const f = recoveryProvider(async (input) => {
      if (input.method === 'settings.providers.read')
        return { ...facts, observationId: ++reads === 1 ? 7 : 8 };
      if (input.method === 'settings.providers.save') throw Object.assign(Error(code), { code });
      return null;
    });
    try {
      await f.render();
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Original stale draft');
      await f.click('保存提供商配置');
      await clock.fire();
      expect(reads).toBe(2);
      expect(f.calls.filter((call) => call.method === 'state')).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toHaveLength(0);
      expect(f.recovered).toBe(1);
      expect(f.saved).toBe(0);
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await f.click('关闭');
      await f.click('编辑 OpenAI-compatible 1');
      expect(f.button('保存提供商配置').disabled).toBe(false);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
    } finally {
      await f.close();
      clock.close();
    }
  });
}

for (const [closeBeforeReply, remountTransport] of [
  [false, false],
  [true, false],
  [true, true],
] as const) {
  test(`a Provider RPC with no watcher retains only its original correlation across settings close ${closeBeforeReply ? 'before' : 'after'} the lost reply${remountTransport ? ' with a new instance-bound relay' : ''}`, async () => {
    const clock = providerRecoveryClock();
    let original: NativeProviderSubmission | undefined;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const request: NativeBridge['request'] = async (input) => {
      if (input.method === 'settings.providers.save') originalTransportWrites++;
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.save') {
        original = {
          kind: 'settings.providers.submission',
          commandId: 'closed-original',
          storeId: 'store',
          observationId: input.observationId,
          operation: structuredClone(input.operation),
          phase: 'unknown',
        };
        if (closeBeforeReply) await gate;
        throw Error('network_outcome_unknown');
      }
      if (input.method === 'state')
        return {
          generation: 1,
          directory: { storeId: 'store', workspaces: [], sessions: [] },
          creationSubmissions: [],
          inputSubmissions: [],
          permissionSubmissions: [],
          interactionSubmissions: [],
          providerSettingsSubmissions: [original!],
        };
      if (input.method === 'settings.providers.lookup') return { ...original!, phase: 'applied' };
      return null;
    };
    const retentionKey = {};
    let originalTransportWrites = 0;
    const f = recoveryProvider(request);
    try {
      await f.render(
        undefined,
        undefined,
        remountTransport ? { transport: request, retentionKey } : undefined,
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('提供商名称', 'Original sent name');
      await f.edit('凭据处理', 'replace');
      await f.edit('API key', 'never-retain-this-key');
      await f.click('保存提供商配置');
      await act(async () => f.root.render(null));
      await act(async () => release());
      expect(clock.delays).toEqual([]);
      await f.render(
        undefined,
        undefined,
        remountTransport
          ? {
              retentionKey,
              transport: async (input) => {
                if (input.method === 'settings.providers.save') throw Error('unexpected_replay');
                return request(input);
              },
            }
          : undefined,
      );
      await f.click('编辑 OpenAI-compatible 1');
      await f.edit('凭据处理', 'replace');
      expect(f.field('API key').value).toBe('');
      expect(f.field('提供商名称').value).toBe('OpenAI-compatible 1');
      expect(f.button('保存提供商配置').disabled).toBe(true);
      await clock.fire();
      expect(f.calls.filter((call) => call.method === 'settings.providers.lookup')).toEqual([
        { method: 'settings.providers.lookup', generation: 1, commandId: 'closed-original' },
      ]);
      expect(f.calls.filter((call) => call.method === 'settings.providers.save')).toHaveLength(1);
      expect(f.saved).toBe(1);
      expect(originalTransportWrites).toBe(1);
      expect(clock.delays).toEqual([]);
      expect(f.field('API key').value).toBe('');
    } finally {
      release();
      await f.close();
      clock.close();
    }
  });
}

test('Provider delegates one failure per read episode and explicit retries without a second Toast host', async () => {
  const clock = providerRecoveryClock();
  const messages: string[] = [];
  let unavailable = true;
  const f = recoveryProvider(
    async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (unavailable) throw Error('network_unavailable');
      return structuredClone(facts);
    },
    [],
    (message) => messages.push(message),
  );
  try {
    await f.render();
    expect(messages).toEqual(['暂时无法读取提供商配置，请稍后重新打开设置。']);
    expect(f.toast()).toBeNull();
    expect(f.main.querySelector('[role="alert"]')).toBeNull();
    await clock.fire();
    await clock.fire();
    expect(messages).toHaveLength(1);
    await f.click('刷新提供商配置');
    expect(messages).toHaveLength(2);
    unavailable = false;
    await clock.fire();
    expect(clock.delays).toEqual([]);
    expect(messages).toHaveLength(2);
    unavailable = true;
    await f.click('刷新提供商配置');
    expect(messages).toHaveLength(3);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider field and directory errors stay inline, retries and late closed replies leave no stale error', async () => {
  const f = fixture();
  const messages: string[] = [];
  let reject!: (cause: unknown) => void;
  let held = false;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.discover') {
        if (held)
          return new Promise((_resolve, fail) => {
            reject = fail;
          });
        throw Error('provider_authentication_failed');
      }
      return null;
    },
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          submissions={[]}
          panelHost={f.panelHost}
          onError={(message) => messages.push(message)}
        />,
      ),
    );
    await f.addPreset('OpenAI');
    await f.edit('服务地址', 'invalid');
    await f.click('更新模型列表');
    expect(messages).toEqual([]);
    expect(f.field('服务地址').getAttribute('aria-invalid')).toBe('true');
    expect(f.panelHost.querySelector('[role="alert"]')).not.toBeNull();
    await f.edit('服务地址', 'https://provider.example/v1');
    await f.edit('API key', 'fixture-secret');
    await f.click('更新模型列表');
    const error = () => f.panelHost.querySelector('[role="alert"]');
    expect(error()?.textContent).toContain('暂时无法获取模型目录');
    expect(f.button('更新模型列表').getAttribute('aria-describedby')).toBe(error()!.id);
    expect(f.toast()).toBeNull();
    await f.click('更新模型列表');
    expect(f.panelHost.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(messages).toEqual([]);
    held = true;
    await f.click('更新模型列表');
    expect(error()).toBeNull();
    await f.click('关闭');
    await act(async () => reject(Error('provider_authentication_failed')));
    expect(messages).toEqual([]);
    expect(f.panelHost.childElementCount).toBe(0);
  } finally {
    await f.close();
  }
});

test('Provider cold pending retains its query without a Toast and a newly confirmed failure reports once', async () => {
  const clock = providerRecoveryClock();
  const messages: string[] = [];
  const original: NativeProviderSubmission = {
    kind: 'settings.providers.submission',
    commandId: 'pending-feedback',
    storeId: 'store',
    observationId: facts.observationId,
    phase: 'unknown',
    operation: {
      provider: 'openai',
      name: 'Pending service',
      connectionId: null,
      baseURL: 'https://provider.example/v1',
      modelNames: ['model'],
      credential: 'none',
    },
  };
  const f = recoveryProvider(
    async (input) => {
      if (input.method === 'settings.providers.read') return structuredClone(facts);
      if (input.method === 'settings.providers.lookup')
        return { ...original, phase: 'failed', error: 'configuration_conflict' };
      return null;
    },
    [original],
    (message) => messages.push(message),
  );
  try {
    await f.render();
    expect(messages).toEqual([]);
    expect(f.toast()).toBeNull();
    expect(f.pending()?.textContent).toContain('Pending service：保存结果待确认。');
    expect(f.button('查看结果').disabled).toBe(false);
    await clock.fire();
    expect(messages).toEqual(['提供商更改未能完成，请查看当前配置后重试。']);
    await f.render();
    expect(messages).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.providers.save')).toHaveLength(0);
  } finally {
    await f.close();
    clock.close();
  }
});

test('Provider in-flight read keeps its originating reporter when only presentation scope changes', async () => {
  const clock = providerRecoveryClock();
  const f = fixture();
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
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (input) => {
      if (input.method !== 'settings.providers.read') return null;
      if (++reads === 1)
        return new Promise((_resolve, fail) => {
          reject = fail;
        });
      throw Error('technical_error_should_not_be_shown');
    },
  };
  const render = (onError: (message: string) => void) =>
    act(async () =>
      f.root.render(
        <NativeProviderSettings
          bridge={bridge}
          generation={1}
          submissions={[]}
          panelHost={f.panelHost}
          onError={onError}
        />,
      ),
    );
  try {
    await render(first);
    presentation = 2;
    await render(second);
    expect(reads).toBe(1);
    await act(async () => reject(Error('technical_error_should_not_be_shown')));
    expect(messages).toEqual([]);
    expect(rejected).toBe(1);
    await f.click('刷新提供商配置');
    expect(reads).toBe(2);
    expect(messages).toEqual(['暂时无法读取提供商配置，请稍后重新打开设置。']);
    expect(messages.join()).not.toContain('technical_error');
  } finally {
    await f.close();
    clock.close();
  }
});
