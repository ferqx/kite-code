import * as electron from 'electron';
import type {
  NativeBrowserSuggestions,
  NativeBrowserSuggestionsReply,
  NativeBrowserSuggestionsRequest,
} from '../src/native-browser-bridge';
import type { NativeRootWindow } from './native-root-window';

export type AddressSuggestions = (
  window: Buffer,
  ...update:
    | []
    | [Omit<NativeBrowserSuggestions, 'field'> & { dark: boolean }, (index: number) => void]
) => boolean;

/** No page URL, editor contents or platform handles cross the selection reply. */
export function createAddressPopup(
  window: NativeRootWindow,
  history: () => readonly string[],
  present: AddressSuggestions,
) {
  const root = window.webContents;
  let pending:
    | {
        field: string;
        handle: Buffer;
        resolve(result: NativeBrowserSuggestionsReply): void;
      }
    | undefined;
  const focused = () =>
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized() &&
    window.isFocused() &&
    !root.isDestroyed() &&
    root.isFocused();
  const dismiss = () => finish(null);
  function finish(result: NativeBrowserSuggestionsReply) {
    const current = pending;
    if (!current) return;
    pending = undefined;
    window.off('blur', dismiss);
    window.off('move', dismiss);
    window.off('hide', dismiss);
    window.off('minimize', dismiss);
    root.off('blur', dismiss);
    root.off('did-start-navigation', dismiss);
    root.off('render-process-gone', dismiss);
    try {
      if (!window.isDestroyed()) present(current.handle);
    } finally {
      current.resolve(result);
    }
  }
  return {
    dismiss,
    show(
      request: NativeBrowserSuggestionsRequest,
    ): NativeBrowserSuggestionsReply | Promise<NativeBrowserSuggestionsReply> {
      if (!('entries' in request)) {
        if (pending?.field === request.field) dismiss();
        return null;
      }
      // A Root may ask only for a subset of this profile's manual history.
      const saved = history();
      if (!focused() || !request.entries.every((value) => saved.includes(value))) {
        dismiss();
        return null;
      }
      const scale = root.getZoomFactor();
      const [width = 0, height = 0] = window.getContentSize();
      const anchor = {
        x: Math.round(request.x * scale),
        y: Math.round(request.y * scale),
        width: Math.round(request.width * scale),
        height: Math.round(request.height * scale),
      };
      if (anchor.x + anchor.width > width + 1 || anchor.y + anchor.height > height + 1) {
        dismiss();
        return null;
      }
      if (!pending) {
        window.on('blur', dismiss);
        window.on('move', dismiss);
        window.on('hide', dismiss);
        window.on('minimize', dismiss);
        root.on('blur', dismiss);
        root.on('did-start-navigation', dismiss);
        root.on('render-process-gone', dismiss);
      }
      // Reuse the native popup while filtering. A queued click may belong to an earlier
      // filter, even if its row number is still in the new list.
      pending?.resolve(null);
      const handle = window.getNativeWindowHandle();
      return new Promise<NativeBrowserSuggestionsReply>((resolve) => {
        const current = { field: request.field, handle, resolve };
        pending = current;
        const shown = present(
          handle,
          {
            ...anchor,
            entries: request.entries,
            active: request.active,
            dark: electron.nativeTheme.shouldUseDarkColors,
          },
          (index) => {
            if (pending !== current) return;
            const entry = request.entries[index];
            finish(focused() && entry && history().includes(entry) ? index : null);
          },
        );
        if (!shown) finish('unavailable');
      });
    },
  };
}
