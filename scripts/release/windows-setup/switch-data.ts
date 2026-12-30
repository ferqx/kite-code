import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { readWindowsNativeInstallation } from '../../../apps/cli/host/windows-native-installation';
import { withPhysicalRuntimeFiles } from '../../../apps/service/src/asset-file-hash';
import {
  retainWindowsNativeRuntimeFiles,
  type VerifiedNativeRuntimeBundle,
  verifyNativeRuntimeBundle,
} from '../../../apps/service/src/native-runtime-assets';
import { retainWindowsTerminalRuntimeFiles } from '../../../apps/service/src/runtime-assets';
import { stageProgramData } from '../../../packages/agent/src/maintenance/desktop-upgrade';
import { defaultWindowsPathSecurity } from '../../../packages/agent/src/platform/windows-path-security';
import { reportSetupFailure } from './failure';

declare const __KITE_SETUP_CANDIDATE__: string;
declare const __KITE_SETUP_VERSION__: string;
async function withCandidate(
  root: string,
  run: (bundle: VerifiedNativeRuntimeBundle) => Promise<void>,
) {
  const id = basename(root),
    prefix = dirname(dirname(root));
  if (
    !/^[0-9a-f]{64}$/u.test(id) ||
    basename(dirname(root)) !== 'releases' ||
    readWindowsNativeInstallation(prefix).bootstrap.candidateId !== id
  )
    throw Error('native_update_source_changed');
  const check = () => {
    if (
      new TextDecoder().decode(
        defaultWindowsPathSecurity()!.readScopeFile(join(prefix, 'active'), 256, true) ?? undefined,
      ) !==
      id + '\n\n'
    )
      throw Error('native_update_source_changed');
  };
  check();
  const outer = retainWindowsNativeRuntimeFiles(root);
  try {
    const terminal = retainWindowsTerminalRuntimeFiles(join(root, 'terminal'));
    try {
      const bundle = withPhysicalRuntimeFiles(() =>
        verifyNativeRuntimeBundle(root, undefined, { outer, terminal }),
      );
      if (bundle.digest !== id) throw Error('native_update_source_changed');
      check();
      await run(bundle);
      check();
      outer.verify();
      terminal.verify();
    } finally {
      terminal.release();
    }
  } finally {
    outer.release();
  }
}
function version(value: string) {
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(value)) throw Error('unsupported_desktop_format');
  return value.split('.').reduce((n, part) => n * 100000 + Number(part), 0);
}
try {
  const [from, to, home, mode] = process.argv.slice(2);
  const rollback = mode === 'rollback';
  if (
    !from ||
    !to ||
    !home ||
    process.argv.length !== (rollback ? 6 : 5) ||
    basename(rollback ? from : to) !== __KITE_SETUP_CANDIDATE__
  )
    throw Error('native_setup_arguments_invalid');
  const profile = { dataRoot: join(home, '.kite-code', 'unified-agent'), profile: 'default' };
  await withCandidate(to, async (b) => {
    const run = async (a?: VerifiedNativeRuntimeBundle) => {
      // On rollback, the source identity is sealed into this maintenance host.
      // Neither its runtime nor the migration code may come from the failed slot.
      const source = a?.terminal.manifest.productVersion ?? __KITE_SETUP_VERSION__;
      const target = b.terminal.manifest.productVersion;
      const change = { from: a?.digest ?? __KITE_SETUP_CANDIDATE__, to: b.digest, source, target };
      if (rollback && version(source) >= version(target)) {
        await stageProgramData(profile, change);
        return;
      }
      const owner = a && version(source) > version(target) ? a : b;
      const output = execFileSync(
        process.execPath,
        [
          '--no-global-search-paths',
          join(owner.root, owner.manifest.entries.profileHelper),
          JSON.stringify(profile),
          '--stage-desktop-data',
          JSON.stringify(change),
        ],
        { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      if (output.trim() !== 'desktop-data-staged') throw Error('native_update_data_rejected');
    };
    if (rollback) await run();
    else await withCandidate(from, run);
  });
  console.log('KITE_DESKTOP_DATA_OK');
} catch (error) {
  reportSetupFailure(error);
  process.exitCode = 1;
}
