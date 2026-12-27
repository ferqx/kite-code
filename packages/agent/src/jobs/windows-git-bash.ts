import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { constants, copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireFileLock, type FileLock, LockBusyError } from '../platform/locks';
import { executablePaths } from '../platform/runtime';
import { privateDirectory } from '../platform/windows-path-security';
import { createGitTreeVerifier } from './git-tree-verification';
import {
  launchIdentityAsync,
  mapAssetVerification,
  verificationLimits,
  verifyLaunchIdentitiesAsync,
} from './launch-identity';
import { windowsInstallationEntries } from './windows-installation';

const verifyGitTree = createGitTreeVerifier();
const stagedCaptures = new WeakMap<
  object,
  { shell: string; fullShell: string; digest: string | null }
>();
export function matchesStagedGitBash(
  runtime: object,
  shell: string,
  fullShell: string,
  digest?: string,
) {
  const captured = stagedCaptures.get(runtime);
  return (
    captured?.shell === shell &&
    captured.fullShell === fullShell &&
    (!digest || captured.digest === digest)
  );
}
const gitBashFiles = ['bash.exe', 'ls.exe', 'msys-2.0.dll'];
const compatibilityName = 'usr/bin/ktipc.dll';

/** Keep file I/O bounded, and settle every in-flight write before reporting failure. */
async function prepareFiles<T>(
  items: readonly T[],
  concurrency: number,
  prepare: (item: T) => Promise<void>,
) {
  let next = 0;
  let failed = false;
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!failed && next < items.length) {
        const item = items[next++]!;
        try {
          await prepare(item);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const failure = workers.find((worker) => worker.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}
/** Pin the manifest that binds the restricted copy to its installed source. */
export async function captureWindowsGitBashRuntime(
  shell: string,
  fullShell: string,
  signal?: AbortSignal,
  expectedManifestDigest?: string,
) {
  const root = join(dirname(shell), '../..');
  const fullRoot = join(dirname(fullShell), '../..');
  const legacyFullCopy = fullRoot === join(root, 'full');
  const manifestPath = join(root, 'manifest.json');
  const manifestIdentity = await launchIdentityAsync(manifestPath, true, signal);
  if (expectedManifestDigest !== undefined && manifestIdentity.digest !== expectedManifestDigest)
    throw Error('windows_git_bash_asset_changed');
  const bytes = await readFile(manifestPath, { encoding: 'utf8', signal });
  signal?.throwIfAborted();
  if (createHash('sha256').update(bytes).digest('hex') !== manifestIdentity.digest)
    throw Error('windows_git_bash_asset_changed');
  const manifest = JSON.parse(bytes);
  if (
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.identity !==
      createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex') ||
    shell !== join(root, 'usr/bin/bash.exe') ||
    fullShell.toLowerCase() !== join(fullRoot, 'usr/bin/bash.exe').toLowerCase()
  )
    throw Error('windows_git_bash_asset_invalid');
  const names = new Set<string>();
  const roots = [
    manifestIdentity,
    ...(await mapAssetVerification(
      [root, fullRoot],
      (path, signal) => launchIdentityAsync(path, false, signal),
      signal,
    )),
  ];
  const files: { name: string; sha256: string; sourceSha256: string; source?: string }[] = [];
  for (const file of manifest.files) {
    if (
      !file ||
      typeof file.name !== 'string' ||
      file.name
        .split('/')
        .some((part: string) => !part || part === '.' || part === '..' || /[\\:\0]/.test(part)) ||
      names.has(file.name.toLowerCase()) ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !/^[a-f0-9]{64}$/.test(file.sourceSha256)
    )
      throw Error('windows_git_bash_asset_invalid');
    names.add(file.name.toLowerCase());
    files.push({
      name: file.name,
      sha256: file.sha256,
      sourceSha256: file.sourceSha256,
      source: typeof file.source === 'string' ? file.source : undefined,
    });
  }
  const programs = files.filter(({ name }) => {
    const layout = /^([^/]+)\/bin\/git\.exe$/iu.exec(name)?.[1];
    return layout && files.some((file) => file.name.startsWith(`${layout}/libexec/git-core/`));
  });
  if (
    programs.length !== 1 ||
    !gitBashFiles.every((name) => names.has(`usr/bin/${name}`)) ||
    !names.has(compatibilityName) ||
    (!legacyFullCopy && files.find(({ name }) => name === 'usr/bin/bash.exe')?.source !== fullShell)
  )
    throw Error('windows_git_bash_asset_invalid');
  const program = programs[0]!.name;
  const interpreter = Object.freeze({
    canonical: shell,
    digest: files.find((file) => file.name === 'usr/bin/bash.exe')!.sha256,
  });
  const fullFiles = legacyFullCopy ? files : files.filter(({ name }) => name !== compatibilityName);
  const runtime = Object.freeze({
    git: join(root, program),
    gitDigest: programs[0]!.sha256,
    fullGit: join(fullRoot, program),
    interpreter,
    async verify(full: boolean, signal?: AbortSignal) {
      await verifyLaunchIdentitiesAsync(roots, signal);
      const base = full ? fullRoot : root;
      const selected = full ? fullFiles : files;
      await verifyGitTree(
        JSON.stringify(['runtime', base, full, legacyFullCopy, manifest.identity]),
        selected.length,
        async (offset, end, batchSignal) => {
          await mapAssetVerification(
            selected.slice(offset, end),
            async (file, signal) => {
              const fact = await launchIdentityAsync(join(base, file.name), true, signal);
              if (
                fact.digest !== (full ? file.sourceSha256 : file.sha256) ||
                (full && !legacyFullCopy && fact.canonical !== file.source)
              )
                throw Error('windows_git_bash_asset_changed');
            },
            batchSignal,
          );
        },
        signal,
      );
      await verifyLaunchIdentitiesAsync(roots, signal);
    },
  });
  stagedCaptures.set(runtime, { shell, fullShell, digest: manifestIdentity.digest });
  return runtime;
}
/** Redirect only the private MSYS image's import descriptor, without changing
 * machine code, exports, the installed DLL, or its filesystem authority.
 */
export function msysCompatibilityImage(input: Uint8Array): Buffer {
  const bytes = Buffer.from(input);
  try {
    const pe = bytes.readUInt32LE(0x3c),
      optional = pe + 24;
    if (
      bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' ||
      bytes.readUInt16LE(pe + 4) !== 0x8664 ||
      bytes.readUInt16LE(optional) !== 0x20b
    )
      throw Error();
    const sections = optional + bytes.readUInt16LE(pe + 20);
    const rva = (address: number) => {
      for (let n = 0; n < bytes.readUInt16LE(pe + 6); n++) {
        const section = sections + n * 40,
          start = bytes.readUInt32LE(section + 12),
          size = bytes.readUInt32LE(section + 16);
        if (address >= start && address < start + size) {
          const offset = bytes.readUInt32LE(section + 20) + address - start;
          if (offset >= bytes.length) throw Error();
          return offset;
        }
      }
      throw Error();
    };
    const table = rva(bytes.readUInt32LE(optional + 120));
    const length = bytes.readUInt32LE(optional + 124);
    let changed = 0,
      ended = false;
    for (
      let descriptor = table;
      descriptor + 20 <= Math.min(bytes.length, table + length);
      descriptor += 20
    ) {
      const name = bytes.readUInt32LE(descriptor + 12);
      if (!name) {
        ended = true;
        break;
      }
      const offset = rva(name),
        end = bytes.indexOf(0, offset);
      if (end < offset) throw Error();
      if (bytes.toString('ascii', offset, end).toLowerCase() === 'ntdll.dll') {
        bytes.write('ktipc.dll\0', offset, 'ascii');
        changed++;
      }
    }
    if (changed !== 1 || !ended) throw Error();
    return bytes;
  } catch {
    throw Error('windows_msys_compatibility_image_invalid');
  }
}
export class WindowsGitBashUnavailable extends Error {
  readonly gitExecutable?: string;
  constructor(gitExecutable?: string) {
    super('windows_git_bash_unavailable');
    this.gitExecutable = gitExecutable;
  }
}

/** Search only the installation containing the PATH result. Git for Windows
 * launchers are separate from the Git executable and its helper directory. */
function discoverGitInstallation(executable: string) {
  const parent = dirname(executable);
  const installation = [parent, dirname(parent), dirname(dirname(parent))].find((root) => {
    const stat = lstatSync(join(root, 'usr/bin/bash.exe'), { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile()) throw Error('windows_git_bash_asset_invalid');
    return true;
  });
  if (!installation) return undefined;

  const isDirectory = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
  const hasProgram = (root: string) => {
    const helpers = join(root, 'libexec/git-core');
    return (
      isDirectory(join(root, 'bin')) &&
      lstatSync(join(root, 'bin/git.exe'), { throwIfNoEntry: false })?.isFile() &&
      isDirectory(join(root, 'libexec')) &&
      isDirectory(helpers) &&
      windowsInstallationEntries(helpers).some((entry) => entry.isFile())
    );
  };
  const direct = dirname(parent);
  if (
    basename(parent).toLowerCase() === 'bin' &&
    dirname(direct) === installation &&
    hasProgram(direct)
  )
    return { installation, programRoot: direct };

  const candidates = windowsInstallationEntries(installation)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(installation, entry.name))
    .filter(hasProgram);
  if (candidates.length === 1) return { installation, programRoot: candidates[0]! };
  return undefined;
}

export function windowsGitProgram(executable: string): string {
  const selected = realpathSync.native(executable);
  const discovered = discoverGitInstallation(selected);
  return discovered ? join(discovered.programRoot, 'bin/git.exe') : selected;
}

/** Prepare the private runtime needed by the restricted token. */
export async function stageWindowsGitBash(
  stateRoot: string,
  compatibility: string,
  installedShell?: string,
) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !isAbsolute(stateRoot))
    throw Error('windows_shell_unqualified');
  const concurrency = verificationLimits.warmup;
  const selectedShell = installedShell ?? discoverInstalledWindowsGitBash().shell;
  const discovered = discoverGitInstallation(realpathSync.native(selectedShell));
  if (!discovered) throw new WindowsGitBashUnavailable();
  const { installation, programRoot } = discovered;
  const source = join(installation, 'usr/bin');
  if (selectedShell !== join(source, 'bash.exe')) throw Error('windows_git_bash_asset_invalid');
  for (const name of gitBashFiles) {
    const stat = lstatSync(join(source, name));
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('windows_git_bash_asset_invalid');
  }
  const paths = new Set(
    (await readdir(source))
      .filter((name) => name.toLowerCase() !== 'ktipc.dll' && /\.(dll|exe)$/i.test(name))
      .sort()
      .map((name) => join(source, name)),
  );
  const collect = async (directory: string) => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw Error('windows_git_bash_asset_invalid');
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile()) paths.add(path);
      else throw Error('windows_git_bash_asset_invalid');
    }
  };
  for (const path of ['bin', 'libexec/git-core', 'share/git-core', 'etc'])
    await collect(join(programRoot, path));
  for (const path of ['usr/lib', 'usr/share/misc', 'etc/ssl'])
    await collect(join(installation, path));
  paths.add(compatibility);
  const files = await mapAssetVerification(
    [...paths],
    async (path, signal) => {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('windows_git_bash_asset_invalid');
      const identity = await launchIdentityAsync(path, true, signal);
      if (identity.digest === null) throw Error('windows_git_bash_asset_invalid');
      let sha256 = identity.digest;
      if (path.toLowerCase().endsWith('msys-2.0.dll')) {
        const original = await readFile(identity.canonical, { signal });
        if (createHash('sha256').update(original).digest('hex') !== identity.digest)
          throw Error('windows_git_bash_asset_changed');
        sha256 = createHash('sha256').update(msysCompatibilityImage(original)).digest('hex');
      }
      return {
        source: identity.canonical,
        name:
          path === compatibility
            ? compatibilityName
            : relative(installation, path).replaceAll('\\', '/'),
        sourceSha256: identity.digest,
        sha256,
      };
    },
    undefined,
    concurrency,
  );
  const identity = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  privateDirectory(stateRoot);
  const runtime = join(stateRoot, 'runtime', identity);
  privateDirectory(runtime);
  const installRuntime = async () => {
    // Create each parent once, rather than issuing recursive mkdir for every file.
    const directories = [...new Set(['tmp', ...files.map((file) => dirname(file.name))])];
    await prepareFiles(directories, concurrency, async (directory) => {
      await mkdir(join(runtime, directory), { recursive: true });
    });
    await prepareFiles(files, concurrency, async (file) => {
      const target = join(runtime, file.name);
      const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (stat && (!stat.isFile() || stat.isSymbolicLink()))
        throw Error('windows_git_bash_asset_changed');
      if (!stat) {
        // A racing preparation may create this same file; never overwrite its bytes.
        try {
          if (file.name.toLowerCase() === 'usr/bin/msys-2.0.dll')
            await writeFile(target, msysCompatibilityImage(await readFile(file.source)), {
              flag: 'wx',
            });
          else await copyFile(file.source, target, constants.COPYFILE_EXCL);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
        }
      }
      const current = await lstat(target);
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        (await launchIdentityAsync(target, true)).digest !== file.sha256
      )
        throw Error('windows_git_bash_asset_changed');
    });
  };
  // The private runtime and its manifest share one cross-process publication owner.
  // A waiter must never hash a file while another preparation is still writing it.
  const deadline = performance.now() + 30000;
  let preparation: FileLock;
  for (;;) {
    try {
      preparation = acquireFileLock(join(runtime, 'preparation.lock'), 'exclusive');
      break;
    } catch (error) {
      if (!(error instanceof LockBusyError) || performance.now() >= deadline) throw error;
      await delay(10);
    }
  }
  try {
    await installRuntime();
    const manifest = join(runtime, 'manifest.json');
    const bytes = JSON.stringify({ identity, files });
    if (existsSync(manifest)) {
      if (readFileSync(manifest, 'utf8') !== bytes) throw Error('windows_git_bash_asset_changed');
    } else writeFileSync(manifest, bytes, { flag: 'wx' });
    return {
      shell: join(runtime, 'usr/bin/bash.exe'),
      fullShell: realpathSync.native(join(source, 'bash.exe')),
      stateRoot,
      manifestDigest: createHash('sha256').update(bytes).digest('hex'),
      sourceDigests: new Map(files.map(({ source, sourceSha256 }) => [source, sourceSha256])),
    };
  } finally {
    // prepareFiles settles every started operation before this owner is released.
    preparation.release();
  }
}
/** Resolve the installed interpreter without creating a private runtime or executing it.
 * The shell preference screen only discovers files; it does not authorize a command. */
export function discoverInstalledWindowsGitBash(searchPath?: string) {
  const { shell } = discoverInstalledGit(searchPath);
  return { shell, fullShell: shell };
}

export function discoverWindowsPowerShellGit(searchPath?: string): string | undefined {
  try {
    return discoverInstalledGit(searchPath).gitExecutable;
  } catch (error) {
    // Git is optional for PowerShell. Only fall back when discovery found no complete install.
    return error instanceof WindowsGitBashUnavailable ? error.gitExecutable : undefined;
  }
}

function discoverInstalledGit(searchPath?: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_shell_unqualified');
  let firstGit: string | undefined;
  for (const path of executablePaths('git.exe', searchPath)) {
    try {
      const git = realpathSync.native(path);
      const selected = discoverGitInstallation(git);
      firstGit ??= git;
      if (!selected) continue;
      const shell = join(selected.installation, 'usr/bin/bash.exe');
      const msys = lstatSync(join(dirname(shell), 'msys-2.0.dll'), { throwIfNoEntry: false });
      if (!msys) continue;
      if (!msys.isFile() || realpathSync.native(shell) !== shell)
        throw Error('windows_git_bash_asset_invalid');
      return { shell, gitExecutable: join(selected.programRoot, 'bin/git.exe') };
    } catch (error) {
      // An unreadable or removed PATH candidate is not a selected runtime.
      // Never suppress an asset identity failure or retry after dispatch.
      if (
        !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error;
    }
  }
  throw new WindowsGitBashUnavailable(firstGit);
}

const installedGitBashCaptures = new WeakMap<object, string>();

export function isInstalledWindowsGitBashRuntimeForShell(runtime: object, shell: string) {
  return installedGitBashCaptures.get(runtime) === shell;
}

/** New Runs bind only the native launch files. */
export async function captureInstalledWindowsGitBashRuntime(shell: string, signal?: AbortSignal) {
  const selected = discoverGitInstallation(shell);
  if (!selected || !isAbsolute(shell) || join(selected.installation, 'usr/bin/bash.exe') !== shell)
    throw Error('windows_git_bash_asset_invalid');
  const { programRoot } = selected;
  const source = dirname(shell);
  const git = join(programRoot, 'bin/git.exe');
  const facts = await mapAssetVerification(
    [shell, join(source, 'msys-2.0.dll'), git].sort(),
    async (path, signal) => {
      const fact = await launchIdentityAsync(path, true, signal);
      if (fact.canonical !== path) throw Error('windows_git_bash_asset_invalid');
      return fact;
    },
    signal,
  );
  const identity = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  const launchIdentities = Object.freeze(facts.map((fact) => Object.freeze(fact)));
  const runtime = Object.freeze({
    git,
    fullGit: git,
    identity,
    launchIdentities,
    verifyLaunch(signal: AbortSignal) {
      return verifyLaunchIdentitiesAsync(facts, signal);
    },
    verifyStagedSources(sourceDigests: ReadonlyMap<string, string>) {
      if (facts.some(({ canonical, digest }) => sourceDigests.get(canonical) !== digest))
        throw Error('windows_git_bash_asset_changed');
    },
  });
  installedGitBashCaptures.set(runtime, shell);
  return runtime;
}

export type InstalledWindowsGitBashRuntime = Awaited<
  ReturnType<typeof captureInstalledWindowsGitBashRuntime>
>;
