import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type NativeRuntimeProtection,
  parseNativeBundleManifest,
  parseNativeRuntimeProtection,
  type retainWindowsNativeRuntimeFiles,
  verifyNativeRuntimeProtection,
} from './native-runtime-assets';
import { admittedRegistryRuntimeAssets } from './registry-runtime-assets';
import {
  parseTerminalBundleManifest,
  parseTerminalRuntimeProtection,
  type retainWindowsTerminalRuntimeFiles,
  type TerminalRuntimeProtection,
  verifyTerminalRuntimeProtection,
} from './runtime-assets';

/** Trusted host selection only; no HTTP, Model or configuration authority. */
export type RuntimeProtection = TerminalRuntimeProtection | NativeRuntimeProtection;

/** Closed metadata parsing performs no filesystem or package access. */
export function parseRuntimeProtection(value: unknown): RuntimeProtection {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'kind' in value &&
    value.kind === 'native.candidate'
  )
    return parseNativeRuntimeProtection(value);
  return parseTerminalRuntimeProtection(value);
}

/** Fixed lease roots are acquired together before verifying the selected closure. */
export function runtimeProtectionRoots(value: RuntimeProtection): readonly string[] {
  const proof = parseRuntimeProtection(value);
  return Object.freeze(
    proof.kind === 'native.candidate' ? [proof.root, join(proof.root, 'terminal')] : [proof.root],
  );
}

/** Host only. The original platform candidate verification and lifetime lease must already be held. */
export function readRegistryRuntimeAssets(value: RuntimeProtection, profilePath: string) {
  const proof = parseRuntimeProtection(value);
  const verifiedManifest = (path: string, expected: string): unknown => {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024)
      throw Error('registry_runtime_manifest_changed');
    const bytes = readFileSync(path);
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw Error('registry_runtime_manifest_changed');
    return JSON.parse(bytes.toString('utf8'));
  };
  if (proof.kind === 'terminal.candidate') {
    const manifest = parseTerminalBundleManifest(
      verifiedManifest(join(proof.root, 'terminal-manifest.json'), proof.manifestSha256),
    );
    return admittedRegistryRuntimeAssets(proof.root, manifest, profilePath);
  }
  const outer = parseNativeBundleManifest(
    verifiedManifest(join(proof.root, 'native-manifest.json'), proof.manifestSha256),
  );
  const root = join(proof.root, outer.terminalRoot);
  const manifest = parseTerminalBundleManifest(
    verifiedManifest(join(root, 'terminal-manifest.json'), outer.terminalManifestSha256),
    true,
  );
  return admittedRegistryRuntimeAssets(root, manifest, profilePath);
}

/** Integrity and exact entry pins; neither this metadata nor its hash grants execution. */
export function verifyRuntimeProtection(
  value: RuntimeProtection,
  actual: { entrypoint: string; executable: string; buildId: string },
  retainedFiles?: {
    outer?: ReturnType<typeof retainWindowsNativeRuntimeFiles>;
    terminal: ReturnType<typeof retainWindowsTerminalRuntimeFiles>;
  },
): readonly string[] {
  const proof = parseRuntimeProtection(value);
  if (proof.kind === 'native.candidate')
    verifyNativeRuntimeProtection(
      proof,
      actual,
      retainedFiles ? { outer: retainedFiles.outer!, terminal: retainedFiles.terminal } : undefined,
    );
  else verifyTerminalRuntimeProtection(proof, actual, retainedFiles?.terminal);
  return runtimeProtectionRoots(proof);
}
