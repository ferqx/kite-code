import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type {
  RegistryLocalApp,
  RegistryLocalLaunchContext,
  RegistryPypiLaunchSpec,
} from './registry-local-launcher';

// Skip automatic site startup. The final app can initialize its freshly installed dependencies
// (for example, pywin32's DLL path) from the exact private site-packages directory.
const dispatch = `import sys
from importlib import import_module
from site import addsitedir
site_dir, venv, name, module, attribute, *args = sys.argv[1:]
sys.prefix = sys.exec_prefix = venv
sys.argv[:] = [name, *args]
addsitedir(site_dir)
entry = import_module(module)
for part in attribute.split("."):
    entry = getattr(entry, part)
raise SystemExit(entry())`;

function invalid(): never {
  throw Error('mcp_registry_pypi_entry_invalid');
}

function directory(path: string) {
  if (!lstatSync(path).isDirectory() || realpathSync.native(path) !== path) invalid();
  return path;
}

function metadata(path: string, maximum: number) {
  const named = lstatSync(path);
  if (!named.isFile() || named.nlink !== 1 || named.size < 1 || named.size > maximum) invalid();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const original = fstatSync(fd);
    if (
      !original.isFile() ||
      original.nlink !== 1 ||
      original.dev !== named.dev ||
      original.ino !== named.ino ||
      original.size !== named.size
    )
      invalid();
    const bytes = Buffer.alloc(original.size);
    const read = readSync(fd, bytes);
    const current = fstatSync(fd);
    if (
      read !== bytes.length ||
      current.size !== original.size ||
      current.mtimeMs !== original.mtimeMs ||
      current.ctimeMs !== original.ctimeMs ||
      realpathSync.native(path) !== path
    )
      invalid();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

const distributionName = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, '-');
function distributionVersion(version: string) {
  const [publicVersion, local] = version.toLowerCase().split('+');
  return local === undefined ? publicVersion : `${publicVersion}+${local.replace(/[-_]/gu, '.')}`;
}

function venvPaths(venv: string, trustedPython: string) {
  directory(venv);
  const config = metadata(join(venv, 'pyvenv.cfg'), 16 * 1024);
  const setting = (name: string) => {
    const values = config
      .split(/\r?\n/u)
      .map((line) => /^([^=]+)=(.*)$/u.exec(line))
      .filter((part) => part?.[1]?.trim() === name);
    const value = values[0]?.[2]?.trim();
    if (values.length !== 1 || !value) invalid();
    return value;
  };
  const home = setting('home');
  if (
    setting('include-system-site-packages') !== 'false' ||
    !isAbsolute(home) ||
    realpathSync.native(home) !== dirname(realpathSync.native(trustedPython))
  )
    invalid();
  const version = /^(\d+\.\d+)\./u.exec(setting('version_info'))?.[1];
  if (!version) invalid();
  const windows = process.platform === 'win32';
  const bin = directory(join(venv, windows ? 'Scripts' : 'bin'));
  const python = join(bin, windows ? 'python.exe' : 'python');
  if (realpathSync.native(python) !== realpathSync.native(trustedPython)) {
    if (!lstatSync(python).isFile() || realpathSync.native(python) !== python) invalid();
  }
  const lib = directory(join(venv, windows ? 'Lib' : 'lib'));
  const versionDir = windows ? lib : directory(join(lib, `python${version}`));
  const site = directory(join(versionDir, 'site-packages'));
  return { python, site };
}

function entryPoint(site: string, expected: { name: string; version: string }) {
  const name = distributionName(expected.name);
  const matches = readdirSync(site).filter((leaf) => {
    const distribution = /^([^-]+)-[^/\\]+\.dist-info$/iu.exec(leaf)?.[1];
    return distribution && distributionName(distribution) === name;
  });
  if (matches.length !== 1) invalid();
  const dist = directory(join(site, matches[0]!));
  const headers = metadata(join(dist, 'METADATA'), 256 * 1024).split(/\r?\n\r?\n/u, 1)[0]!;
  const names = [...headers.matchAll(/^Name:[ \t]*([^\r\n]+)$/gimu)];
  const versions = [...headers.matchAll(/^Version:[ \t]*([^\r\n]+)$/gimu)];
  if (
    names.length !== 1 ||
    versions.length !== 1 ||
    distributionName(names[0]![1]!.trim()) !== name ||
    distributionVersion(versions[0]![1]!.trim()) !== distributionVersion(expected.version)
  )
    invalid();

  let group = '';
  let entry: { module: string; attribute: string } | undefined;
  for (const raw of metadata(join(dist, 'entry_points.txt'), 64 * 1024).split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || /^[#;]/u.test(line)) continue;
    if (line.startsWith('[')) {
      group = /^\[([^\]]+)\]$/u.exec(line)?.[1] ?? '';
      continue;
    }
    if (group !== 'console_scripts') continue;
    const item = /^([^=]+?)\s*=\s*(.*)$/u.exec(line);
    const command = item?.[1]?.trim();
    if (command?.toLowerCase() !== expected.name.toLowerCase()) continue;
    if (entry || command !== expected.name) invalid();
    const target =
      /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*:\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)$/u.exec(
        item![2]!,
      );
    if (!target) invalid();
    entry = { module: target[1]!, attribute: target[2]! };
  }
  if (!entry) invalid();
  return entry;
}

export async function prepareRegistryPypi(
  spec: RegistryPypiLaunchSpec,
  { stage, installerEnv, runInstaller }: RegistryLocalLaunchContext,
): Promise<RegistryLocalApp> {
  const venv = join(stage, 'venv');
  await runInstaller({
    command: spec.uv,
    args: ['venv', '--no-config', '--no-python-downloads', '--python', spec.python, venv],
    cwd: stage,
    env: installerEnv,
  });
  const { python, site } = venvPaths(venv, spec.python);
  await runInstaller({
    command: spec.uv,
    args: [
      'pip',
      'install',
      '--no-config',
      '--no-python-downloads',
      '--only-binary',
      ':all:',
      '--link-mode',
      'copy',
      '--default-index',
      spec.index,
      '--cache-dir',
      spec.cache,
      '--python',
      python,
      '--',
      `${spec.name}==${spec.version}`,
    ],
    cwd: stage,
    env: installerEnv,
  });
  const entry = entryPoint(directory(site), spec);
  return {
    command: spec.python,
    args: ['-I', '-B', '-S', '-c', dispatch, site, venv, spec.name, entry.module, entry.attribute],
  };
}
