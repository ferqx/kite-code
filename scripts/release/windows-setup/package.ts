import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { retainWindowsCandidateFiles } from '@kite-ai/agent/artifact-access';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { verifyPackagedGoogleOAuth } from '../../../apps/desktop/scripts/google-oauth-package';
import { windowsSystemDirectory } from '../../../packages/agent/src/jobs/windows-powershell';
import type { WindowsInstallationInventoryEntry } from '../../../packages/agent/src/platform/windows-installation-removal';
import { initializeDesktopBuildEnvironment } from '../../development/windows-desktop-environment';
import { packNativeBundle } from '../native-archive';
import {
  ensureInstalledWindowsElectron,
  stageInstalledWindowsInput,
} from '../windows-installed-inputs';
import { retainWindowsNativeScratchRemoval } from '../windows-native-scratch';
import { prepareWindowsSetupZstd } from './zstd-source';

function preparedElectron(root: string, inputs: string): string | undefined {
  const { devDependencies } = JSON.parse(
    readFileSync(join(root, 'apps/desktop/package.json'), 'utf8'),
  );
  const version = devDependencies?.electron;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) return undefined;
  const path = join(inputs, `electron-${version}`, 'dist');
  return lstatSync(path, { throwIfNoEntry: false }) ? path : undefined;
}

export async function buildWindowsSetup(
  root: string,
  values: Readonly<Partial<Record<'directory' | 'zstd-archive' | 'bun' | 'electron', string>>>,
) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_setup_requires_windows_x64');

  const cache = join(root, '.cache/desktop-win-x64-setup');
  const inputs = join(cache, 'inputs');
  const systemDirectory = windowsSystemDirectory();
  const powerShell = join(systemDirectory, 'WindowsPowerShell/v1.0/powershell.exe');
  if (!statSync(powerShell, { throwIfNoEntry: false })?.isFile())
    throw Error('windows_setup_powershell_unavailable');

  const output = resolve(
    values.directory ??
      join(root, 'dist/windows-setup', new Date().toISOString().replace(/[:.]/g, '-')),
  );
  if (lstatSync(output, { throwIfNoEntry: false })) throw Error('windows_setup_destination_exists');

  const cachedBun = join(inputs, `bun-${Bun.version}`, 'bin/bun.exe');
  const selectedBun =
    values.bun ?? (lstatSync(cachedBun, { throwIfNoEntry: false }) ? cachedBun : undefined);
  const selectedElectron = values.electron ?? preparedElectron(root, inputs);
  const systemRoot = dirname(systemDirectory);
  const buildEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !['SYSTEMROOT', 'WINDIR'].includes(key.toUpperCase()),
    ),
  );
  Object.assign(buildEnv, { SystemRoot: systemRoot, windir: systemRoot });
  const env = { ...buildEnv };
  initializeDesktopBuildEnvironment({ env });
  const decoder = await prepareWindowsSetupZstd(cache, values['zstd-archive']);
  privateDirectory(output);

  const scratch = join(output, `.installed-inputs-${randomUUID()}`);
  const inventory: WindowsInstallationInventoryEntry[] = [];
  const bun = selectedBun
    ? realpathSync.native(resolve(selectedBun))
    : join(scratch, 'bun', 'bun.exe');
  const electron = selectedElectron ? resolve(selectedElectron) : join(scratch, 'electron');
  let bunSource: ReturnType<typeof retainWindowsCandidateFiles> | undefined;
  let scratchCreated = false;
  try {
    if (!selectedBun || !selectedElectron) {
      privateDirectory(scratch);
      scratchCreated = true;
    }
    if (!selectedBun) {
      privateDirectory(dirname(bun));
      inventory.push({ path: 'bun', kind: 'directory' });
      stageInstalledWindowsInput(
        realpathSync.native(process.execPath),
        scratch,
        'bun/bun.exe',
        inventory,
        true,
      );
    }
    bunSource = retainWindowsCandidateFiles(dirname(bun), [basename(bun)]);
    bunSource.verify();
    if (!selectedElectron)
      stageInstalledWindowsInput(
        await ensureInstalledWindowsElectron(root, buildEnv),
        scratch,
        'electron',
        inventory,
      );
    const bundle = join(output, 'native');
    const native = Bun.spawn(
      [
        bun,
        'run',
        join(root, 'scripts/release/unified.ts'),
        'build',
        '--product',
        'native',
        '--desktop-only',
        'true',
        '--directory',
        bundle,
        '--electron',
        electron,
      ],
      { cwd: root, env, stdout: 'inherit', stderr: 'inherit' },
    );
    if ((await native.exited) !== 0) throw Error('windows_setup_native_build_failed');
    await verifyPackagedGoogleOAuth(join(bundle, 'app'), env);
    const archive = await packNativeBundle({
      bundleRoot: bundle,
      archivePath: join(output, 'KiteDesktop.tar.zst'),
    });

    const installer = join(output, 'KiteDesktopSetup.exe');
    // Windows PowerShell needs its own modules even when the caller uses PowerShell 7.
    const setupEnv = Object.fromEntries(
      Object.entries(buildEnv).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'),
    );
    setupEnv.PSModulePath = join(dirname(powerShell), 'Modules');
    const setup = Bun.spawn(
      [
        powerShell,
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(import.meta.dir, 'build.ps1'),
        '-Archive',
        archive.archivePath,
        '-Sha256',
        archive.sha256,
        '-ZstdArchive',
        decoder,
        '-OutFile',
        installer,
        '-Bun',
        bun,
      ],
      { cwd: root, env: setupEnv, stdout: 'inherit', stderr: 'inherit' },
    );
    if ((await setup.exited) !== 0) throw Error('windows_setup_build_failed');
    bunSource.verify();
    return { installer, checksum: `${installer}.sha256`, ...archive };
  } finally {
    bunSource?.release();
    if (scratchCreated) {
      const removal = retainWindowsNativeScratchRemoval({ root: scratch, inventory });
      try {
        removal.remove();
      } finally {
        removal.release();
      }
    }
  }
}
