import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { packRegistryNpm } from '../../apps/service/src/registry-runtime-assets';
import {
  type RegistryToolVersions,
  registryToolPaths,
} from '../../apps/service/src/runtime-assets';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../packages/agent/src/platform/windows-path-security';

const versions: RegistryToolVersions = Object.freeze({
  nodeVersion: '24.23.0',
  npmVersion: '11.21.3',
  uvVersion: '0.13.12',
});

// Node release's signed SHASUMS and the immutable Astral release's published digests.
// https://nodejs.org/en/blog/release/v24.23.0
// https://github.com/astral-sh/uv/releases/expanded_assets/0.13.12
const distributions = {
  'win32-x64': {
    node: ['win-x64.zip', '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772'],
    uv: [
      'x86_64-pc-windows-msvc.zip',
      '12c4aa5774d2924cbc8b9b7a6b351951f9dfc5d7f11995742ed558434114bd1d',
    ],
  },
  'darwin-arm64': {
    node: [
      'darwin-arm64.tar.gz',
      'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
    ],
    uv: [
      'aarch64-apple-darwin.tar.gz',
      'd905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c',
    ],
  },
  'darwin-x64': {
    node: ['darwin-x64.tar.gz', 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666'],
    uv: [
      'x86_64-apple-darwin.tar.gz',
      'ed4e96c5b2c69dc1d3f0866ad5e3b659eeb6bd3e0f2dcf60b7c7d8fa39e77e72',
    ],
  },
  'linux-arm64': {
    node: [
      'linux-arm64.tar.gz',
      'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
    ],
    uv: [
      'aarch64-unknown-linux-gnu.tar.gz',
      '33566e9a9736a658745e843cae59e9d749c46b370ec1a96394a1bbae4cfc64bc',
    ],
  },
  'linux-x64': {
    node: ['linux-x64.tar.gz', '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a'],
    uv: [
      'x86_64-unknown-linux-gnu.tar.gz',
      '0bc2e0afabc7791518b20545e54bc5dec8c401b4063ce4b5060133a73210f8ee',
    ],
  },
} as const;

type Archive = { name: string; url: string; sha256: string };
const archiveLimit = 128 * 1024 * 1024;

function verifiedBytes(archive: Archive, bytes: Uint8Array) {
  if (
    !bytes.length ||
    bytes.length > archiveLimit ||
    createHash('sha256').update(bytes).digest('hex') !== archive.sha256
  )
    throw Error(`registry_runtime_digest_mismatch:${archive.name}`);
  return bytes;
}

async function archiveBytes(cache: string, archive: Archive) {
  const path = join(cache, archive.name);
  const saved = lstatSync(path, { throwIfNoEntry: false });
  if (saved) {
    if (!saved.isFile() || saved.isSymbolicLink() || saved.nlink !== 1 || saved.size > archiveLimit)
      throw Error(`registry_runtime_cache_invalid:${archive.name}`);
    return verifiedBytes(archive, readFileSync(path));
  }
  const response = await fetch(archive.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw Error(`registry_runtime_download_failed:${archive.name}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > archiveLimit) throw Error(`registry_runtime_archive_too_large:${archive.name}`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = verifiedBytes(archive, Buffer.concat(chunks, size));
  const pending = `${path}.${randomUUID()}.pending`;
  try {
    writeFileSync(pending, bytes, { flag: 'wx', mode: 0o600 });
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
  return bytes;
}

/** Select only the known paths from the verified archive. No installer or package script runs. */
function extract(bytes: Uint8Array, destination: string, files: string[]) {
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : '/usr/bin/tar';
  const archive = join(destination, '.archive');
  try {
    // ZIP directory lookup requires a seekable input on Windows bsdtar.
    writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 });
    const result = Bun.spawnSync(
      [
        tar,
        '-x',
        '-f',
        archive,
        '--no-same-owner',
        '--no-same-permissions',
        '-C',
        destination,
        '--',
        ...files,
      ],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', timeout: 60_000 },
    );
    if (!result.success || !readFileSync(archive).equals(bytes))
      throw Error('registry_runtime_archive_invalid');
  } finally {
    rmSync(archive, { force: true });
  }
}

function verifiedAsset(source: string) {
  const stat = lstatSync(source);
  if (stat.isSymbolicLink() || realpathSync.native(source) !== source)
    throw Error('registry_runtime_archive_invalid');
  return stat;
}

function copyAsset(source: string, destination: string, executable = false) {
  const stat = verifiedAsset(source);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('registry_runtime_archive_invalid');
  if (process.platform === 'win32')
    defaultWindowsPathSecurity()!.copyPrivateFile(source, destination);
  else {
    copyFileSync(source, destination);
    chmodSync(destination, executable ? 0o755 : 0o644);
  }
}

function packNpm(root: string) {
  const files = new Map<string, Uint8Array>();
  const add = (directory: string, prefix: string) => {
    for (const name of readdirSync(directory).sort()) {
      const absolute = join(directory, name);
      const path = prefix + name;
      const stat = verifiedAsset(absolute);
      if (stat.isDirectory()) add(absolute, `${path}/`);
      else if (stat.isFile() && stat.nlink === 1) files.set(path, readFileSync(absolute));
      else throw Error('registry_runtime_archive_invalid');
    }
  };
  add(root, '');
  return packRegistryNpm(files);
}

function writeAsset(path: string, bytes: Uint8Array) {
  const windows = defaultWindowsPathSecurity();
  if (windows) windows.writePrivateArtifactFile(path, bytes);
  else writeFileSync(path, bytes, { flag: 'wx', mode: 0o644 });
}

export function registryRuntimeCache(repository: string) {
  const parent = join(repository, '.cache');
  const cache = join(parent, 'registry-runtime');
  for (const directory of [parent, cache]) {
    if (!lstatSync(directory, { throwIfNoEntry: false }))
      mkdirSync(directory, { mode: 0o700, recursive: true });
    const info = lstatSync(directory);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      realpathSync.native(directory) !== directory
    )
      throw Error('registry_runtime_cache_invalid');
  }
  return cache;
}

export async function installRegistryRuntimeAssets(input: {
  root: string;
  cache: string;
  sign?: (path: string) => void;
}): Promise<RegistryToolVersions> {
  if (!isAbsolute(input.root) || realpathSync.native(input.root) !== input.root)
    throw Error('registry_runtime_root_invalid');
  const target = `${process.platform}-${process.arch}`;
  if (!Object.hasOwn(distributions, target)) throw Error('registry_runtime_target_unsupported');
  const { node, uv } = distributions[target as keyof typeof distributions];
  const nodeName = `node-v${versions.nodeVersion}-${node[0]}`;
  const uvName = `uv-${uv[0]}`;
  const uvRelease = `https://github.com/astral-sh/uv/releases/download/${versions.uvVersion}/`;
  const archives: Archive[] = [
    {
      name: nodeName,
      url: `https://nodejs.org/dist/v${versions.nodeVersion}/${nodeName}`,
      sha256: node[1],
    },
    { name: `uv-${versions.uvVersion}-${uv[0]}`, url: `${uvRelease}${uvName}`, sha256: uv[1] },
    {
      name: `uv-${versions.uvVersion}-source.tar.gz`,
      url: `${uvRelease}source.tar.gz`,
      sha256: 'c3fcddb295f5f5aba36d233a4d8986b306763b808bfa213b593075d28749c918',
    },
  ];
  const [nodeArchive, uvArchive, licenseArchive] = await Promise.all(
    archives.map((archive) => archiveBytes(input.cache, archive)),
  );
  const stage = join(input.root, `.registry-runtime-${randomUUID()}`);
  if (process.platform === 'win32') privateDirectory(stage);
  else mkdirSync(stage, { mode: 0o700 });
  const original = lstatSync(stage, { bigint: true });
  const removeStage = () => {
    const current = lstatSync(stage, { bigint: true });
    if (
      realpathSync.native(stage) !== stage ||
      original.ino !== current.ino ||
      original.dev !== current.dev
    )
      throw Error('registry_runtime_stage_changed');
    rmSync(stage, { recursive: true, force: false });
  };
  try {
    const windows = process.platform === 'win32';
    const paths = registryToolPaths(process.platform);
    const nodeRoot = nodeName.replace(/\.(?:zip|tar\.gz)$/u, '');
    const nodeExecutable = `${nodeRoot}/${windows ? 'node.exe' : 'bin/node'}`;
    const npmRoot = `${nodeRoot}/${windows ? '' : 'lib/'}node_modules/npm`;
    const nodeLicense = `${nodeRoot}/LICENSE`;
    const uvRoot = windows ? '' : `${uvName.replace(/\.tar\.gz$/u, '')}/`;
    const uvExecutable = uvRoot + (windows ? 'uv.exe' : 'uv');
    const uvxExecutable = uvRoot + (windows ? 'uvx.exe' : 'uvx');
    const uvLicenses = ['LICENSE-APACHE', 'LICENSE-MIT'];
    extract(nodeArchive!, stage, [nodeExecutable, npmRoot, nodeLicense]);
    extract(uvArchive!, stage, [uvExecutable, uvxExecutable]);
    extract(
      licenseArchive!,
      stage,
      uvLicenses.map((name) => `uv-${versions.uvVersion}/${name}`),
    );
    const npmPackage = JSON.parse(readFileSync(join(stage, npmRoot, 'package.json'), 'utf8'));
    if (npmPackage.name !== 'npm' || npmPackage.version !== versions.npmVersion)
      throw Error('registry_runtime_npm_identity_mismatch');
    for (const name of [
      'registry-tools',
      'registry-tools/node',
      'registry-tools/node/bin',
      'registry-tools/uv',
      'registry-tools/uv/bin',
    ]) {
      if (windows) privateDirectory(join(input.root, name));
      else mkdirSync(join(input.root, name), { mode: 0o755 });
    }
    copyAsset(join(stage, nodeExecutable), join(input.root, paths.node), true);
    copyAsset(join(stage, nodeLicense), join(input.root, paths.nodeLicense));
    copyAsset(join(stage, npmRoot, 'LICENSE'), join(input.root, paths.npmLicense));
    writeAsset(join(input.root, paths.npmArchive), packNpm(join(stage, npmRoot)));
    copyAsset(join(stage, uvExecutable), join(input.root, paths.uv), true);
    copyAsset(join(stage, uvxExecutable), join(input.root, paths.uvx), true);
    for (const name of uvLicenses)
      copyAsset(
        join(stage, `uv-${versions.uvVersion}`, name),
        join(input.root, 'registry-tools/uv', name),
      );
    for (const path of [paths.node, paths.uv, paths.uvx]) input.sign?.(join(input.root, path));
    writeAsset(join(input.root, paths.receipt), Buffer.from(JSON.stringify(versions)));
    return versions;
  } finally {
    removeStage();
  }
}
