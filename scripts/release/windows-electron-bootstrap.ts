import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { nodeFfiAsset } from '../../packages/agent/src/platform/native-ffi';
import { windowsBootstrapFfi } from '../../packages/agent/src/platform/windows-native-frontdoors';
import { defaultWindowsPathSecurity } from '../../packages/agent/src/platform/windows-path-security';

const safeName = /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/u;
const deviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

export function isWindowsBootstrapPath(path: string): boolean {
  return path
    .split('/')
    .every((part) => safeName.test(part) && !/[. ]$/u.test(part) && !deviceName.test(part));
}

export function copyWindowsBootstrapFfi(electronRoot: string): void {
  defaultWindowsPathSecurity()!.writePrivateArtifactFile(
    join(electronRoot, windowsBootstrapFfi),
    readFileSync(nodeFfiAsset()),
  );
}

export async function buildWindowsBootstrapScript(
  entrypoint: string,
  outfile: string,
  define: Record<string, string> = {},
) {
  const built = await Bun.build({
    entrypoints: [entrypoint],
    outdir: dirname(outfile),
    naming: basename(outfile),
    target: 'node',
    format: 'esm',
    packages: 'bundle',
    external: ['bun:ffi', 'bun:sqlite', 'koffi'],
    define: { ...define, __KITE_NATIVE_ACCESS_HELPER__: JSON.stringify('windows-bootstrap') },
    minify: true,
  });
  if (!built.success) throw new AggregateError(built.logs, 'windows_bootstrap_script_build_failed');
  const bytes = readFileSync(outfile);
  return {
    path: outfile,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  };
}

/** Fixed inputs for the native launcher, before any Electron code or DLL loads. */
export function windowsElectronBootstrapFiles(root: string) {
  const files: { path: string; size: number; sha256: string }[] = [];
  const directories: string[] = [];
  function visit(path: string) {
    const items = readdirSync(join(root, path)).sort();
    if (new Set(items.map((item) => item.toLowerCase())).size !== items.length)
      throw Error('windows_electron_bootstrap_path_invalid');
    for (const item of items) {
      if (!isWindowsBootstrapPath(item)) throw Error('windows_electron_bootstrap_path_invalid');
      const relative = path ? `${path}/${item}` : item;
      const full = join(root, relative);
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        directories.push(relative);
        visit(relative);
      } else if (stat.isFile() && stat.nlink === 1) {
        const bytes = readFileSync(full);
        files.push({
          path: relative,
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
      } else throw Error('windows_electron_bootstrap_path_invalid');
    }
  }
  visit('');
  if (
    !['electron.exe', windowsBootstrapFfi].every((name) =>
      files.some((item) => item.path === name && item.size > 0),
    )
  )
    throw Error('windows_electron_bootstrap_unavailable');
  return { files, directories };
}
