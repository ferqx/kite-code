import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  nativeServiceExecutable,
  retainWindowsNativeRuntimeFiles,
  verifyNativeRuntimeBundle,
  verifyNativeRuntimeForStartup,
} from '@kite-ai/service/native-runtime-assets';
import {
  retainWindowsTerminalRuntimeFiles,
  windowsTerminalRuntimeArguments,
} from '@kite-ai/service/runtime-assets';
import {
  createWindowsNativeMainHandoff,
  retainWindowsNativeLaunchCertificate,
} from '@kite-ai/service/windows-native-bootstrap';
import { readManagedCLIActive } from '../../../apps/cli/host/cli-registration';
import {
  readWindowsNativeInstallation,
  retainWindowsNativeFrontdoor,
} from '../../../apps/cli/host/windows-native-installation';
import { acquireArtifactAccess } from '../../../packages/agent/src/artifact-access';
import { acquireFileLock } from '../../../packages/agent/src/platform/locks';
import { windowsInstallationCoordination } from '../../../packages/agent/src/platform/windows-installation-coordination';
import { windowsNodeNativeVerifier } from '../../../packages/agent/src/platform/windows-native-frontdoors';
import {
  spawnWindowsVerifierChild,
  verifyWindowsNodeBootstrap,
  windowsVerifierChildEnvironment,
  windowsVerifierEnvironment,
} from './windows-verifier-process';

type Resource = { release(): void | Promise<void> };
const retained = new Set<Resource[]>();
const uncertainCodes = new Set([
  'windows_path_security_denied',
  'windows_path_security_close_failed',
  'windows_artifact_files_close_unknown',
  'windows_lock_close_unknown',
  'Lock release failed.',
  'native_runtime_files_close_unknown',
  'native_runtime_verification_close_unknown',
  'artifact_access_acquire_close_unknown',
  'artifact_scope_release_failed',
  'windows_installation_coordination_close_failed',
  'windows_native_parent_close_unknown',
  'windows_native_handoff_close_unknown',
  'native_windows_frontdoor_close_unknown',
]);
function uncertain(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    uncertainCodes.has(error.message) ||
    uncertainCodes.has(String(Reflect.get(error, 'code'))) ||
    (error instanceof AggregateError && error.errors.some(uncertain)) ||
    (!!error.cause && uncertain(error.cause))
  );
}
async function keep(error: unknown, resources: Resource[], desktop: boolean): Promise<never> {
  retained.add(resources);
  const prefix = desktop ? 'KITE_DESKTOP_STARTUP_FAILURE ' : '';
  process.stderr.write(`${prefix}native_windows_bootstrap_close_unknown\n`);
  return new Promise<never>(() => {
    setInterval(() => {
      void error;
      void resources;
    }, 60000);
  });
}
/** Only the fixed native first stage can certify this compiled verifier's original process. */
export async function runWindowsNativeVerifier(
  kind: string,
  prefix: string,
  launcherPipe: string,
  argv: readonly string[],
  expectedCandidateId?: string,
): Promise<number> {
  const electron = windowsVerifierEnvironment();
  const executable = realpathSync(process.execPath);
  const legacyDesktop = !electron && executable !== join(prefix, 'bin', 'native-verifier.exe');
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !['cli', 'tui', 'desktop'].includes(kind) ||
    (legacyDesktop &&
      (kind !== 'desktop' ||
        !expectedCandidateId ||
        executable !==
          join(prefix, 'releases', expectedCandidateId, 'terminal/runtime/bun.exe'))) ||
    argv.some(
      (arg) => arg.startsWith('--kite-native-handoff') || arg.startsWith('--kite-native-candidate'),
    ) ||
    (expectedCandidateId !== undefined && !/^[0-9a-f]{64}$/.test(expectedCandidateId)) ||
    (kind === 'desktop' && argv.length !== 0)
  )
    throw Error('native_windows_frontdoor_invalid');
  const resources: Resource[] = [];
  retained.add(resources);
  let child: ReturnType<typeof spawnWindowsVerifierChild> | undefined;
  let result = 1,
    failure: unknown;
  const ignoreInterrupt = () => {};
  try {
    const coordination = windowsInstallationCoordination(prefix);
    resources.push(coordination);
    const selection = acquireFileLock(coordination.selectionLockPath, 'shared');
    resources.push(selection);
    coordination.verify();
    const marker = readWindowsNativeInstallation(prefix);
    const desktopRuntime = marker.bootstrap.files.length === 2;
    if (
      electron !== marker.bootstrap.files.some(({ name }) => name === windowsNodeNativeVerifier) ||
      (!electron && legacyDesktop !== desktopRuntime) ||
      (desktopRuntime &&
        (kind !== 'desktop' || marker.bootstrap.candidateId !== expectedCandidateId))
    )
      throw Error('native_windows_frontdoor_invalid');
    if (electron)
      verifyWindowsNodeBootstrap(prefix, marker.bootstrap.candidateId, windowsNodeNativeVerifier);
    const frontdoor = retainWindowsNativeFrontdoor(marker);
    resources.push(frontdoor);
    const certificate = await retainWindowsNativeLaunchCertificate(
      prefix,
      kind as 'cli' | 'tui' | 'desktop',
      launcherPipe,
    );
    resources.push(certificate);
    const id = readManagedCLIActive(prefix);
    if (expectedCandidateId !== undefined && id !== expectedCandidateId)
      throw Error('cli_registration_changed');
    const root = join(prefix, 'releases', id),
      terminalRoot = join(root, 'terminal');
    // Put use rights before every consumer: reverse cleanup closes all files,
    // bootstrap/certificate owners and processes before either use lock.
    for (const selected of [root, terminalRoot])
      resources.unshift(acquireArtifactAccess({ root: selected, mode: 'shared' }));
    const desktop = kind === 'desktop';
    const outerFiles = retainWindowsNativeRuntimeFiles(root, desktop);
    resources.push(outerFiles);
    const innerFiles = retainWindowsTerminalRuntimeFiles(terminalRoot, desktop);
    resources.push(innerFiles);
    const pinned = { outer: outerFiles, terminal: innerFiles };
    const bundle = desktop
      ? verifyNativeRuntimeForStartup(root, pinned)
      : verifyNativeRuntimeBundle(root, undefined, pinned);
    if (bundle.digest !== id || readManagedCLIActive(prefix) !== id)
      throw Error('native_windows_selection_changed');
    if (
      desktopRuntime === 'cli' in bundle.terminal.manifest.entries ||
      electron !== Boolean(bundle.terminal.manifest.electronRuntime)
    )
      throw Error('native_windows_frontdoor_invalid');
    frontdoor.verify();
    certificate.verify();
    outerFiles.verify();
    innerFiles.verify();
    // Selection may change while the exact original candidate continues under its own use locks.
    selection.release();
    coordination.release();
    const env = windowsVerifierChildEnvironment(electron && kind !== 'desktop');
    if (kind === 'desktop') {
      // A desktop launched by another Chromium app must start its own Crashpad
      // handler. A stale inherited pipe can log beside electron.exe before Main.
      const chromiumEnvironment = new Set([
        'CHROME_CRASHPAD_PIPE_NAME',
        'CHROME_CRASHPAD_SERVER_URL',
        'CHROME_LOG_FILE',
        'ELECTRON_ENABLE_LOGGING',
        'ELECTRON_LOG_FILE',
      ]);
      for (const key of Object.keys(env))
        if (chromiumEnvironment.has(key.toUpperCase())) delete env[key];
    }
    const handoff = kind === 'desktop' ? createWindowsNativeMainHandoff() : undefined;
    if (handoff) resources.push({ release: () => handoff.close() });
    process.on('SIGINT', ignoreInterrupt);
    child = spawnWindowsVerifierChild(
      kind === 'desktop'
        ? [
            join(root, bundle.manifest.entries.electron),
            join(root, 'app'),
            `--kite-native-handoff=${JSON.stringify({ launcherPipe, mainPipe: handoff!.pipe })}`,
          ]
        : [
            nativeServiceExecutable(bundle).executable,
            ...(electron
              ? ['--no-global-search-paths']
              : windowsTerminalRuntimeArguments(terminalRoot)),
            join(terminalRoot, `entrypoints/native-${kind}.js`),
            ...argv,
          ],
      env,
    );
    handoff?.bind(child.pid);
    result = await child.exited;
  } catch (error) {
    failure = error;
  }
  // Neither failed launch admission nor failed wait is evidence that a child has exited.
  if (child && child.exitCode === null) {
    try {
      await child.exited;
    } catch (error) {
      return keep(new AggregateError([failure, error]), resources, kind === 'desktop');
    }
  }
  process.removeListener('SIGINT', ignoreInterrupt);
  if (failure && uncertain(failure)) return keep(failure, resources, kind === 'desktop');
  try {
    while (resources.length) {
      await resources.at(-1)!.release();
      resources.pop();
    }
    retained.delete(resources);
  } catch (error) {
    return keep(new AggregateError([failure, error]), resources, kind === 'desktop');
  }
  if (failure) throw failure;
  return result;
}
export function parseWindowsNativeSelection(argv: readonly string[]): {
  argv: readonly string[];
  expectedCandidateId?: string;
} {
  const first = argv[0];
  if (first?.startsWith('--kite-native-candidate=')) {
    const expectedCandidateId = first.slice('--kite-native-candidate='.length);
    if (
      !/^[0-9a-f]{64}$/.test(expectedCandidateId) ||
      argv.slice(1).some((arg) => arg.startsWith('--kite-native-candidate'))
    )
      throw Error('native_windows_frontdoor_invalid');
    return { argv: argv.slice(1), expectedCandidateId };
  }
  if (argv.some((arg) => arg.startsWith('--kite-native-candidate')))
    throw Error('native_windows_frontdoor_invalid');
  return { argv };
}
export async function runWindowsNativeVerifierMain(): Promise<void> {
  const kind = process.argv[2] ?? '';
  try {
    const selection = parseWindowsNativeSelection(process.argv.slice(5));
    process.exitCode = await runWindowsNativeVerifier(
      kind,
      process.argv[3] ?? '',
      process.argv[4] ?? '',
      selection.argv,
      selection.expectedCandidateId,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'native_windows_frontdoor_denied';
    if (kind === 'desktop') {
      const code = /^[a-z][a-z0-9_]{0,80}$/u.test(message)
        ? message
        : 'native_windows_frontdoor_denied';
      process.stderr.write(`KITE_DESKTOP_STARTUP_FAILURE ${code}\n`);
    } else console.error(message);
    process.exitCode = 1;
  }
}
if (import.meta.main) await runWindowsNativeVerifierMain();
