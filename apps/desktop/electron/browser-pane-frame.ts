import { View } from 'electron';
import type { NativeBrowserBounds, NativeBrowserLayout } from '../src/native-browser-bridge';
import { addNativeWindowView } from './native-overlay-layer';
import type { NativeRootWindow } from './native-root-window';

/** Keep the Windows separator aligned to the integer browser edge during a drag. */
export function createBrowserPaneFrame(window: NativeRootWindow) {
  let seam: View | undefined;
  const hide = () => {
    if (seam?.getVisible()) seam.setVisible(false);
  };
  return {
    hide,
    sync(bounds: NativeBrowserBounds, layout: NativeBrowserLayout | undefined, visible: boolean) {
      const frame = process.platform === 'win32' ? layout?.frame : undefined;
      if (!visible || !frame || !layout || window.isDestroyed()) {
        hide();
        return;
      }
      if (!seam) {
        seam = new View();
        seam.setVisible(false);
        // Zero blur creates an independent paint layer without adding WebContents.
        seam.setBackgroundBlur(0);
        addNativeWindowView(window, seam);
      }
      const zoom = window.webContents.getZoomFactor(),
        [width = 0, height = 0] = window.getContentSize(),
        // Anchor the seam to the same integer page edge as the committed browser bounds.
        left = Math.ceil(bounds.x * zoom) - Math.floor(layout.insetLeft * zoom),
        top = Math.ceil(frame.top * zoom),
        bottom = Math.floor(height - frame.bottom * zoom);
      const lineWidth = Math.ceil(frame.width * zoom);
      const extraWidth = Math.max(0, lineWidth - Math.ceil(zoom));
      const rect = {
        x: Math.max(0, Math.min(width, left - extraWidth)),
        y: top,
        width: lineWidth,
        height: Math.max(0, bottom - top),
      };
      const previous = seam.getBounds();
      if ((['x', 'y', 'width', 'height'] as const).some((key) => previous[key] !== rect[key]))
        seam.setBounds(rect);
      seam.setBackgroundColor(`rgba(${frame.color.join(',')})`);
      // Leave the square seam unclipped; Electron's small View clip path can erase it.
      const paint = bottom > top && frame.width > 0;
      if (seam.getVisible() !== paint) seam.setVisible(paint);
    },
    dispose() {
      hide();
      if (seam && !window.isDestroyed()) window.contentView.removeChildView(seam);
      seam = undefined;
    },
  };
}
