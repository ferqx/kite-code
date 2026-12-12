import type {
  DesktopMenuIcon,
  SidebarContextMenuRequest,
  SidebarMenuIcon,
} from '@kite-ai/ui/desktop';
import type {
  BaseWindow,
  ContextMenuParams,
  IpcMainInvokeEvent,
  MenuItemConstructorOptions,
  Point,
  WebFrameMain,
} from 'electron';
import * as electron from 'electron';
import { nativeSidebarContextMenuChannel } from '../src/native-menu-bridge';
import type { NativeRootWindow } from './native-root-window';
import { officePreviewScheme } from './office-preview-frame';

const activeMenus = new WeakMap<BaseWindow, Promise<void>>();

// Only the host resolves icon identifiers. Never give Electron a renderer-supplied path.
const sidebarIcons = {
  folder: true,
  edit: true,
  trash: true,
  pin: true,
  unpin: true,
  read: true,
  unread: true,
  section: true,
  add: true,
  fork: true,
  copy: true,
  check: true,
  remove: true,
} satisfies Record<SidebarMenuIcon, true>;

declare const __KITE_DESKTOP_MACOS_MENU_ICONS__: Record<DesktopMenuIcon, [string, string]>;
const images = new Map<DesktopMenuIcon, electron.NativeImage>();

function menuIcon(name: DesktopMenuIcon) {
  const cached = images.get(name);
  if (cached) return cached;
  const [standard, retina] = __KITE_DESKTOP_MACOS_MENU_ICONS__[name];
  const image = electron.nativeImage.createFromBuffer(Buffer.from(standard, 'base64'));
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(retina, 'base64') });
  image.setTemplateImage(true);
  images.set(name, image);
  return image;
}

type MacMenuItem = Omit<MenuItemConstructorOptions, 'icon'> &
  ({ type: 'separator' } | { glyph: DesktopMenuIcon });

/** AppKit can still be tracking a dismissed menu while Chromium delivers the next gesture. */
export async function showMacContextMenu(
  window: BaseWindow,
  frame: WebFrameMain,
  template: MacMenuItem[],
  point?: Point,
  signal?: AbortSignal,
): Promise<number | null> {
  if (!template.length || signal?.aborted || window.isDestroyed() || frame.isDestroyed())
    return null;
  const previous = activeMenus.get(window);
  const closed = Promise.withResolvers<void>();
  let menu: electron.Menu | undefined;
  let selected: number | null = null;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (menu && !window.isDestroyed()) menu.closePopup(window);
  };
  activeMenus.set(window, closed.promise);
  try {
    if (previous) {
      await previous;
      if (activeMenus.get(window) !== closed.promise) return null;
    }
    if (cancelled || signal?.aborted || window.isDestroyed() || frame.isDestroyed()) return null;
    menu = electron.Menu.buildFromTemplate(
      template.map((entry, index) => {
        if (!('glyph' in entry)) return entry;
        const { glyph, ...item } = entry;
        if (!item.role && item.enabled !== false)
          item.click = () => {
            selected = index;
          };
        return { ...item, icon: menuIcon(glyph) };
      }),
    );
    window.once('closed', closed.resolve);
    signal?.addEventListener('abort', cancel, { once: true });
    menu.popup({ window, frame, ...point, callback: closed.resolve });
    await closed.promise;
    return cancelled || window.isDestroyed() || frame.isDestroyed() ? null : selected;
  } finally {
    closed.resolve();
    if (activeMenus.get(window) === closed.promise) activeMenus.delete(window);
    window.off('closed', closed.resolve);
    signal?.removeEventListener('abort', cancel);
  }
}

export function macTextMenu(params: ContextMenuParams): MacMenuItem[] {
  const { editFlags, formControlType, isEditable } = params;
  const password = formControlType === 'input-password';
  const copy: MacMenuItem = {
    label: '复制',
    role: 'copy',
    glyph: 'copy',
    enabled: !password && editFlags.canCopy,
  };
  if (!isEditable) return copy.enabled && params.selectionText ? [copy] : [];
  return [
    { label: '撤销', role: 'undo', glyph: 'undo', enabled: editFlags.canUndo },
    { label: '重做', role: 'redo', glyph: 'redo', enabled: editFlags.canRedo },
    { type: 'separator' },
    { label: '剪切', role: 'cut', glyph: 'cut', enabled: !password && editFlags.canCut },
    copy,
    { label: '粘贴', role: 'paste', glyph: 'paste', enabled: editFlags.canPaste },
    { label: '删除', role: 'delete', glyph: 'delete', enabled: editFlags.canDelete },
    { type: 'separator' },
    {
      label: '全选',
      role: 'selectAll',
      glyph: 'selectAll',
      enabled: editFlags.canSelectAll,
    },
  ];
}

export function registerMacTextMenus() {
  electron.app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_event, params) => {
      const frame = params.frame;
      // The isolated document owner combines text and page actions into one menu.
      if (!frame || frame.url.startsWith(`${officePreviewScheme}:`)) return;
      const template = macTextMenu(params);
      if (!template.length) return;
      // A secondary click can arrive before the view becomes the key window's responder.
      const window = electron.BaseWindow.getAllWindows().find(
        (owner) =>
          owner.isVisible() &&
          ((owner instanceof electron.BrowserWindow && owner.webContents === contents) ||
            owner.contentView.children.some(
              (view) =>
                view instanceof electron.WebContentsView &&
                view.getVisible() &&
                view.webContents === contents,
            )),
      );
      if (window) void showMacContextMenu(window, frame, template).catch(() => {});
    });
  });
}

function isMenuRequest(value: unknown): value is SidebarContextMenuRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as SidebarContextMenuRequest;
  if (
    Object.keys(request).sort().join(',') !== 'items,x,y' ||
    !Number.isFinite(request.x) ||
    !Number.isFinite(request.y) ||
    !Array.isArray(request.items) ||
    !request.items.length ||
    request.items.length > 4096
  )
    return false;
  let previousSeparator = true;
  for (const item of request.items) {
    if (item === null) {
      if (previousSeparator) return false;
      previousSeparator = true;
      continue;
    }
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !Object.keys(item).every((key) => ['label', 'icon', 'disabled', 'checked'].includes(key)) ||
      typeof item.icon !== 'string' ||
      !Object.hasOwn(sidebarIcons, item.icon) ||
      typeof item.label !== 'string' ||
      !item.label.trim() ||
      item.label.length > 256 ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(item.label) ||
      (item.disabled !== undefined && typeof item.disabled !== 'boolean') ||
      (item.checked !== undefined && typeof item.checked !== 'boolean')
    )
      return false;
    previousSeparator = false;
  }
  return !previousSeparator;
}

export function registerMacSidebarMenu(
  window: NativeRootWindow,
  assertSender: (event: IpcMainInvokeEvent) => void,
) {
  const contents = window.webContents;
  contents.ipc.handle(nativeSidebarContextMenuChannel, async (event, value: unknown) => {
    assertSender(event);
    if (!isMenuRequest(value)) throw Error('invalid_native_request');
    const frame = contents.mainFrame;
    const zoom = contents.getZoomFactor();
    const [width = 0, height = 0] = window.getContentSize();
    const x = Math.round(value.x * zoom),
      y = Math.round(value.y * zoom);
    if (value.x < 0 || value.y < 0 || x > width || y > height)
      throw Error('invalid_native_request');
    const template: MacMenuItem[] = value.items.map((item) =>
      item === null
        ? { type: 'separator' }
        : {
            label: item.label.replaceAll('&', '&&'),
            glyph: item.icon,
            enabled: !item.disabled,
            ...(item.checked !== undefined && { type: 'checkbox', checked: item.checked }),
          },
    );
    const index = await showMacContextMenu(window, frame, template, { x, y });
    if (index === null || contents.isDestroyed() || frame !== contents.mainFrame) return null;
    assertSender(event);
    return index;
  });
}
