import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { prepareDesktopData, stageProgramData } from '@kite-ai/agent/desktop-upgrade';
import { acquireInheritedProfileAccess } from '@kite-ai/agent/profile-access';

try {
  const prepare = process.argv.length === 4 && process.argv[3] === '--prepare-desktop-data';
  const stage = process.argv.length === 5 && process.argv[3] === '--stage-desktop-data';
  if (!stage && !prepare && process.argv.length !== 3) throw Error('profile_access_unavailable');
  const options = JSON.parse(process.argv[2]!);
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).sort().join(',') !== 'dataRoot,profile' ||
    typeof options.dataRoot !== 'string' ||
    typeof options.profile !== 'string'
  )
    throw Error('profile_access_unavailable');
  if (stage) {
    const change = JSON.parse(process.argv[4]!);
    await stageProgramData(options, change);
    console.log('desktop-data-staged');
  } else if (prepare) {
    const candidate = createHash('sha256')
      .update(readFileSync(new URL('../native-manifest.json', import.meta.url)))
      .digest('hex');
    await prepareDesktopData(options, undefined, 'upgrade', candidate);
    console.log('desktop-data-ready');
  } else {
    const access = acquireInheritedProfileAccess({ ...options, fd: 3 });
    access.lock.release();
    console.log('profile-access-acquired');
  }
} catch (error) {
  const code = (error as { code?: string }).code ?? (error as Error).message;
  if (
    process.argv[3] === '--stage-desktop-data' &&
    (code === 'desktop_upgrade_data_loss' || code === 'desktop_lossless_path_unavailable')
  ) {
    console.log('desktop-data-loss');
  } else
    console.log(
      code === 'owner_busy' || code === 'restore_reconciliation_required'
        ? code
        : 'profile_access_unavailable',
    );
  process.exitCode = 1;
}
