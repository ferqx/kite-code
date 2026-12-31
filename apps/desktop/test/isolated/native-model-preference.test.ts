import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { nativeDisplayPreferences, nativeModelPreferences } from '../../electron/model-preference';
import {
  registerNativeModelPreferenceIpc,
  registerNativePlanModeIpc,
} from '../../electron/native-ipc';
import type { NativeRootWindow } from '../../electron/native-root-window';
import type {
  NativeModelPreferenceBridge,
  NativeModelPreferenceReply,
} from '../../src/native-model-preference-bridge';
import { nativeModelPreferenceChannel } from '../../src/native-model-preference-bridge';
import {
  type NativePlanModeBridge,
  type NativePlanModeReply,
  nativePlanModeChannel,
} from '../../src/native-plan-mode';

function cleanPreferences(root: string) {
  const directory = join(root, 'preferences');
  for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
  rmdirSync(directory);
  rmdirSync(root);
}

test('host display preferences survive reopening, isolate Stores, and preserve corrupt bytes on reads', () => {
  const root = temporaryDirectory('kite-model-preference-');
  const directory = join(root, 'preferences');
  try {
    const openPreferences = () =>
      nativeDisplayPreferences(
        directory,
        (v): v is boolean => typeof v === 'boolean',
        5,
        'plan_mode',
      );
    const preferences = openPreferences();
    expect(preferences.read('store')).toBeNull();
    preferences.remember('store', true);
    const cold = openPreferences();
    expect(cold.read('store')).toBe(true);
    expect(cold.read('other')).toBeNull();
    const file = join(directory, readdirSync(directory)[0]!);
    for (const raw of ['}', 'null', 'true  ']) {
      writeFileSync(file, raw);
      expect(() => cold.read('store')).toThrow('plan_mode_unavailable');
      expect(readFileSync(file, 'utf8')).toBe(raw);
    }
    cold.remember('store', false);
    expect(preferences.read('store')).toBe(false);
    expect(() => preferences.remember('store', 'true' as unknown as boolean)).toThrow(
      'plan_mode_invalid',
    );
    expect(readdirSync(directory)).toHaveLength(1);
  } finally {
    cleanPreferences(root);
  }
});

test('host model preferences survive reopening, isolate Stores, and preserve corrupt bytes on reads', () => {
  const root = temporaryDirectory('kite-model-preference-');
  const directory = join(root, 'preferences');
  try {
    const preferences = nativeModelPreferences(directory);
    expect(preferences.read('store')).toBeNull();
    preferences.remember('store', { modelId: 'a', reasoningEffort: 'high' });
    const cold = nativeModelPreferences(directory);
    expect(cold.read('store')).toEqual({ modelId: 'a', reasoningEffort: 'high' });
    expect(cold.read('other')).toBeNull();
    const file = join(directory, readdirSync(directory)[0]!);
    for (const raw of ['broken', '{"modelId":"a","extra":true}', 'x'.repeat(1025)]) {
      writeFileSync(file, raw);
      expect(() => cold.read('store')).toThrow('model_preference_unavailable');
      expect(readFileSync(file, 'utf8')).toBe(raw);
    }
    cold.remember('store', { modelId: 'b' });
    expect(preferences.read('store')).toEqual({ modelId: 'b' });
    expect(() => preferences.remember('../escape', { modelId: 'bad id' })).toThrow(
      'model_preference_invalid',
    );
    expect(() => preferences.read('bad\u0000store')).toThrow('model_preference_invalid');
    expect(readdirSync(directory)).toHaveLength(1);
  } finally {
    cleanPreferences(root);
  }
});

test('actual preload and host IPC persist only bounded model preferences from the exact main frame', async () => {
  const root = temporaryDirectory('kite-model-preference-ipc-');
  type Handler = (
    event: IpcMainInvokeEvent,
    input: unknown,
  ) => NativeModelPreferenceReply | NativePlanModeReply;
  const handlers = new Map<string, Handler>();
  const frame = { url: 'http://127.0.0.1:41001/' };
  const contents = { mainFrame: frame };
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const preferences = nativeModelPreferences(join(root, 'preferences'));
  const port = {
    ipcMain: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    } as unknown as IpcMain,
    window: () =>
      ({ isDestroyed: () => false, webContents: contents }) as unknown as NativeRootWindow,
    rendererUrl: frame.url,
  };
  const stop = registerNativeModelPreferenceIpc({ ...port, preferences: () => preferences });
  const stopPlan = registerNativePlanModeIpc({
    ...port,
    preferences: () =>
      nativeDisplayPreferences(
        join(root, 'preferences'),
        (value): value is boolean => typeof value === 'boolean',
        5,
        'plan_mode',
      ),
  });
  try {
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../../electron/preload.ts')],
      target: 'node',
      format: 'cjs',
      external: ['electron'],
    });
    expect(built.success).toBe(true);
    let bridge!: NativeModelPreferenceBridge & NativePlanModeBridge;
    runInNewContext(await built.outputs[0]!.text(), {
      process: { platform: process.platform },
      document: { defaultView: null },
      exports: {},
      module: { exports: {} },
      require(name: string) {
        if (name !== 'electron') throw Error('unexpected_dependency');
        return {
          contextBridge: {
            exposeInMainWorld: (_key: string, value: typeof bridge) => {
              bridge = value;
            },
          },
          ipcRenderer: {
            on() {},
            invoke: (channel: string, input: unknown) => handlers.get(channel)!(event, input),
          },
        };
      },
    });
    expect(await bridge.readRecommendedModel('store')).toBeNull();
    await bridge.rememberRecommendedModel('store', { modelId: 'b', reasoningEffort: 'ultar' });
    expect(await bridge.readRecommendedModel('store')).toEqual({
      modelId: 'b',
      reasoningEffort: 'ultar',
    });
    const handler = handlers.get(nativeModelPreferenceChannel)!;
    for (const denied of [
      { ...event, senderFrame: { url: frame.url } },
      { ...event, sender: { mainFrame: frame } },
      { ...event, senderFrame: { url: 'http://127.0.0.1:41002/' } },
    ]) {
      expect(
        handlers.get(nativePlanModeChannel)!(denied as IpcMainInvokeEvent, {
          action: 'read',
          storeId: 'store',
          sessionId: 'session',
        }).ok,
      ).toBe(false);
      expect(handler(denied as IpcMainInvokeEvent, { action: 'read', storeId: 'store' }).ok).toBe(
        false,
      );
    }
    for (const input of [
      { action: 'read', storeId: 'store', path: root },
      { action: 'remember', storeId: 'store', choice: { modelId: 'a', extra: true } },
      {
        action: 'remember',
        storeId: 'store',
        choice: { modelId: 'a', reasoningEffort: 'invalid' },
      },
    ])
      expect(handler(event, input).ok).toBe(false);
    expect(preferences.read('store')).toEqual({ modelId: 'b', reasoningEffort: 'ultar' });
    expect(await bridge.readPlanMode('store', 'session')).toBe(false);
    await bridge.rememberPlanMode('store', 'session', true);
    expect(await bridge.readPlanMode('store', 'session')).toBe(true);
    expect(await bridge.readPlanMode('store', 'other-session')).toBe(false);
    expect(await bridge.readPlanMode('other-store', 'session')).toBe(false);
    const planHandler = handlers.get(nativePlanModeChannel)!;
    expect(
      planHandler(event, {
        action: 'remember',
        storeId: 'store',
        sessionId: 'session',
        active: true,
        path: root,
      }).ok,
    ).toBe(false);
    expect(
      planHandler({ ...event, senderFrame: { url: frame.url } } as IpcMainInvokeEvent, {
        action: 'read',
        storeId: 'store',
        sessionId: 'session',
      }).ok,
    ).toBe(false);
    await bridge.rememberPlanMode('store', 'session', false);
    expect(await bridge.readPlanMode('store', 'session')).toBe(false);
  } finally {
    stopPlan();
    stop();
    cleanPreferences(root);
  }
});
