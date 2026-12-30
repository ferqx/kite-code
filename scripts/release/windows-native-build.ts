import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { retainWindowsCandidateFiles } from '@kite-ai/agent/artifact-access';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';
import type {
  WindowsNativeBuildResource,
  WindowsNativeCandidateBuildPort,
} from '../../apps/desktop/scripts/build-native';
import type {
  EmbeddedRuntimeManifest,
  VerifiedTerminalRuntimeBundle,
} from '../../apps/service/src/runtime-assets';
import { windowsNodeNativeVerifier } from '../../packages/agent/src/platform/windows-native-frontdoors';
import {
  buildWindowsTerminalLauncher,
  copyWindowsSystemExecutable,
} from './build-windows-terminal-launcher';
import { buildWindowsBootstrapScript, copyWindowsBootstrapFfi } from './windows-electron-bootstrap';
import { sharedWindowsNativeVerifier } from './windows-verifier-assets';

async function buildFrontdoors(
  root: string,
  terminal: VerifiedTerminalRuntimeBundle<EmbeddedRuntimeManifest>,
  resources: { pins: WindowsNativeBuildResource[]; locks: WindowsNativeBuildResource[] },
) {
  const security = defaultWindowsPathSecurity()!;
  const app = join(root, 'app');
  const desktop = !('cli' in terminal.manifest.entries);
  const electron = terminal.manifest.electronRuntime ? join(root, 'electron') : undefined;
  let verifier: { path: string; sha256: string; size: number };
  if (electron) {
    copyWindowsBootstrapFfi(electron);
    verifier = await buildWindowsBootstrapScript(
      resolve(import.meta.dir, 'entrypoints/windows-native-verifier.ts'),
      join(app, windowsNodeNativeVerifier),
    );
  } else if (desktop) {
    const path = join(app, 'native-verifier.js');
    const build = await Bun.build({
      entrypoints: [resolve(import.meta.dir, 'entrypoints/windows-native-verifier.ts')],
      target: 'bun',
      outdir: app,
      naming: 'native-verifier.js',
      minify: true,
    });
    if (!build.success)
      throw new AggregateError(build.logs, 'windows_native_verifier_build_failed');
    const bytes = readFileSync(path);
    verifier = {
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    };
  } else {
    const shared = sharedWindowsNativeVerifier(terminal.manifest);
    if (!shared) throw Error('windows_native_verifier_unavailable');
    verifier = { ...shared, path: join(terminal.root, shared.path) };
  }
  const runtime = terminal.manifest.files.find(
    (file) => file.path === terminal.manifest.entries.runtime,
  );
  if (!electron && !runtime) throw Error('windows_native_runtime_unavailable');
  const launchers = await buildWindowsTerminalLauncher({
    kind: desktop ? 'desktop' : 'native',
    ...(electron ? { electronRoot: electron } : desktop ? { desktopRuntime: runtime! } : {}),
    outdir: join(root, `.windows-native-launcher-${randomUUID()}`),
    verifierPath: verifier.path,
    verifierSha256: verifier.sha256,
    verifierSize: verifier.size,
  });
  const pin = retainWindowsCandidateFiles(launchers.root, launchers.launchers);
  resources.pins.push(pin);
  for (const name of launchers.launchers)
    security.copyPrivateFile(join(launchers.root, name), join(app, name));
  pin.verify();
  pin.release();
  resources.pins.pop();
  rmSync(launchers.root, { recursive: true, force: false });
}
/** Release-build-only fixed source; installed callers never compile or select these sources. */
export const windowsNativeCandidateBuildPort: WindowsNativeCandidateBuildPort = Object.freeze({
  copyElectronExecutable(source: string, target: string) {
    copyWindowsSystemExecutable(source, target, 'electron', basename(target) === 'electron.exe');
  },
  buildFrontdoors,
});
