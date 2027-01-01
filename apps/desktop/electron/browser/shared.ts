import type { WebContentsView } from 'electron';
import type {
  NativeBrowserBounds,
  NativeBrowserLayout,
  NativeBrowserRestoreScope,
  NativeBrowserState,
  NativeBrowserTaskFrame,
} from '../../src/native-browser-bridge';
import type { BrowserPageScope } from '../browser-lease';
import type { VisitedSiteIcons } from '../visited-site-icons';

export type BrowserTab = {
  taskSurface?: import('./task-surface').TaskSurface;
  view: WebContentsView;
  state: NativeBrowserState;
  generation: number;
  documentNavigation: number;
  documentGeneration: number;
  readTaskFrame?: () => Promise<NativeBrowserTaskFrame | null>;
  stoppedDocument?: number;
  pendingPopup?: { document: string; url?: string };
  popupAllowance?: { token: string; target?: string };
  popupWindow?: Electron.BrowserWindow;
  sourceIconVisit?: {
    origin: string;
    url: string;
    document: number;
    selection: BrowserPageScope & { generation?: number; viewSelection?: number };
    cache: WeakRef<VisitedSiteIcons>;
    attempts: number;
    busy: boolean;
  };
  notification?: ReturnType<typeof setTimeout>;
  unregister?: () => void;
  disposeDocument?: () => void;
  waitForDisplayDocument?: (signal: AbortSignal) => Promise<boolean>;
  unprotect?: () => void;
  scope?: BrowserPageScope;
  draft?: { key: string; frame: Electron.WebFrameMain; epoch: number };
  bootstrapping?: boolean;
  initialization?: Promise<void>;
  sizeEpoch: number;
  borderRadius?: number;
  presentation?: {
    bounds: NativeBrowserBounds;
    layout?: NativeBrowserLayout;
    scope?: NativeBrowserRestoreScope;
    token: string;
  };
  nativeProjection?: {
    source: NonNullable<BrowserTab['presentation']>;
    bounds: NativeBrowserBounds;
    layout: NativeBrowserLayout;
  };
  resume?: {
    root: Electron.WebFrameMain;
    contents: Electron.WebContents;
    frame: Electron.WebFrameMain;
    document: number;
    geometry: string;
    presentation: NonNullable<BrowserTab['presentation']>;
    confirmed: boolean;
  };
  drawable?: { frame: Electron.WebFrameMain; document: number };
  paint?: {
    controller: AbortController;
    token: string;
    frame: Electron.WebFrameMain;
    bounds: Electron.Rectangle;
    geometry: string;
    underlay?: boolean;
    stopFrame?: () => void;
    restoreThrottling?: () => void;
  };
};
export function sameRectangle(a: Electron.Rectangle, b: Electron.Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
export function matchesSelection(
  selected: (BrowserPageScope & { generation?: number; viewSelection?: number }) | undefined,
  scope: NativeBrowserRestoreScope,
): selected is NativeBrowserRestoreScope {
  return (
    selected?.storeId === scope.storeId &&
    selected.sessionId === scope.sessionId &&
    selected.generation === scope.generation &&
    selected.viewSelection === scope.viewSelection
  );
}
export function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
export function popupTarget(value: string): string {
  const url = new URL(value);
  return url.origin + url.pathname;
}
export function webSocketUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
