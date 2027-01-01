import { lstatSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';

/** Only the process host supplies these values. Shell assignments, tool input and
 * project configuration cannot expand the list. /var/folders also has non-temp data. */
export function systemTemporaryCandidates(
  platform: NodeJS.Platform,
  primary: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const windows = platform === 'win32';
  const paths = windows ? win32 : posix;
  const variable = (name: string) =>
    windows ? Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1] : env[name];
  const local = variable('LOCALAPPDATA'),
    system = variable('SYSTEMROOT') ?? variable('WINDIR');
  const candidates = windows
    ? [
        primary,
        variable('TEMP'),
        variable('TMP'),
        local && paths.join(local, 'Temp'),
        system && paths.join(system, 'Temp'),
      ]
    : [primary, '/tmp', '/var/tmp'];
  const result = new Set<string>();
  for (const entry of candidates) {
    if (
      !entry ||
      entry.includes('\0') ||
      !paths.isAbsolute(entry) ||
      (windows && !/^[a-z]:[\\/]/i.test(entry))
    )
      continue;
    const path = paths.resolve(entry);
    if (path !== paths.parse(path).root) result.add(path);
  }
  return [...result];
}

export function captureSystemTemporaryRoots(): readonly string[] {
  const roots = new Set<string>();
  for (const candidate of systemTemporaryCandidates(process.platform, tmpdir(), process.env)) {
    try {
      const real = realpathSync.native(candidate);
      const paths = process.platform === 'win32' ? win32 : posix;
      if (real !== paths.parse(real).root && statSync(real).isDirectory()) roots.add(real);
    } catch {
      // An absent or inaccessible root grants nothing. Other roots remain usable.
    }
  }
  return Object.freeze([...roots]);
}

/** Both operands are physical paths supplied by the native target resolver.
 * The directory itself isn't an operand inside the directory. */
export function temporaryTarget(
  actual: string,
  roots?: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!roots?.length || actual.includes('\0')) return false;
  const paths = platform === 'win32' ? win32 : posix;
  if (!paths.isAbsolute(actual)) return false;
  return roots.some((root) => {
    const delta = paths.relative(root, actual);
    return (
      delta !== '' &&
      delta !== '..' &&
      !delta.startsWith('..' + paths.sep) &&
      !paths.isAbsolute(delta)
    );
  });
}

// The parser supplies literal operands only. Resolve an existing ancestor
// without following a dangling link and preserve the first missing component
// for a create operation. The launcher binds these targets to its digest.
export function temporaryPath(path: string, roots: readonly string[]) {
  if (!isAbsolute(path) || path.split(/[\\/]/).includes('..') || path.includes('\0')) return;
  let parent = resolve(path);
  const parts: string[] = [];
  try {
    for (;;) {
      const stat = lstatSync(parent, { throwIfNoEntry: false });
      if (stat) {
        if (stat.isSymbolicLink() && !parts.length) return;
        const physical = realpathSync.native(parent);
        const actual = join(physical, ...parts);
        if (!temporaryTarget(actual, roots)) return;
        const info = statSync(physical, { bigint: true });
        if (!info.isDirectory() && (parts.length || !info.isFile() || info.nlink !== 1n)) return;
        return {
          actual,
          anchor: physical,
          dev: String(info.dev),
          ino: String(info.ino),
          missing: parts.length,
          first: parts.length ? join(physical, parts[0]!) : physical,
        };
      }
      if (parent === dirname(parent)) return;
      parts.unshift(basename(parent));
      parent = dirname(parent);
    }
  } catch {
    return;
  }
}
