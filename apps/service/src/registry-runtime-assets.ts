import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, posix } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  hashWindowsArtifactFile,
  retainWindowsCandidateFiles,
} from '@kite-ai/agent/artifact-access';
import { defaultWindowsPathSecurity, privateDirectory } from '@kite-ai/agent/windows-path-security';
import { assertAgentPluginFilePath } from './agent-plugin-files';
import {
  type EmbeddedRuntimeManifest,
  registryToolPaths,
  type VerifiedRegistryRuntimeAssets,
} from './runtime-assets';

const npxCli = 'bin/npx-cli.js';
const maximumArchiveBytes = 64 * 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const changed = (): never => {
  throw Error('registry_runtime_asset_changed');
};

/** The existing release manifest treats the entire npm closure as one regular file. */
export function packRegistryNpm(files: ReadonlyMap<string, Uint8Array>) {
  const records = [...files].map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]);
  return gzipSync(JSON.stringify(records));
}

function unpackNpm(archive: Uint8Array, expectedVersion: string) {
  const records: unknown = JSON.parse(
    gunzipSync(archive, { maxOutputLength: maximumArchiveBytes }).toString('utf8'),
  );
  if (!Array.isArray(records) || records.length < 3 || records.length > 10_000) return changed();
  const files = new Map<string, Uint8Array>();
  const folded = new Set<string>();
  const directories = new Map<string, string>();
  for (const record of records) {
    if (
      !Array.isArray(record) ||
      record.length !== 2 ||
      typeof record[0] !== 'string' ||
      typeof record[1] !== 'string'
    )
      return changed();
    const [path, encoded] = record;
    assertAgentPluginFilePath(path);
    const key = path.toLowerCase();
    if (folded.has(key)) return changed();
    folded.add(key);
    for (
      let directory = posix.dirname(path);
      directory !== '.';
      directory = posix.dirname(directory)
    ) {
      const lower = directory.toLowerCase();
      if (directories.has(lower) && directories.get(lower) !== directory) return changed();
      directories.set(lower, directory);
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) return changed();
    files.set(path, bytes);
  }
  if (
    [...directories.keys()].some((directory) => folded.has(directory)) ||
    !files.has(npxCli) ||
    !files.has('lib/cli.js')
  )
    return changed();
  const pkg = JSON.parse(Buffer.from(files.get('package.json') ?? []).toString('utf8'));
  if (pkg.name !== 'npm' || pkg.version !== expectedVersion) return changed();
  return { files, directories: new Set(directories.values()) };
}

function exactFile(path: string, size: number) {
  const before = lstatSync(path, { bigint: true });
  if (
    !before.isFile() ||
    before.nlink !== 1n ||
    before.size !== BigInt(size) ||
    realpathSync.native(path) !== path
  )
    return changed();
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW),
  );
  try {
    const actual = fstatSync(descriptor, { bigint: true });
    if (actual.ino !== before.ino || actual.dev !== before.dev || actual.size !== before.size)
      return changed();
    const bytes = readFileSync(descriptor);
    const end = fstatSync(descriptor, { bigint: true });
    if (bytes.length !== size || end.ctimeNs !== actual.ctimeNs || end.mtimeNs !== actual.mtimeNs)
      return changed();
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

/** Called only after the original candidate has been verified and its use lease retained. */
export function admittedRegistryRuntimeAssets(
  root: string,
  manifest: EmbeddedRuntimeManifest,
  profilePath: string,
): VerifiedRegistryRuntimeAssets | undefined {
  const paths = registryToolPaths(manifest.target.platform);
  const inventory = manifest.files.filter(({ path }) => path.startsWith('registry-tools/'));
  if (!inventory.length) return;
  const entries = new Map(inventory.map((file) => [file.path, file]));
  if (entries.size !== Object.keys(paths).length) return changed();
  for (const path of Object.values(paths)) {
    const expected = entries.get(path);
    const mode = [paths.node, paths.uv, paths.uvx].includes(path) ? 493 : 420;
    if (!expected || expected.mode !== mode || expected.size <= 0) return changed();
  }
  const read = (path: string, maximum: number) => {
    const expected = entries.get(path)!;
    if (expected.size > maximum) return changed();
    const bytes = exactFile(join(root, path), expected.size);
    if (sha(bytes) !== expected.sha256) return changed();
    return bytes;
  };
  const versions: unknown = JSON.parse(read(paths.receipt, 4096).toString('utf8'));
  if (
    !versions ||
    typeof versions !== 'object' ||
    Array.isArray(versions) ||
    Object.keys(versions).sort().join(',') !== 'nodeVersion,npmVersion,uvVersion'
  )
    return changed();
  const { nodeVersion, npmVersion, uvVersion } = versions as Record<string, unknown>;
  const version = (value: unknown): value is string =>
    typeof value === 'string' && /^\d+\.\d+\.\d+$/u.test(value);
  if (!version(nodeVersion) || !version(npmVersion) || !version(uvVersion)) return changed();
  const archive = entries.get(paths.npmArchive)!;
  const parent = join(profilePath, 'registry-runtimes');
  const cache = join(parent, `npm-${archive.sha256}`);
  const identity = (...assetPaths: string[]) =>
    sha(Buffer.from(JSON.stringify(assetPaths.map((path) => entries.get(path)!))));
  let pin: ReturnType<typeof retainWindowsCandidateFiles> | undefined;
  let tail = Promise.resolve();
  let pending = 0;
  let released = false;

  async function prepare(signal: AbortSignal) {
    signal.throwIfAborted();
    if (pin) {
      pin.verify();
      return;
    }
    const { files, directories } = unpackNpm(
      read(paths.npmArchive, maximumArchiveBytes),
      npmVersion as string,
    );
    if (realpathSync.native(profilePath) !== profilePath) return changed();
    privateDirectory(parent);
    const windows = defaultWindowsPathSecurity();
    if (!lstatSync(cache, { throwIfNoEntry: false })) {
      const stage = join(parent, `.npm-${randomUUID()}`);
      privateDirectory(stage);
      const original = lstatSync(stage, { bigint: true });
      try {
        if (windows) windows.writePrivateArtifactFiles(stage, files, () => signal.throwIfAborted());
        else {
          for (const directory of directories)
            mkdirSync(join(stage, directory), { recursive: true, mode: 0o700 });
          let written = 0;
          for (const [path, bytes] of files) {
            if (++written % 64 === 0) await setImmediate(undefined, { signal });
            writeFileSync(join(stage, path), bytes, { flag: 'wx', mode: 0o600 });
          }
        }
        signal.throwIfAborted();
        try {
          if (windows) windows.movePrivateEntry(stage, cache);
          else renameSync(stage, cache);
        } catch (error) {
          if (
            windows ||
            !['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')
          )
            throw error;
        }
      } finally {
        removeStage(stage, original);
      }
    }
    const held = windows ? retainWindowsCandidateFiles(cache, [...files.keys()]) : undefined;
    try {
      let count = 0;
      async function verify(folder: string, prefix = '') {
        const directory = lstatSync(folder);
        if (
          !directory.isDirectory() ||
          directory.isSymbolicLink() ||
          realpathSync.native(folder) !== folder ||
          (!windows && (directory.mode & 0o077) !== 0)
        )
          return changed();
        for (const name of readdirSync(folder)) {
          if (++count % 64 === 0) await setImmediate(undefined, { signal });
          const path = prefix + name;
          const absolute = join(folder, name);
          if (directories.has(path)) await verify(absolute, `${path}/`);
          else {
            const expected = files.get(path);
            const matches =
              expected &&
              (held
                ? hashWindowsArtifactFile(held, absolute) === sha(expected)
                : exactFile(absolute, expected.length).equals(expected));
            if (!matches) return changed();
          }
        }
      }
      await verify(cache);
      if (count !== directories.size + files.size) return changed();
      signal.throwIfAborted();
      held?.verify();
      pin = held;
    } finally {
      if (held !== pin) held?.release();
    }
  }

  return Object.freeze({
    node: Object.freeze({
      executable: join(root, paths.node),
      npxCli: join(cache, npxCli),
      npmCli: join(cache, 'bin/npm-cli.js'),
      version: nodeVersion,
      npmVersion,
      identity: identity(paths.node, paths.npmArchive),
      prepare(signal: AbortSignal) {
        if (released) return Promise.reject(Error('registry_runtime_lease_closed'));
        pending++;
        const next = tail
          .then(() => prepare(signal))
          .finally(() => {
            pending--;
          });
        tail = next.catch(() => {});
        return next;
      },
      release() {
        if (pending) throw Error('registry_runtime_preparation_active');
        pin?.release();
        pin = undefined;
        released = true;
      },
    }),
    uv: Object.freeze({
      executable: join(root, paths.uv),
      uvx: join(root, paths.uvx),
      version: uvVersion,
      identity: identity(paths.uv, paths.uvx),
    }),
  });
}

function removeStage(stage: string, original: { dev: bigint; ino: bigint }) {
  const current = lstatSync(stage, { bigint: true, throwIfNoEntry: false });
  if (!current) return;
  if (
    current.dev !== original.dev ||
    current.ino !== original.ino ||
    realpathSync.native(stage) !== stage
  )
    return changed();
  rmSync(stage, { recursive: true, force: false });
}
