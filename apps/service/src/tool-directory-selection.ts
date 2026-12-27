import { isToolLocationKey } from '@kite-ai/agent/platform-runtime';

const nonInstallation =
  /(?:^|_)(?:CACHE|CONFIG|DATA|LOGS?|PROJECT|REPO|TEMP|TMP|WORKSPACE)(?:_|$)/i;

export function installationSelector(name: string) {
  return isToolLocationKey(name) && !nonInstallation.test(name);
}

export function installationChild(name: string) {
  return !name.startsWith('.') && !/^v?\d+(?:\.\d+)*(?:[-+].*)?$/i.test(name);
}

// Do not choose a version by directory listing order, even across batches.
export function unambiguousToolDirectories(
  candidates: readonly { dir: string; commands: ReadonlySet<string> }[],
) {
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { commands } of candidates) {
    for (const command of commands) {
      if (seen.has(command)) ambiguous.add(command);
      seen.add(command);
    }
  }
  return candidates
    .filter(({ commands }) => ![...commands].some((name) => ambiguous.has(name)))
    .map(({ dir }) => dir);
}
