import { existsSync } from 'node:fs';

const bundledElectron = '/Contents/Resources/native/electron/Electron.app/Contents/MacOS/Electron';

/** Prefer the current bundle name without requiring older fixture installations to be renamed. */
export function installedMacosElectron() {
  const current = `/Applications/Kite.app${bundledElectron}`;
  const legacy = `/Applications/Kite Desktop.app${bundledElectron}`;
  return existsSync(current) || !existsSync(legacy) ? current : legacy;
}
