import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { uninstallWindowsNativeBundle } from '../windows-native-install';
import { reportSetupFailure } from './failure';
import { setupProgress } from './progress';
import { waitForSetupFiles } from './wait-for-files';

try {
  const prefix = process.argv[2];
  if (!prefix || process.argv.length !== 3) throw Error('native_setup_arguments_invalid');
  const progress = setupProgress();
  progress.phase('verify');
  let hashed = 0;
  let retainedSlot: string | undefined;
  const slot = basename(prefix);
  if (basename(dirname(prefix)) === 'resources' && (slot === 'app' || slot === 'app-update')) {
    const other = join(dirname(prefix), slot === 'app' ? 'app-update' : 'app');
    retainedSlot = other;
  }
  await waitForSetupFiles(
    () =>
      uninstallWindowsNativeBundle(
        prefix,
        () => progress.phase('remove'),
        {
          onVerify: () => progress.phase('verify'),
          onFileHashed: () => progress.count('verify', ++hashed),
          onEntryRemoved: (completed, total) => progress.count('remove', completed, total),
        },
        retainedSlot && existsSync(join(retainedSlot, '.kite-native-install.json'))
          ? retainedSlot
          : undefined,
      ),
    () => progress.phase('wait'),
  );
  console.log('KITE_DESKTOP_UNINSTALL_OK');
} catch (error) {
  reportSetupFailure(error);
  process.exitCode = 1;
}
