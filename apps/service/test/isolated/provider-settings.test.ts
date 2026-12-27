import { expect, spyOn, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  createClient,
  type ModelSettingsRequest,
  type ProviderSettingsRequest,
} from '@kite-ai/client';
import { routeId } from '../../src/user-configuration';

import {
  providerSettingsFixture as fixture,
  manualProviderOperation as manual,
} from '../fixtures/provider-settings-fixture';

test('a model connection supplies the search choice without a second secret and a plan does not survive key rotation', async () => {
  const f = await fixture();
  const { client, storeId } = f;
  try {
    writeFileSync(f.file, '{"providers":{}}');
    const operation: ProviderSettingsRequest['operation'] = {
      ...manual('compatible', 'https://api.minimax.cn/v1'),
      kind: 'upsert',
      name: 'Same endpoint',
      credential: 'replace',
      modelNames: ['chat', 'fast'],
      initialModelSettings: [{ name: 'chat', enabled: true }],
    };
    await client.updateProviderSettings(
      await f.input('subscribe', operation, 'sk-cp-subscription'),
    );
    const settings = await client.getWebSearchSettings({ storeId });
    expect(settings.bindingChoices).toEqual([
      { name: 'Same endpoint', id: expect.stringMatching(/^bind-/) },
    ]);
    const binding = { mode: 'provider' as const, providerId: settings.bindingChoices![0]!.id };
    expect(
      (
        await client.saveWebSearchSettings({
          commandId: 'select-plan',
          expectedStoreId: storeId,
          expectedReadSet: settings.readSet!,
          searchProviders: [],
          webSearch: binding,
        })
      ).state,
    ).toBe('applied');
    expect(f.puts).toBe(1);
    expect(readFileSync(f.file, 'utf8')).not.toContain('sk-cp-subscription');
    expect(JSON.stringify(settings)).not.toContain('credential:');
    const provider = (await client.getProviderSettings({ storeId })).providers.find(
      (entry) => entry.id === 'compatible',
    )!;
    const connectionId = provider.connections[0]!.id;
    const edit = {
      ...manual('compatible', operation.baseURL),
      kind: 'upsert' as const,
      modelNames: ['chat', 'fast'],
      connectionId,
      name: 'Renamed',
    };
    await client.updateProviderSettings(await f.input('rename', { ...edit, credential: 'keep' }));
    const renamed = await client.getWebSearchSettings({ storeId });
    expect(renamed.bindingChoices).toEqual([{ name: 'Renamed', id: binding.providerId }]);
    expect(renamed.webSearch).toEqual(binding);
    await client.updateProviderSettings(
      await f.input('metered', { ...edit, credential: 'replace' }, 'metered-only'),
    );
    const rotated = await client.getWebSearchSettings({ storeId });
    expect(rotated.bindingChoices).toEqual([]);
    expect(rotated.webSearch).toEqual(binding);
    expect(f.puts).toBe(2);
    expect(readFileSync(f.file, 'utf8')).not.toContain('searchCredential');
    expect(readFileSync(f.file, 'utf8')).not.toContain('metered-only');
  } finally {
    await f.close();
  }
}, 25000);

for (const format of ['populated', 'empty'] as const) {
  test(`a new ${format} connection publishes draft switches and windows in one write without changing the default`, async () => {
    const f = await fixture();
    try {
      if (format === 'populated')
        writeFileSync(
          f.file,
          '// preserve this comment\n{"providers":{"local":{"type":"openai-compatible","baseURL":"http://127.0.0.1:9900/v1","models":{"prior":{}}}},"agent":{"model":"local:prior"},"ui":{"colorPreset":"preserved"}}',
        );
      expect(
        (await f.client.getModelSettings('user', { storeId: f.storeId })).defaultModelId,
      ).toBeNull();
      const initial = [
        { name: 'explicit', enabled: true, contextWindowTokens: 131072 },
        { name: 'custom', enabled: false, contextWindowTokens: 213777 },
        { name: 'active', enabled: true },
      ];
      const operation: ProviderSettingsRequest['operation'] = {
        ...manual('deepseek'),
        name: 'Draft',
        kind: 'upsert',
        modelNames: ['custom', 'untouched', 'active', 'explicit'],
        initialModelSettings: initial,
      };
      const request = await f.input('new-draft', operation, 'draft-secret');
      const original = readFileSync(f.file, 'utf8');
      for (const invalid of [
        [{ ...initial[0]!, name: 'missing' }],
        [initial[1]!, initial[1]!],
        [{ ...initial[0]!, contextWindowTokens: 0 }],
        [{ ...initial[0]!, secret: 'private' }],
      ]) {
        await expect(
          f.client.updateProviderSettings({
            ...request,
            commandId: crypto.randomUUID(),
            operation: { ...operation, initialModelSettings: invalid },
          }),
        ).rejects.toMatchObject({ code: 'invalid_request' });
      }
      expect(readFileSync(f.file, 'utf8')).toBe(original);
      expect(f.puts).toBe(0);
      const receipt = await f.client.updateProviderSettings(request);
      expect(receipt).toMatchObject({ state: 'applied', providerSettings: { operation } });
      expect(await f.client.updateProviderSettings(request)).toEqual(receipt);
      expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toEqual(
        receipt,
      );
      expect(f.puts).toBe(1);
      const view = await f.client.getModelSettings('user', { storeId: f.storeId });
      expect(view.defaultModelId).toBeNull();
      const byName = (name: string) => view.models.find((row) => row.model === name)!;
      expect(byName('active')).toMatchObject({ enabled: true, contextWindowTokens: 262144 });
      expect(byName('untouched')).toMatchObject({ enabled: false, contextWindowTokens: 262144 });
      expect(byName('explicit')).toMatchObject({
        enabled: true,
        contextWindowTokens: 131072,
        contextWindowDefaultTokens: 262144,
      });
      expect(byName('custom')).toMatchObject({
        enabled: false,
        contextWindowTokens: 213777,
        contextWindowDefaultTokens: 262144,
      });
      expect(readFileSync(f.file, 'utf8')).toContain('// preserve this comment');
      expect(readFileSync(f.file, 'utf8')).not.toContain('draft-secret');
      expect(JSON.stringify(receipt)).not.toContain('draft-secret');
      await expect(
        f.client.updateProviderSettings({
          ...request,
          operation: { ...operation, connectionId: byName('active').connectionId! },
        }),
      ).rejects.toMatchObject({ code: 'host_mutation_conflict' });
      expect(f.puts).toBe(1);
      expect(
        (
          await f.client.updateModelSettings('user', {
            commandId: 'reset-draft-window',
            expectedStoreId: f.storeId,
            expectedReadSet: view.readSet!,
            operation: {
              kind: 'contextWindow',
              modelId: byName('custom').id,
              contextWindowTokens: null,
            },
          })
        ).state,
      ).toBe('applied');
      const reset = await f.client.getModelSettings('user', { storeId: f.storeId });
      expect(reset.models.find((row) => row.model === 'custom')).toMatchObject({
        enabled: false,
        contextWindowTokens: 262144,
      });
    } finally {
      await f.close();
    }
  });
}

for (const format of ['populated', 'empty'] as const) {
  test(`an existing ${format} connection removes only named model routes and their cleanup metadata`, async () => {
    const f = await fixture();
    try {
      if (format === 'populated')
        writeFileSync(
          f.file,
          '// preserve this comment\n{"ui":{"colorPreset":"preserved"},"providers":{}}\n',
        );
      const endpoint = 'https://local.invalid/v1';
      const conn = manual('compatible', endpoint);
      const create = await f.input('removal-create', {
        ...conn,
        kind: 'upsert',
        name: 'Removable',
        modelNames: ['keep', 'drop'],
        initialModelSettings: [
          { name: 'keep', enabled: true, contextWindowTokens: 131072 },
          { name: 'drop', enabled: false, contextWindowTokens: 65536 },
        ],
      });
      expect((await f.client.updateProviderSettings(create)).state).toBe('applied');
      const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
      let view = await read();
      const keep = view.models.find((model) => model.model === 'keep')!;
      const drop = view.models.find((model) => model.model === 'drop')!;
      const connectionId = String(keep.connectionId);
      expect(drop.connectionId).toBe(connectionId);
      await expect(
        f.client.updateModelSettings('user', {
          commandId: 'removal-default',
          expectedStoreId: f.storeId,
          expectedReadSet: view.readSet!,
          operation: { kind: 'default', modelId: keep.id },
        }),
      ).rejects.toMatchObject({ code: 'model_settings_default_removed' });
      const text = readFileSync(f.file, 'utf8');
      const saved = JSON.parse(text.slice(text.indexOf('{'))) as Record<string, unknown>;
      const alias = Object.keys(saved.providers as object)[0]!;
      saved.ui = { colorPreset: 'retained' };
      writeFileSync(f.file, `${text.slice(0, text.indexOf('{'))}${JSON.stringify(saved)}\n`);
      view = await read();
      const removeBase = {
        ...conn,
        kind: 'upsert' as const,
        connectionId,
        modelNames: [],
      };
      saved.agent = {
        model: alias + ':keep',
        modelRoles: {
          fast: {
            model: alias + ':keep',
            purposes: {
              sessionTitle: { model: alias + ':drop' },
              autoApproval: { model: alias + ':keep' },
            },
          },
        },
      };
      writeFileSync(f.file, text.slice(0, text.indexOf('{')) + JSON.stringify(saved) + '\n');
      const baseline = readFileSync(f.file, 'utf8');
      const unknown = await f.client.updateProviderSettings(
        await f.input('removal-unknown-model', { ...removeBase, removeModelNames: ['missing'] }),
      );
      expect(unknown.state).toBe('failed');
      expect(unknown.receipt).toMatchObject({ code: 'provider_settings_override' });
      expect(readFileSync(f.file, 'utf8')).toBe(baseline);
      for (const invalid of [
        { ...removeBase, modelNames: ['drop'], removeModelNames: ['drop'] },
        { ...removeBase, removeModelNames: ['drop', 'drop'] },
        {
          ...removeBase,
          kind: 'remove' as const,
          credential: 'none' as const,
          removeModelNames: ['drop'],
        },
        { ...conn, connectionId: null, kind: 'upsert' as const, removeModelNames: ['drop'] },
      ] as ProviderSettingsRequest['operation'][])
        await expect(
          f.client.updateProviderSettings(
            await f.input(`removal-invalid-${crypto.randomUUID()}`, invalid),
          ),
        ).rejects.toMatchObject({ code: 'invalid_request' });
      expect(readFileSync(f.file, 'utf8')).toBe(baseline);
      const removeDrop = { ...removeBase, removeModelNames: ['drop'] };
      const applied = await f.client.updateProviderSettings(
        await f.input('removal-drop', removeDrop),
      );
      expect(applied).toMatchObject({
        state: 'applied',
        receipt: { status: 'applied', configurationState: 'published' },
        providerSettings: { operation: removeDrop },
      });
      const after = await read();
      expect(after.models.map((model) => model.id)).toEqual([keep.id]);
      expect(after.defaultModelId).toBeNull();
      expect(after.models[0]).toMatchObject({
        enabled: true,
        contextWindowTokens: 131072,
      });
      const output = JSON.parse(
        readFileSync(f.file, 'utf8').slice(readFileSync(f.file, 'utf8').indexOf('{')),
      ) as Record<string, unknown>;
      expect(JSON.stringify(output)).not.toContain(String(drop.id));
      expect(output.ui).toEqual({ colorPreset: 'retained' });
      const kept = (output.providers as Record<string, { models: object }>)[alias]!.models;
      expect(Object.keys(kept)).toEqual(['keep']);
      expect(kept).toMatchObject({ keep: { contextWindowTokens: 131072 } });
      expect(after.modelRoles).toEqual({
        fast: { model: keep.id },
      });
      const last = await f.client.updateProviderSettings(
        await f.input('remove-last', { ...removeBase, removeModelNames: ['keep'] }),
      );
      expect(last).toMatchObject({ state: 'applied' });
      const empty = await read();
      expect(empty.models).toHaveLength(0);
      expect(empty.defaultModelId).toBeNull();
      expect(empty.modelRoles).toBeUndefined();
      const remaining = await f.client.getProviderSettings({ storeId: f.storeId });
      expect(
        remaining.providers.flatMap((row) => row.connections).find((c) => c.id === connectionId)
          ?.modelNames,
      ).toEqual([]);
    } finally {
      await f.close();
    }
  }, 25000);
}

test('context is route-specific and effort choices are isolated between same-address connections', async () => {
  const f = await fixture();
  try {
    const provider = {
      type: 'openai-compatible',
      baseURL: 'http://127.0.0.1:1234/v1',
      models: {
        same: {
          contextWindowTokens: 128000,
          maxOutputTokens: 8192,
          options: { temperature: 0.7, reasoningEffort: 'low' },
        },
        sibling: {},
      },
    };
    const raw = {
      providers: {
        one: provider,
        two: {
          ...provider,
          models: { ...provider.models, same: { ...provider.models.same, enabled: false } },
        },
      },
      agent: { model: 'one:same' },
    };
    writeFileSync(f.file, `// retain provider metadata\n${JSON.stringify(raw)}`);
    const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
    const before = await read();
    const model = before.models.find(
      (entry) => entry.provider === 'two' && entry.model === 'same',
    )!;
    const connectionId = model.connectionId!;
    expect(model).toMatchObject({
      enabled: false,
      contextWindowDefaultTokens: 262144,
      contextWindowEditable: true,
    });
    const request: ModelSettingsRequest = {
      commandId: 'route-context',
      expectedStoreId: f.storeId,
      expectedReadSet: before.readSet!,
      operation: { kind: 'contextWindow', modelId: model.id, contextWindowTokens: 1048576 },
    };
    const saved = await f.client.updateModelSettings('user', request);
    const after = await read();
    expect(saved.receipt).toMatchObject({ status: 'applied', postReadSet: after.readSet });
    expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toEqual(
      saved,
    );
    expect(await f.client.updateModelSettings('user', request)).toEqual(saved);
    expect(after.defaultModelId).toBe(before.defaultModelId);
    expect(after.models.find((entry) => entry.id === model.id)).toMatchObject({
      enabled: false,
      contextWindowTokens: 1048576,
      reasoningEffort: 'low',
      usableInputTokens: 1048576 - 8192 - Math.floor(1048576 * 0.02),
    });
    expect(after.models.filter((entry) => entry.id !== model.id)).toEqual(
      before.models.filter((entry) => entry.id !== model.id),
    );
    const shared: ModelSettingsRequest = {
      ...request,
      commandId: 'provider-efforts',
      expectedReadSet: after.readSet!,
      operation: { kind: 'providerEfforts', connectionId, choices: ['high', 'medium'] },
    };
    const receipt = await f.client.updateModelSettings('user', shared);
    expect(receipt.state).toBe('applied');
    expect(await f.client.getHostMutation(shared.commandId, { storeId: f.storeId })).toEqual(
      receipt,
    );
    const updated = await read();
    expect(
      updated.providerEfforts?.find((item) => item.connectionId === connectionId)?.choices,
    ).toEqual(['medium', 'high']);
    expect(
      updated.providerEfforts?.find((item) => item.connectionId !== connectionId)?.choices,
    ).toBeNull();
    expect(updated.models).toEqual(after.models);
    expect(JSON.stringify([updated, saved])).not.toContain(provider.baseURL);
    const savedText = readFileSync(f.file, 'utf8');
    expect(savedText).toContain('// retain provider metadata');
    const written = JSON.parse(savedText.slice(savedText.indexOf('{')));
    expect(written.providers.one).toEqual(provider);
    expect(written.providers.two).toMatchObject({
      efforts: ['medium', 'high'],
      models: { same: { contextWindowTokens: 1048576 } },
    });
    await expect(
      f.client.updateModelSettings('user', { ...request, commandId: 'stale-context' }),
    ).rejects.toMatchObject({ code: 'configuration_read_set_conflict' });
    expect(readFileSync(f.file, 'utf8')).toBe(savedText);
    for (const operation of [
      { kind: 'contextWindow', modelId: model.id, contextWindowTokens: null },
      { kind: 'providerEfforts', connectionId, choices: null },
    ] as const) {
      const cleared = await f.client.updateModelSettings('user', {
        ...request,
        commandId: crypto.randomUUID(),
        expectedReadSet: (await read()).readSet!,
        operation,
      });
      expect(cleared.state).toBe('applied');
    }
    expect((await read()).models.find((item) => item.id === model.id)?.contextWindowTokens).toBe(
      262144,
    );
    expect((await read()).providerEfforts).toEqual(before.providerEfforts);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});

test('adding models and changing the protocol preserve the connection choice until removal', async () => {
  const f = await fixture();
  try {
    const endpoint = 'https://local.invalid/v1';
    const conn = manual('compatible', endpoint);
    const create = await f.input('new-compatible', {
      ...conn,
      name: 'Primary',
      modelNames: ['one'],
    });
    expect((await f.client.updateProviderSettings(create)).state).toBe('applied');
    const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
    const before = await read();
    const first = before.models.find((model) => model.model === 'one')!;
    const connectionId = first.connectionId!;
    const write = await f.client.updateModelSettings('user', {
      commandId: 'allow-medium-high',
      expectedStoreId: f.storeId,
      expectedReadSet: before.readSet!,
      operation: { kind: 'providerEfforts', connectionId, choices: ['medium', 'high'] },
    });
    expect(write.state).toBe('applied');
    const update = await f.input('rename-and-append', {
      ...conn,
      connectionId,
      name: 'Renamed',
      protocol: 'responses',
      modelNames: ['new', 'one'],
    });
    expect((await f.client.updateProviderSettings(update)).state).toBe('applied');
    const current = await read();
    expect(
      current.models
        .filter((entry) => entry.connectionId === connectionId)
        .map((entry) => entry.model)
        .sort(),
    ).toEqual(['new', 'one']);
    expect(current.models.find((entry) => entry.id === first.id)).toMatchObject({
      connectionId,
      protocol: 'responses',
      enabled: first.enabled,
    });
    expect(current.models.find((entry) => entry.model === 'new')).toMatchObject({
      connectionId,
      protocol: 'responses',
      enabled: false,
    });
    expect(current.providerEfforts?.filter((entry) => entry.connectionId === connectionId)).toEqual(
      [{ connectionId, choices: ['medium', 'high'] }],
    );
    expect(current.defaultModelId).toBe(before.defaultModelId);
    expect(readFileSync(f.file, 'utf8')).toContain('"efforts"');
    const remove = await f.input('remove-with-choice', {
      ...conn,
      connectionId,
      kind: 'remove',
      protocol: 'responses',
      modelNames: [],
    });
    expect((await f.client.updateProviderSettings(remove)).state).toBe('applied');
    expect(
      (await read()).providerEfforts?.some((entry) => entry.connectionId === connectionId),
    ).toBe(false);
    expect(readFileSync(f.file, 'utf8')).not.toContain(connectionId);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});

test('context and connection choices are separate closed operations, reject unusable budgets and preserve host overrides', async () => {
  const f = await fixture({
    models: [{ id: routeId('test', 'locked'), modelCapabilities: { contextWindowTokens: 64000 } }],
  });
  try {
    const model = { options: { topP: 0.75 }, maxOutputTokens: 4096 };
    const source = JSON.stringify({
      agent: { model: 'test:open' },
      providers: {
        test: {
          type: 'openai-compatible',
          baseURL: 'https://fixture.invalid/v1',
          models: { open: model, locked: model },
        },
      },
    }).replace('"topP"', '/* preserve setting */ "topP"');
    writeFileSync(f.file, source);
    const view = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(
      view.models.find((entry) => entry.id === routeId('test', 'locked'))?.contextWindowEditable,
    ).toBe(false);
    const submit = (operation: unknown) =>
      f.client.updateModelSettings('user', {
        commandId: crypto.randomUUID(),
        expectedStoreId: f.storeId,
        expectedReadSet: view.readSet!,
        operation: operation as ModelSettingsRequest['operation'],
      });
    const context = {
      kind: 'contextWindow',
      modelId: routeId('test', 'open'),
      contextWindowTokens: 64000,
    };
    const prefs = {
      kind: 'providerEfforts',
      connectionId: view.models[0]!.connectionId!,
      choices: ['medium'],
    };
    for (const invalid of [
      { ...context, choices: ['low'] },
      { ...prefs, modelId: routeId('test', 'open') },
      { ...context, apiKey: 'private' },
      { ...context, maxOutputTokens: 4096 },
      { ...context, temperature: 1 },
      { ...context, topP: 1 },
      ...[0, 1.5, Number.MAX_SAFE_INTEGER + 1].map((contextWindowTokens) => ({
        ...context,
        contextWindowTokens,
      })),
      ...[[], ['low', 'low'], ['other'], ['none']].map((choices) => ({ ...prefs, choices })),
    ]) {
      await expect(submit(invalid)).rejects.toMatchObject({ code: 'invalid_request' });
    }
    await expect(submit({ ...prefs, connectionId: 'f'.repeat(64) })).rejects.toMatchObject({
      code: 'provider_settings_override',
    });
    await expect(submit({ ...context, contextWindowTokens: 5120 })).rejects.toMatchObject({
      code: 'model_input_budget_empty',
      status: 400,
    });
    await expect(submit({ ...context, modelId: routeId('test', 'locked') })).rejects.toMatchObject({
      code: 'model_settings_override',
    });
    expect(readFileSync(f.file, 'utf8')).toBe(source);
    expect((await submit(context)).state).toBe('applied');
    expect(readFileSync(f.file, 'utf8')).toContain('/* preserve setting */');
    const stored = JSON.parse(readFileSync(f.file, 'utf8').replace('/* preserve setting */', ''));
    expect(stored.providers.test.models.open).toMatchObject({
      options: { topP: 0.75 },
      maxOutputTokens: 4096,
      contextWindowTokens: 64000,
    });
  } finally {
    await f.close();
  }
});

test('four explicit provider families save actual names, protect default and retain other endpoint connections without read effects', async () => {
  const f = await fixture();
  try {
    expect(
      (await f.client.getProviderSettings({ storeId: f.storeId })).providers.map(
        (provider) => provider.id,
      ),
    ).toEqual(['openai', 'deepseek', 'compatible', 'ollama', 'codex']);
    for (const provider of ['openai', 'deepseek', 'compatible', 'ollama'] as const) {
      const request = await f.input(
        `save-${provider}`,
        manual(provider),
        provider === 'openai' || provider === 'deepseek' ? `fixture-${provider}-key` : undefined,
      );
      const result = await f.client.updateProviderSettings(request);
      expect(result.state).toBe('applied');
      expect(result.providerSettings?.operation).toEqual(request.operation);
      expect(result.receipt).toMatchObject({
        status: 'applied',
        configurationState: 'published',
        credentialState: request.secret ? 'stored' : 'unchanged',
      });
      expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toEqual(
        result,
      );
      expect(await f.client.updateProviderSettings(request)).toEqual(result);
    }
    expect(f.puts).toBe(2);
    const view = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(view.models).toHaveLength(4);
    expect(view.models.every((model) => !model.enabled && model.configured)).toBe(true);
    for (const model of view.models) {
      expect(model.reasoningEffortSupport).toBe('compatible_wire');
      expect(model.reasoningEffortChoices).toContain('high');
      expect(model.reasoningEffortChoices).toContain('ultar');
      expect(model.reasoningEffortChoices).not.toContain('none');
      const fresh = await f.client.getModelSettings('user', { storeId: f.storeId });
      await f.client.updateModelSettings('user', {
        expectedStoreId: f.storeId,
        commandId: `effort-${model.id}`,
        expectedReadSet: fresh.readSet!,
        operation: { kind: 'effort', modelId: model.id, reasoningEffort: 'ultar' },
      });
      const saved = await f.client.getModelSettings('user', { storeId: f.storeId });
      expect(saved.models.find((entry) => entry.id === model.id)!.reasoningEffort).toBe('ultar');
    }
    const model = view.models[0]!;
    const update = async (kind: 'enabled' | 'default', commandId: string, enabled = true) => {
      const fresh = await f.client.getModelSettings('user', { storeId: f.storeId });
      return f.client.updateModelSettings('user', {
        expectedStoreId: f.storeId,
        commandId,
        expectedReadSet: fresh.readSet!,
        operation:
          kind === 'default' ? { kind, modelId: model.id } : { kind, modelId: model.id, enabled },
      });
    };
    await expect(update('default', 'disabled-default')).rejects.toMatchObject({
      code: 'model_settings_default_removed',
    });
    await update('enabled', 'enable');
    await expect(update('default', 'default')).rejects.toMatchObject({
      code: 'model_settings_default_removed',
    });
    expect(await update('enabled', 'disable-default', false)).toMatchObject({ state: 'applied' });
    const disabledDefault = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(disabledDefault.defaultModelId).toBeNull();
    expect(disabledDefault.models.find((entry) => entry.id === model.id)!.enabled).toBe(false);
    await f.client.updateProviderSettings(
      await f.input('second-endpoint', manual('compatible', 'http://127.0.0.1:1235/v1')),
    );
    expect(
      (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
        (provider) => provider.id === 'compatible',
      )!.connections,
    ).toHaveLength(2);
    expect(readFileSync(f.file, 'utf8')).toContain('// preserve this comment');
    expect(
      JSON.parse(readFileSync(f.file, 'utf8').split('// preserve this comment')[1]!).ui.colorPreset,
    ).toBe('preserved');
    expect(readFileSync(f.file, 'utf8')).not.toContain('fixture-openai-key');
    expect(f.puts).toBe(2);
  } finally {
    await f.close();
  }
});

test('blank-name discovery is explicit, complete beyond 512 models and same original command never repeats network or vault effects', async () => {
  const f = await fixture();
  let discoveries = 0;
  const names = Array.from({ length: 520 }, (_, index) => `discovered-${index}`);
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      expect(new URL(request.url).pathname).toBe('/v1/models');
      expect(request.headers.get('authorization')).toBe('Bearer discovery-fixture-key');
      discoveries++;
      return Response.json({ object: 'list', data: names.map((id) => ({ id })) });
    },
  });
  try {
    const request = await f.input(
      'discover',
      { ...manual('openai', `${provider.url.origin}/v1`), modelNames: [] },
      'discovery-fixture-key',
    );
    const result = await f.client.updateProviderSettings(request);
    expect(result.state).toBe('applied');
    expect(await f.client.updateProviderSettings(request)).toEqual(result);
    await f.client.getProviderSettings({ storeId: f.storeId });
    await f.client.getModelSettings('user', { storeId: f.storeId });
    await f.client.getHostMutation('discover', { storeId: f.storeId });
    expect(discoveries).toBe(1);
    expect(f.puts).toBe(1);
    expect(
      (await f.client.getModelSettings('user', { storeId: f.storeId })).models.map(
        (model) => model.model,
      ),
    ).toEqual(names);
    const record = await f.store.getHostMutation({
      expectedStoreId: f.storeId,
      commandId: 'discover',
      subjectId: 'local-user',
    });
    expect(JSON.stringify(record)).not.toContain('discovery-fixture-key');
    // Await the real Worker/HTTP result before Bun's synchronous matcher examines it.
    let conflict: unknown;
    try {
      await f.client.updateProviderSettings({ ...request, secret: 'different-key' });
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toMatchObject({ code: 'host_mutation_conflict', status: 409 });
    expect(discoveries).toBe(1);
    expect(f.puts).toBe(1);
  } finally {
    provider.stop(true);
    await f.close();
  }
});

test('vault storage and JSONC CAS have distinct durable outcomes and known unpublished credential retains an exact revoke handle', async () => {
  const f = await fixture();
  try {
    const stale = await f.input('stale', manual('openai'), 'never-stored-key');
    writeFileSync(f.file, readFileSync(f.file, 'utf8') + '// external before publication\n');
    const rejected = await f.client.updateProviderSettings(stale);
    expect(rejected.receipt).toMatchObject({
      status: 'failed',
      code: 'configuration_read_set_conflict',
      credentialState: 'unchanged',
      configurationState: 'not_attempted',
    });
    expect(f.puts).toBe(0);
    const original = await f.input('split', manual('openai'), 'stored-unpublished-key');
    f.onPut(() =>
      writeFileSync(
        f.file,
        readFileSync(f.file, 'utf8') + '// external during vault publication\n',
      ),
    );
    const split = await f.client.updateProviderSettings(original);
    expect(split.state).toBe('failed');
    expect(split.receipt).toMatchObject({
      status: 'failed',
      credentialState: 'stored',
      configurationState: 'not_attempted',
    });
    const receipt = split.receipt as { opaqueRef: string };
    expect(receipt.opaqueRef).toMatch(/^credential:/);
    expect(f.keys.get(receipt.opaqueRef)).toBe('stored-unpublished-key');
    expect(await f.client.getHostMutation(original.commandId, { storeId: f.storeId })).toEqual(
      split,
    );
    expect(await f.client.updateProviderSettings(original)).toEqual(split);
    expect(f.puts).toBe(1);
    expect(readFileSync(f.file, 'utf8')).toContain('// external during vault publication');
    expect(readFileSync(f.file, 'utf8')).not.toContain(receipt.opaqueRef);
    expect(
      JSON.stringify(
        await f.store.getHostMutation({
          expectedStoreId: f.storeId,
          commandId: original.commandId,
          subjectId: 'local-user',
        }),
      ),
    ).not.toContain(original.secret!);
    await f.client.revokeCredential(receipt.opaqueRef, {
      expectedStoreId: f.storeId,
      commandId: 'revoke-unused',
      credentialOwner: 'models',
    });
    expect(f.keys.has(receipt.opaqueRef)).toBe(false);
  } finally {
    await f.close();
  }
});

test('uncertain vault write remains original outcome_unknown and no configuration or automatic repeat occurs', async () => {
  const f = await fixture();
  try {
    f.failPut();
    const request = await f.input('uncertain', manual('openai'), 'uncertain-fixture-key');
    const result = await f.client.updateProviderSettings(request);
    expect(result.state).toBe('outcome_unknown');
    expect(result.receipt).toEqual({
      status: 'outcome_unknown',
      code: 'credential_unavailable',
      credentialState: 'outcome_unknown',
      configurationState: 'not_attempted',
    });
    expect(await f.client.updateProviderSettings(request)).toEqual(result);
    expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toEqual(
      result,
    );
    expect(f.puts).toBe(1);
    expect((await f.client.getModelSettings('user', { storeId: f.storeId })).models).toEqual([]);
  } finally {
    await f.close();
  }
});

test('public read-only discovery returns accurate HTTP classes, cancels its source, and rejects stale metadata before contacting a provider', async () => {
  const f = await fixture();
  const closedSessions = spyOn(Bun.FetchSession.prototype, 'close');
  let status = 401,
    requests = 0;
  let entered!: () => void, released!: () => void;
  const cancelledSource = new Promise<void>((resolve) => {
    released = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      requests++;
      if (status === 200) {
        entered();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) {
            released();
            resolve();
          } else
            request.signal.addEventListener(
              'abort',
              () => {
                released();
                resolve();
              },
              { once: true },
            );
        });
        return Response.json({ data: [{ id: 'late' }] });
      }
      return new Response('provider body is private', { status });
    },
  });
  try {
    const input = {
      expectedStoreId: f.storeId,
      expectedReadSet: (await f.client.getProviderSettings({ storeId: f.storeId })).readSet!,
      operation: {
        provider: 'compatible' as const,
        connectionId: null,
        baseURL: `${provider.url.origin}/v1`,
        credential: 'none' as const,
      },
    };
    await expect(f.client.discoverProviderSettings(input)).rejects.toMatchObject({
      code: 'provider_discovery_auth_failed',
    });
    expect(closedSessions).toHaveBeenCalledTimes(1);
    status = 403;
    await expect(f.client.discoverProviderSettings(input)).rejects.toMatchObject({
      code: 'provider_discovery_auth_failed',
    });
    status = 500;
    await expect(f.client.discoverProviderSettings(input)).rejects.toMatchObject({
      code: 'provider_discovery_failed',
    });
    expect(closedSessions).toHaveBeenCalledTimes(3);
    const cancelled = new AbortController();
    status = 200;
    const pending = f.client.discoverProviderSettings(input, { signal: cancelled.signal });
    await started;
    cancelled.abort();
    await expect(pending).rejects.toThrow();
    expect(
      await Promise.race([
        cancelledSource.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
      ]),
    ).toBe(true);
    const cleanupDeadline = Date.now() + 1000;
    while (closedSessions.mock.calls.length < 4 && Date.now() < cleanupDeadline) await Bun.sleep(5);
    expect(closedSessions).toHaveBeenCalledTimes(4);
    expect(f.puts).toBe(0);
    expect(f.keys.size).toBe(0);
    const before = requests;
    writeFileSync(f.file, '// changed original configuration\n{"providers":{}}');
    await expect(f.client.discoverProviderSettings(input)).rejects.toMatchObject({
      code: 'configuration_read_set_conflict',
    });
    expect(requests).toBe(before);
    expect(closedSessions).toHaveBeenCalledTimes(4);
  } finally {
    provider.stop(true);
    try {
      await f.close();
    } finally {
      closedSessions.mockRestore();
    }
  }
}, 10_000);

test('only the official Luna Chat tool route advertises disabled reasoning', async () => {
  const f = await fixture();
  try {
    for (const [suffix, protocol, baseURL] of [
      ['main', 'chat-completions', 'https://api.openai.com/v1'],
      ['other', 'chat-completions', 'https://models.example.com/v1'],
      ['responses', 'responses', 'https://api.openai.com/v1'],
    ] as const) {
      const input = await f.input(
        'luna-' + suffix,
        {
          ...manual('openai', baseURL),
          protocol,
          modelNames: ['gpt-6-luna', 'other'],
        },
        'fixture-secret',
      );
      expect((await f.client.updateProviderSettings(input)).state).toBe('applied');
    }
    const { models, readSet } = await f.client.getModelSettings('user', { storeId: f.storeId });
    const only = models.filter((m) => m.reasoningEffortChoices?.includes('none'));
    expect(only).toHaveLength(1);
    expect(only[0]).toMatchObject({
      model: 'gpt-6-luna',
      protocol: 'chat-completions',
      reasoningEffort: 'none',
      reasoningEffortChoices: ['none'],
    });
    expect(models.filter((m) => m.reasoningEffortChoices?.includes('medium'))).toHaveLength(5);
    await expect(
      f.client.updateModelSettings('user', {
        commandId: 'luna-unsupported-effort',
        expectedStoreId: f.storeId,
        expectedReadSet: readSet!,
        operation: { kind: 'effort', modelId: only[0]!.id, reasoningEffort: 'medium' },
      }),
    ).rejects.toMatchObject({ code: 'model_reasoning_effort_unsupported' });
  } finally {
    await f.close();
  }
});

test('explicit protocol round-trips on compatible, DeepSeek and Ollama connections', async () => {
  const f = await fixture();
  try {
    const chat = await f.input('protocol-chat', manual('compatible'));
    expect((await f.client.updateProviderSettings(chat)).state).toBe('applied');
    const responses = await f.input('protocol-responses', {
      ...manual('compatible'),
      protocol: 'responses',
    });
    expect((await f.client.updateProviderSettings(responses)).state).toBe('applied');
    const facts = await f.client.getProviderSettings({ storeId: f.storeId });
    const connections = facts.providers.find((entry) => entry.id === 'compatible')!.connections;
    expect(connections.map((entry) => entry.protocol)).toEqual(['chat-completions', 'responses']);
    expect(new Set(connections.map((entry) => entry.id)).size).toBe(2);
    const models = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(models.models.map((entry) => entry.protocol)).toEqual(['chat-completions', 'responses']);
    expect(models.models.every((entry) => entry.configured)).toBe(true);
    const change = await f.input('protocol-change', {
      ...manual('compatible'),
      connectionId: connections[1]!.id,
      protocol: 'chat-completions',
    });
    expect((await f.client.updateProviderSettings(change)).state).toBe('applied');
    expect(
      Object.values(
        JSON.parse(readFileSync(f.file, 'utf8').replace('// preserve this comment\n', ''))
          .providers as Record<string, { protocol: string }>,
      ).every((entry) => entry.protocol === 'chat-completions'),
    ).toBe(true);
    for (const provider of ['deepseek', 'ollama'] as const) {
      const before = await f.input(
        `protocol-create-${provider}`,
        manual(provider),
        provider === 'deepseek' ? 'test-only-key' : undefined,
      );
      expect((await f.client.updateProviderSettings(before)).state).toBe('applied');
      const read = async () =>
        (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
          (item) => item.id === provider,
        )!.connections[0]!;
      const initial = await read();
      expect(initial.protocol).toBe('chat-completions');
      for (const protocol of ['responses', 'chat-completions'] as const) {
        const update = await f.input(`protocol-${protocol}-${provider}`, {
          ...manual(provider),
          connectionId: initial.id,
          protocol,
          credential: initial.hasCredential ? 'keep' : 'none',
        });
        expect((await f.client.updateProviderSettings(update)).state).toBe('applied');
        expect(await read()).toMatchObject({
          id: initial.id,
          modelIds: initial.modelIds,
          protocol,
        });
      }
    }
    expect(f.puts).toBe(1);
  } finally {
    await f.close();
  }
});

test('connection CRUD keeps identical endpoints separate, survives edits, detaches defaults and never revokes vault secrets', async () => {
  const f = await fixture();
  const connections = async () =>
    (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (entry) => entry.id === 'openai',
    )!.connections;
  try {
    for (const name of ['Work account', 'Personal account']) {
      const result = await f.client.updateProviderSettings(
        await f.input(
          name.startsWith('Work') ? 'create-work' : 'create-personal',
          { ...manual('openai'), kind: 'upsert', protocol: 'responses', name },
          `owned-${name}`,
        ),
      );
      expect(result.state).toBe('applied');
    }
    const before = await connections();
    expect(before.map((entry) => entry.name)).toEqual(['Work account', 'Personal account']);
    expect(before[0]!.id).not.toBe(before[1]!.id);
    expect(before[0]!.modelIds![0]).not.toBe(before[1]!.modelIds![0]);
    const blocked = await f.input(
      'edit-protocol',
      {
        ...manual('openai'),
        connectionId: before[0]!.id,
        kind: 'upsert',
        protocol: 'chat-completions',
      },
      'never-stored',
    );
    expect((await f.client.updateProviderSettings(blocked)).receipt).toMatchObject({
      code: 'provider_protocol_locked',
      credentialState: 'unchanged',
      configurationState: 'not_attempted',
    });
    expect(await connections()).toEqual(before);
    expect(f.puts).toBe(2);
    const edit = await f.input(
      'edit-work',
      {
        ...manual('openai', 'http://127.0.0.1:1222/v1'),
        connectionId: before[0]!.id,
        kind: 'upsert',
        name: 'Renamed work',
        protocol: 'responses',
      },
      'owned-replacement-key',
    );
    expect((await f.client.updateProviderSettings(edit)).state).toBe('applied');
    const edited = await connections();
    expect(edited[0]).toMatchObject({
      id: before[0]!.id,
      name: 'Renamed work',
      modelIds: before[0]!.modelIds,
      protocol: 'responses',
      baseURL: 'http://127.0.0.1:1222/v1',
    });
    expect(edited[1]).toEqual(before[1]);
    let models = await f.client.getModelSettings('user', { storeId: f.storeId });
    await f.client.updateModelSettings('user', {
      expectedStoreId: f.storeId,
      commandId: 'enable-work',
      expectedReadSet: models.readSet!,
      operation: { kind: 'enabled', modelId: before[0]!.modelIds![0]!, enabled: true },
    });
    models = await f.client.getModelSettings('user', { storeId: f.storeId });
    await expect(
      f.client.updateModelSettings('user', {
        expectedStoreId: f.storeId,
        commandId: 'default-work',
        expectedReadSet: models.readSet!,
        operation: { kind: 'default', modelId: before[0]!.modelIds![0]! },
      }),
    ).rejects.toMatchObject({ code: 'model_settings_default_removed' });
    const remove = (id: string): ProviderSettingsRequest['operation'] => ({
      ...manual('openai'),
      kind: 'remove',
      connectionId: id,
      modelNames: [],
      credential: 'none',
    });
    expect((await connections())[0]!.defaultModelIds).toEqual([]);
    const request = await f.input('remove-personal', remove(before[1]!.id));
    const removed = await f.client.updateProviderSettings(request);
    expect(removed.receipt).toMatchObject({
      status: 'applied',
      credentialState: 'unchanged',
      configurationState: 'published',
    });
    expect(await f.client.updateProviderSettings(request)).toEqual(removed);
    expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toEqual(
      removed,
    );
    expect((await connections()).map((entry) => entry.id)).toEqual([before[0]!.id]);
    expect(f.keys.size).toBe(3);
    expect(f.puts).toBe(3);
    const final = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(final.models.map((entry) => entry.id)).toEqual(before[0]!.modelIds!);
    expect(final.defaultModelId).toBeNull();
    expect(readFileSync(f.file, 'utf8')).toContain('// preserve this comment');
    expect(readFileSync(f.file, 'utf8')).not.toContain('owned-');
    const removedDefault = await f.client.updateProviderSettings(
      await f.input('remove-default', remove(before[0]!.id)),
    );
    expect(removedDefault).toMatchObject({ state: 'applied' });
    expect(
      (await f.client.getModelSettings('user', { storeId: f.storeId })).defaultModelId,
    ).toBeNull();
    expect(f.keys.size).toBe(3);
  } finally {
    await f.close();
  }
});

test('user aliases and empty declarations are stable, removing one preserves the other', async () => {
  const f = await fixture();
  const alias = {
    type: 'openai-compatible',
    credentialRef: 'credential:00000000-0000-0000-0000-000000000001',
    baseURL: 'http://127.0.0.1:1234/v1',
    models: { same: { maxOutputTokens: 2000 } },
  };
  const source =
    '// retain this JSONC comment\n' +
    JSON.stringify({
      ui: { theme: 'dark' },
      providers: {
        alpha: { ...alias, name: 'Alpha' },
        beta: { ...alias, name: 'Beta', models: { same: { enabled: false } } },
        empty: { type: 'ollama', name: 'Empty account' },
      },
      agent: { model: 'alpha:same' },
    });
  try {
    writeFileSync(f.file, source);
    const all = async () =>
      (await f.client.getProviderSettings({ storeId: f.storeId })).providers.flatMap((entry) =>
        entry.connections.map((connection) => ({ ...connection, family: entry.id })),
      );
    const initial = await all();
    expect(initial).toHaveLength(3);
    expect(initial.find((entry) => entry.name === 'Empty account')!.modelIds).toEqual([]);
    expect(readFileSync(f.file, 'utf8')).toBe(source);
    expect(JSON.stringify(initial)).not.toContain('OWNED_');
    const alpha = initial.find((entry) => entry.name === 'Alpha')!;
    const beta = initial.find((entry) => entry.name === 'Beta')!;
    expect(alpha.id).not.toBe(beta.id);
    const edit = await f.input('rename-alias', {
      ...manual('compatible', 'http://127.0.0.1:1236/v1'),
      kind: 'upsert',
      connectionId: alpha.id,
      name: 'New Alpha label',
      credential: 'keep',
      modelNames: ['same'],
    });
    expect((await f.client.updateProviderSettings(edit)).state).toBe('applied');
    expect((await all()).find((entry) => entry.id === alpha.id)).toMatchObject({
      name: 'New Alpha label',
      modelIds: alpha.modelIds,
    });
    for (const target of [beta, initial.find((entry) => entry.name === 'Empty account')!]) {
      const removed = await f.client.updateProviderSettings(
        await f.input(`remove-${target.name!.split(' ')[0]}`, {
          kind: 'remove',
          provider: target.family,
          connectionId: target.id,
          baseURL: target.baseURL,
          modelNames: [],
          credential: 'none',
        }),
      );
      expect(removed.state).toBe('applied');
    }
    const savedText = readFileSync(f.file, 'utf8');
    const saved = JSON.parse(savedText.slice(savedText.indexOf('{')));
    expect(Object.keys(saved.providers)).toEqual(['alpha']);
    expect(saved.providers.alpha.name).toBe('New Alpha label');
    expect(saved.providers.alpha.models).toEqual(alias.models);
    expect(saved.ui).toEqual({ theme: 'dark' });
    expect(saved.agent?.model).toBeUndefined();
    expect(savedText).toContain('// retain this JSONC comment');
    expect(savedText).not.toContain('OWNED_BETA_SECRET');
    expect(savedText).not.toContain('_providerConnections');
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});

test('retired assembly is rejected without modifying IDs or credentials', async () => {
  const f = await fixture();
  try {
    const source = JSON.stringify({
      modelId: 'legacy',
      models: [{ id: 'legacy', provider: 'compatible', model: 'one' }],
    });
    writeFileSync(f.file, source);
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    expect(view.readSet).toBeNull();
    expect(view.errors).toContain('invalid_configuration');
    expect(readFileSync(f.file, 'utf8')).toBe(source);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});
test('delete uses the exact connection ID and read-set; stale, unknown and secret-bearing requests cannot mutate it', async () => {
  const f = await fixture();
  try {
    await f.client.updateProviderSettings(
      await f.input('prepare-delete', { ...manual('compatible'), name: 'Target' }),
    );
    const connection = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (entry) => entry.id === 'compatible',
    )!.connections[0]!;
    const operation: ProviderSettingsRequest['operation'] = {
      ...manual('compatible'),
      kind: 'remove',
      connectionId: connection.id,
      modelNames: [],
      credential: 'none',
    };
    const stale = await f.input('stale-delete', operation);
    writeFileSync(f.file, `${readFileSync(f.file, 'utf8')}// external change\n`);
    const baseline = readFileSync(f.file, 'utf8');
    expect((await f.client.updateProviderSettings(stale)).receipt).toMatchObject({
      code: 'configuration_read_set_conflict',
      credentialState: 'unchanged',
      configurationState: 'not_attempted',
    });
    expect(
      (
        await f.client.updateProviderSettings(
          await f.input('unknown-delete', { ...operation, connectionId: 'f'.repeat(64) }),
        )
      ).receipt,
    ).toMatchObject({ code: 'provider_settings_override' });
    expect(
      (
        await f.client.updateProviderSettings(
          await f.input('secret-delete', operation, 'must-not-store'),
        )
      ).receipt,
    ).toMatchObject({ code: 'invalid_request' });
    expect(readFileSync(f.file, 'utf8')).toBe(baseline);
    expect(f.puts).toBe(0);
    const exact = await f.input('exact-delete', {
      ...operation,
      baseURL: 'http://127.0.0.1:9999/v1',
    });
    const result = await f.client.updateProviderSettings(exact);
    expect(result.state).toBe('applied');
    expect((await f.client.getModelSettings('user', { storeId: f.storeId })).models).toEqual([]);
    expect(await f.client.updateProviderSettings(exact)).toEqual(result);
    await expect(
      f.client.updateProviderSettings({
        ...exact,
        operation: { ...exact.operation, connectionId: 'e'.repeat(64) },
      }),
    ).rejects.toMatchObject({ code: 'host_mutation_conflict' });
  } finally {
    await f.close();
  }
});

test('a lost deletion response is resolved by the original command without a second POST or credential revocation', async () => {
  const f = await fixture();
  let posts = 0;
  const relay = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = { ...request.headers };
      delete headers.host;
      delete headers.connection;
      const downstream = await fetch(`${f.service.endpoint}${request.url}`, {
        method: request.method,
        headers: headers as Record<string, string>,
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      });
      const body = await downstream.text();
      if (request.method === 'POST') {
        posts++;
        request.socket.destroy();
        return;
      }
      response.writeHead(downstream.status, { 'content-type': 'application/json' });
      response.end(body);
    } catch {
      response.destroy();
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const address = relay.address();
  if (!address || typeof address === 'string') throw Error('missing-relay');
  const client = createClient({
    endpoint: `http://127.0.0.1:${address.port}`,
    token: f.service.bootstrap.token,
    expected: {
      profile: f.service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: ['configuration_management'],
    },
  });
  try {
    await f.client.updateProviderSettings(
      await f.input('create-secret-delete', manual('openai'), 'owned-retained-secret'),
    );
    const connection = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (entry) => entry.id === 'openai',
    )!.connections[0]!;
    await client.connect();
    const input = await f.input('delete-lost-response', {
      ...manual('openai'),
      kind: 'remove',
      connectionId: connection.id,
      modelNames: [],
      credential: 'none',
    });
    await expect(client.updateProviderSettings(input)).rejects.toMatchObject({
      code: 'network_outcome_unknown',
    });
    expect(posts).toBe(1);
    const result = await client.getHostMutation(input.commandId, { storeId: f.storeId });
    expect(result.state).toBe('applied');
    expect(result.providerSettings?.operation).toEqual(input.operation);
    expect(
      (await client.getProviderSettings({ storeId: f.storeId })).providers.every(
        (entry) => entry.connections.length === 0,
      ),
    ).toBe(true);
    expect(posts).toBe(1);
    expect(f.keys.size).toBe(1);
    expect(f.puts).toBe(1);
  } finally {
    relay.closeAllConnections();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await f.close();
  }
});

test('an empty provider adds models without replacing its credential reference', async () => {
  const f = await fixture();
  try {
    writeFileSync(
      f.file,
      JSON.stringify({
        providers: {
          legacy: {
            type: 'openai',
            name: 'Empty OpenAI',
            credentialRef: 'credential:00000000-0000-0000-0000-000000000001',
            models: {},
          },
        },
      }),
    );
    const before = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (entry) => entry.id === 'openai',
    )!.connections[0]!;
    expect(before.modelIds).toEqual([]);
    const result = await f.client.updateProviderSettings(
      await f.input('fill-empty-legacy', {
        ...manual('openai', before.baseURL),
        connectionId: before.id,
        credential: 'keep',
        name: 'Filled OpenAI',
      }),
    );
    expect(result.state).toBe('applied');
    const saved = JSON.parse(readFileSync(f.file, 'utf8'));
    expect(saved.providers.legacy.credentialRef).toBe(
      'credential:00000000-0000-0000-0000-000000000001',
    );
    expect(Object.keys(saved.providers)).toEqual(['legacy']);
    const after = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (entry) => entry.id === 'openai',
    )!.connections[0]!;
    expect(after).toMatchObject({
      id: before.id,
      name: 'Filled OpenAI',
      hasCredential: true,
      canWrite: true,
    });
    expect(after.modelIds).toHaveLength(1);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});

test('invalid custom declarations fail closed without exposing URL secrets or changing bytes', async () => {
  const f = await fixture();
  try {
    const source = JSON.stringify({
      providers: {
        invalid: {
          type: 'openai-compatible',
          baseURL: 'https://user:PRIVATE_PASSWORD@invalid.example/v1?key=PRIVATE_QUERY',
          models: { one: {} },
        },
      },
    });
    writeFileSync(f.file, source);
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    expect(view.readSet).toBeNull();
    expect(view.errors.length).toBeGreaterThan(0);
    const connections = view.providers.flatMap((provider) => provider.connections);
    expect(connections).toHaveLength(0);
    expect(JSON.stringify(view)).not.toContain('PRIVATE_');
    expect(readFileSync(f.file, 'utf8')).toBe(source);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
});

test('conflicting hand-edited stable connection IDs cannot authorize deleting a second provider family', async () => {
  const f = await fixture();
  try {
    const source = JSON.stringify({
      modelId: null,
      models: [
        {
          id: 'compatible-model',
          provider: 'compatible',
          connectionId: 'c'.repeat(64),
          baseURL: 'http://127.0.0.1:1234/v1',
          model: 'one',
          enabled: false,
        },
        {
          id: 'ollama-model',
          provider: 'ollama',
          connectionId: 'c'.repeat(64),
          baseURL: 'http://127.0.0.1:1234/v1',
          model: 'two',
          enabled: false,
        },
      ],
    });
    writeFileSync(f.file, source);
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    expect(
      view.providers
        .flatMap((provider) => provider.connections)
        .every((connection) => !connection.canWrite),
    ).toBe(true);
    expect(view.readSet).toBeNull();
    expect(view.errors).toContain('invalid_configuration');
    expect(readFileSync(f.file, 'utf8')).toBe(source);
  } finally {
    await f.close();
  }
});

test('deleted user aliases are never recycled and a saved old route cannot bind to a newly added account', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.file, '{"providers":{}}');
    const operation = {
      ...manual('compatible'),
      kind: 'upsert' as const,
      name: 'Original account',
    };
    expect(
      (await f.client.updateProviderSettings(await f.input('create-original-user', operation)))
        .state,
    ).toBe('applied');
    const original = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (provider) => provider.id === 'compatible',
    )!.connections[0]!;
    const originalModelId = original.modelIds![0]!;
    await f.client.updateProviderSettings(
      await f.input('delete-original-user', {
        ...operation,
        kind: 'remove',
        connectionId: original.id,
        modelNames: [],
        credential: 'none',
      }),
    );
    expect(
      (
        await f.client.updateProviderSettings(
          await f.input('create-replacement-user', {
            ...operation,
            name: 'Different account',
            baseURL: 'http://127.0.0.1:1666/v1',
          }),
        )
      ).state,
    ).toBe('applied');
    const replacement = (await f.client.getProviderSettings({ storeId: f.storeId })).providers.find(
      (provider) => provider.id === 'compatible',
    )!.connections[0]!;
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.modelIds![0]).not.toBe(originalModelId);
    const modelView = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(modelView.models.some((model) => model.id === originalModelId)).toBe(false);
    await f.client.updateModelSettings('user', {
      expectedStoreId: f.storeId,
      commandId: 'enable-replacement-user',
      expectedReadSet: modelView.readSet!,
      operation: { kind: 'enabled', modelId: replacement.modelIds![0]!, enabled: true },
    });
    await f.runtime.createWorkspace({
      expectedStoreId: f.storeId,
      id: 'old-route-workspace',
      name: 'Owned test',
      rootUri: pathToFileURL(f.root).href,
    });
    await f.runtime.createSession({
      expectedStoreId: f.storeId,
      subjectId: 'local-user',
      commandId: 'create-old-route-session',
      sessionId: 'old-route-session',
      workspaceId: 'old-route-workspace',
      title: 'Saved old route',
    });
    await f.client.startRun('old-route-session', {
      expectedStoreId: f.storeId,
      commandId: 'run-deleted-route',
      kind: 'run.start',
      content: 'Owned test, unavailable route',
      modelId: originalModelId,
    });
    const deadline = Date.now() + 5000;
    let command = await f.client.getCommand('run-deleted-route');
    while (command.status !== 'rejected' && command.status !== 'applied') {
      if (Date.now() > deadline) throw Error('old_route_command_timeout');
      await Bun.sleep(5);
      command = await f.client.getCommand('run-deleted-route');
    }
    expect(command).toMatchObject({ status: 'rejected', receipt: { reason: 'model_unavailable' } });
    expect((await f.client.getView('old-route-session')).runs).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('the user provider directory omits host-only routes and retains overridden local assembly connections read-only', async () => {
  const f = await fixture({
    models: [
      {
        id: 'host-only',
        provider: 'compatible',
        baseURL: 'http://127.0.0.1:1555/v1',
        model: 'host-model',
      },
      { id: routeId('local', 'local-model'), remove: true },
    ],
  });
  try {
    const empty = await f.client.getProviderSettings({ storeId: f.storeId });
    expect(empty.providers.every((provider) => provider.connections.length === 0)).toBe(true);
    const source = JSON.stringify({
      providers: { local: { type: 'ollama', models: { 'local-model': { enabled: false } } } },
    });
    writeFileSync(f.file, source);
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    const connections = view.providers.flatMap((provider) => provider.connections);
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      modelIds: [routeId('local', 'local-model')],
      modelNames: ['local-model'],
      canWrite: false,
    });
    expect(readFileSync(f.file, 'utf8')).toBe(source);
  } finally {
    await f.close();
  }
});

test('assembly model tombstones do not create phantom provider rows or invalid model names', async () => {
  const f = await fixture();
  try {
    const source = JSON.stringify({
      modelId: null,
      models: [
        { id: 'removed-model', remove: true },
        {
          id: 'visible-model',
          provider: 'ollama',
          model: 'visible',
          baseURL: 'http://127.0.0.1:11434/v1',
          enabled: false,
        },
      ],
    });
    writeFileSync(f.file, source);
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    expect(view.errors).toContain('invalid_configuration');
    expect(view.providers.flatMap((provider) => provider.connections)).toHaveLength(0);
    expect(readFileSync(f.file, 'utf8')).toBe(source);
  } finally {
    await f.close();
  }
});

test('provider settings report actual local credential state once per connection, with no secret exposure', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.file, '{"providers":{}}');
    const models = Array.from({ length: 95 }, (_, i) => `fixture-model-${i}`);
    const create = await f.client.updateProviderSettings(
      await f.input(
        'credential-health-create',
        {
          ...manual('openai', 'https://api.openai.com/v1'),
          name: 'OpenAI',
          protocol: 'responses',
          modelNames: models,
          initialModelSettings: [{ name: models[0]!, enabled: true }],
        },
        'synthetic-health-key',
      ),
    );
    expect(create.state).toBe('applied');
    const ref = (create.receipt as { opaqueRef: string }).opaqueRef;
    f.credentialReads.length = 0;
    const ordinary = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(ordinary.models).toHaveLength(95);
    expect(f.credentialReads).toEqual([]);
    async function provider() {
      const view = await f.client.getProviderSettings({ storeId: f.storeId });
      const connection = view.providers.find((entry) => entry.id === 'openai')!.connections[0]!;
      expect(JSON.stringify(view)).not.toContain(ref);
      expect(JSON.stringify(view)).not.toContain('synthetic-health-key');
      return connection;
    }
    const available = await provider();
    expect(available).toMatchObject({
      hasCredential: true,
      credentialReadiness: 'available',
      canWrite: true,
    });
    expect(f.credentialReads).toEqual([ref]);
    f.keys.delete(ref);
    const unavailable = await provider();
    expect(unavailable).toMatchObject({
      hasCredential: true,
      credentialReadiness: 'unavailable',
      canWrite: true,
    });
    expect(f.credentialReads).toEqual([ref, ref]);
    const selected = ordinary.models.find((model) => model.enabled)!;
    expect(selected).toBeDefined();
    const readiness = await f.client.getModelSettings('user', {
      storeId: f.storeId,
      checkModelCredential: 'true',
      credentialModelId: selected.id,
    });
    expect(readiness.credentialReadiness).toEqual({ modelId: selected.id, status: 'unavailable' });
    expect(f.credentialReads).toEqual([ref, ref, ref]);
    const replaced = await f.client.updateProviderSettings(
      await f.input(
        'credential-health-repair',
        {
          ...manual('openai', 'https://api.openai.com/v1'),
          protocol: 'responses',
          connectionId: unavailable.id,
          modelNames: models,
        },
        'synthetic-health-new-key',
      ),
    );
    expect(replaced.state).toBe('applied');
    expect((await provider()).credentialReadiness).toBe('available');
    expect((await provider()).id).toBe(unavailable.id);
  } finally {
    await f.close();
  }
});

test('successful vault write without readable replacement never publishes the new key binding', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.file, '{"providers":{}}');
    const operation = { ...manual('openai', 'https://api.openai.com/v1'), kind: 'upsert' as const };
    const create = await f.client.updateProviderSettings(
      await f.input('readback-create', operation, 'fixture-existing-key'),
    );
    expect(create.state).toBe('applied');
    const active = (create.receipt as { opaqueRef: string }).opaqueRef;
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    const connectionId = view.providers.find((entry) => entry.id === 'openai')!.connections[0]!.id;
    const before = readFileSync(f.file, 'utf8');
    f.onPut(() => {
      for (const id of f.keys.keys()) if (id !== active) f.keys.delete(id);
    });
    const replacement = await f.input(
      'readback-failure',
      { ...operation, connectionId, protocol: 'chat-completions' },
      'fixture-missing-key',
    );
    const outcome = await f.client.updateProviderSettings(replacement);
    expect(outcome.state).toBe('outcome_unknown');
    expect(outcome.receipt).toMatchObject({
      status: 'outcome_unknown',
      code: 'credential_unavailable',
      credentialState: 'outcome_unknown',
      configurationState: 'not_attempted',
    });
    expect((outcome.receipt as { opaqueRef?: string }).opaqueRef).toBeUndefined();
    expect(readFileSync(f.file, 'utf8')).toBe(before);
    expect(f.keys.get(active)).toBe('fixture-existing-key');
    expect(await f.client.updateProviderSettings(replacement)).toEqual(outcome);
    expect(f.puts).toBe(2);
    expect(JSON.stringify(outcome)).not.toContain('fixture-missing-key');
  } finally {
    await f.close();
  }
});

test('a blocked local credential read returns unverified without blocking settings indefinitely', async () => {
  const f = await fixture();
  let release!: () => void;
  try {
    const request = await f.input(
      'slow-credential-create',
      manual('openai'),
      'slow-fixture-secret',
    );
    expect((await f.client.updateProviderSettings(request)).state).toBe('applied');
    f.onResolve(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const view = await f.client.getProviderSettings({ storeId: f.storeId });
    const connection = view.providers.find((provider) => provider.id === 'openai')!.connections[0]!;
    expect(connection.hasCredential).toBe(true);
    expect(connection.credentialReadiness).toBeUndefined();
    expect(view.errors).toEqual([]);
  } finally {
    release?.();
    await f.close();
  }
}, 8000);

test('generic credential put requires verified readback before a durable applied receipt', async () => {
  const f = await fixture();
  try {
    f.onPut(() => f.keys.clear());
    const request = {
      expectedStoreId: f.storeId,
      commandId: 'generic-readback',
      secret: 'generic-fixture-secret',
    };
    await expect(f.client.putCredential(request)).rejects.toMatchObject({
      code: 'credential_unavailable',
    });
    expect(await f.client.getHostMutation(request.commandId, { storeId: f.storeId })).toMatchObject(
      {
        state: 'outcome_unknown',
        receipt: { status: 'outcome_unknown', code: 'credential_unavailable' },
      },
    );
    expect(f.puts).toBe(1);
  } finally {
    await f.close();
  }
});

test('one provider submission stages existing preferences, additions, removals and effort choices together', async () => {
  const f = await fixture();
  try {
    const create = await f.input(
      'combined-create',
      { ...manual('deepseek'), kind: 'upsert', modelNames: ['first', 'second', 'third'] },
      'fixture-key',
    );
    await f.client.updateProviderSettings(create);
    const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
    const before = await read();
    const model = before.models.find((m) => m.model === 'second')!;
    const op: ProviderSettingsRequest['operation'] = {
      ...create.operation,
      connectionId: model.connectionId!,
      credential: 'keep',
      modelNames: ['fourth'],
      initialModelSettings: [{ name: 'fourth', alias: '新模型', enabled: true }],
      removeModelNames: ['third'],
      modelChanges: [{ modelId: model.id, enabled: true, contextWindowTokens: 211111 }],
      effortChoices: ['high'],
    };
    const invalid = await f.input('wrong-target', {
      ...op,
      modelChanges: [{ modelId: 'not-a-member', enabled: true }],
    });
    const bytes = readFileSync(f.file, 'utf8');
    expect((await f.client.updateProviderSettings(invalid)).state).toBe('failed');
    expect(readFileSync(f.file, 'utf8')).toBe(bytes);
    const request = await f.input('combined-save', op);
    const receipt = await f.client.updateProviderSettings(request);
    expect(receipt.state).toBe('applied');
    expect(await f.client.updateProviderSettings(request)).toEqual(receipt);
    const after = await read();
    expect(after.models.find((m) => m.id === model.id)).toMatchObject({
      enabled: true,
      contextWindowTokens: 211111,
    });
    expect(after.models.some((m) => m.model === 'third')).toBe(false);
    expect(after.models.find((m) => m.model === 'fourth')).toMatchObject({
      enabled: true,
      alias: '新模型',
    });
    expect(
      after.providerEfforts?.find((p) => p.connectionId === model.connectionId)?.choices,
    ).toEqual(['high']);
    const aliasRequest = await f.input('alias-only', {
      ...create.operation,
      connectionId: model.connectionId!,
      credential: 'keep',
      modelNames: [],
      modelChanges: [{ modelId: model.id, alias: '日常 x1' }],
    });
    expect((await f.client.updateProviderSettings(aliasRequest)).state).toBe('applied');
    const renamed = await read();
    expect(renamed.models.find((m) => m.id === model.id)).toEqual({
      ...after.models.find((m) => m.id === model.id)!,
      alias: '日常 x1',
    });
    expect(renamed.readSet?.effectiveDigest).toBe(after.readSet?.effectiveDigest);
    expect(renamed.readSet?.userEtag).not.toBe(after.readSet?.userEtag);
    for (const alias of ['', '   ', 'bad\nname', 'x'.repeat(121)]) {
      await expect(
        f.client.updateProviderSettings({
          ...aliasRequest,
          commandId: crypto.randomUUID(),
          operation: { ...aliasRequest.operation, modelChanges: [{ modelId: model.id, alias }] },
        }),
      ).rejects.toMatchObject({ code: 'invalid_request' });
    }
    const reset = await f.input('combined-reset', {
      ...create.operation,
      connectionId: model.connectionId!,
      credential: 'keep',
      modelNames: [],
      modelChanges: [{ modelId: model.id, alias: null, contextWindowTokens: null }],
      effortChoices: null,
    });
    expect((await f.client.updateProviderSettings(reset)).state).toBe('applied');
    const cleared = await read();
    expect(cleared.models.find((m) => m.id === model.id)?.alias).toBeUndefined();
    expect(cleared.models.find((m) => m.id === model.id)).toMatchObject({
      enabled: true,
      contextWindowTokens: 262144,
    });
    const fourth = cleared.models.find((row) => row.model === 'fourth')!;
    const raw = readFileSync(f.file, 'utf8');
    const saved = JSON.parse(raw.slice(raw.indexOf('{')));
    const providerKey = Object.keys(saved.providers)[0]!;
    const ref = providerKey + ':fourth';
    saved.agent = {
      ...saved.agent,
      model: ref,
      modelRoles: { fast: { model: ref, purposes: { sessionTitle: { model: ref } } } },
    };
    writeFileSync(f.file, JSON.stringify(saved));
    const rename = await f.input('rename-model-id', {
      ...aliasRequest.operation,
      modelNames: ['first', 'second', 'fourth'],
      modelChanges: [{ modelId: fourth.id, newName: 'fourth-next', contextWindowTokens: 155555 }],
    });
    expect(await f.client.updateProviderSettings(rename)).toMatchObject({ state: 'applied' });
    const afterIdChange = await read();
    expect(afterIdChange.models.some((row) => row.id === fourth.id)).toBe(false);
    const next = afterIdChange.models.find((row) => row.model === 'fourth-next')!;
    expect(next).toMatchObject({
      enabled: true,
      alias: '新模型',
      contextWindowTokens: 155555,
      connectionId: fourth.connectionId,
    });
    const newRef = providerKey + ':fourth-next';
    expect(JSON.parse(readFileSync(f.file, 'utf8')).agent).toMatchObject({
      modelRoles: { fast: { model: newRef, purposes: { sessionTitle: { model: newRef } } } },
    });
    const duplicate = await f.input('rename-duplicate', {
      ...aliasRequest.operation,
      modelChanges: [{ modelId: next.id, newName: 'second' }],
    });
    expect(await f.client.updateProviderSettings(duplicate)).toMatchObject({
      state: 'failed',
      receipt: { code: 'invalid_provider_model_names' },
    });
    expect((await read()).models).toEqual(afterIdChange.models);
    expect(
      cleared.providerEfforts?.find((p) => p.connectionId === model.connectionId)?.choices,
    ).toBeNull();
  } finally {
    await f.close();
  }
});
