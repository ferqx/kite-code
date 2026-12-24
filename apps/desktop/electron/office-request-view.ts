import { randomUUID } from 'node:crypto';
import type { InlineTurn } from '@kite-ai/trajectory';
import { session, WebContentsView } from 'electron';
import type { OfficeRequestOutcome } from '../src/output-files-bridge';
import { addNativeWindowView, focusNativeWindowContent } from './native-overlay-layer';
import type { NativeRootWindow } from './native-root-window';
import { isNativeOfficeZoomShortcut } from './office-preview-zoom';
import {
  inlineConversationHeight,
  officeRequestHtml,
  officeRequestInstallScript,
  officeRequestReadScript,
  officeRequestSettleScript,
  officeRequestWorld,
} from './office-request-input';

type Bounds = { x: number; y: number; width: number; height: number };
export type OfficeRequestAnchor = { x: number; y: number; width: number; height: number };
/** Separate trusted DOM: the Office page cannot read, edit or submit this input. */
export class NativeOfficeRequestView {
  private view?: WebContentsView;
  private closed = false;
  private shown = true;
  private ready = false;
  private readonly window: NativeRootWindow;
  private lastBounds?: Bounds;
  private height = 54;
  private inline = false;
  private readonly turns: InlineTurn[] = [];
  private inputTokens = 0;
  private cachedTokens = 0;
  recordInlineCache(input: number, cached: number) {
    if (this.closed || !this.inline) return;
    this.inputTokens += input;
    this.cachedTokens += cached;
  }
  get inlineCacheRatio() {
    return this.inputTokens ? this.cachedTokens / this.inputTokens : undefined;
  }
  inlineHistory() {
    return this.turns.slice();
  }
  rememberInline(turn: InlineTurn) {
    if (this.closed || !this.inline) return;
    this.turns.push(turn);
    // Retain whole recent exchanges only. Each validated pair is at most 4000 units.
    let budget = 8192;
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const pair = this.turns[i]!;
      budget -= pair.instruction.length + pair.message.length;
      if (budget < 0 || this.turns.length - i > 4) {
        this.turns.splice(0, i + 1);
        break;
      }
    }
  }
  private anchor: OfficeRequestAnchor;
  constructor(window: NativeRootWindow, anchor: OfficeRequestAnchor) {
    this.window = window;
    this.anchor = anchor;
  }
  async open(bounds: Bounds, label: string, inline = false) {
    const isolated = session.fromPartition(`kite-office-request-${randomUUID()}`, { cache: false });
    isolated.setPermissionRequestHandler((_c, _p, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', (event) => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith('data:text/html,') }),
    );
    const view = new WebContentsView({
      webPreferences: {
        session: isolated,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    this.view = view;
    this.inline = inline;
    if (inline) this.height = 85;
    view.setVisible(false);
    view.setBackgroundColor('#00000000');
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('before-input-event', (event, input) => {
      if (isNativeOfficeZoomShortcut(input)) event.preventDefault();
    });
    view.webContents.on('will-navigate', (event) => event.preventDefault());
    view.webContents.on('will-frame-navigate', (event) => event.preventDefault());
    view.webContents.on('will-redirect', (event) => event.preventDefault());
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    addNativeWindowView(this.window, view);
    this.bounds(bounds);
    await view.webContents.loadURL(`data:text/html,${encodeURIComponent(officeRequestHtml)}`);
    if (this.closed || this.view !== view) throw Error('preview_replaced');
    await view.webContents.executeJavaScriptInIsolatedWorld(officeRequestWorld, [
      { code: officeRequestInstallScript(label, inline) },
    ]);
    if (this.closed || this.view !== view) throw Error('preview_replaced');
    this.ready = true;
    this.visible(this.shown);
    if (this.shown && this.window.isFocused())
      focusNativeWindowContent(this.window, view.webContents);
  }
  visible(shown: boolean) {
    this.shown = shown;
    if (!this.closed && this.view && !this.view.webContents.isDestroyed())
      this.view.setVisible(shown && this.ready);
  }
  bounds(bounds: Bounds, anchor?: OfficeRequestAnchor) {
    this.lastBounds = bounds;
    if (anchor) this.anchor = { ...anchor };
    const width = Math.max(1, Math.min(420, bounds.width));
    const x = Math.max(0, Math.min(bounds.width - width, this.anchor.x));
    const below = this.anchor.y + this.anchor.height + 6;
    // Plan for the whole thread from the first draft, without reserving blank space.
    const roomBelow = bounds.height - below;
    const roomAbove = this.anchor.y - 6;
    const placeBelow = this.inline
      ? roomBelow >= inlineConversationHeight || roomBelow >= roomAbove
      : roomBelow >= this.height;
    const available = this.inline
      ? Math.max(160, Math.floor(placeBelow ? roomBelow : roomAbove))
      : bounds.height;
    const height = Math.max(1, Math.min(this.height, bounds.height, available));
    const y = Math.max(
      0,
      Math.min(bounds.height - height, placeBelow ? below : roomAbove - height),
    );
    const next = {
      x: bounds.x + Math.round(x),
      y: bounds.y + Math.round(y),
      width,
      height,
    };
    const current = this.view?.getBounds();
    if (
      current &&
      current.x === next.x &&
      current.y === next.y &&
      current.width === width &&
      current.height === height
    )
      return;
    this.view?.setBounds(next);
  }
  async read(): Promise<{
    cancelled: boolean;
    stopped?: number;
    pending?: { serial: number; prompt: string; draft?: true };
  }> {
    if (!this.view || this.closed) return { cancelled: true };
    const result = await this.view.webContents.executeJavaScriptInIsolatedWorld(
      officeRequestWorld,
      [{ code: officeRequestReadScript }],
    );
    this.fitHeight(result?.height);
    return result;
  }
  private fitHeight(measured: unknown) {
    // A read started before the first submission can finish after settle().
    if (this.inline && this.height === inlineConversationHeight) return;
    if (
      !this.closed &&
      this.lastBounds &&
      typeof measured === 'number' &&
      Number.isFinite(measured)
    ) {
      const height = Math.max(54, Math.min(300, Math.ceil(measured)));
      if (height !== this.height) {
        this.height = height;
        this.bounds(this.lastBounds);
      }
    }
  }
  async claim(serial: number) {
    if (!this.view || this.closed || !Number.isSafeInteger(serial)) return false;
    return (
      (await this.view.webContents.executeJavaScriptInIsolatedWorld(officeRequestWorld, [
        { code: `globalThis.kiteOfficeRequest?.claim(${serial})` },
      ])) === true
    );
  }
  async settle(serial: number, outcome: OfficeRequestOutcome) {
    if (!this.view || this.closed) return;
    const height = await this.view.webContents.executeJavaScriptInIsolatedWorld(
      officeRequestWorld,
      [{ code: officeRequestSettleScript(serial, outcome) }],
    );
    this.fitHeight(height);
  }
  close() {
    this.closed = true;
    this.turns.length = 0;
    this.inputTokens = this.cachedTokens = 0;
    const view = this.view;
    this.view = undefined;
    if (!view) return;
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
}
