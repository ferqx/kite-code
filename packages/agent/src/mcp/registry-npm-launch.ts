import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import type {
  RegistryLocalApp,
  RegistryLocalLaunchContext,
  RegistryNpmLaunchSpec,
} from './registry-local-launcher';

const fail = (): never => {
  throw Error('registry_local_npm_invalid');
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function regular(path: string, maximum: number) {
  const state = lstatSync(path);
  if (
    !state.isFile() ||
    state.isSymbolicLink() ||
    state.nlink !== 1 ||
    state.size > maximum ||
    relative(path, realpathSync.native(path))
  )
    return fail();
  return state;
}

function readRegular(path: string, maximum: number) {
  regular(path, maximum);
  const bytes = readFileSync(path);
  if (bytes.length > maximum) return fail();
  return bytes;
}

function lockFingerprint(bytes: Uint8Array, spec: RegistryNpmLaunchSpec) {
  const lock: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (
    !record(lock) ||
    lock.lockfileVersion !== 3 ||
    !record(lock.packages) ||
    Object.keys(lock.packages).length > 4096
  )
    return fail();
  const root = lock.packages[''];
  const top = lock.packages[`node_modules/${spec.name}`];
  if (
    !record(root) ||
    !record(root.dependencies) ||
    Object.keys(root.dependencies).length !== 1 ||
    root.dependencies[spec.name] !== spec.version ||
    !record(top) ||
    top.version !== spec.version
  )
    return fail();
  const origin = new URL(spec.index).origin;
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    if (
      !path.startsWith('node_modules/') ||
      path
        .split('/')
        .some((part) => !part || part === '.' || part === '..' || /[:\\\p{Cc}]/u.test(part)) ||
      !record(entry) ||
      entry.link ||
      typeof entry.resolved !== 'string' ||
      typeof entry.integrity !== 'string' ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(entry.integrity)
    )
      return fail();
    const url = new URL(entry.resolved);
    if (
      url.origin !== origin ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      return fail();
  }
  return createHash('sha256').update(bytes).digest('hex');
}

function verifyTree(root: string) {
  const directories = [root];
  let count = 0;
  let bytes = 0;
  for (const directory of directories) {
    const state = lstatSync(directory);
    if (
      !state.isDirectory() ||
      state.isSymbolicLink() ||
      relative(directory, realpathSync.native(directory))
    )
      return fail();
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (++count > 40_000) return fail();
      const path = join(directory, item.name);
      if (item.isDirectory() && !item.isSymbolicLink()) {
        directories.push(path);
      } else {
        bytes += regular(path, 128 * 1024 * 1024).size;
        if (bytes > 512 * 1024 * 1024) return fail();
      }
    }
  }
}

function nodeBin(packageRoot: string, spec: RegistryNpmLaunchSpec) {
  const manifest: unknown = JSON.parse(
    readRegular(join(packageRoot, 'package.json'), 256 * 1024).toString('utf8'),
  );
  if (!record(manifest) || manifest.name !== spec.name || manifest.version !== spec.version)
    return fail();
  const unscoped = spec.name.slice(spec.name.lastIndexOf('/') + 1);
  const declared = typeof manifest.bin === 'string' ? { [unscoped]: manifest.bin } : manifest.bin;
  if (!record(declared)) return fail();
  const targets = new Set(Object.values(declared));
  const bin =
    targets.size === 1
      ? [...targets][0]
      : Object.hasOwn(declared, unscoped)
        ? declared[unscoped]
        : undefined;
  if (typeof bin !== 'string' || !bin || bin.length > 512) return fail();
  const path = bin.replace(/^\.\//u, '');
  const segments = path.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..' || /[:\\\p{Cc}]/u.test(part)))
    return fail();
  const entry = join(packageRoot, ...segments);
  const size = regular(entry, 128 * 1024 * 1024).size;
  const extension = extname(entry);
  if (!size || (extension && !['.js', '.cjs', '.mjs'].includes(extension))) return fail();
  if (!extension) {
    const fd = openSync(entry, 'r');
    try {
      const header = Buffer.alloc(160);
      const length = readSync(fd, header);
      if (
        !/^#!(?:\/usr\/bin\/env[ \t]+node|\/usr\/bin\/node)[ \t]*\r?\n/u.test(
          header.toString('utf8', 0, length),
        )
      )
        return fail();
    } finally {
      closeSync(fd);
    }
  }
  return entry;
}

export async function prepareRegistryNpm(
  spec: RegistryNpmLaunchSpec,
  context: RegistryLocalLaunchContext,
): Promise<RegistryLocalApp> {
  if (basename(spec.npmCli) !== 'npm-cli.js') return fail();
  regular(spec.npmCli, 1024 * 1024);
  const { stage } = context;
  const user = join(stage, 'npm-user.config');
  const global = join(stage, 'npm-global.config');
  for (const path of [user, global]) writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  writeFileSync(
    join(stage, 'package.json'),
    JSON.stringify({
      name: 'kite-managed-registry-app',
      version: '0.0.0',
      private: true,
      dependencies: { [spec.name]: spec.version },
    }),
    { mode: 0o600, flag: 'wx' },
  );
  const switches = [
    `--prefix=${stage}`,
    `--registry=${spec.index}`,
    `--cache=${spec.cache}`,
    `--userconfig=${user}`,
    `--globalconfig=${global}`,
    '--ignore-scripts',
    '--no-bin-links',
    '--no-audit',
    '--no-fund',
    '--workspaces=false',
    '--omit=dev',
    '--allow-directory=none',
    '--allow-file=none',
    '--allow-git=none',
    '--allow-remote=none',
    '--global=false',
  ];
  const npm = (operation: string[]) =>
    context.runInstaller({
      command: process.execPath,
      args: [spec.npmCli, ...operation, ...switches],
      cwd: stage,
      env: context.installerEnv,
    });
  const lock = join(stage, 'package-lock.json');
  await npm(['install', '--package-lock-only']);
  const identity = lockFingerprint(readRegular(lock, 8 * 1024 * 1024), spec);
  await npm(['ci']);
  if (lockFingerprint(readRegular(lock, 8 * 1024 * 1024), spec) !== identity) return fail();
  const tree = join(stage, 'node_modules');
  verifyTree(tree);
  return { command: process.execPath, args: [nodeBin(join(tree, ...spec.name.split('/')), spec)] };
}
