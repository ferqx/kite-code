import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { AddressSuggestions } from './browser-address-popup';
import { verifyNativeAsset } from './native-assets';

/** AppKit is needed only when the first non-empty history list is presented. */
export function macosAddressPopup(
  directory: string,
  asset: { readonly relativePath: string; readonly sha256: string } | null,
): AddressSuggestions | undefined {
  if (process.platform !== 'darwin' || asset?.relativePath !== 'macos-address-popup.node')
    return undefined;
  const path = join(directory, asset.relativePath);
  let show: AddressSuggestions | undefined;
  return (view, ...args) => {
    if (!show) {
      if (!args.length) return true;
      try {
        verifyNativeAsset(path, asset.sha256);
        const addon = createRequire(import.meta.url)(path) as {
          addressSuggestions?: AddressSuggestions;
        };
        if (typeof addon.addressSuggestions !== 'function') return false;
        show = addon.addressSuggestions;
      } catch {
        // An unavailable native picker leaves the system field picker usable.
        return false;
      }
    }
    return show(view, ...args);
  };
}
