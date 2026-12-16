import type { Input, IpcMain, MenuItemConstructorOptions } from 'electron';
import type { NativeReply } from '../src/native-bridge';
import {
  type NativeWindowMenuAction,
  type NativeWindowMenuRequest,
  nativeWindowMenuChannel,
} from '../src/native-menu-bridge';
import { nativeText } from './native-copy';
import { assertNativeSender } from './native-ipc';
import type { NativeRootWindow as BrowserWindow } from './native-root-window';

export function nativeWindowMenuTemplate(options: {
  applicationEnabled: boolean;
  dispatch: (action: NativeWindowMenuAction) => void;
}): MenuItemConstructorOptions[] {
  return [
    {
      id: 'file',
      label: nativeText('file'),
      submenu: [
        {
          label: nativeText('newChat'),
          accelerator: 'Ctrl+N',
          registerAccelerator: false,
          enabled: options.applicationEnabled,
          click: () => options.dispatch('new-conversation'),
        },
        {
          label: nativeText('addProject'),
          accelerator: 'Ctrl+O',
          registerAccelerator: false,
          enabled: options.applicationEnabled,
          click: () => options.dispatch('add-workspace'),
        },
        {
          label: nativeText('settings'),
          accelerator: 'Ctrl+,',
          registerAccelerator: false,
          enabled: options.applicationEnabled,
          click: () => options.dispatch('settings'),
        },
        { type: 'separator' },
        { label: nativeText('hideWindow'), role: 'close' },
        { label: nativeText('quit'), role: 'quit', accelerator: 'Ctrl+Q' },
      ],
    },
    {
      id: 'edit',
      label: nativeText('edit'),
      submenu: [
        { label: nativeText('undo'), role: 'undo' },
        { label: nativeText('redo'), role: 'redo' },
        { type: 'separator' },
        { label: nativeText('cut'), role: 'cut' },
        { label: nativeText('copy'), role: 'copy' },
        { label: nativeText('paste'), role: 'paste' },
        { label: nativeText('delete'), role: 'delete' },
        { type: 'separator' },
        { label: nativeText('selectAll'), role: 'selectAll' },
      ],
    },
    {
      id: 'view',
      label: nativeText('view'),
      submenu: [
        { label: nativeText('zoomIn'), role: 'zoomIn' },
        { label: nativeText('zoomOut'), role: 'zoomOut' },
        { label: nativeText('actualSize'), role: 'resetZoom' },
        { type: 'separator' },
        { label: nativeText('toggleFullScreen'), role: 'togglefullscreen' },
      ],
    },
    {
      id: 'help',
      label: nativeText('help'),
      submenu: [{ label: nativeText('aboutKite'), role: 'about' }],
    },
  ];
}

export function nativeWindowMenuShortcut(input: Input): NativeWindowMenuAction | undefined {
  if (
    input.type !== 'keyDown' ||
    input.isAutoRepeat ||
    input.isComposing ||
    !input.control ||
    input.alt ||
    input.meta ||
    input.shift
  )
    return undefined;
  const key = input.key.toLowerCase();
  if (key === 'n') return 'new-conversation';
  if (key === 'o') return 'add-workspace';
  if (key === ',') return 'settings';
  return undefined;
}

/** A window-only port; application actions still enter the existing renderer controller. */
export function registerNativeWindowMenuIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  platform: string;
  showMenu: (window: BrowserWindow, request: NativeWindowMenuRequest) => Promise<void>;
}) {
  options.ipcMain.handle(
    nativeWindowMenuChannel,
    async (event, payload: unknown): Promise<NativeReply> => {
      try {
        const window = options.window();
        assertNativeSender(event, window, options.rendererUrl);
        if (options.platform !== 'win32') throw Error('native_window_menu_unavailable');
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
          throw Error('invalid_native_request');
        const input = payload as Record<string, unknown>;
        if (
          Object.keys(input).length !== 4 ||
          !Object.keys(input).every((key) =>
            ['menu', 'x', 'y', 'applicationEnabled'].includes(key),
          ) ||
          !['application', 'file', 'edit', 'view', 'help'].includes(input.menu as string) ||
          typeof input.applicationEnabled !== 'boolean' ||
          !Number.isSafeInteger(input.x) ||
          !Number.isSafeInteger(input.y)
        )
          throw Error('invalid_native_request');
        const [width, height] = window!.getContentSize();
        if (width === undefined || height === undefined) throw Error('native_window_menu_failed');
        const zoom = window!.webContents.getZoomFactor();
        const x = (input.x as number) * zoom,
          y = (input.y as number) * zoom;
        if (x < 0 || x > width || y < 0 || y > height) throw Error('invalid_native_request');
        await options.showMenu(window!, {
          menu: input.menu as NativeWindowMenuRequest['menu'],
          applicationEnabled: input.applicationEnabled,
          x: Math.round(x),
          y: Math.round(y),
        });
        return { ok: true, value: null };
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return {
          ok: false,
          code: [
            'native_sender_denied',
            'invalid_native_request',
            'native_window_menu_unavailable',
          ].includes(code)
            ? code
            : 'native_window_menu_failed',
        };
      }
    },
  );
  return () => options.ipcMain.removeHandler(nativeWindowMenuChannel);
}
