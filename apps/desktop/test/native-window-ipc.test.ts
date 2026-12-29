import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { registerNativeIpc, registerNativeWindowIpc } from '../electron/native-ipc';
import {
  type NativeReply,
  type NativeWindowAppearance,
  type NativeWindowAppearanceReply,
  nativeChannel,
  nativeClipboardChannel,
  nativeWindowAppearanceChannel,
  nativeWindowMaximizeChannel,
} from '../src/native-bridge';

type WindowReply = NativeReply | NativeWindowAppearanceReply;
type Handler = (event: IpcMainInvokeEvent, payload: unknown) => WindowReply | Promise<WindowReply>;

function fixture(
  rendererUrl = pathToFileURL(join(tmpdir(), 'kite-native-ipc/index.html')).href,
  backgroundMaterial: NativeWindowAppearance['backgroundMaterial'] = 'mica',
  failure = Error('native_connection_unavailable'),
) {
  const frame = { url: rendererUrl },
    contents = { mainFrame: frame },
    copied: string[] = [],
    images: { width: number; height: number; bgra: Uint8Array }[] = [],
    zooms: boolean[] = [];
  let maximized = false,
    destroyed = false,
    callerOpens = 0,
    fail = false;
  const zoom = (value: boolean) => {
    if (fail) throw Error('unrelated OS details /private/original');
    maximized = value;
    zooms.push(value);
  };
  const window = {
      webContents: contents,
      isDestroyed: () => destroyed,
      isMaximized: () => maximized,
      maximize: () => zoom(true),
      unmaximize: () => zoom(false),
    } as unknown as BrowserWindow,
    event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent,
    handlers = new Map<string, Handler>(),
    ipcMain = {
      handle(channel: string, handler: Handler) {
        handlers.set(channel, handler);
      },
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
    } as unknown as IpcMain;
  registerNativeIpc({
    ipcMain,
    window: () => window,
    rendererUrl: frame.url,
    caller: async () => {
      callerOpens++;
      throw failure;
    },
  });
  const close = registerNativeWindowIpc({
    ipcMain,
    window: () => window,
    rendererUrl: frame.url,
    writeClipboardText: (text) => {
      if (fail) throw Error('unrelated OS details /private/original');
      copied.push(text);
    },
    writeClipboardImage: async (width, height, bgra) => {
      if (fail) throw Error('unrelated OS details /private/original');
      images.push({ width, height, bgra });
    },
    getAppearance: () => ({ backgroundMaterial }),
  });
  return {
    rendererUrl,
    frame,
    event,
    copied,
    images,
    zooms,
    handlers,
    close,
    destroy: () => {
      destroyed = true;
    },
    fail: () => {
      fail = true;
    },
    get callerOpens() {
      return callerOpens;
    },
    send: (channel: string, payload?: unknown, sender = event) =>
      handlers.get(channel)!(sender, payload),
  };
}

test('original text and both zoom states use only the current window host, even after a Service attach failure', async () => {
  const f = fixture(),
    text = '完整原文\r\n雪🙂\n';
  expect(await f.send(nativeClipboardChannel, { text })).toEqual({ ok: true, value: null });
  expect(await f.send(nativeWindowMaximizeChannel)).toEqual({ ok: true, value: null });
  expect(await f.send(nativeWindowAppearanceChannel)).toEqual({
    ok: true,
    value: { backgroundMaterial: 'mica' },
  });
  expect(await f.send(nativeWindowMaximizeChannel)).toEqual({ ok: true, value: null });
  expect(f.copied).toEqual([text]);
  expect(f.zooms).toEqual([true, false]);
  expect(f.callerOpens).toBe(0);
  expect(await f.send(nativeChannel, { method: 'attach' })).toEqual({
    ok: false,
    code: 'native_connection_unavailable',
  });
  expect(await f.send(nativeClipboardChannel, { text: '' })).toEqual({ ok: true, value: null });
  expect(f.copied).toEqual([text, '']);
  expect(f.callerOpens).toBe(1);
  f.close();
  expect(f.handlers.has(nativeClipboardChannel)).toBe(false);
  expect(f.handlers.has(nativeWindowMaximizeChannel)).toBe(false);
  expect(f.handlers.has(nativeWindowAppearanceChannel)).toBe(false);
  expect(f.handlers.has(nativeChannel)).toBe(true);
});

test.each([
  'none',
  'vibrancy',
  'acrylic',
] as const)('development HTTP renderer retains exact main-frame, origin and document scope for window operations (%s)', async (backgroundMaterial) => {
  const f = fixture('http://127.0.0.1:43219/', backgroundMaterial);
  expect(await f.send(nativeWindowAppearanceChannel)).toEqual({
    ok: true,
    value: { backgroundMaterial },
  });
  expect(await f.send(nativeClipboardChannel, { text: 'development' })).toEqual({
    ok: true,
    value: null,
  });
  for (const url of [
    'http://127.0.0.1:43220/',
    'http://localhost:43219/',
    'http://127.0.0.1:43219/foreign',
  ]) {
    f.frame.url = url;
    expect(await f.send(nativeClipboardChannel, { text: 'foreign' })).toEqual({
      ok: false,
      code: 'native_sender_denied',
    });
    expect(await f.send(nativeWindowAppearanceChannel)).toEqual({
      ok: false,
      code: 'native_sender_denied',
    });
  }
  expect(f.copied).toEqual(['development']);
});

test('original 1 MiB UTF-8 clipboard boundary and closed payloads reject without truncation or host effects', async () => {
  const f = fixture(),
    atLimit = '🙂'.repeat(262144);
  expect(await f.send(nativeClipboardChannel, { text: atLimit })).toEqual({
    ok: true,
    value: null,
  });
  expect(f.copied).toEqual([atLimit]);
  for (const text of [`${atLimit}a`, '雪'.repeat(349526), undefined, 1])
    expect(await f.send(nativeClipboardChannel, { text })).toEqual({
      ok: false,
      code: 'invalid_native_clipboard_text',
    });
  for (const payload of [null, [], { text: 'original', path: '/unrelated' }])
    expect(await f.send(nativeClipboardChannel, payload)).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
  for (const payload of [null, {}, 2])
    expect(await f.send(nativeWindowMaximizeChannel, payload)).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
  for (const payload of [null, {}, 2])
    expect(await f.send(nativeWindowAppearanceChannel, payload)).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
  expect(f.copied).toEqual([atLimit]);
  expect(f.zooms).toEqual([]);
  expect(f.callerOpens).toBe(0);
});

test('the trusted window can copy only a bounded, complete bitmap without reading a file or session', async () => {
  const f = fixture();
  const bitmap = { width: 2, height: 1, bgra: new Uint8Array([3, 2, 1, 255, 6, 5, 4, 255]) };
  expect(await f.send(nativeClipboardChannel, bitmap)).toEqual({ ok: true, value: null });
  for (const patch of [
    { width: 0 },
    { width: 1.5 },
    { width: -1 },
    { height: NaN },
    { height: Infinity },
    { width: 8193, bgra: new Uint8Array(8193 * 4) },
    { height: 8193, bgra: new Uint8Array(8193 * 8) },
    { width: 4096, height: 2049, bgra: new Uint8Array(4096 * 2049 * 4) },
    { bgra: [3, 2, 1, 255, 6, 5, 4, 255] },
    { bgra: new Uint8Array(7) },
    { bgra: new Uint8Array(9) },
  ])
    expect(await f.send(nativeClipboardChannel, { ...bitmap, ...patch })).toEqual({
      ok: false,
      code: 'invalid_native_clipboard_image',
    });
  for (const patch of [{ text: 'x' }, { path: 'x.png' }, { x: 0, y: 0 }])
    expect(await f.send(nativeClipboardChannel, { ...bitmap, ...patch })).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
  const subframe = { ...f.event, senderFrame: { url: f.frame.url } } as IpcMainInvokeEvent;
  expect(await f.send(nativeClipboardChannel, bitmap, subframe)).toEqual({
    ok: false,
    code: 'native_sender_denied',
  });
  f.fail();
  expect(await f.send(nativeClipboardChannel, bitmap)).toEqual({
    ok: false,
    code: 'native_clipboard_failed',
  });
  expect(f.images).toEqual([bitmap]);
  expect(f.copied).toEqual([]);
  expect(f.callerOpens).toBe(0);
  f.close();
});

test('foreign documents, subframes and closed windows cannot act; OS failures return safe failure replies', async () => {
  const f = fixture();
  const denied = async (sender = f.event) => {
    expect(await f.send(nativeClipboardChannel, { text: 'original' }, sender)).toEqual({
      ok: false,
      code: 'native_sender_denied',
    });
    expect(await f.send(nativeWindowMaximizeChannel, undefined, sender)).toEqual({
      ok: false,
      code: 'native_sender_denied',
    });
    expect(await f.send(nativeWindowAppearanceChannel, undefined, sender)).toEqual({
      ok: false,
      code: 'native_sender_denied',
    });
  };
  await denied({ ...f.event, senderFrame: { url: f.frame.url } } as IpcMainInvokeEvent);
  f.frame.url = pathToFileURL(join(tmpdir(), 'foreign.html')).href;
  await denied();
  f.frame.url = f.rendererUrl;
  f.fail();
  expect(await f.send(nativeClipboardChannel, { text: 'original' })).toEqual({
    ok: false,
    code: 'native_clipboard_failed',
  });
  expect(await f.send(nativeWindowMaximizeChannel)).toEqual({
    ok: false,
    code: 'native_window_failed',
  });
  f.destroy();
  await denied();
  expect(f.copied).toEqual([]);
  expect(f.zooms).toEqual([]);
  expect(f.callerOpens).toBe(0);
});

test('startup translates only known access errors without exposing paths or changing ordinary IPC', async () => {
  for (const [code, expected] of [
    ['EACCES', 'startup_access_denied'],
    ['EPERM', 'startup_access_denied'],
    ['EBUSY', 'startup_file_busy'],
    ['EUNKNOWN', 'native_request_failed'],
  ] as const) {
    const f = fixture(
      undefined,
      undefined,
      Object.assign(Error('private path /private/original'), { code }),
    );
    try {
      expect(await f.send(nativeChannel, { method: 'attach' })).toEqual({
        ok: false,
        code: expected,
      });
      expect(await f.send(nativeChannel, { method: 'state', generation: 1 })).toEqual({
        ok: false,
        code: 'native_request_failed',
      });
    } finally {
      f.close();
    }
  }
});
