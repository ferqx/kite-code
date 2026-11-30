export const windowsNativeFrontdoorNames = Object.freeze([
  'kite.exe',
  'kite-tui.exe',
  'kite-desktop.exe',
  'native-verifier.exe',
] as const);

export const windowsDesktopFrontdoorNames = Object.freeze([
  'kite-desktop.exe',
  'native-verifier.js',
] as const);

export const windowsNodeNativeVerifier = 'native-verifier.mjs';
export const windowsNodeTerminalVerifier = 'terminal-verifier.mjs';
export const windowsBootstrapSelector = 'runtime-candidate';
export const windowsBootstrapFfi = 'kite-bootstrap-ffi.node';

export function windowsNativeBootstrapNames(
  desktop: boolean,
  electron: boolean,
): readonly string[] {
  const names = desktop ? windowsDesktopFrontdoorNames : windowsNativeFrontdoorNames;
  return electron ? [...names.slice(0, -1), windowsNodeNativeVerifier] : names;
}
