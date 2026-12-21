import { expect, test } from 'bun:test';
import { act, useState } from 'react';
import type { NativeBridge, NativeModelSettingsFacts, NativeState } from '../../src/native-bridge';
import { NativeModelCatalogueRevision } from '../../src/native-model-catalogue-revision';
import type { NativeModelChoice } from '../../src/native-model-picker';
import { isNativeSettingsIntent } from '../../src/native-settings-bridge';
import { facts, fixture, NativeModelPicker } from './native-model-picker-dom/fixture';

function state(phase: 'submitting' | 'applied' | 'failed', storeId = 'store'): NativeState {
  return {
    generation: 1,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    modelSettingsSubmissions: [
      {
        kind: 'settings.models.submission',
        storeId,
        phase,
        commandId: 'newly-enabled',
        observationId: 1,
        scope: 'user',
        operation: { kind: 'enabled', modelId: 'disabled', enabled: true },
      },
    ],
  };
}

test('late durable commit after Settings closes invalidates once and rejects the old picker response', async () => {
  const f = fixture();
  const revisions = new NativeModelCatalogueRevision();
  let revision = 0;
  let reads = 0;
  let resolveOld!: (value: NativeModelSettingsFacts) => void;
  const old = new Promise<NativeModelSettingsFacts>((resolve) => {
    resolveOld = resolve;
  });
  const fresh = structuredClone(facts);
  fresh.models.find((model) => model.id === 'disabled')!.enabled = true;
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async () => (++reads === 1 ? old : structuredClone(fresh)),
  };
  const chosen: NativeModelChoice[] = [];
  function Picker({ revision }: { revision: number }) {
    const [value, setValue] = useState<NativeModelChoice>({});
    return (
      <NativeModelPicker
        bridge={bridge}
        generation={1}
        preparing={{ storeId: 'store' }}
        revision={String(revision)}
        value={value}
        onChange={(next) => {
          chosen.push(next);
          setValue(next);
        }}
        onReady={() => {}}
      />
    );
  }
  try {
    expect(revisions.observe(state('submitting'), 'store')).toBe(false);
    await act(async () => f.root.render(<Picker revision={revision} />));
    expect(reads).toBe(1);
    expect(revisions.observe(state('applied', 'foreign'), 'store')).toBe(false);
    expect(revisions.observe(state('failed'), 'store')).toBe(false);
    // No Settings callback: Main settles the original command after overlay retirement.
    if (revisions.observe(state('applied'), 'store')) revision++;
    await act(async () => f.root.render(<Picker revision={revision} />));
    expect(reads).toBe(2);
    expect(
      revisions.commit({ generation: 1, storeId: 'store', commandIds: ['newly-enabled'] }),
    ).toBe(false);
    expect(revisions.observe(state('applied'), 'store')).toBe(false);
    await act(async () => resolveOld(facts));
    expect(chosen).toEqual([]);
    await f.click('模型：选择模型');
    await f.click('选择模型，当前 未选择');
    await f.click('选择模型 disabled');
    expect(chosen).toEqual([{ modelId: 'disabled' }]);
    expect(reads).toBe(2);
  } finally {
    resolveOld(facts);
    await f.close();
  }
});

test('applied notices are closed data, deduplicate watcher order and reject retired scopes', () => {
  const revisions = new NativeModelCatalogueRevision();
  const commit = { generation: 1, storeId: 'store', commandIds: ['newly-enabled'] };
  expect(isNativeSettingsIntent({ type: 'saved', commit })).toBe(true);
  expect(isNativeSettingsIntent({ type: 'saved' })).toBe(true);
  expect(isNativeSettingsIntent({ type: 'saved', commit: { ...commit, secret: 'no' } })).toBe(
    false,
  );
  expect(isNativeSettingsIntent({ type: 'saved', commit: { ...commit, commandIds: [] } })).toBe(
    false,
  );
  expect(revisions.observe(state('submitting'), 'store')).toBe(false);
  expect(revisions.commit(commit)).toBe(true);
  expect(revisions.observe(state('applied'), 'store')).toBe(false);
  expect(revisions.observe({ ...state('submitting'), generation: 2 }, 'store')).toBe(false);
  expect(revisions.commit(commit)).toBe(false);
  expect(revisions.commit({ ...commit, generation: 2 })).toBe(true);
});
