import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { assertAgentPluginFilePath } from './agent-plugin-files';
import { readPinnedPythonArchive } from './agent-plugin-github';
import type { RegistryPythonRelease } from './registry-python-release';

const compressedLimit = 64 * 1024 * 1024;
const expandedLimit = 256 * 1024 * 1024;
const fileLimit = 64 * 1024 * 1024;
const maxFiles = 8192;
const redirectedOrigin = 'https://release-assets.githubusercontent.com';

function failure(code: string): never {
  throw Error(code);
}

function plainPath(path: string, kind: 'file' | 'directory') {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry || (kind === 'file' ? !entry.isFile() || entry.nlink !== 1 : !entry.isDirectory()))
    return false;
  return !relative(path, realpathSync.native(path));
}

async function makePrivate(path: string) {
  if (process.platform === 'win32') privateDirectory(path);
  else await mkdir(path, { recursive: true, mode: 0o700 });
  if (!plainPath(path, 'directory')) failure('mcp_registry_python_prepare_failed');
}

async function syncDirectory(path: string) {
  if (process.platform === 'win32') return;
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function syncPublishedDirectory(path: string) {
  try {
    await syncDirectory(path);
  } catch {
    failure('mcp_registry_python_outcome_unknown');
  }
}

function limitedStream(limit: number, code: string, hash?: ReturnType<typeof createHash>) {
  let received = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      if (received > limit) {
        done(Error(code));
        return;
      }
      hash?.update(chunk);
      done(null, chunk);
    },
  });
}

async function downloadPython(
  release: RegistryPythonRelease,
  path: string,
  signal: AbortSignal,
  request: typeof fetch,
) {
  const digest = createHash('sha256');
  try {
    let response = await request(release.url, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = new URL(response.headers.get('location') ?? '', release.url);
      await response.body?.cancel();
      if (
        next.origin !== redirectedOrigin ||
        next.username ||
        next.password ||
        next.hash ||
        !next.pathname.startsWith('/github-production-release-asset')
      )
        failure('mcp_registry_python_download_failed');
      response = await request(next, { redirect: 'error', signal });
    }
    if (!response.ok || !response.body) failure('mcp_registry_python_download_failed');
    await pipeline(
      Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
      limitedStream(compressedLimit, 'mcp_registry_python_download_failed', digest),
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
  } catch {
    signal.throwIfAborted();
    failure('mcp_registry_python_download_failed');
  }
  if (digest.digest('hex') !== release.archive) failure('mcp_registry_python_verification_failed');
}

function recordName(path: string, digest: string) {
  if (path.includes('\n') || path.includes('\0'))
    failure('mcp_registry_python_verification_failed');
  return `${path}\0${digest}\n`;
}

async function readFileHash(path: string, signal: AbortSignal) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > fileLimit)
    failure('mcp_registry_python_verification_failed');
  const hash = createHash('sha256');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (entry.dev !== opened.dev || entry.ino !== opened.ino || entry.size !== opened.size)
      failure('mcp_registry_python_verification_failed');
    const input = handle.createReadStream({ signal, autoClose: false });
    for await (const chunk of input) hash.update(chunk);
  } finally {
    await handle.close();
  }
  const after = await lstat(path);
  if (
    !plainPath(path, 'file') ||
    entry.dev !== after.dev ||
    entry.ino !== after.ino ||
    entry.size !== after.size ||
    entry.mtimeMs !== after.mtimeMs
  )
    failure('mcp_registry_python_verification_failed');
  return hash.digest('hex');
}

export async function verifyInstalledRegistryPython(
  directory: string,
  release: RegistryPythonRelease,
  signal: AbortSignal,
) {
  const files: string[] = [];
  let entries = 0;
  let bytes = 0;
  async function walk(folder: string, prefix: string) {
    signal.throwIfAborted();
    if (!plainPath(folder, 'directory')) failure('mcp_registry_python_verification_failed');
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++entries > maxFiles) failure('mcp_registry_python_verification_failed');
      const child = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(folder, entry.name);
      assertAgentPluginFilePath(child);
      if (entry.isDirectory()) await walk(path, child);
      else if (entry.isFile()) {
        bytes += (await lstat(path)).size;
        if (bytes > expandedLimit) failure('mcp_registry_python_verification_failed');
        files.push(child);
      } else failure('mcp_registry_python_verification_failed');
    }
  }
  try {
    await walk(directory, '');
    const tree = createHash('sha256');
    for (const path of files.sort()) {
      signal.throwIfAborted();
      tree.update(recordName(path, await readFileHash(join(directory, path), signal)));
    }
    if (!files.includes(release.executable) || tree.digest('hex') !== release.tree)
      failure('mcp_registry_python_verification_failed');
  } catch {
    signal.throwIfAborted();
    failure('mcp_registry_python_verification_failed');
  }
}

async function publishVerifiedPython(
  root: string,
  installed: string,
  extracted: string,
  release: RegistryPythonRelease,
  signal: AbortSignal,
  assertCurrent: () => Promise<void>,
) {
  if (installed !== join(root, `python-${release.archive}`) || !plainPath(root, 'directory'))
    failure('mcp_registry_python_prepare_failed');
  const lease = acquireArtifactAccess({ root, mode: 'exclusive' });
  try {
    await assertCurrent();
    signal.throwIfAborted();
    if (!lstatSync(installed, { throwIfNoEntry: false })) {
      await rename(extracted, installed);
      await syncPublishedDirectory(root);
      return;
    }
    if (!plainPath(installed, 'directory')) failure('mcp_registry_python_verification_failed');
    try {
      await verifyInstalledRegistryPython(installed, release, signal);
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || error.message !== 'mcp_registry_python_verification_failed')
        throw error;
    }
    await assertCurrent();
    signal.throwIfAborted();
    if (!plainPath(installed, 'directory')) failure('mcp_registry_python_verification_failed');
    const quarantine = join(root, `.damaged-${randomUUID()}`);
    await rename(installed, quarantine);
    try {
      signal.throwIfAborted();
      await rename(extracted, installed);
    } catch (error) {
      if (!plainPath(quarantine, 'directory') || lstatSync(installed, { throwIfNoEntry: false }))
        failure('mcp_registry_python_outcome_unknown');
      try {
        await rename(quarantine, installed);
      } catch {
        failure('mcp_registry_python_outcome_unknown');
      }
      throw error;
    }
    await syncPublishedDirectory(root);
  } finally {
    lease.release();
  }
}

export async function installRegistryPython(
  root: string,
  installed: string,
  release: RegistryPythonRelease,
  signal: AbortSignal,
  assertCurrent: () => Promise<void>,
  request = fetch,
) {
  await makePrivate(root);
  // A Windows directory created by mkdtemp inherits its DACL before verification.
  const stage =
    process.platform === 'win32'
      ? join(root, `.prepare-${randomUUID()}`)
      : await mkdtemp(join(root, '.prepare-'));
  await makePrivate(stage);
  const stageIdentity = lstatSync(stage);
  try {
    await assertCurrent();
    signal.throwIfAborted();
    const compressed = join(stage, 'python.tar.gz');
    const archive = join(stage, 'python.tar');
    const extracted = join(stage, 'python');
    await downloadPython(release, compressed, signal, request);
    try {
      await pipeline(
        createReadStream(compressed),
        createGunzip(),
        limitedStream(expandedLimit, 'mcp_registry_python_verification_failed'),
        createWriteStream(archive, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
    } catch {
      signal.throwIfAborted();
      failure('mcp_registry_python_verification_failed');
    }
    await makePrivate(extracted);
    const files = readPinnedPythonArchive(archive, signal);
    const tree = createHash('sha256');
    const directories = new Set([extracted]);
    if (!files.has(release.executable) || files.size > maxFiles)
      failure('mcp_registry_python_verification_failed');
    for (const name of [...files.keys()].sort()) {
      signal.throwIfAborted();
      if ((files.fileSize?.(name) ?? 0) > fileLimit)
        failure('mcp_registry_python_verification_failed');
      const bytes = files.get(name);
      if (!bytes) failure('mcp_registry_python_verification_failed');
      const path = join(extracted, name);
      const parent = dirname(path);
      if (!directories.has(parent)) {
        await mkdir(parent, { recursive: true, mode: 0o700 });
        for (let folder = parent; !directories.has(folder); folder = dirname(folder)) {
          if (!plainPath(folder, 'directory')) failure('mcp_registry_python_prepare_failed');
          directories.add(folder);
        }
      }
      const file = await open(path, 'wx', name === release.executable ? 0o500 : 0o400);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      tree.update(recordName(name, createHash('sha256').update(bytes).digest('hex')));
    }
    if (tree.digest('hex') !== release.tree) failure('mcp_registry_python_verification_failed');
    for (const folder of [...directories].sort((a, b) => b.length - a.length)) {
      signal.throwIfAborted();
      await syncDirectory(folder);
    }
    await publishVerifiedPython(root, installed, extracted, release, signal, assertCurrent);
  } finally {
    const current = lstatSync(stage, { throwIfNoEntry: false });
    if (
      !current ||
      current.ino !== stageIdentity.ino ||
      current.dev !== stageIdentity.dev ||
      !plainPath(stage, 'directory')
    )
      failure('mcp_registry_python_outcome_unknown');
    await rm(stage, { recursive: true });
  }
}
