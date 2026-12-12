import type { ContextMenuParams, WebFrameMain } from 'electron';
import { macTextMenu, showMacContextMenu } from './macos-context-menu';
import type { NativeRootWindow } from './native-root-window';

declare global {
  interface Window {
    kiteOfficeContextMenu?: {
      offer: (finish: (selected: boolean) => void) => void;
      current: () => number | undefined;
      finish: (id: number, selected: boolean) => void;
    };
  }
}

/** Serialized only into the preview's isolated world. The selection never leaves its owner. */
function installOfficeContextMenu(editable: boolean) {
  let serial = 0;
  let pending: ((selected: boolean) => void) | undefined;
  function finish(id: number, selected: boolean) {
    if (id !== serial) return;
    const action = pending;
    pending = undefined;
    action?.(selected);
  }
  // AppKit can temporarily take focus while tracking. Its close callback owns dismissal.
  for (const type of ['contextmenu', 'pointerdown', 'keydown', 'resize', 'pagehide'])
    window.addEventListener(
      type,
      (event) => {
        if (event.isTrusted) finish(serial, false);
      },
      true,
    );
  window.kiteOfficeContextMenu = {
    offer(action) {
      if (!editable) return;
      serial++;
      pending = action;
    },
    current: () => pending && serial,
    finish,
  };
}

export const officeContextMenuInstallScript = (editable: boolean) =>
  `(${installOfficeContextMenu.toString()})(${editable})`;

export function registerOfficeContextMenu(
  window: NativeRootWindow,
  frame: WebFrameMain,
  signal: AbortSignal,
  evaluate: (code: string) => Promise<unknown>,
) {
  const root = window.webContents;
  const open = async (params: ContextMenuParams) => {
    const serial = await evaluate('window.kiteOfficeContextMenu?.current()');
    const template = macTextMenu(params);
    const offered = typeof serial === 'number' && Number.isSafeInteger(serial) && serial > 0;
    if (offered) {
      if (template.length) template.unshift({ type: 'separator' });
      template.unshift({ label: '请求修改', symbol: 'square.and.pencil' });
    }
    let choice: number | null = null;
    try {
      choice = await showMacContextMenu(
        window,
        frame,
        template,
        { x: params.x, y: params.y },
        signal,
      );
    } finally {
      if (offered && !signal.aborted)
        await evaluate(`window.kiteOfficeContextMenu?.finish(${serial}, ${choice === 0})`);
    }
  };
  const receive = (_event: Electron.Event, params: ContextMenuParams) => {
    if (params.frame !== frame || signal.aborted) return;
    // A frame can be retired between the trusted gesture, native popup and selection.
    void open(params).catch(() => {});
  };
  root.on('context-menu', receive);
  signal.addEventListener('abort', () => root.off('context-menu', receive), { once: true });
}
