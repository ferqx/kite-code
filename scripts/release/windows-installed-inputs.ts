import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';
import type { WindowsInstallationInventoryEntry } from '../../packages/agent/src/platform/windows-installation-removal';

export async function ensureInstalledWindowsElectron(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const require = createRequire(join(root, 'apps/desktop/package.json'));
  const packageRoot = dirname(require.resolve('electron/package.json'));
  const dist = join(packageRoot, 'dist');
  const executable = join(dist, 'electron.exe');
  if (!statSync(executable, { throwIfNoEntry: false })?.isFile()) {
    const node = Bun.which('node.exe');
    if (!node) throw Error('windows_setup_electron_install_requires_node');
    const overrides = [
      'ELECTRON_OVERRIDE_DIST_PATH',
      'ELECTRON_INSTALL_PLATFORM',
      'ELECTRON_INSTALL_ARCH',
    ];
    const installEnv = Object.fromEntries(
      Object.entries(env).filter(([key]) => !overrides.includes(key.toUpperCase())),
    );
    installEnv.ELECTRON_INSTALL_PLATFORM = 'win32';
    installEnv.ELECTRON_INSTALL_ARCH = 'x64';
    const install = Bun.spawn([node, join(packageRoot, 'install.js')], {
      cwd: root,
      env: installEnv,
      stdout: 'inherit',
      stderr: 'inherit',
    });
    if ((await install.exited) !== 0 || !statSync(executable, { throwIfNoEntry: false })?.isFile())
      throw Error('windows_setup_electron_install_failed');
  }
  return realpathSync.native(dist);
}

// Source-build dependencies are already trusted by the developer running Bun and npm.
// Only the private copies are handed to the candidate builder.
export function stageInstalledWindowsInput(
  source: string,
  root: string,
  relativePath: string,
  inventory: WindowsInstallationInventoryEntry[],
  runningBun = false,
): void {
  const security = defaultWindowsPathSecurity()!;
  const destination = join(root, relativePath);
  security.verifyPath(source);
  const original = lstatSync(source, { bigint: true });
  if (original.isDirectory() && !runningBun) {
    security.createDirectory(destination, true);
    inventory.push({ path: relativePath, kind: 'directory' });
    for (const name of readdirSync(source))
      stageInstalledWindowsInput(join(source, name), root, `${relativePath}/${name}`, inventory);
    const current = lstatSync(source, { bigint: true });
    if (
      original.dev !== current.dev ||
      original.ino !== current.ino ||
      original.mtimeNs !== current.mtimeNs ||
      original.ctimeNs !== current.ctimeNs
    )
      throw Error('windows_setup_installed_input_changed');
    return;
  }
  const limit = 512n * 1024n * 1024n;
  if (!original.isFile() || (!runningBun && original.nlink !== 1n) || original.size > limit)
    throw Error('windows_setup_installed_input_invalid');
  const unchanged = (current: typeof original) =>
    current.isFile() &&
    current.nlink === original.nlink &&
    current.dev === original.dev &&
    current.ino === original.ino &&
    current.size === original.size &&
    current.mtimeNs === original.mtimeNs &&
    current.ctimeNs === original.ctimeNs;
  const handle = openSync(source, 'r');
  try {
    if (!unchanged(fstatSync(handle, { bigint: true })))
      throw Error('windows_setup_installed_input_changed');
    const bytes = readFileSync(handle);
    if (
      BigInt(bytes.length) !== original.size ||
      !unchanged(fstatSync(handle, { bigint: true })) ||
      !unchanged(lstatSync(source, { bigint: true }))
    )
      throw Error('windows_setup_installed_input_changed');
    security.writePrivateArtifactFile(destination, bytes);
    inventory.push({ path: relativePath, kind: 'file' });
  } finally {
    closeSync(handle);
  }
}
