import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __KITE_DESKTOP_ASSETS__: boolean;

/** Resolve assets from the embedded code tree, including when Electron owns the executable. */
export function desktopAsset(path: string): string | undefined {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  if (typeof __KITE_DESKTOP_ASSETS__ === 'undefined' || !__KITE_DESKTOP_ASSETS__) return;
  for (let current = moduleDirectory; dirname(current) !== current; current = dirname(current)) {
    if (basename(current) === 'code') return join(dirname(current), path);
  }
  throw Error('desktop_runtime_asset_root_unavailable');
}
