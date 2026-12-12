import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, resolve, sep } from 'node:path';
import type { WindowsInstallationRemoval } from '@kite-ai/agent/artifact-access';
import { verifySqliteEngineAsset } from '@kite-ai/agent/sqlite-engine';
import {
  windowsBootstrapFfi,
  windowsNodeTerminalVerifier,
} from '../../../packages/agent/src/platform/windows-native-frontdoors';
import { createAssetFileHasher, withPhysicalRuntimeFiles } from './asset-file-hash';
import {
  desktopSqliteEngineRoot,
  parseSqliteReleaseIdentity,
  type SqliteReleaseIdentity,
  terminalSqliteEngineRoot,
} from './sqlite-release-assets';
export class TerminalRuntimeAssetError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'TerminalRuntimeAssetError';
    this.code = code;
  }
}

export interface ElectronRuntimeIdentity {
  readonly version: string;
  readonly nodeVersion: string;
}

export function requireElectronRuntime(manifest: {
  readonly electronRuntime?: ElectronRuntimeIdentity;
}): ElectronRuntimeIdentity {
  if (!manifest.electronRuntime) fail('electron_node_runtime_required');
  return manifest.electronRuntime;
}

export function assertRunningElectronRuntime(identity: ElectronRuntimeIdentity | undefined) {
  if (
    identity &&
    (process.versions.bun ||
      process.versions.electron !== identity.version ||
      process.versions.node !== identity.nodeVersion)
  )
    fail('terminal_runtime_version_mismatch');
}

export function electronExecutablePath(platform: string): string {
  if (platform === 'darwin') return 'electron/Electron.app/Contents/MacOS/Electron';
  return `electron/${platform === 'win32' ? 'electron.exe' : 'electron'}`;
}

export interface RegistryToolVersions {
  readonly nodeVersion: string;
  readonly npmVersion: string;
  readonly uvVersion: string;
}

export function registryToolPaths(platform: string) {
  const suffix = platform === 'win32' ? '.exe' : '';
  return {
    node: `registry-tools/node/bin/node${suffix}`,
    nodeLicense: 'registry-tools/node/LICENSE',
    npmArchive: 'registry-tools/node/npm.bundle.gz',
    npmLicense: 'registry-tools/node/npm-LICENSE',
    uv: `registry-tools/uv/bin/uv${suffix}`,
    uvx: `registry-tools/uv/bin/uvx${suffix}`,
    uvApache: 'registry-tools/uv/LICENSE-APACHE',
    uvMit: 'registry-tools/uv/LICENSE-MIT',
    receipt: 'registry-tools/runtime.json',
  };
}

interface RuntimeBundleManifest {
  readonly version: 1;
  readonly apiMajor: 1;
  readonly target: { readonly platform: string; readonly arch: string };
  readonly bunVersion?: string;
  readonly electronRuntime?: ElectronRuntimeIdentity;
  readonly electronDirectories?: readonly string[];
  readonly sqlite: SqliteReleaseIdentity & {
    readonly driver: 'bun:sqlite' | 'sqlite3';
    readonly manifestSha256: string;
  };
  readonly productVersion: string;
  readonly source: { readonly commit: string; readonly dirty: boolean };
  readonly files: readonly {
    readonly path: string;
    readonly size: number;
    readonly sha256: string;
    readonly mode: 420 | 493;
  }[];
  readonly links: readonly { readonly path: string; readonly target: string }[];
}
const desktopServiceEntrypoint = 'code/@kite-ai/service/main.js';
export const windowsDesktopRuntimeEntries = Object.freeze({
  runtime: 'runtime/bun.exe',
  service: desktopServiceEntrypoint,
} as const);
export const macosDesktopRuntimeEntries = Object.freeze({
  runtime: 'runtime/bun',
  service: desktopServiceEntrypoint,
} as const);
const legacyWindowsDesktopRuntimeEntries = Object.freeze({
  runtime: 'runtime/bun.exe',
  service: 'node_modules/@kite-ai/service/main.js',
} as const);
export interface WindowsDesktopRuntimeManifest extends RuntimeBundleManifest {
  readonly entries: typeof windowsDesktopRuntimeEntries | typeof legacyWindowsDesktopRuntimeEntries;
}
interface MacosDesktopRuntimeManifest extends RuntimeBundleManifest {
  readonly entries: typeof macosDesktopRuntimeEntries;
}
interface ElectronDesktopRuntimeManifest extends RuntimeBundleManifest {
  readonly electronRuntime: ElectronRuntimeIdentity;
  readonly entries: { readonly runtime: string; readonly service: typeof desktopServiceEntrypoint };
}
export type DesktopRuntimeManifest =
  | MacosDesktopRuntimeManifest
  | WindowsDesktopRuntimeManifest
  | ElectronDesktopRuntimeManifest;
export interface TerminalBundleManifest extends RuntimeBundleManifest {
  readonly entries: {
    readonly runtime: string;
    readonly service: 'node_modules/@kite-ai/service/main.js';
    readonly daemon: 'node_modules/@kite-ai/service/daemon-main.js';
    readonly webManifest: 'web/manifest.json';
    readonly cli: 'entrypoints/cli.js';
    readonly tui: 'entrypoints/tui.js';
  };
}
export type EmbeddedRuntimeManifest = TerminalBundleManifest | DesktopRuntimeManifest;
export interface VerifiedRegistryRuntimeAssets {
  readonly node: {
    readonly executable: string;
    readonly npxCli: string;
    readonly version: string;
    readonly npmVersion: string;
    readonly identity: string;
    prepare?(signal: AbortSignal): Promise<void>;
    release?(): void;
  };
  readonly uv: {
    readonly executable: string;
    readonly uvx: string;
    readonly version: string;
    readonly identity: string;
  };
}

export interface VerifiedTerminalRuntimeBundle<
  T extends EmbeddedRuntimeManifest = TerminalBundleManifest,
> {
  readonly root: string;
  readonly manifest: T;
  readonly digest: string;
}

/** Fixed empty installation assets, derived from the authenticated v1 file closure. */
export function terminalEmptyAssetDirectories(
  manifest: Pick<TerminalBundleManifest, 'files' | 'electronDirectories'>,
): string[] {
  const files = new Set(manifest.files.map((file) => file.path));
  const worktree = ['code', 'node_modules'].flatMap((root) => {
    const directory = `${root}/@kite-ai/agent/tools/git-worktree`;
    return ['worker.js', 'empty-bunfig.toml', 'manifest.json'].every((name) =>
      files.has(`${directory}/${name}`),
    )
      ? [`${directory}/empty-hooks`]
      : [];
  });
  return [...worktree, ...(manifest.electronDirectories ?? [])];
}
function sqliteEngineRoot(
  manifest: Pick<EmbeddedRuntimeManifest, 'entries' | 'electronRuntime'>,
): string {
  const directory =
    manifest.entries.service === desktopServiceEntrypoint
      ? desktopSqliteEngineRoot
      : terminalSqliteEngineRoot;
  return manifest.electronRuntime ? directory.replace(/\/engine$/, '/node-engine') : directory;
}
/** Keep in sync with the native Windows launcher's runtime resolution guard. */
export function windowsRuntimeLoadName(name: string): boolean {
  return (
    /^(?:app|node_modules|package\.json)$/iu.test(name) ||
    /\.(?:dll|exe|node|cpl|drv|asar|pak)$/iu.test(name)
  );
}

export interface TerminalRuntimeProtection {
  readonly kind: 'terminal.candidate';
  readonly root: string;
  readonly manifestSha256: string;
}
export const terminalBundleEntries = (
  platform: string,
  electron = false,
): TerminalBundleManifest['entries'] =>
  Object.freeze({
    runtime: electron
      ? electronExecutablePath(platform)
      : platform === 'win32'
        ? 'runtime/bun.exe'
        : 'runtime/bun',
    service: 'node_modules/@kite-ai/service/main.js',
    daemon: 'node_modules/@kite-ai/service/daemon-main.js',
    webManifest: 'web/manifest.json',
    cli: 'entrypoints/cli.js',
    tui: 'entrypoints/tui.js',
  });
export const terminalHostEntrypoints = Object.freeze([
  'entrypoints/standard-cli.js',
  'entrypoints/standard-tui.js',
  'entrypoints/native-cli.js',
  'entrypoints/native-tui.js',
]);
export const standaloneTerminalElectronLaunchers = Object.freeze([
  'entrypoints/launch-standard-cli.sh',
  'entrypoints/launch-standard-tui.sh',
]);
const nativeTerminalElectronLaunchers = Object.freeze([
  'entrypoints/launch-native-cli.sh',
  'entrypoints/launch-native-tui.sh',
]);
export const windowsTerminalFrontdoorFiles = Object.freeze([
  'windows-frontdoor/kite.exe',
  'windows-frontdoor/kite-tui.exe',
  'windows-frontdoor/terminal-verifier.exe',
]);
export const windowsNodeTerminalFrontdoorFiles = Object.freeze([
  'windows-frontdoor/kite.exe',
  'windows-frontdoor/kite-tui.exe',
  `windows-frontdoor/${windowsNodeTerminalVerifier}`,
]);
export const windowsTerminalRuntimeConfigFiles = Object.freeze([
  'runtime/windows-bunfig.toml',
  'runtime/windows-tsconfig.json',
]);
/** Fixed candidate config prevents working-directory preloads, aliases and implicit installs. */
export function windowsTerminalRuntimeArguments(root: string): readonly string[] {
  return Object.freeze([
    '--no-env-file',
    '--no-install',
    `--config=${join(root, windowsTerminalRuntimeConfigFiles[0]!)}`,
    `--tsconfig-override=${join(root, windowsTerminalRuntimeConfigFiles[1]!)}`,
  ]);
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Windows' native final-path lookup preserves the same canonical-path check
// without repeating the JS ancestor walk for every leaf in the full closure.
const canonicalPath = process.platform === 'win32' ? realpathSync.native : realpathSync;
function fail(code: string): never {
  throw new TerminalRuntimeAssetError(code);
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function closed(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function relativePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('\\') &&
    !value.includes('\0') &&
    !isAbsolute(value) &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => !!part && part !== '.' && part !== '..')
  );
}
function inside(root: string, path: string) {
  return path.startsWith(root + sep);
}
/** Closed unsigned integrity metadata. This does not establish publisher authenticity. */
export function parseTerminalBundleManifest(value: unknown): TerminalBundleManifest;
export function parseTerminalBundleManifest(
  value: unknown,
  embedded: true,
): EmbeddedRuntimeManifest;
export function parseTerminalBundleManifest(
  value: unknown,
  embedded = false,
): EmbeddedRuntimeManifest {
  const electron = record(value) && Object.hasOwn(value, 'electronRuntime');
  const versionPattern = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
  if (
    !closed(value, [
      'version',
      'apiMajor',
      'target',
      ...(electron ? ['electronRuntime', 'electronDirectories'] : ['bunVersion']),
      'sqlite',
      'productVersion',
      'source',
      'entries',
      'files',
      'links',
    ]) ||
    value.version !== 1 ||
    value.apiMajor !== 1 ||
    !closed(value.target, ['platform', 'arch']) ||
    typeof value.target.platform !== 'string' ||
    typeof value.target.arch !== 'string' ||
    !['darwin', 'linux', 'win32'].includes(value.target.platform) ||
    !['x64', 'arm64'].includes(value.target.arch) ||
    (electron
      ? !closed(value.electronRuntime, ['version', 'nodeVersion']) ||
        typeof value.electronRuntime.version !== 'string' ||
        !versionPattern.test(value.electronRuntime.version) ||
        typeof value.electronRuntime.nodeVersion !== 'string' ||
        !versionPattern.test(value.electronRuntime.nodeVersion)
      : typeof value.bunVersion !== 'string' || !versionPattern.test(value.bunVersion)) ||
    !closed(value.sqlite, ['driver', 'linkage', 'version', 'sourceId', 'manifestSha256']) ||
    value.sqlite.driver !== (electron ? 'sqlite3' : 'bun:sqlite') ||
    typeof value.sqlite.manifestSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sqlite.manifestSha256) ||
    typeof value.productVersion !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value.productVersion) ||
    !closed(value.source, ['commit', 'dirty']) ||
    typeof value.source.commit !== 'string' ||
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value.source.commit) ||
    typeof value.source.dirty !== 'boolean' ||
    !record(value.entries) ||
    !Array.isArray(value.files) ||
    !Array.isArray(value.links) ||
    (electron && !Array.isArray(value.electronDirectories))
  )
    fail('terminal_manifest_invalid');
  let sqlite: TerminalBundleManifest['sqlite'];
  try {
    const { manifestSha256, ...identity } = value.sqlite;
    sqlite = Object.freeze({
      ...parseSqliteReleaseIdentity(identity),
      driver: electron ? 'sqlite3' : 'bun:sqlite',
      manifestSha256: manifestSha256 as string,
    });
  } catch {
    fail('terminal_manifest_invalid');
  }
  const desktop = embedded && closed(value.entries, ['runtime', 'service']);
  const rawEntries = value.entries;
  let entries: EmbeddedRuntimeManifest['entries'];
  if (!desktop) entries = terminalBundleEntries(value.target.platform, electron);
  else if (
    electron &&
    ((value.target.platform === 'darwin' && value.target.arch === 'arm64') ||
      (value.target.platform === 'win32' && value.target.arch === 'x64'))
  )
    entries = Object.freeze({
      runtime: electronExecutablePath(value.target.platform),
      service: desktopServiceEntrypoint,
    });
  else if (value.target.platform === 'win32')
    entries =
      rawEntries.service === legacyWindowsDesktopRuntimeEntries.service
        ? legacyWindowsDesktopRuntimeEntries
        : windowsDesktopRuntimeEntries;
  else if (value.target.platform === 'darwin' && value.target.arch === 'arm64')
    entries = macosDesktopRuntimeEntries;
  else fail('terminal_manifest_invalid');
  const bundledDesktop = entries.service === desktopServiceEntrypoint;
  const files = value.files;
  if (
    !closed(rawEntries, Object.keys(entries)) ||
    Object.entries(entries).some(([key, path]) => rawEntries[key] !== path) ||
    (bundledDesktop && value.links.length !== 0)
  )
    fail('terminal_manifest_invalid');
  const paths = new Set<string>();
  for (const item of value.files) {
    if (
      !closed(item, ['path', 'size', 'sha256', 'mode']) ||
      !relativePath(item.path) ||
      item.path === 'terminal-manifest.json' ||
      paths.has(item.path) ||
      typeof item.size !== 'number' ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      (item.mode !== 420 && item.mode !== 493)
    )
      fail('terminal_manifest_invalid');
    paths.add(item.path);
  }
  // Only an embedded manifest can borrow Electron from its enclosing Native proof.
  const externalElectron = electron && (desktop || (embedded && !paths.has(entries.runtime)));
  for (const item of value.links) {
    if (
      !closed(item, ['path', 'target']) ||
      !relativePath(item.path) ||
      !(
        item.path.startsWith('node_modules/') ||
        (electron && !externalElectron && item.path.startsWith('electron/'))
      ) ||
      paths.has(item.path) ||
      typeof item.target !== 'string' ||
      !item.target ||
      item.target.includes('\\') ||
      item.target.includes('\0') ||
      isAbsolute(item.target) ||
      /^[A-Za-z]:/.test(item.target)
    )
      fail('terminal_manifest_invalid');
    const target = posix.normalize(posix.join(posix.dirname(item.path), item.target));
    const scope = item.path.startsWith('electron/') ? 'electron/' : 'node_modules/';
    if (!relativePath(target) || !target.startsWith(scope)) fail('terminal_manifest_invalid');
    paths.add(item.path);
  }
  if (
    Object.entries(entries).some(
      ([key, path]) =>
        !(key === 'runtime' && externalElectron) && !files.some((item) => item.path === path),
    )
  )
    fail('terminal_manifest_invalid');
  if (
    !externalElectron &&
    !files.some((item) => item.path === entries.runtime && item.mode === 493)
  )
    fail('terminal_manifest_invalid');
  if (
    electron &&
    files.some(
      (item) =>
        item.path.startsWith('runtime/') ||
        (externalElectron && (item.path === 'electron' || item.path.startsWith('electron/'))),
    )
  )
    fail('terminal_manifest_invalid');
  if (
    electron &&
    !externalElectron &&
    !files.some((item) => item.path === 'electron/version' && item.mode === 420)
  )
    fail('terminal_manifest_invalid');
  const electronDirectories = electron ? (value.electronDirectories as unknown[]) : [];
  const empty = new Set<string>();
  for (const directory of electronDirectories) {
    if (
      externalElectron ||
      !relativePath(directory) ||
      !directory.startsWith('electron/') ||
      paths.has(directory) ||
      empty.has(directory)
    )
      fail('terminal_manifest_invalid');
    empty.add(directory);
  }
  if (
    !desktop &&
    terminalHostEntrypoints.some(
      (path) => !files.some((item) => item.path === path && item.mode === 420),
    )
  )
    fail('terminal_manifest_invalid');
  if (
    electron &&
    !desktop &&
    value.target.platform !== 'win32' &&
    (nativeTerminalElectronLaunchers.some(
      (path) => !files.some((item) => item.path === path && item.mode === 493),
    ) ||
      standaloneTerminalElectronLaunchers.some((path) =>
        externalElectron
          ? paths.has(path)
          : !files.some((item) => item.path === path && item.mode === 493),
      ))
  )
    fail('terminal_manifest_invalid');
  if (
    value.target.platform === 'win32' &&
    (value.target.arch !== 'x64' ||
      value.links.length !== 0 ||
      (!desktop &&
        !externalElectron &&
        (electron ? windowsNodeTerminalFrontdoorFiles : windowsTerminalFrontdoorFiles).some(
          (path) =>
            !files.some(
              (item) => item.path === path && item.mode === (path.endsWith('.exe') ? 493 : 420),
            ),
        )) ||
      (electron &&
        files.some(
          (item) =>
            item.path.startsWith('windows-frontdoor/') &&
            (externalElectron ||
              !windowsNodeTerminalFrontdoorFiles.some((path) => path === item.path)),
        )) ||
      (electron &&
        !externalElectron &&
        !files.some(
          (item) =>
            item.path === `electron/${windowsBootstrapFfi}` && item.mode === 420 && item.size > 0,
        )) ||
      (!electron &&
        windowsTerminalRuntimeConfigFiles.some(
          (path) => !files.some((item) => item.path === path && item.mode === 420),
        )))
  )
    fail('terminal_manifest_invalid');
  if (
    desktop &&
    files.some(
      (file) =>
        (bundledDesktop && /(?:^|\/)node_modules(?:\/|$)/iu.test(file.path)) ||
        /^(?:entrypoints|web|windows-frontdoor|(?:code|node_modules)\/@kite-ai\/(?:cli|ui))(?:\/|$)/iu.test(
          file.path,
        ) ||
        /^(?:code|node_modules)\/@kite-ai\/service\/(?:daemon(?:-main)?|development-web)\.js$/iu.test(
          file.path,
        ),
    )
  )
    fail('terminal_manifest_invalid');
  const electronRuntime = electron
    ? Object.freeze({ ...(value.electronRuntime as ElectronRuntimeIdentity) })
    : undefined;
  const engineRoot = sqliteEngineRoot({ entries, electronRuntime });
  if (
    !['engine-selection.json', 'engine-manifest.json'].every((name) =>
      files.some((item) => item.path === `${engineRoot}/${name}` && item.mode === 420),
    ) ||
    !files.some(
      (item) =>
        item.path === `${engineRoot}/engine-manifest.json` && item.sha256 === sqlite.manifestSha256,
    )
  )
    fail('terminal_manifest_invalid');
  // Copy exact verified fields; neither arbitrary extra metadata nor caller mutations become authority.
  return Object.freeze({
    version: 1,
    apiMajor: 1,
    target: Object.freeze({ ...value.target }),
    ...(electronRuntime
      ? { electronRuntime, electronDirectories: Object.freeze([...empty]) }
      : { bunVersion: value.bunVersion }),
    sqlite,
    productVersion: value.productVersion,
    source: Object.freeze({ ...value.source }),
    entries,
    files: Object.freeze(value.files.map((item) => Object.freeze({ ...item }))),
    links: Object.freeze(value.links.map((item) => Object.freeze({ ...item }))),
  }) as EmbeddedRuntimeManifest;
}
/** Exact native file ownership, independently retained by each actual Windows consumer. */
const windowsTerminalFileReaders = new WeakMap<
  object,
  {
    root: string;
    hash(path: string): string;
    bytes(path: string): Uint8Array;
    read(path: string): import('@kite-ai/agent/artifact-access').WindowsArtifactObject | undefined;
  }
>();

export function retainWindowsTerminalRuntimeFiles(
  root: string,
  windowsStartup = false,
): {
  verify(): void;
  release(): void;
} {
  if (process.platform !== 'win32') fail('terminal_target_mismatch');
  // Node/Electron also imports the pure verifier on POSIX. Native Bun ownership
  // loads only at this explicit Windows boundary, never during metadata parsing.
  const {
    retainWindowsCandidateFiles,
    readWindowsArtifactObject,
    hashWindowsArtifactFile,
    readWindowsArtifactFile,
  } = require('@kite-ai/agent/artifact-access') as typeof import('@kite-ai/agent/artifact-access');
  const pins: ReturnType<typeof retainWindowsCandidateFiles>[] = [];
  let access: { verify(): void; release(): void } | undefined;
  const release = () => {
    if (access) windowsTerminalFileReaders.delete(access);
    while (pins.length) {
      pins.at(-1)!.release();
      pins.pop();
    }
  };
  try {
    pins.push(retainWindowsCandidateFiles(root, ['terminal-manifest.json']));
    const manifest = parseTerminalBundleManifest(
      JSON.parse(readFileSync(join(root, 'terminal-manifest.json'), 'utf8')),
      true,
    );
    if (manifest.target.platform !== 'win32' || manifest.target.arch !== process.arch)
      fail('terminal_target_mismatch');
    pins.push(
      retainWindowsCandidateFiles(
        root,
        manifest.files.map((file) => file.path),
        terminalEmptyAssetDirectories(manifest),
        windowsStartup ? { allowDirectoryEntryChanges: true } : undefined,
      ),
    );
    const verify = () => {
      for (const pin of pins) pin.verify();
      if (!pins.length) fail('terminal_bundle_unavailable');
    };
    // Each original scope has completed its own initial verification. The manifest
    // remains read-pinned while the second scope admits every exact declared path.
    access = Object.freeze({ verify, release });
    windowsTerminalFileReaders.set(access, {
      root,
      hash: (path) => hashWindowsArtifactFile(pins[1]!, path),
      bytes: (path) =>
        readWindowsArtifactFile(
          path === join(root, 'terminal-manifest.json') ? pins[0]! : pins[1]!,
          path,
        ),
      read: (path) => readWindowsArtifactObject(pins[1]!, path),
    });
    return access;
  } catch (error) {
    release();
    throw error;
  }
}
/** Raw original bytes only; callers still hash every file and reverify the genuine owner. */
export function readWindowsTerminalRuntimeFile(
  access: ReturnType<typeof retainWindowsTerminalRuntimeFiles>,
  path: string,
): Uint8Array {
  const state = windowsTerminalFileReaders.get(access);
  if (!state || !relativePath(path)) return fail('terminal_bundle_unavailable');
  return state.bytes(join(state.root, ...path.split('/')));
}
/** Verify the entire installed closure at its canonical startup root; no global executable fallback. */
export function verifyTerminalRuntimeBundle(
  bundleRoot: string,
  removal?: WindowsInstallationRemoval,
  retainedFiles?: ReturnType<typeof retainWindowsTerminalRuntimeFiles>,
): VerifiedTerminalRuntimeBundle {
  return withPhysicalRuntimeFiles(() =>
    terminalRuntimeBundleContent(bundleRoot, removal, false, retainedFiles, false),
  ) as VerifiedTerminalRuntimeBundle;
}
export function verifyEmbeddedRuntimeBundle(
  bundleRoot: string,
  removal?: WindowsInstallationRemoval,
  retainedFiles?: ReturnType<typeof retainWindowsTerminalRuntimeFiles>,
  startup = false,
) {
  return withPhysicalRuntimeFiles(() =>
    terminalRuntimeBundleContent(bundleRoot, removal, false, retainedFiles, true, startup),
  );
}
/** Complete content/hash/inventory only. No ACL, native file pin or usage authority. */
export function readTerminalRuntimeBundleContent(
  bundleRoot: string,
): VerifiedTerminalRuntimeBundle {
  return withPhysicalRuntimeFiles(() =>
    terminalRuntimeBundleContent(bundleRoot, undefined, true, undefined, false),
  ) as VerifiedTerminalRuntimeBundle;
}
export function readEmbeddedRuntimeBundleContent(bundleRoot: string, startup = false) {
  return withPhysicalRuntimeFiles(() =>
    terminalRuntimeBundleContent(bundleRoot, undefined, true, undefined, true, startup),
  );
}
function terminalRuntimeBundleContent(
  bundleRoot: string,
  removal: WindowsInstallationRemoval | undefined,
  contentOnly: boolean,
  retainedFiles: ReturnType<typeof retainWindowsTerminalRuntimeFiles> | undefined,
  embedded: boolean,
  startup = false,
): VerifiedTerminalRuntimeBundle<EmbeddedRuntimeManifest> {
  let windowsFiles: ReturnType<typeof retainWindowsTerminalRuntimeFiles> | undefined;
  const allowExtras = startup && embedded && !removal && process.platform === 'win32';
  const macosStartup = startup && embedded && !removal && process.platform === 'darwin';
  try {
    const root = realpathSync(bundleRoot);
    if (retainedFiles && (removal || windowsTerminalFileReaders.get(retainedFiles)?.root !== root))
      fail('terminal_bundle_unavailable');
    if (!lstatSync(root).isDirectory()) fail('terminal_bundle_unavailable');
    const manifestPath = join(root, 'terminal-manifest.json');
    if (
      !lstatSync(manifestPath).isFile() ||
      lstatSync(manifestPath).isSymbolicLink() ||
      lstatSync(manifestPath).nlink !== 1
    )
      fail('terminal_bundle_unavailable');
    const removing =
      removal &&
      (() => {
        if (process.platform !== 'win32') fail('terminal_target_mismatch');
        const { windowsInstallationRemovalReader } =
          require('@kite-ai/agent/artifact-access') as typeof import('@kite-ai/agent/artifact-access');
        return windowsInstallationRemovalReader(removal, root);
      })();
    if (!removal && !contentOnly && process.platform === 'win32')
      windowsFiles = retainedFiles ?? retainWindowsTerminalRuntimeFiles(root, allowExtras);
    const retainedReader = windowsFiles && windowsTerminalFileReaders.get(windowsFiles)!;
    const bytes = readFileSync(manifestPath);
    let json: unknown;
    try {
      json = JSON.parse(bytes.toString('utf8'));
    } catch {
      fail('terminal_manifest_invalid');
    }
    const manifest = embedded
      ? parseTerminalBundleManifest(json, true)
      : parseTerminalBundleManifest(json);
    if (manifest.target.platform !== process.platform || manifest.target.arch !== process.arch)
      fail('terminal_target_mismatch');
    const fileHash = createAssetFileHasher(),
      expected = new Map(manifest.files.map((item) => [item.path, item]));
    const links = new Map(manifest.links.map((item) => [item.path, item]));
    const directories = new Set<string>(terminalEmptyAssetDirectories(manifest));
    for (const path of [...expected.keys(), ...links.keys(), ...directories]) {
      let parent = posix.dirname(path);
      while (parent !== '.') {
        directories.add(parent);
        parent = posix.dirname(parent);
      }
    }
    const actual = new Set<string>();
    const identities = new Set<string>();
    function walk(directory: string, prefix = '') {
      for (const name of readdirSync(directory)) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (path === 'terminal-manifest.json') continue;
        if (allowExtras && !expected.has(path) && !links.has(path) && !directories.has(path)) {
          if (windowsRuntimeLoadName(name)) fail('windows_runtime_load_conflict');
          continue;
        }
        const absolute = join(directory, name);
        if (retainedReader || removing) {
          // The same original handles already checked kind, exact final path,
          // no reparse, single link and full 64-bit identity/size. Keep every
          // inventory and byte hash check; reverify all original stamps/ACLs below.
          const original = removing?.(absolute);
          const object = original ?? retainedReader?.read(absolute);
          if (!object) fail('terminal_bundle_identity_mismatch');
          if (object.directory) {
            if (!directories.has(path)) fail('terminal_bundle_identity_mismatch');
            walk(absolute, path);
          } else {
            const file = expected.get(path);
            if (
              !file ||
              object.size !== BigInt(file.size) ||
              (original ? original.sha256() : retainedReader!.hash(absolute)) !== file.sha256
            )
              fail('terminal_bundle_identity_mismatch');
            if (identities.has(object.identity)) fail('terminal_bundle_path_alias');
            identities.add(object.identity);
            actual.add(path);
          }
          continue;
        }
        const stat = lstatSync(absolute, { bigint: true });
        if (stat.isSymbolicLink()) {
          const link = links.get(path);
          if (!link || readlinkSync(absolute) !== link.target)
            fail('terminal_bundle_identity_mismatch');
          const target = resolve(dirname(absolute), link.target);
          const scope = join(root, path.startsWith('electron/') ? 'electron' : 'node_modules');
          if (!inside(scope, target) || !inside(scope, realpathSync(absolute)))
            fail('terminal_bundle_link_invalid');
          actual.add(path);
        } else if (stat.isDirectory()) {
          if (!directories.has(path)) fail('terminal_bundle_identity_mismatch');
          if (canonicalPath(absolute) !== absolute) fail('terminal_bundle_path_alias');
          walk(absolute, path);
        } else if (stat.isFile()) {
          const file = expected.get(path);
          if (
            !file ||
            stat.nlink !== 1n ||
            stat.size !== BigInt(file.size) ||
            (process.platform !== 'win32' && (stat.mode & 0o777n) !== BigInt(file.mode)) ||
            canonicalPath(absolute) !== absolute ||
            fileHash(absolute, file.size) !== file.sha256
          )
            fail('terminal_bundle_identity_mismatch');
          const identity = `${stat.dev}:${stat.ino}`;
          if (identities.has(identity)) fail('terminal_bundle_path_alias');
          identities.add(identity);
          actual.add(path);
        } else fail('terminal_bundle_unavailable');
      }
    }
    if (!macosStartup) {
      walk(root);
      for (const directory of terminalEmptyAssetDirectories(manifest)) {
        const path = join(root, directory);
        const stat = lstatSync(path);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          (!(allowExtras && directory.startsWith('electron/')) && readdirSync(path).length !== 0)
        )
          fail('terminal_bundle_identity_mismatch');
      }
      if (
        actual.size !== expected.size + links.size ||
        [...expected.keys(), ...links.keys()].some((path) => !actual.has(path))
      )
        fail('terminal_bundle_identity_mismatch');
    }
    if (
      manifest.electronRuntime &&
      expected.has(manifest.entries.runtime) &&
      readFileSync(join(root, 'electron/version'), 'utf8').trim() !==
        manifest.electronRuntime.version
    )
      fail('terminal_target_mismatch');
    const engineRoot = join(root, sqliteEngineRoot(manifest));
    const selection = JSON.parse(readFileSync(join(engineRoot, 'engine-selection.json'), 'utf8'));
    if (
      !closed(selection, ['version', 'manifestSha256']) ||
      selection.version !== 1 ||
      selection.manifestSha256 !== manifest.sqlite.manifestSha256
    )
      fail('terminal_sqlite_engine_mismatch');
    const engine = verifySqliteEngineAsset({
      root: engineRoot,
      manifestSha256: manifest.sqlite.manifestSha256,
    }).manifest;
    if (
      engine.driver !== manifest.sqlite.driver ||
      engine.sqlite.version !== manifest.sqlite.version ||
      engine.sqlite.sourceId !== manifest.sqlite.sourceId ||
      ('linkage' in engine && engine.linkage === 'builtin' ? 'builtin' : 'dynamic') !==
        manifest.sqlite.linkage
    )
      fail('terminal_sqlite_engine_mismatch');
    windowsFiles?.verify();
    return Object.freeze({ root, manifest, digest: digest(bytes) });
  } catch (error) {
    if (error instanceof TerminalRuntimeAssetError) throw error;
    return fail('terminal_bundle_unavailable');
  } finally {
    if (!retainedFiles) windowsFiles?.release();
  }
}
/** Host-only deny metadata. Parsing performs no filesystem or package access. */
export function parseTerminalRuntimeProtection(value: unknown): TerminalRuntimeProtection {
  if (
    !closed(value, ['kind', 'root', 'manifestSha256']) ||
    value.kind !== 'terminal.candidate' ||
    typeof value.root !== 'string' ||
    !isAbsolute(value.root) ||
    value.root.length > 4096 ||
    value.root.includes('\0') ||
    typeof value.manifestSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.manifestSha256)
  )
    fail('terminal_runtime_protection_invalid');
  return Object.freeze({
    kind: 'terminal.candidate',
    root: value.root,
    manifestSha256: value.manifestSha256,
  });
}
/** Explicit verified closure; this is integrity protection, not publisher authenticity. */
export function verifyTerminalRuntimeProtection(
  proof: TerminalRuntimeProtection,
  actual: { entrypoint: string; executable: string; buildId: string },
  retainedFiles?: ReturnType<typeof retainWindowsTerminalRuntimeFiles>,
): string {
  const selected = parseTerminalRuntimeProtection(proof);
  const bundle = verifyTerminalRuntimeBundle(selected.root, undefined, retainedFiles);
  try {
    if (
      bundle.digest !== selected.manifestSha256 ||
      actual.buildId !== `terminal-${bundle.digest}` ||
      !isAbsolute(actual.entrypoint) ||
      !isAbsolute(actual.executable) ||
      lstatSync(actual.entrypoint).isSymbolicLink() ||
      lstatSync(actual.executable).isSymbolicLink() ||
      ![bundle.manifest.entries.service, bundle.manifest.entries.daemon].some(
        (entry) => realpathSync(actual.entrypoint) === join(bundle.root, entry),
      ) ||
      realpathSync(actual.executable) !== join(bundle.root, bundle.manifest.entries.runtime)
    )
      fail('terminal_runtime_protection_mismatch');
    if (
      bundle.manifest.electronRuntime &&
      canonicalPath(process.execPath) === canonicalPath(actual.executable)
    )
      assertRunningElectronRuntime(bundle.manifest.electronRuntime);
    return bundle.root;
  } catch (error) {
    if (error instanceof TerminalRuntimeAssetError) throw error;
    fail('terminal_runtime_protection_mismatch');
  }
}
