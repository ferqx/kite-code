import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { retainWindowsCandidateFiles } from '@kite-ai/agent/artifact-access';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { verifyPackagedGoogleOAuth } from '../../apps/desktop/scripts/google-oauth-package';
import { runNativeRelease } from '../release/native';
import { packNativeBundle } from '../release/native-archive';
import {
  ensureInstalledWindowsElectron,
  stageInstalledWindowsInput,
} from '../release/windows-installed-inputs';
import { prepareWindowsSetupZstd } from '../release/windows-setup/zstd-source';
import './windows-startup-owner';

// Keep private inputs on this disposable runner. Only the installer and checksum are uploaded.
const repository = process.cwd();
const output = join(repository, 'dist', 'windows-startup');
const inputs = join(
  realpathSync.native(process.env.RUNNER_TEMP!),
  `kite-startup-${crypto.randomUUID()}`,
);
const electron = join(inputs, 'electron');
const bun = join(inputs, 'bin', 'bun.exe');
const bundle = join(output, 'native');
privateDirectory(output);
privateDirectory(join(inputs, 'bin'));
stageInstalledWindowsInput(realpathSync.native(process.execPath), inputs, 'bin/bun.exe', [], true);
const runtime = retainWindowsCandidateFiles(join(inputs, 'bin'), ['bun.exe']);
try {
  runtime.verify();
  stageInstalledWindowsInput(
    await ensureInstalledWindowsElectron(repository, process.env),
    inputs,
    'electron',
    [],
  );
  console.log('Building desktop candidate');
  await runNativeRelease([
    'build',
    '--desktop-only',
    'true',
    '--directory',
    bundle,
    '--electron',
    electron,
  ]);
  await verifyPackagedGoogleOAuth(join(bundle, 'app'), process.env);
  console.log('Verifying and packing native archive');
  const archive = await packNativeBundle({
    bundleRoot: bundle,
    archivePath: join(output, 'KiteDesktop.tar.zst'),
  });
  const decoder = await prepareWindowsSetupZstd(join(repository, '.cache/desktop-win-x64-setup'));
  const powerShell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0');
  console.log('Compiling Windows installer');
  const setup = Bun.spawn(
    [
      join(powerShell, 'powershell.exe'),
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(repository, 'scripts/release/windows-setup/build.ps1'),
      '-Archive',
      archive.archivePath,
      '-Sha256',
      archive.sha256,
      '-ZstdArchive',
      decoder,
      '-OutFile',
      join(output, 'KiteDesktopSetup.exe'),
      '-Bun',
      bun,
    ],
    {
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'),
        ),
        PSModulePath: join(powerShell, 'Modules'),
      },
      stdin: 'ignore',
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  if ((await setup.exited) !== 0) throw Error('windows_setup_build_failed');
  runtime.verify();
} finally {
  runtime.release();
}
