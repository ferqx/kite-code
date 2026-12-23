// Package metadata and the host preflight must agree with RtlGetVersion in
// kite-windows-runner. A host match never replaces the native startup gate.
export const minimumWindowsVersion = '10.0.19045';

export function verifyWindowsBaseline(declared: unknown, actual: string) {
  if (declared !== minimumWindowsVersion) throw Error('windows_shell_asset_invalid');
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(actual);
  const major = Number(match?.[1]);
  const build = Number(match?.[3]);
  if (!Number.isSafeInteger(major) || major < 10 || !Number.isSafeInteger(build) || build < 19045)
    throw Error('unsupported_windows_version');
}
