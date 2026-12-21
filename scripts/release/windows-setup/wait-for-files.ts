import { setTimeout } from 'node:timers/promises';
import { WindowsInstallationFilesInUseError } from '../../../packages/agent/src/platform/windows-installation-removal';
import { WindowsNativeCandidateInUseError } from '../windows-native-install';

// Only these admission failures unwind all locks before any removal or publication.
export async function waitForSetupFiles<T>(attempt: () => T, onWait: () => void): Promise<T> {
  const deadline = performance.now() + 5_500;
  let waiting = false;
  for (;;) {
    try {
      return attempt();
    } catch (error) {
      if (
        !(
          error instanceof WindowsNativeCandidateInUseError ||
          error instanceof WindowsInstallationFilesInUseError
        ) ||
        performance.now() >= deadline
      )
        throw error;
      if (!waiting) onWait();
      waiting = true;
      await setTimeout(350);
    }
  }
}
