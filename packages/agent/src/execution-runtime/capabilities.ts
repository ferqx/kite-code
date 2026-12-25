import type { ShellConfigurationOptions } from '../permissions/shell-options';
import { dlopen } from '../platform/native-ffi';

export type Capability = 'available' | 'blocked' | 'unknown';
let sandbox: ReturnType<typeof loadSandbox> | undefined;
function loadSandbox() {
  return dlopen('/usr/lib/libsandbox.1.dylib', {
    sandbox_check: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
  });
}

// No command text, model or environment variable can assert this fact.
// Cache the library, never a decision about a different host or worktree.
export function seatbeltAvailability(): Capability {
  if (process.platform !== 'darwin') return 'unknown';
  try {
    sandbox ??= loadSandbox();
    const status = sandbox.symbols.sandbox_check(process.pid, null, 0);
    return status === 0 ? 'available' : status === 1 ? 'blocked' : 'unknown';
  } catch {
    return 'unknown';
  }
}
export function detectCapabilities(
  options: Pick<ShellConfigurationOptions, 'platform' | 'host' | 'windows'>,
) {
  const { host, windows, platform } = options;
  const seatbelt = platform === 'darwin' && !!host;
  const protectedPaths = !!(host?.protectedRoots.length || host?.protectedFiles?.length);
  const backend = windows
    ? windows.kind === 'native-git-bash'
      ? 'windows-native-git-bash'
      : 'windows-job'
    : seatbelt
      ? 'macos-seatbelt'
      : 'posix';
  return {
    backend,
    desktop: !!host && !protectedPaths,
    recovery: seatbelt,
    hasBundledRuntime: !!(
      host?.bundledRuntime?.assets.length || host?.bundledRuntime?.roots.length
    ),
    nativeValidation:
      seatbelt &&
      !protectedPaths &&
      !host?.readonlyAssets?.length &&
      !host?.runtimeReadOnlyRoots?.length,
    // Unknown platforms rely on their own native launch result. A blocked
    // boundary is never silently replaced by a less restrictive one.
    seatbelt: seatbelt ? seatbeltAvailability() : ('unknown' as Capability),
  } as const;
}
export type RuntimeCapabilities = ReturnType<typeof detectCapabilities>;
