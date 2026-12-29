import { createRequire } from 'node:module';
import type { AddressSuggestions } from './browser-address-popup';
import { verifyNativeAsset } from './native-assets';

export interface WindowsOfficeGuard {
  verify(): void;
  release(): void;
}
export interface WindowsOfficeStorage {
  access(relative: string): WindowsOfficeGuard;
}
export interface WindowsAccessLease {
  verify(): void;
  release(): void;
  preparePrivateUi(): void;
  verifyPrivateUi(): void;
  officeAccess(relative: string): WindowsOfficeGuard;
}
export interface WindowsProfilePermissionIssue {
  readonly path: string;
  readonly backupPath: string;
  readonly repairable: boolean;
  readonly accessFailure?: '' | 'denied' | 'busy';
  repair(): void;
}
type Backend = {
  addressSuggestions: AddressSuggestions;
  applyWindowAcrylic(window: Buffer, dark: boolean): boolean;
  profilePermissions(dataRoot: string, profile: string): WindowsProfilePermissionIssue | undefined;
  artifactShared(root: string): WindowsAccessLease;
  profileShared(dataRoot: string, profile: string): WindowsAccessLease;
  candidateShared(
    candidateRoot: string,
    prefix: string,
    candidateId: string,
    files: readonly (readonly [relativePath: string, sha256: string, decimalSize: string])[],
    handoff: { launcherPipe: string; mainPipe: string },
  ): WindowsAccessLease;
};
/** Fixed Main-only asset; importing this wrapper does not load native code or acquire locks. */
export function loadWindowsAccess(asset: { path: string; sha256: string }): Backend {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_access_platform_unsupported');
  verifyNativeAsset(asset.path, asset.sha256);
  const backend = createRequire(import.meta.url)(asset.path) as Backend;
  if (
    Object.keys(backend).sort().join(',') !==
      'addressSuggestions,applyWindowAcrylic,artifactShared,candidateShared,profilePermissions,profileShared' ||
    typeof backend.addressSuggestions !== 'function' ||
    typeof backend.applyWindowAcrylic !== 'function' ||
    typeof backend.profilePermissions !== 'function' ||
    typeof backend.artifactShared !== 'function' ||
    typeof backend.profileShared !== 'function' ||
    typeof backend.candidateShared !== 'function'
  )
    throw Error('windows_access_abi_unavailable');
  return backend;
}
