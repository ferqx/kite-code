import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// The paired host supplies the canonical data root selected by the desktop.
export function isEvaluationProfile(dataRoot: string): boolean {
  const home = dirname(dirname(dataRoot));
  if (!basename(home).startsWith('kite-evaluation-')) return false;
  if (dataRoot !== join(home, '.kite-code', 'unified-agent')) return false;
  const marker = join(home, '.kite-evaluation');
  try {
    const stat = lstatSync(marker);
    return (
      stat.isFile() &&
      stat.size === Buffer.byteLength(dataRoot) &&
      readFileSync(marker, 'utf8') === dataRoot
    );
  } catch {
    return false;
  }
}

export function desktopHistoryOptions(formalDesktop: boolean, dataRoot: string) {
  if (!formalDesktop || isEvaluationProfile(dataRoot)) return {};
  return { compactDesktopHistory: true, leanHistory: true } as const;
}
