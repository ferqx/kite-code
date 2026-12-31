import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { buildDesktopAssets, desktopBin } from '../../apps/service/scripts/build-desktop-assets';
import { nodeFfiAsset } from '../../packages/agent/src/platform/native-ffi';
import { buildStorageAssets } from '../../packages/agent/src/storage/worker/build-assets';
import { buildGitWorktreeAssets } from '../../packages/agent/src/tools/git-worktree/build-assets';
import { initializeDesktopBuildEnvironment } from './windows-desktop-environment';

const repository = resolve(import.meta.dir, '../..');
const agent = join(repository, 'packages/agent');
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function inventory(root: string, copyTo?: string) {
  const entries: string[][] = [];
  function visit(relative: string) {
    const path = join(root, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      entries.push([relative, 'directory']);
      if (copyTo) mkdirSync(join(copyTo, relative), { recursive: true });
      for (const name of readdirSync(path).sort()) visit(relative ? relative + '/' + name : name);
    } else {
      if (!stat.isFile() || stat.nlink !== 1) throw Error('development_cache_unsafe_file');
      const output = copyTo ? join(copyTo, relative) : path;
      if (copyTo) copyFileSync(path, output, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      entries.push([relative, String(stat.mode & 0o111), hash(readFileSync(output))]);
    }
  }
  visit('');
  return hash(JSON.stringify(entries));
}

/** Only a complete immutable directory can be a hit. Never traverse a link from a cached tree. */
export async function materializeAssets(
  cache: string,
  key: string,
  destination: string,
  build: (out: string) => Promise<void>,
) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('development_cache_key_invalid');
  privateDirectory(cache);
  const target = join(cache, key);
  function valid() {
    try {
      privateDirectory(target);
      const manifest = join(target, 'digest');
      const info = lstatSync(manifest);
      if (!info.isFile() || info.nlink !== 1 || info.size !== 64) return false;
      return readFileSync(manifest, 'utf8') === inventory(join(target, 'assets'));
    } catch {
      return false;
    }
  }
  const hit = existsSync(target) && valid();
  if (!hit) {
    const stage = join(cache, randomUUID());
    const assets = join(stage, 'assets');
    privateDirectory(assets);
    try {
      await build(assets);
      writeFileSync(join(stage, 'digest'), inventory(assets), { flag: 'wx' });
      if (existsSync(target) && !valid()) {
        // Preserve unknown entries without descending into them, even on Windows.
        renameSync(target, join(cache, 'invalid-' + randomUUID()));
      }
      try {
        renameSync(stage, target);
      } catch (error) {
        if (!existsSync(target) || !valid()) throw error;
      }
    } finally {
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
    }
  }
  if (
    inventory(join(target, 'assets'), destination) !== readFileSync(join(target, 'digest'), 'utf8')
  )
    throw Error('development_cache_changed');
  return { hit, digest: readFileSync(join(target, 'digest'), 'utf8') };
}

function fingerprint(inputs: string[], extra: string[]) {
  const digest = createHash('sha256').update(
    JSON.stringify([process.platform, process.arch, Bun.version, ...extra]),
  );
  function add(path: string) {
    const file = join(repository, path);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) {
        if (
          ['target', 'node_modules', '.cache', '.git'].includes(name) ||
          (path === 'packages/agent/src' && name === 'native')
        )
          continue;
        add(path + '/' + name);
      }
    } else {
      if (!stat.isFile()) throw Error('development_build_input_invalid:' + path);
      digest.update(JSON.stringify([path, stat.size])).update(readFileSync(file));
    }
  }
  for (const item of inputs) add(item);
  return digest.digest('hex');
}

async function builder(script: string, out: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, join(agent, script), out, ...args], {
    cwd: agent,
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if ((await child.exited) !== 0) throw Error('development_asset_build_failed:' + script);
}

export async function prepareDevelopmentAssets(cache: string, service: string) {
  const agentPath = join('code', '@kite-ai', 'agent');
  const destination = join(service, agentPath);
  // The macOS guardian and Git worker run without the workspace loader.
  const ffi = process.platform === 'darwin' ? nodeFfiAsset() : undefined;
  const common = () =>
    fingerprint(
      [
        'bun.lock',
        'package.json',
        'packages/agent/package.json',
        'scripts/development/runtime-cache.ts',
        'scripts/development/node-workspace-resolution.ts',
        'packages/agent/scripts/desktop-bundling.ts',
      ],
      [],
    );
  const rust =
    process.platform === 'win32' ? Bun.spawnSync(['rustc', '-vV'], { cwd: repository }) : undefined;
  if (rust && rust.exitCode !== 0) throw Error('windows_runner_toolchain_unavailable');
  const flags = JSON.stringify(
    Object.entries(process.env)
      .filter(([key]) => /^(RUST|CARGO_|CC$|CFLAGS$|SDKROOT$|MACOSX_DEPLOYMENT_TARGET$)/.test(key))
      .sort(),
  );
  const files = () =>
    fingerprint(
      [
        'packages/agent/native/files',
        'packages/agent/scripts/build-native-files.ts',
        'packages/agent/scripts/prepare-files-cargo.ts',
        'packages/agent/src/files-native-binding.ts',
      ],
      [common(), flags],
    );
  const shell = () =>
    fingerprint(
      [
        'packages/agent/src/jobs',
        'packages/agent/src/tools/documents',
        'packages/agent/assets/skills',
        'packages/office/package.json',
        'packages/office/src',
        'packages/office/scripts',
        'packages/office/assets',
        'packages/agent/src/platform',
        'packages/agent/src/permissions/shell.ts',
        ...(rust
          ? [
              'native/windows-sandbox-runner',
              'native/windows-msys-compat',
              'scripts/release/build-windows-runner.ts',
              'scripts/release/windows-executable-icon.ts',
              'apps/desktop/app-icon.ico',
            ]
          : []),
      ],
      [common(), flags, rust?.stdout.toString() ?? '', ffi ? hash(readFileSync(ffi)) : ''],
    );
  const workers = () =>
    fingerprint(
      [
        // The Agent loop and storage bundles can import any execution extension.
        'packages/agent/src',
        'packages/trajectory/src',
        'packages/ai/src',
        'packages/office/src',
        'packages/office/assets/manifest.json',
      ],
      [common()],
    );
  const prepare = async (
    input: () => string,
    build: (out: string) => Promise<void>,
    target = destination,
  ) => {
    const key = input();
    const { digest } = await materializeAssets(cache, key, target, async (out) => {
      await build(out);
      if (input() !== key) throw Error('development_service_source_changed');
    });
    return hash(key + digest);
  };
  const tasks = [
    prepare(files, (out) => builder('scripts/build-native-files.ts', out)),
    prepare(
      shell,
      async (out) => {
        const code = join(out, agentPath);
        if (ffi) {
          const directory = join(out, 'assets', 'ffi');
          mkdirSync(directory, { recursive: true });
          copyFileSync(ffi, join(directory, 'koffi.node'), constants.COPYFILE_EXCL);
        }
        await builder('src/jobs/build-assets.ts', code, ...(ffi ? ['--desktop'] : []));
        await builder('src/tools/documents/build-assets.ts', code);
      },
      service,
    ),
    prepare(workers, async (out) => {
      await buildStorageAssets(out);
      await buildGitWorktreeAssets(out, !!ffi);
      for (const name of ['mcp', 'tools/images', 'tools/web-fetch', 'tools/browser/executor'])
        await builder('src/' + name + '/build-assets.ts', out);
    }),
  ];
  const done = await Promise.allSettled(tasks);
  for (const result of done) if (result.status === 'rejected') throw result.reason;
  const ids = await Promise.all(tasks);
  return {
    files: ids[0]!,
    shell: ids[1]!,
    workers: ids[2]!,
  };
}

export async function prepareDesktopHelpers(cache: string, service: string, destination: string) {
  const tools = initializeDesktopBuildEnvironment();
  const bin = desktopBin(service);
  const suffix = '-' + process.platform + '-' + process.arch + (tools ? '.exe' : '');
  const inputs = ['agent-desktop', ...(tools ? [] : ['agent-desktop-macos-helper'])].flatMap(
    (name) => {
      const path = join(bin, name + suffix);
      return [hash(readFileSync(path)), hash(readFileSync(path + '.sha256'))];
    },
  );
  const key = fingerprint(
    [
      'apps/service/scripts/build-desktop-assets.ts',
      'scripts/development/windows-desktop-environment.ts',
      'packages/office/assets/skills/LICENSE',
      ...(tools ? ['apps/service/native/windows-disclosure.cc'] : []),
    ],
    [
      ...inputs,
      ...(tools
        ? [
            hash(readFileSync(tools.KITE_WINDOWS_MSVC)),
            tools.WindowsSDKVersion,
            tools.VCToolsInstallDir,
          ]
        : []),
    ],
  );
  await materializeAssets(cache, key, destination, async (out) => buildDesktopAssets(out, service));
}
