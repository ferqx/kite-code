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
import { nativeText } from './native-copy';
import type { NativeRootWindow } from './native-root-window';
import { officePreviewScheme } from './office-preview-frame';

const activeMenus = new WeakMap<BaseWindow, Promise<void>>();

// Only the host resolves icon identifiers. Never give Electron a renderer-supplied path.
const sidebarIcons = {
  archive: true,
  unarchive: true,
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
async function showMacContextMenu(
  window: BaseWindow,
  frame: WebFrameMain,
  template: MacMenuItem[],
  point?: Point,
  sectionMenu?: SidebarContextMenuRequest['sectionMenu'],
): Promise<number | null> {
  if (!template.length || window.isDestroyed() || frame.isDestroyed()) return null;
  const previous = activeMenus.get(window);
  const closed = Promise.withResolvers<void>();
  let selected: number | null = null;
  activeMenus.set(window, closed.promise);
  try {
    if (previous) {
      await previous;
      if (activeMenus.get(window) !== closed.promise || window.isDestroyed() || frame.isDestroyed())
        return null;
    }
    const items: MenuItemConstructorOptions[] = template.map((entry, index) => {
      if (!('glyph' in entry)) return entry;
      const { glyph, ...item } = entry;
      if (!item.role && item.enabled !== false)
        item.click = () => {
          selected = index;
        };
      return { ...item, icon: menuIcon(glyph) };
    });
    // Bind clicks to the original flat indices before grouping the section actions.
    if (sectionMenu) {
      const { start, count, label } = sectionMenu;
      items.splice(start, count, {
        label: label.replaceAll('&', '&&'),
        icon: menuIcon('section'),
        submenu: items.slice(start, start + count),
      });
    }
    const menu = electron.Menu.buildFromTemplate(items);
    window.once('closed', closed.resolve);
    menu.popup({ window, frame, ...point, callback: closed.resolve });
    await closed.promise;
    return window.isDestroyed() || frame.isDestroyed() ? null : selected;
  } finally {
    closed.resolve();
    if (activeMenus.get(window) === closed.promise) activeMenus.delete(window);
    window.off('closed', closed.resolve);
  }
}

export function macTextMenu(params: ContextMenuParams): MacMenuItem[] {
  // Attachment previews own their in-document menus and selection controls.
  const url = params.frame?.url;
  if (url?.startsWith(`${officePreviewScheme}:`) || url?.startsWith('kite-preview:')) return [];
  const { editFlags, formControlType, isEditable } = params;
  const password = formControlType === 'input-password';
  const copy: MacMenuItem = {
    label: nativeText('copy'),
    role: 'copy',
    glyph: 'copy',
    enabled: !password && editFlags.canCopy,
  };
  if (!isEditable) return copy.enabled && params.selectionText ? [copy] : [];
  return [
    { label: nativeText('undo'), role: 'undo', glyph: 'undo', enabled: editFlags.canUndo },
    { label: nativeText('redo'), role: 'redo', glyph: 'redo', enabled: editFlags.canRedo },
    { type: 'separator' },
    {
      label: nativeText('cut'),
      role: 'cut',
      glyph: 'cut',
      enabled: !password && editFlags.canCut,
    },
    copy,
    { label: nativeText('paste'), role: 'paste', glyph: 'paste', enabled: editFlags.canPaste },
    { label: nativeText('delete'), role: 'delete', glyph: 'delete', enabled: editFlags.canDelete },
    { type: 'separator' },
    {
      label: nativeText('selectAll'),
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
      if (!frame) return;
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

function isMenuLabel(value: unknown, limit = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
  );
}

function isMenuRequest(value: unknown): value is SidebarContextMenuRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as SidebarContextMenuRequest;
  if (
    Object.keys(request).sort().join(',') !==
      (request.sectionMenu === undefined ? 'items,x,y' : 'items,sectionMenu,x,y') ||
    !Number.isFinite(request.x) ||
    !Number.isFinite(request.y) ||
    !Array.isArray(request.items) ||
    !request.items.length ||
    request.items.length > 4096
  )
    return false;
  if (request.sectionMenu !== undefined) {
    const group = request.sectionMenu;
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      Object.keys(group).sort().join(',') !== 'count,label,start' ||
      !isMenuLabel(group.label) ||
      !Number.isSafeInteger(group.start) ||
      group.start < 0 ||
      !Number.isSafeInteger(group.count) ||
      group.count < 1 ||
      group.start + group.count > request.items.length ||
      !request.items[group.start] ||
      !request.items[group.start + group.count - 1] ||
      request.items
        .slice(group.start, group.start + group.count)
        .some((item) => item && item.icon !== 'section' && item.icon !== 'add')
    )
      return false;
  }
  let previousSeparator = true;
  for (const [index, item] of request.items.entries()) {
    if (item === null) {
      if (previousSeparator) return false;
      previousSeparator = true;
      continue;
    }
    // A valid 256-byte section name can also carry a localized “Move to” prefix.
    const group = request.sectionMenu;
    const destination =
      group &&
      index >= group.start &&
      index < group.start + group.count &&
      item?.icon === 'section' &&
      item.checked === false;
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !Object.keys(item).every((key) => ['label', 'icon', 'disabled', 'checked'].includes(key)) ||
      typeof item.icon !== 'string' ||
      !Object.hasOwn(sidebarIcons, item.icon) ||
      !isMenuLabel(item.label, destination ? 288 : 256) ||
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
    const index = await showMacContextMenu(window, frame, template, { x, y }, value.sectionMenu);
    if (index === null || contents.isDestroyed() || frame !== contents.mainFrame) return null;
    assertSender(event);
    return index;
  });
}
