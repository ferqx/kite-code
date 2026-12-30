import { dirname } from 'node:path';
import { privateDirectory } from '../../../packages/agent/src/platform/windows-path-security';
import { createWindowsNativeArchiveScratch } from '../native-archive';
import {
  installWindowsNativeBundle,
  replaceWindowsNativeBundle,
  stageWindowsNativeUpdate,
  uninstallWindowsNativeBundle,
} from '../windows-native-install';
import { reportSetupFailure } from './failure';
import { hideSetupCoordination, prepareSetupLocation } from './install-location';
import { setupProgress } from './progress';
import { waitForSetupFiles } from './wait-for-files';

declare const __KITE_SETUP_CANDIDATE__: string;

const [archivePath, sha256, location, registered, mode] = process.argv.slice(2);
if (
  !archivePath ||
  !sha256 ||
  !location ||
  process.argv.length > 7 ||
  (mode !== undefined && ((mode !== 'trial' && mode !== 'return') || !registered))
) {
  reportSetupFailure(Error('native_setup_arguments_invalid'));
  process.exit(1);
}
const progress = setupProgress();
progress.phase('location');
const destination = (() => {
  try {
    return prepareSetupLocation(location, {
      candidate: __KITE_SETUP_CANDIDATE__,
      ...(registered ? { registered } : {}),
    });
  } catch (error) {
    reportSetupFailure(error);
    process.exit(3);
  }
})();
const archiveProgress = {
  onArchiveFileChecked(completed: number, total: number) {
    if (completed === 0) progress.phase('archive');
    progress.count('archive', completed, total);
  },
  onArchiveWrite: () => progress.phase('write'),
  onArchiveFileWritten: (completed: number, total: number) =>
    progress.count('write', completed, total),
  onArchiveRollback: () => progress.phase('rollback'),
};
const install = () =>
  installWindowsNativeBundle({
    archivePath,
    sha256,
    prefix: destination.prefix,
    embeddedCandidateId: __KITE_SETUP_CANDIDATE__,
    onUnpack: () => progress.phase('decode'),
    onPublish: () => progress.phase('publish'),
    ...archiveProgress,
  });
const removing = () => progress.phase('replace');
const waiting = () => progress.phase('wait');
let hashed = 0;
const removalProgress = {
  onVerify: () => progress.phase('verify'),
  onFileHashed: () => progress.count('verify', ++hashed),
  onEntryRemoved: (completed: number, total: number) => progress.count('replace', completed, total),
};
try {
  const { replacing, retired } = destination;
  if (mode && (replacing !== registered || replacing === location))
    throw Error('native_update_source_changed');
  if (mode === 'return' && retired) throw Error('native_update_source_changed');
  if (retired) {
    await waitForSetupFiles(
      () => uninstallWindowsNativeBundle(retired, removing, removalProgress),
      waiting,
    );
  }
  const result =
    replacing === location
      ? await replaceDirectInstallation()
      : replacing
        ? await waitForSetupFiles(
            () =>
              mode || registered === replacing
                ? stageWindowsNativeUpdate(replacing, install, removalProgress)
                : replaceWindowsNativeBundle(replacing, install, removing, removalProgress),
            waiting,
          )
        : install();
  hideSetupCoordination(result.root);
  if (destination.replacing) hideSetupCoordination(destination.replacing);
  console.log(`KITE_DESKTOP_SETUP_OK ${result.candidateId} ${destination.layout}`);
} catch (error) {
  progress.flush();
  reportSetupFailure(error);
  process.exitCode = 1;
}

async function replaceDirectInstallation() {
  const stage = createWindowsNativeArchiveScratch(location!);
  let retainScratch = false;
  try {
    progress.phase('decode');
    const bundle = stage.unpack({
      archivePath: archivePath!,
      sha256: sha256!,
      ...archiveProgress,
    });
    if (bundle.digest !== __KITE_SETUP_CANDIDATE__) throw Error('native_windows_candidate_changed');
    await waitForSetupFiles(
      () => uninstallWindowsNativeBundle(location!, removing, removalProgress),
      waiting,
    );
    privateDirectory(location!);
    privateDirectory(dirname(destination.prefix));
    progress.phase('publish');
    return installWindowsNativeBundle({ bundleRoot: bundle.root, prefix: destination.prefix });
  } catch (error) {
    retainScratch =
      error instanceof AggregateError && error.message === 'native_archive_close_unknown';
    throw error;
  } finally {
    if (!retainScratch) stage.release();
  }
}
