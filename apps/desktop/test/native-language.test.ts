import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { normalizeDialogLanguage, resolveLanguage } from '@kite-ai/i18n/locale';
import type { WebContents } from 'electron';
import { nativeText } from '../electron/native-copy';
import {
  bindNativeLanguage,
  initializeNativeLanguage,
  nativeDialogLanguage,
  nativeLocale,
} from '../electron/native-language-host';
import { languageChannel, locales, systemLocale } from '../electron/native-locale';

function surface(kind: 'root' | 'settings' | 'viewer' | 'trajectory') {
  const url = 'file:///kite/' + kind + '.html';
  const messages: unknown[][] = [];
  let handler:
    | ((event: unknown, value: unknown) => Promise<boolean | 'unknown'> | boolean)
    | undefined;
  const ipc = Object.assign(new EventEmitter(), {
    handle(_channel: string, callback: typeof handler) {
      handler = callback;
    },
  });
  let closed = false;
  const page = Object.assign(new EventEmitter(), {
    ipc,
    mainFrame: { url },
    isDestroyed: () => closed,
    send: (...args: unknown[]) => messages.push(args),
  });
  bindNativeLanguage(page as unknown as WebContents, url, kind);
  return {
    page,
    messages,
    save: (value: unknown) => handler?.({ sender: page, senderFrame: page.mainFrame }, value),
    observed: (id: unknown, value: unknown, locale: unknown) =>
      ipc.emit(
        languageChannel + ':read',
        { sender: page, senderFrame: page.mainFrame },
        id,
        value,
        locale,
      ),
    confirm: (id: unknown, locale: unknown) =>
      ipc.emit(
        languageChannel + ':save',
        { sender: page, senderFrame: page.mainFrame },
        id,
        locale,
      ),
    send: (...args: unknown[]) =>
      ipc.emit(languageChannel, { sender: page, senderFrame: page.mainFrame }, ...args),
    close: () => {
      closed = true;
      page.emit('destroyed');
    },
  };
}

test('native language mirrors only trusted root and settings changes across isolated viewers', async () => {
  initializeNativeLanguage('zh-HK');
  const root = surface('root'),
    settings = surface('settings'),
    viewer = surface('viewer'),
    trajectory = surface('trajectory');
  try {
    viewer.send();
    expect(viewer.messages.at(-1)).toEqual([languageChannel, 'system', 'zh-TW']);
    for (const locale of locales) {
      const before = nativeLocale();
      const saved = settings.save(locale);
      expect(nativeLocale()).toBe(before);
      const [, id, value] = root.messages.at(-1)!;
      expect(value).toBe(locale);
      root.confirm(id, locale);
      expect(await saved).toBe(true);
      expect(root.messages.at(-1)).toEqual([languageChannel, locale, locale]);
      expect(viewer.messages.at(-1)).toEqual([languageChannel, locale, locale]);
      expect(normalizeDialogLanguage(nativeDialogLanguage())).toBe(locale);
      expect(settings.messages.at(-1)).toEqual([
        languageChannel,
        locale,
        locale,
        nativeText('settingsWindowTitle'),
      ]);
      expect(trajectory.messages.at(-1)).toEqual([
        languageChannel,
        locale,
        locale,
        nativeText('trajectoryWindowTitle'),
      ]);
    }
    root.send('ko-KR', 'ko-KR');
    const failed = settings.save('ja-JP');
    const id = root.messages.at(-1)![1];
    viewer.confirm(id, 'ja-JP');
    expect(settings.save('en-US')).toBe(false);
    root.confirm(id, undefined);
    expect(await failed).toBe(false);
    expect(nativeLocale()).toBe('ko-KR');
    const again = settings.save('ja-JP');
    root.confirm(id, 'ja-JP');
    expect(nativeLocale()).toBe('ko-KR');
    root.confirm(root.messages.at(-1)![1], 'ja-JP');
    expect(await again).toBe(true);
    root.send('ko-KR', 'ko-KR');
    const count = root.messages.length;
    root.send('unknown', 'en-US');
    settings.send('ja-JP', 'en-US');
    viewer.send('en-US', 'en-US');
    trajectory.send('en-US', 'en-US');
    settings.page.ipc.emit(
      languageChannel,
      { sender: root.page, senderFrame: settings.page.mainFrame },
      'en-US',
      'en-US',
    );
    root.page.ipc.emit(languageChannel, { sender: root.page, senderFrame: {} }, 'en-US', 'en-US');
    settings.page.mainFrame.url = 'https://example.invalid/';
    settings.send('en-US', 'en-US');
    expect(root.messages.length).toBe(count);
    expect(nativeLocale()).toBe('ko-KR');
    const received = viewer.messages.length;
    viewer.close();
    root.send('system', 'ja-JP');
    expect(viewer.messages.length).toBe(received);
    expect(nativeLocale()).toBe('ja-JP');
  } finally {
    root.send('system', 'zh-CN');
    trajectory.close();
    root.close();
    settings.close();
    viewer.close();
  }
});
test('native menus and renderer resolve the same locales', () => {
  for (const locale of [...locales, 'zh-HK', 'zh-Hant', 'zh-Hans-SG', 'en-GB', 'fr', 'bad_tag'])
    expect(systemLocale(locale)).toBe(resolveLanguage(locale));
});

test('language save expires without publication and a late reply cannot settle a retry', async () => {
  const root = surface('root'),
    settings = surface('settings');
  try {
    const before = nativeLocale();
    const save = settings.save('ja-JP');
    const id = root.messages.at(-1)![1];
    expect(await save).toBe('unknown');
    expect(root.messages.at(-1)).toEqual([languageChannel + ':read', id]);
    expect(nativeLocale()).toBe(before);
    const retry = settings.save('ko-KR');
    const retryId = root.messages.at(-1)![1];
    expect(retryId).not.toBe(id);
    root.confirm(id, 'ja-JP');
    root.observed(id, 'ja-JP', 'ja-JP');
    expect(nativeLocale()).toBe(before);
    root.confirm(retryId, 'ko-KR');
    expect(await retry).toBe(true);
    expect(nativeLocale()).toBe('ko-KR');
    const abandoned = settings.save('ja-JP');
    root.close();
    expect(await abandoned).toBe(false);
    expect(nativeLocale()).toBe('ko-KR');
  } finally {
    settings.close();
    root.close();
    const reset = surface('root');
    reset.send('system', 'zh-CN');
    reset.close();
  }
}, 10000);

test('an expired save reconciles the actual preference and never repeats the write', async () => {
  const root = surface('root'),
    settings = surface('settings'),
    viewer = surface('viewer');
  try {
    for (const persisted of ['ja-JP', 'system'] as const) {
      root.send('system', 'en-US');
      const start = root.messages.length;
      const saving = settings.save('ja-JP');
      const [, id] = root.messages.at(-1)!;
      await Bun.sleep(5100);
      expect(root.messages.at(-1)).toEqual([languageChannel + ':read', id]);
      expect(
        root.messages.slice(start).filter(([channel]) => channel === languageChannel + ':save'),
      ).toHaveLength(1);
      viewer.observed(id, 'ja-JP', 'ja-JP');
      root.confirm(id, 'ja-JP');
      expect(nativeLocale()).toBe('en-US');
      const actual = persisted === 'system' ? 'en-US' : 'ja-JP';
      root.observed(id, persisted, actual);
      expect(await saving).toBe(persisted === 'ja-JP');
      expect(nativeLocale()).toBe(actual);
      expect(settings.messages.at(-1)?.slice(0, 3)).toEqual([languageChannel, persisted, actual]);
      root.confirm(id, 'ja-JP');
      expect(nativeLocale()).toBe(actual);
    }
  } finally {
    root.send('system', 'zh-CN');
    viewer.close();
    settings.close();
    root.close();
  }
}, 18000);
