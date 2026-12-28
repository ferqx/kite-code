import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cliBundledDependencies } from '../../apps/cli/bundled-dependencies';
import { CLI_REGISTRATION_FILE, readCLIRegistration } from '../../apps/cli/host/cli-registration';
import {
  type TerminalBundleManifest,
  terminalBundleEntries,
  type VerifiedTerminalBundle,
  verifyTerminalBundle,
} from '../../apps/cli/host/terminal-artifact';
import { serviceBundledDependencies } from '../../apps/service/bundled-dependencies';
import {
  type DesktopRuntimeManifest,
  type ElectronRuntimeIdentity,
  type EmbeddedRuntimeManifest,
  electronExecutablePath,
  macosDesktopRuntimeEntries,
  registryToolPaths,
  requireElectronRuntime,
  terminalEmptyAssetDirectories,
  type VerifiedTerminalRuntimeBundle,
  verifyEmbeddedRuntimeBundle,
  windowsDesktopRuntimeEntries,
} from '../../apps/service/src/runtime-assets';
import { parseSqliteReleaseIdentity } from '../../apps/service/src/sqlite-release-assets';
import { buildWebAssets } from '../../apps/web/build-assets';
import { buildNodeSqliteEngine } from '../../packages/agent/scripts/build-node-sqlite';
import { agentBundledDependencies } from '../../packages/agent/scripts/bundled-dependencies';
import { desktopModuleSpecifier } from '../../packages/agent/scripts/desktop-bundling';
import { acquireArtifactAccess } from '../../packages/agent/src/artifact-access';
import { acquireFileLock } from '../../packages/agent/src/platform/locks';
import { retainWindowsArtifactScope } from '../../packages/agent/src/platform/windows-artifact-scope';
import type { WindowsInstallationInventoryEntry } from '../../packages/agent/src/platform/windows-installation-removal';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../packages/agent/src/platform/windows-path-security';
import {
  parseWorktreeAssetManifest,
  worktreeAssetFiles,
} from '../../packages/agent/src/tools/git-worktree/asset-manifest';
import { aiBundledDependencies } from '../../packages/ai/bundled-dependencies';
import { desktopBundledDependencies } from '../../packages/ui/scripts/bundled-dependencies';
import { tuiBundledDependencies } from '../../packages/ui/scripts/tui-bundled-dependencies';
import { developmentElectronExecutable } from '../development/node-runtime';
import { initializeDesktopBuildEnvironment } from '../development/windows-desktop-environment';
import {
  buildWindowsTerminalLauncher,
  compileWindowsVerifier,
  copyWindowsSystemExecutable,
} from './build-windows-terminal-launcher';
import { assertCLIRegistrationRuntime, lockTerminalSelection } from './cli-registration';
import {
  buildDesktopRuntime,
  buildDesktopWorkspace,
  desktopModuleMap,
  desktopUndiciLinkProbe,
} from './desktop-runtime';
import { type MacosTerminalSigning, signMacosTerminalCode } from './macos-dmg/terminal-signing';
import { installRegistryRuntimeAssets, registryRuntimeCache } from './registry-runtime';
import { buildTerminalSqliteEngine } from './sqlite-engine';
import { copyTerminalDependencies, terminalBundledNotices } from './terminal-dependencies';
import { rejectBundleOutput } from './terminal-paths';
import { buildWindowsBootstrapScript, copyWindowsBootstrapFfi } from './windows-electron-bootstrap';
import {
  ensureInstalledWindowsElectron,
  stageInstalledWindowsInput,
} from './windows-installed-inputs';
import { retainWindowsNativeScratchRemoval } from './windows-native-scratch';
import {
  installWindowsTerminalBundle,
  rollbackWindowsTerminalBundle,
  uninstallWindowsTerminalBundle,
} from './windows-terminal-install';
import {
  windowsNativeVerifierChecksumPath,
  windowsTerminalVerifierPath,
} from './windows-verifier-assets';

export { verifyTerminalBundle };

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const workspaces = [
  'packages/trajectory',
  'packages/trace-extension-sdk',
  'packages/ai',
  'packages/agent',
  'packages/client',
  'packages/plugins',
  'packages/i18n',
  'packages/ui',
  'apps/service',
  'apps/cli',
];
type Package = {
  name: string;
  version: string;
  exports: Record<string, string>;
  scripts: { build: string };
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};
function error(code: string): never {
  throw Error(`terminal_${code}`);
}
function ownedDirectory(path: string) {
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(path) !== path ||
    (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) ||
    (process.getuid && stat.uid !== process.getuid())
  )
    error('directory_unsafe');
  if (process.platform === 'win32') {
    const scope = retainWindowsArtifactScope(path);
    scope.verify();
    scope.release();
  }
}
async function run(
  executable: string,
  args: string[],
  cwd: string,
  electron = false,
): Promise<string> {
  const child = Bun.spawn([executable, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      LANG: 'en_US.UTF-8',
      ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      // The Service disclosure helper compiles C++ in this otherwise isolated child.
      ...(args[0] === 'scripts/build-desktop-assets.ts'
        ? initializeDesktopBuildEnvironment({ env: { ...process.env } })
        : {}),
      // An isolated application HOME must not silently select a fresh compiler
      // installation. Retain only the caller's explicit Rust cache locations.
      ...(process.env.CARGO_HOME ? { CARGO_HOME: process.env.CARGO_HOME } : {}),
      ...(process.env.RUSTUP_HOME ? { RUSTUP_HOME: process.env.RUSTUP_HOME } : {}),
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exit, output, diagnostic] = await Promise.allSettled([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exit.status === 'rejected')
    throw new AggregateError([exit.reason], 'terminal_build_close_unconfirmed');
  if (output.status === 'rejected') throw output.reason;
  if (diagnostic.status === 'rejected') throw diagnostic.reason;
  const code = exit.value,
    stdout = output.value,
    stderr = diagnostic.value;
  if (code !== 0) throw Error(`terminal_build_failed:${args[0]}:${stderr.slice(-4000)}`);
  return stdout.trim();
}
function copyTree(source: string, destination: string) {
  const stat = lstatSync(source);
  if (stat.isSymbolicLink()) {
    symlinkSync(readlinkSync(source), destination);
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(destination, { recursive: true, mode: 0o700 });
    for (const entry of readdirSync(source).sort())
      copyTree(join(source, entry), join(destination, entry));
  } else if (stat.isFile()) {
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    copyFileSync(source, destination);
    chmodSync(destination, stat.mode & 0o111 ? 0o755 : 0o644);
  } else error('file_unsupported');
}
function verifyBundledDependencies(root: string, names: readonly string[]): void {
  if (!names.length) return;
  const scanner = new Bun.Transpiler({ loader: 'js' });
  const walk = (path: string) => {
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (stat.isFile() && path.endsWith('.js')) {
      for (const item of scanner.scanImports(readFileSync(path)))
        if (names.some((name) => item.path === name || item.path.startsWith(`${name}/`)))
          error(`bundled_dependency_external:${relative(root, path)}:${item.path}`);
    }
  };
  walk(root);
}
function syncTree(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) for (const name of readdirSync(path)) syncTree(join(path, name));
  const fd = openSync(path, constants.O_RDONLY | (stat.isDirectory() ? constants.O_DIRECTORY : 0));
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function createInstallDirectory(path: string): void {
  if (existsSync(path)) return;
  createInstallDirectory(dirname(path));
  mkdirSync(path, { mode: 0o700 });
  syncDirectory(dirname(path));
}
async function inventory(root: string) {
  const files: { path: string; size: number; sha256: string; mode: 420 | 493 }[] = [],
    links: TerminalBundleManifest['links'][number][] = [],
    electronDirectories: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name),
        item = relative(root, path).split(sep).join('/'),
        stat = lstatSync(path);
      if (stat.isSymbolicLink()) links.push({ path: item, target: readlinkSync(path) });
      else if (stat.isDirectory()) {
        if (item.startsWith('electron/') && readdirSync(path).length === 0)
          electronDirectories.push(item);
        else walk(path);
      } else if (stat.isFile()) {
        const mode =
          process.platform === 'win32'
            ? path.endsWith('.exe')
              ? 493
              : 420
            : stat.mode & 0o111
              ? 493
              : 420;
        // Windows admission uses the original native owner/DACL, not POSIX mode
        // bits. Rewriting unchanged attributes here adds no permission evidence.
        if (process.platform !== 'win32') chmodSync(path, mode);
        if (process.platform === 'win32')
          files.push({ path: item, size: stat.size, sha256: '', mode });
        else {
          const bytes = readFileSync(path);
          files.push({ path: item, size: bytes.length, sha256: sha(bytes), mode });
        }
      } else error('file_unsupported');
    }
  };
  walk(root);
  if (process.platform === 'win32') {
    // Bound both cold-file reads and memory. Every file is hashed from this
    // candidate; the complete native permission/identity verifier still follows.
    let next = 0;
    const closeFailures: unknown[] = [];
    const reads = await Promise.allSettled(
      Array.from({ length: Math.min(8, files.length) }, async () => {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        for (;;) {
          if (closeFailures.length) return;
          const file = files[next++];
          if (!file) return;
          const handle = await open(join(root, file.path), 'r');
          try {
            const hash = createHash('sha256');
            let total = 0;
            for (;;) {
              const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
              if (!bytesRead) break;
              total += bytesRead;
              if (total > file.size) error('file_changed');
              hash.update(buffer.subarray(0, bytesRead));
            }
            if (total !== file.size) error('file_changed');
            file.sha256 = hash.digest('hex');
          } finally {
            try {
              await handle.close();
            } catch (cause) {
              closeFailures.push(cause);
            }
          }
        }
      }),
    );
    // Wait for every original reader to close before the builder may remove a
    // failed candidate. A rejected read must never race the cleanup operation.
    if (closeFailures.length)
      throw new AggregateError(
        [
          ...reads.flatMap((read) => (read.status === 'rejected' ? [read.reason] : [])),
          ...closeFailures,
        ],
        'terminal_inventory_close_unconfirmed',
      );
    const failed = reads.find((read) => read.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }
  return {
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    links: links.sort((a, b) => a.path.localeCompare(b.path)),
    electronDirectories: electronDirectories.sort(),
  };
}
interface BuildTerminalBundleInput {
  destination: string;
  repositoryRoot?: string;
  bunExecutable?: string;
  electronDist?: string;
  useInstalledElectron?: true;
  sqliteLibrary?: string;
  macosSigning?: MacosTerminalSigning;
  /** Fixed test composition, baked before fingerprinting; production callers leave this absent. */
  processHostFixture?: 'native-mcp-loopback' | 'native-extension-reference';
  /** Public certificate only, embedded in that fixture and therefore in the candidate digest. */
  processHostFixtureCertificate?: string;
}

export function installedElectronDist(repository: string): string {
  const executable = developmentElectronExecutable(repository);
  return process.platform === 'darwin' ? resolve(executable, '../../../..') : dirname(executable);
}

async function measureElectron(executable: string, cwd: string): Promise<ElectronRuntimeIdentity> {
  const identity: unknown = JSON.parse(
    await run(
      executable,
      [
        '-e',
        `if(process.versions.bun || !process.versions.electron) process.exit(1); process.stdout.write(JSON.stringify({version:process.versions.electron,nodeVersion:process.versions.node}));`,
      ],
      cwd,
      true,
    ),
  );
  return identity as ElectronRuntimeIdentity;
}
/** Build a closed, relocatable runtime from the locked installed dependencies. */
export function buildTerminalBundle(
  input: BuildTerminalBundleInput & { desktopOnly: true },
): Promise<VerifiedTerminalRuntimeBundle<DesktopRuntimeManifest>>;
export function buildTerminalBundle(
  input: BuildTerminalBundleInput,
): Promise<VerifiedTerminalBundle>;
export async function buildTerminalBundle(
  input: BuildTerminalBundleInput & { desktopOnly?: true },
): Promise<VerifiedTerminalRuntimeBundle<EmbeddedRuntimeManifest>> {
  const desktop = input.desktopOnly === true;
  const macos = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch);
  const windowsX64 = process.platform === 'win32' && process.arch === 'x64';
  if (
    desktop &&
    ((!windowsX64 && !macos) ||
      (macos && process.arch === 'x64' && !input.electronDist) ||
      input.processHostFixture !== undefined ||
      input.sqliteLibrary !== undefined)
  )
    error('desktop_runtime_inputs_invalid');
  if (input.macosSigning && (!macos || process.arch !== 'arm64'))
    error('macos_signing_requires_macos_arm64');
  const repository = realpathSync(input.repositoryRoot ?? resolve(import.meta.dir, '../..'));
  if (
    input.processHostFixture !== undefined &&
    !['native-mcp-loopback', 'native-extension-reference'].includes(input.processHostFixture)
  )
    error('process_fixture_invalid');
  if (
    input.processHostFixtureCertificate !== undefined &&
    (input.processHostFixture !== 'native-mcp-loopback' ||
      typeof input.processHostFixtureCertificate !== 'string' ||
      Buffer.byteLength(input.processHostFixtureCertificate) > 16384 ||
      !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(
        input.processHostFixtureCertificate,
      ))
  )
    error('process_fixture_certificate_invalid');
  const destination = resolve(input.destination);
  if (existsSync(destination)) error('destination_exists');
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const parent = realpathSync(dirname(destination));
  ownedDirectory(parent);
  if (input.useInstalledElectron && (desktop || input.electronDist !== undefined))
    error('installed_electron_inputs_invalid');
  if (windowsX64 && input.useInstalledElectron && !process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    const installed = await ensureInstalledWindowsElectron(repository, process.env);
    const scratch = join(parent, `.kite-terminal-inputs-${randomUUID()}`);
    const inventory: WindowsInstallationInventoryEntry[] = [];
    defaultWindowsPathSecurity()!.createDirectory(scratch, true);
    try {
      stageInstalledWindowsInput(installed, scratch, 'electron', inventory);
      return await buildTerminalBundle({
        ...input,
        useInstalledElectron: undefined,
        electronDist: join(scratch, 'electron'),
      });
    } finally {
      const removal = retainWindowsNativeScratchRemoval({ root: scratch, inventory });
      try {
        removal.remove();
      } finally {
        removal.release();
      }
    }
  }
  const runtime = realpathSync(input.bunExecutable ?? process.execPath);
  const bunVersion = await run(runtime, ['--version'], repository);
  if (bunVersion !== Bun.version) error('runtime_version_mismatch');
  const electronDist = input.useInstalledElectron
    ? installedElectronDist(repository)
    : input.electronDist && realpathSync(input.electronDist);
  const electronPath = electronExecutablePath(process.platform);
  const electronExecutable =
    electronDist && join(electronDist, electronPath.slice('electron/'.length));
  const electronRuntime = electronExecutable
    ? await measureElectron(electronExecutable, repository)
    : undefined;
  if (
    electronDist &&
    electronRuntime?.version !== readFileSync(join(electronDist, 'version'), 'utf8').trim()
  )
    error('runtime_version_mismatch');
  if (electronDist && input.sqliteLibrary) error('sqlite_library_runtime_unsupported');
  if (process.platform === 'win32') privateDirectory(destination);
  else mkdirSync(destination, { mode: 0o700 });
  try {
    const root = realpathSync(destination);
    const entries = desktop
      ? electronRuntime
        ? ({ runtime: electronPath, service: macosDesktopRuntimeEntries.service } as const)
        : macos
          ? macosDesktopRuntimeEntries
          : windowsDesktopRuntimeEntries
      : terminalBundleEntries(process.platform, !!electronRuntime);
    // A paired Windows Service otherwise boots the entire Service graph in each Worker.
    const separateWorkers =
      desktop && process.platform === 'win32' && !!electronRuntime && !input.processHostFixture;
    const excludedServiceSource = new Set([
      './src/daemon.ts',
      './src/daemon-main.ts',
      './src/development-web.ts',
    ]);
    const desktopWorkers = new Set([
      'src/storage/worker/build-assets.ts',
      'src/jobs/build-assets.ts',
      'src/mcp/build-assets.ts',
      'src/tools/browser/executor/build-assets.ts',
      'src/tools/git-worktree/build-assets.ts',
      'src/tools/documents/build-assets.ts',
      'src/tools/images/build-assets.ts',
      'src/tools/web-fetch/build-assets.ts',
    ]);
    const packages = workspaces
      .filter(
        (source) => !desktop || !['packages/i18n', 'packages/ui', 'apps/cli'].includes(source),
      )
      .map((source) => {
        const path = join(repository, source),
          manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as Package;
        const desktopService = desktop && manifest.name === '@kite-ai/service';
        const exports = Object.fromEntries(
          Object.entries(manifest.exports)
            .filter(([, path]) => !desktopService || !excludedServiceSource.has(path))
            .map(([key, path]) => {
              if (typeof path !== 'string') error('workspace_export_unsupported');
              const built = (
                manifest.name === '@kite-ai/cli' ? path : path.replace(/^\.\/src\//, './')
              ).replace(/\.tsx?$/, '.js');
              if (desktop && !built.startsWith('./')) error('workspace_export_unsupported');
              return [key, built];
            }),
        );
        return {
          name: manifest.name,
          source: path,
          destination: join(root, desktop ? 'code' : 'node_modules', manifest.name),
          manifest,
          exports,
          bundledDependencies:
            manifest.name === '@kite-ai/ui'
              ? [...desktopBundledDependencies, ...tuiBundledDependencies]
              : manifest.name === '@kite-ai/agent'
                ? agentBundledDependencies
                : manifest.name === '@kite-ai/ai'
                  ? aiBundledDependencies
                  : manifest.name === '@kite-ai/service'
                    ? serviceBundledDependencies
                    : manifest.name === '@kite-ai/cli'
                      ? cliBundledDependencies
                      : [],
        };
      });
    const desktopModules = desktop ? desktopModuleMap(packages, !!electronRuntime) : undefined;
    const buildWorkspace = async (item: (typeof packages)[number]) => {
      mkdirSync(item.destination, { recursive: true, mode: 0o700 });
      const desktopService = desktop && item.name === '@kite-ai/service';
      for (const segment of item.manifest.scripts.build.split(/\s*&&\s*/)) {
        const words = segment.trim().split(/\s+/);
        if (words.shift() !== 'bun') error('build_script_unsupported');
        const args = words
          .filter((word) => !desktopService || !excludedServiceSource.has(word))
          .map((word) =>
            word === 'dist' || word === './dist'
              ? item.destination
              : word.replace(/^--outdir=(?:\.\/)?dist(?=\/|$)/, `--outdir=${item.destination}`),
          );
        if (desktopModules && args[0] === 'build') {
          if (separateWorkers && desktopService && args.includes('./src/main.ts'))
            args.push('./src/desktop-event-worker.ts', './src/desktop-model-worker.ts');
          await buildDesktopWorkspace(item.source, args.slice(1), desktopModules);
        } else {
          if (desktop && item.name === '@kite-ai/agent' && desktopWorkers.has(args[0]!))
            args.push('--desktop');
          await run(runtime, args, item.source);
        }
      }
      verifyBundledDependencies(item.destination, item.bundledDependencies);
      if (item.name === '@kite-ai/agent') {
        const directory = join(item.destination, 'tools/git-worktree');
        const manifest = parseWorktreeAssetManifest(
          JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')),
        );
        if (!manifest?.desktopStartupGate) error('worktree_assets_invalid');
        for (const name of worktreeAssetFiles)
          if (sha(readFileSync(join(directory, name))) !== manifest.files[name])
            error('worktree_assets_invalid');
        const hooks = join(directory, 'empty-hooks');
        if (
          !lstatSync(hooks).isDirectory() ||
          lstatSync(hooks).isSymbolicLink() ||
          readdirSync(hooks).length
        )
          error('worktree_assets_invalid');
      }
      if (item.bundledDependencies.length) {
        const notices = terminalBundledNotices({
          repositoryRoot: repository,
          workspaceRoot: item.source,
          names: item.bundledDependencies,
        });
        writeFileSync(
          join(item.destination, 'BUNDLED-DEPENDENCIES.json'),
          JSON.stringify(
            {
              ...notices,
              packages: notices.packages.map((pkg) => ({
                ...pkg,
                notices: pkg.notices.map(({ text: _, ...notice }) => notice),
              })),
            },
            null,
            2,
          ),
        );
        writeFileSync(
          join(item.destination, 'THIRD_PARTY_BUNDLED.txt'),
          notices.packages
            .map(
              (pkg) =>
                `${pkg.name} ${pkg.version}\n${pkg.manifestText}\n${pkg.notices.map((notice) => `${notice.name}\n${notice.text}`).join('\n\n')}`,
            )
            .join('\n\n'),
        );
      }
      for (const path of Object.values(item.exports))
        if (!existsSync(join(item.destination, path))) error('workspace_export_missing');
      if (desktop) return;
      writeFileSync(
        join(item.destination, 'package.json'),
        JSON.stringify(
          {
            name: item.name,
            version: item.manifest.version,
            type: 'module',
            exports: item.exports,
            dependencies: item.manifest.dependencies
              ? Object.fromEntries(
                  Object.entries(item.manifest.dependencies).filter(
                    ([name]) => !item.bundledDependencies.includes(name),
                  ),
                )
              : undefined,
            peerDependencies: item.manifest.peerDependencies,
            optionalDependencies: item.manifest.optionalDependencies,
          },
          null,
          2,
        ) + '\n',
      );
    };
    // Each workspace reads source and writes its own output. Keep that package's
    // segments ordered, and wait for every original child before failure cleanup.
    let nextWorkspace = 0,
      buildFailed = false;
    const builds = await Promise.allSettled(
      Array.from({ length: process.platform === 'win32' ? 2 : 1 }, async () => {
        while (!buildFailed) {
          const item = packages[nextWorkspace++];
          if (!item) return;
          try {
            await buildWorkspace(item);
          } catch (cause) {
            buildFailed = true;
            throw cause;
          }
        }
      }),
    );
    const unconfirmed = builds.find(
      (build) =>
        build.status === 'rejected' &&
        build.reason instanceof AggregateError &&
        build.reason.message === 'terminal_build_close_unconfirmed',
    );
    if (unconfirmed?.status === 'rejected') throw unconfirmed.reason;
    const failed = builds.find((build) => build.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    // Standalone Service lifetimes outlive the launching CLI and retain the same candidate.
    for (const [entry, run] of [
      ['main', 'runServiceProcess'],
      ['daemon-main', 'runDaemonProcess'],
    ] as const) {
      if (desktop && entry === 'daemon-main') continue;
      const folder = dirname(join(root, entries.service));
      renameSync(join(folder, `${entry}.js`), join(folder, `${entry}-implementation.js`));
      const fixture = entry === 'main' ? input.processHostFixture : undefined;
      const fixtureEntry =
        fixture === 'native-mcp-loopback'
          ? 'main-native-mcp-fixture'
          : 'main-native-extension-fixture';
      if (fixture) {
        const built = await Bun.build({
          entrypoints: [
            join(
              repository,
              fixture === 'native-mcp-loopback'
                ? 'apps/service/test/native-mcp-process.fixture.ts'
                : 'tests/fixtures/unified-agent/native-extension-process.ts',
            ),
          ],
          target: electronRuntime ? 'node' : 'bun',
          packages: 'external',
          outdir: folder,
          naming: `${fixtureEntry}.js`,
          define: {
            __NATIVE_MCP_FIXTURE_CERTIFICATE__: JSON.stringify(
              input.processHostFixtureCertificate ?? '',
            ),
          },
          plugins: [
            {
              name: 'native-reference-default-process',
              setup(build) {
                build.onResolve({ filter: /^@kite-ai\/service\/main$/ }, () => ({
                  path: './main-implementation.js',
                  external: true,
                }));
              },
            },
          ],
        });
        if (!built.success)
          throw new AggregateError(built.logs, 'terminal_process_fixture_build_failed');
      }
      const workerOptions =
        separateWorkers && entry === 'main'
          ? "{desktopEventWorkerEntrypoint:new URL('./desktop-event-worker.js',import.meta.url),desktopWorkerEntrypoint:new URL('./desktop-model-worker.js',import.meta.url)}"
          : '';
      const artifactAccess = '@kite-ai/agent/artifact-access';
      writeFileSync(
        join(folder, `${entry}.js`),
        `import {resolve} from 'node:path';
import {acquireArtifactAccess} from '${desktop ? desktopModuleSpecifier(artifactAccess) : artifactAccess}';
import {${run}} from './${fixture ? fixtureEntry : `${entry}-implementation`}.js';
export {${run}};
if(import.meta.main){const lease=acquireArtifactAccess({root:resolve(import.meta.dirname,'../../..'),mode:'shared'});try{await ${run}(${workerOptions});}finally{lease.release();}}
`,
      );
    }
    if (desktopModules) {
      await buildDesktopRuntime(
        repository,
        root,
        packages.map((item) => item.destination),
        desktopModules,
        !!electronRuntime,
      );
      if (electronExecutable)
        await run(
          electronExecutable,
          ['--input-type=module', '-e', desktopUndiciLinkProbe],
          join(root, 'code'),
          true,
        );
    } else {
      copyTerminalDependencies({
        repositoryRoot: repository,
        destination: join(root, 'node_modules'),
        workspacePackages: packages,
        ...(process.platform === 'win32' ? { dependencyLayout: 'materialized' as const } : {}),
      });
    }
    if (electronDist && !desktop) {
      const target = join(root, 'electron');
      if (process.platform === 'win32') {
        const copy = (source: string, output: string) => {
          const info = lstatSync(source);
          if (info.isDirectory() && !info.isSymbolicLink()) {
            privateDirectory(output);
            for (const item of readdirSync(source)) copy(join(source, item), join(output, item));
          } else if (info.isFile() && info.nlink === 1) {
            if (/\.(?:exe|dll)$/iu.test(source))
              copyWindowsSystemExecutable(source, output, 'electron');
            else defaultWindowsPathSecurity()!.copyPrivateFile(source, output);
          } else error('windows_electron_bootstrap_path_invalid');
        };
        copy(electronDist, target);
        copyWindowsBootstrapFfi(target);
      } else copyTree(electronDist, target);
    } else if (!electronRuntime && process.platform === 'win32') {
      privateDirectory(join(root, 'runtime'));
      copyWindowsSystemExecutable(runtime, join(root, entries.runtime));
      defaultWindowsPathSecurity()!.writePrivateFile(
        join(root, 'runtime/windows-bunfig.toml'),
        Buffer.from('preload = []\n'),
      );
      defaultWindowsPathSecurity()!.writePrivateFile(
        join(root, 'runtime/windows-tsconfig.json'),
        Buffer.from('{"compilerOptions":{"paths":{}}}\n'),
      );
    } else if (!electronRuntime) {
      mkdirSync(join(root, 'runtime'), { mode: 0o700 });
      copyFileSync(runtime, join(root, entries.runtime));
    }
    const executable =
      desktop && electronExecutable ? electronExecutable : join(root, entries.runtime);
    if (!electronRuntime) chmodSync(executable, 0o755);
    if (input.macosSigning) {
      const agent = join(root, desktop ? 'code' : 'node_modules', '@kite-ai/agent');
      signMacosTerminalCode(
        root,
        electronRuntime ? undefined : executable,
        agent,
        input.macosSigning,
      );
    }
    const sqlite = electronRuntime
      ? await (async () => {
          const agentRoot = join(root, desktop ? 'code' : 'node_modules', '@kite-ai/agent');
          await buildNodeSqliteEngine(
            agentRoot,
            input.macosSigning ? (path) => input.macosSigning!.sign(path, 'code') : undefined,
          );
          const engineRoot = join(agentRoot, 'storage/node-engine');
          const manifest = readFileSync(join(engineRoot, 'engine-manifest.json'));
          const actual = JSON.parse(
            await run(
              executable,
              [
                '--input-type=module',
                '-e',
                `import {initializeDefaultSqliteEngine} from ${JSON.stringify(pathToFileURL(join(agentRoot, 'sqlite-engine.js')).href)};
const {version,sourceId}=initializeDefaultSqliteEngine();process.stdout.write(JSON.stringify({version,sourceId}));`,
              ],
              root,
              true,
            ),
          );
          const measured = parseSqliteReleaseIdentity({
            driver: 'sqlite3',
            linkage: 'dynamic',
            ...actual,
          });
          return { ...measured, manifestSha256: sha(manifest) } as const;
        })()
      : await buildTerminalSqliteEngine({
          root,
          executable,
          ...(desktop ? { desktopOnly: true as const } : {}),
          ...(input.sqliteLibrary ? { library: input.sqliteLibrary } : {}),
          ...(input.macosSigning ? { macosSigning: input.macosSigning } : {}),
        });
    if (!desktop) {
      mkdirSync(join(root, 'entrypoints'), { mode: 0o700 });
      for (const name of ['cli', 'tui']) {
        const build = await Bun.build({
          entrypoints: [join(repository, `scripts/release/entrypoints/terminal-${name}.ts`)],
          target: electronRuntime ? 'node' : 'bun',
          packages: 'external',
          outdir: join(root, 'entrypoints'),
          naming: `${name}.js`,
        });
        if (!build.success)
          throw new AggregateError(build.logs, 'terminal_entrypoint_build_failed');
      }
      for (const name of ['standard-cli', 'standard-tui', 'native-cli', 'native-tui']) {
        const build = await Bun.build({
          entrypoints: [join(repository, `scripts/release/entrypoints/${name}.ts`)],
          target: electronRuntime ? 'node' : 'bun',
          packages: 'external',
          outdir: join(root, 'entrypoints'),
          naming: `${name}.js`,
        });
        if (!build.success)
          throw new AggregateError(build.logs, 'terminal_entrypoint_build_failed');
        if (electronRuntime && process.platform !== 'win32')
          writeFileSync(
            join(root, `entrypoints/launch-${name}.sh`),
            terminalElectronLauncher(name, electronPath),
            { mode: 0o755 },
          );
      }
      if (process.platform === 'win32') {
        const folder = join(root, 'windows-frontdoor');
        privateDirectory(folder);
        if (electronRuntime) {
          const verifier = await buildWindowsBootstrapScript(
            join(repository, 'scripts/release/entrypoints/windows-terminal-verifier.ts'),
            join(folder, 'terminal-verifier.mjs'),
          );
          const launchers = await buildWindowsTerminalLauncher({
            outdir: join(root, `.windows-launcher-${randomUUID()}`),
            electronRoot: join(root, 'electron'),
            verifierPath: verifier.path,
            verifierSha256: verifier.sha256,
            verifierSize: verifier.size,
          });
          for (const name of launchers.launchers)
            defaultWindowsPathSecurity()!.copyPrivateFile(
              join(launchers.root, name),
              join(folder, name),
            );
          rmSync(launchers.root, { recursive: true, force: false });
        } else {
          const verifierPath = join(root, windowsTerminalVerifierPath);
          const compileRoot = join(root, `.windows-verifier-${randomUUID()}`);
          privateDirectory(compileRoot);
          const compiledPath = join(compileRoot, 'terminal-verifier.exe');
          await compileWindowsVerifier({
            runtime: join(root, entries.runtime),
            entrypoint: join(repository, 'scripts/release/entrypoints/windows-verifier-main.ts'),
            outfile: compiledPath,
          });
          copyWindowsSystemExecutable(compiledPath, verifierPath);
          rmSync(compileRoot, { recursive: true, force: false });
          const bytes = readFileSync(verifierPath);
          const verifierSha256 = sha(bytes);
          defaultWindowsPathSecurity()!.writePrivateFile(
            join(root, windowsNativeVerifierChecksumPath),
            Buffer.from(`${verifierSha256}\n`),
          );
          const launchers = await buildWindowsTerminalLauncher({
            outdir: join(root, `.windows-launcher-${randomUUID()}`),
            verifierPath,
            verifierSha256,
            verifierSize: bytes.length,
          });
          for (const name of launchers.launchers)
            defaultWindowsPathSecurity()!.copyPrivateFile(
              join(launchers.root, name),
              join(folder, name),
            );
          rmSync(launchers.root, { recursive: true, force: false });
        }
      }
      const { assets, manifest: webManifest } = await buildWebAssets(repository);
      mkdirSync(join(root, 'web'), { mode: 0o700 });
      for (const [path, asset] of assets)
        writeFileSync(join(root, 'web', path.slice(1)), asset.content);
      writeFileSync(join(root, 'web/manifest.json'), JSON.stringify(webManifest, null, 2));
    }
    if (existsSync(join(repository, 'LICENSE')))
      copyFileSync(join(repository, 'LICENSE'), join(root, 'LICENSE'));
    await installRegistryRuntimeAssets({
      root,
      cache: registryRuntimeCache(repository),
      ...(input.macosSigning ? { sign: (path) => input.macosSigning!.sign(path, 'code') } : {}),
    });
    if (desktop && process.platform === 'win32') {
      const result = await run(
        join(root, registryToolPaths(process.platform).node),
        [
          '--input-type=module',
          '-e',
          [
            "import { startVerifiedContextProjection } from './main-implementation.js';",
            ...(separateWorkers
              ? ["import './desktop-event-worker.js';", "import './desktop-model-worker.js';"]
              : []),
            "const close = await startVerifiedContextProjection(); await close(); console.log('context_worker_verified');",
          ].join('\n'),
        ],
        dirname(join(root, entries.service)),
      ).catch((cause) => {
        throw Error('desktop_context_worker_failed', { cause });
      });
      if (result !== 'context_worker_verified') throw Error('desktop_context_worker_unverified');
    }
    const source = {
      commit: await run('git', ['rev-parse', 'HEAD'], repository),
      dirty: !!(await run('git', ['status', '--porcelain'], repository)),
    };
    const productVersion = (
      JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')) as { version: string }
    ).version;
    const { electronDirectories, ...files } = await inventory(root);
    const manifest = {
      version: 1 as const,
      apiMajor: 1 as const,
      target: { platform: process.platform, arch: process.arch },
      ...(electronRuntime ? { electronRuntime, electronDirectories } : { bunVersion }),
      sqlite,
      productVersion,
      source,
      entries,
      ...files,
    };
    if (terminalEmptyAssetDirectories(manifest).length !== electronDirectories.length + 1)
      error('worktree_assets_invalid');
    writeFileSync(join(root, 'terminal-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o644,
    });
    if (desktop) return verifyEmbeddedRuntimeBundle(root);
    const verified = verifyTerminalBundle(root);
    if (electronRuntime) {
      const { verifyRuntimeDependencies } = await import('../runtime-dependencies');
      await verifyRuntimeDependencies({
        executable,
        agent: join(root, 'node_modules/@kite-ai/agent'),
      });
    }
    return verified;
  } catch (cause) {
    if (
      !(
        cause instanceof AggregateError &&
        ['terminal_inventory_close_unconfirmed', 'terminal_build_close_unconfirmed'].includes(
          cause.message,
        )
      )
    )
      rmSync(destination, { recursive: true, force: true });
    throw cause;
  }
}

const markerName = '.kite-terminal-install.json';
const candidatePattern = /^[a-f0-9]{64}$/;
function durable(path: string, contents: string, mode = 0o600) {
  const temporary = join(dirname(path), `.publish-${randomUUID()}`);
  try {
    const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}
function installed(root: string) {
  ownedDirectory(root);
  privateRegular(join(root, markerName));
  const value = JSON.parse(readFileSync(join(root, markerName), 'utf8')) as Record<string, unknown>;
  if (
    Object.keys(value).sort().join(',') !== 'root,version' ||
    value.version !== 1 ||
    value.root !== root
  )
    error('install_identity_mismatch');
}
function privateRegular(path: string) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    (stat.mode & 0o022) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    error('install_file_unsafe');
}
function active(root: string): { current: string; previous: string | null } | undefined {
  const path = join(root, 'active');
  if (!existsSync(path)) return undefined;
  privateRegular(path);
  const bytes = readFileSync(path, 'utf8'),
    lines = bytes.split('\n');
  if (
    lines.length !== 3 ||
    lines[2] !== '' ||
    !candidatePattern.test(lines[0]!) ||
    (lines[1] !== '' && !candidatePattern.test(lines[1]!))
  )
    error('active_invalid');
  return { current: lines[0]!, previous: lines[1] || null };
}
function terminalElectronLauncher(name: string, executable: string): string {
  const owner = name.startsWith('native-') ? '$root/..' : '$root';
  return `#!/bin/sh\nset -eu\nunset NODE_PATH NODE_OPTIONS BUN_OPTIONS\nroot=$(CDPATH= cd -P -- "\${0%/*}/.." && pwd)\nexport ELECTRON_RUN_AS_NODE=1\nexec "${owner}/${executable}" "$root/entrypoints/${name}.js" "$@"\n`;
}

function legacyLauncher(name: 'cli' | 'tui') {
  return `#!/bin/sh\nset -eu\nunset NODE_PATH NODE_OPTIONS BUN_OPTIONS ELECTRON_RUN_AS_NODE\nroot=$(CDPATH= cd -P -- "\${0%/*}/.." && pwd)\nIFS= read -r candidate < "$root/active"\ncase "$candidate" in ''|*[!0-9a-f]*) echo terminal_active_invalid >&2; exit 1;; esac\n[ "\${#candidate}" -eq 64 ] || exit 1\nexec "$root/releases/$candidate/runtime/bun" "$root/releases/$candidate/entrypoints/standard-${name}.js" "$@"\n`;
}
function transitionalLauncher(name: 'cli' | 'tui') {
  return legacyLauncher(name).replace(
    `exec "$root/releases/$candidate/runtime/bun"`,
    `launch="$root/releases/$candidate/entrypoints/launch-standard-${name}.sh"\nif [ -x "$launch" ]; then exec "$launch" "$@"; fi\nexec "$root/releases/$candidate/runtime/bun"`,
  );
}
function launcher(name: 'cli' | 'tui') {
  return legacyLauncher(name).replace(
    `exec "$root/releases/$candidate/runtime/bun" "$root/releases/$candidate/entrypoints/standard-${name}.js" "$@"`,
    `launch="$root/releases/$candidate/entrypoints/launch-standard-${name}.sh"\n[ -x "$launch" ] || { echo electron_node_runtime_required >&2; exit 1; }\nexec "$launch" "$@"`,
  );
}
export interface InstalledTerminalBundle {
  root: string;
  candidateId: string;
  releaseRoot: string;
  previousCandidateId: string | null;
}
/** Separate immutable candidate publication; no application data path is accepted by this owner. */
export function installTerminalBundle(input: {
  bundleRoot: string;
  prefix: string;
}): InstalledTerminalBundle {
  if (process.platform === 'win32') return installWindowsTerminalBundle(input);
  if (!['darwin'].includes(process.platform)) error('install_platform_unsupported');
  const bundle = verifyTerminalBundle(input.bundleRoot),
    requested = resolve(input.prefix);
  requireElectronRuntime(bundle.manifest);
  rejectBundleOutput(bundle.root, requested);
  createInstallDirectory(requested);
  const root = realpathSync(requested);
  if (root !== requested) error('directory_unsafe');
  ownedDirectory(root);
  const selection = lockTerminalSelection(root);
  let stage: string | undefined;
  try {
    if (existsSync(join(root, markerName))) installed(root);
    else {
      if (readdirSync(root).some((name) => name !== '.install.lock')) error('install_not_empty');
      durable(join(root, markerName), JSON.stringify({ version: 1, root }) + '\n');
    }
    if (selection.native) assertCLIRegistrationRuntime(bundle.manifest, selection.native);
    const previous = active(root);
    mkdirSync(join(root, 'releases'), { mode: 0o700, recursive: true });
    ownedDirectory(join(root, 'releases'));
    const releaseRoot = join(root, 'releases', bundle.candidateId);
    if (!existsSync(releaseRoot)) {
      stage = join(root, 'releases', `.stage-${randomUUID()}`);
      copyTree(bundle.root, stage);
      if (verifyTerminalBundle(stage).digest !== bundle.digest) error('candidate_changed');
      syncTree(stage);
      renameSync(stage, releaseRoot);
      stage = undefined;
      syncDirectory(join(root, 'releases'));
    }
    ownedDirectory(releaseRoot);
    if (verifyTerminalBundle(releaseRoot).digest !== bundle.digest) error('candidate_changed');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true, mode: 0o700 });
    ownedDirectory(bin);
    for (const [file, name] of [
      ['kite', 'cli'],
      ['kite-tui', 'tui'],
    ] as const) {
      const path = join(bin, file),
        body = launcher(name);
      if (
        existsSync(path) &&
        (!lstatSync(path).isFile() ||
          lstatSync(path).isSymbolicLink() ||
          ![body, transitionalLauncher(name), legacyLauncher(name)].includes(
            readFileSync(path, 'utf8'),
          ) ||
          (lstatSync(path).mode & 0o777) !== 0o755)
      )
        error('launcher_changed');
      if (!existsSync(path) || readFileSync(path, 'utf8') !== body) durable(path, body, 0o755);
    }
    const previousCandidateId =
      previous?.current === bundle.candidateId ? previous.previous : (previous?.current ?? null);
    durable(join(root, 'active'), `${bundle.candidateId}\n${previousCandidateId ?? ''}\n`);
    return { root, candidateId: bundle.candidateId, releaseRoot, previousCandidateId };
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
    selection.release();
  }
}
export function rollbackTerminalBundle(prefix: string): InstalledTerminalBundle {
  if (process.platform === 'win32') return rollbackWindowsTerminalBundle(prefix);
  const root = resolve(prefix);
  installed(root);
  const owner = lockTerminalSelection(root);
  try {
    const selection = active(root);
    if (!selection?.previous) error('previous_unavailable');
    const releaseRoot = join(root, 'releases', selection.previous);
    ownedDirectory(releaseRoot);
    const bundle = verifyTerminalBundle(releaseRoot);
    if (bundle.digest !== selection.previous) error('candidate_changed');
    requireElectronRuntime(bundle.manifest);
    if (owner.native) assertCLIRegistrationRuntime(bundle.manifest, owner.native);
    durable(join(root, 'active'), `${selection.previous}\n${selection.current}\n`);
    return {
      root,
      candidateId: selection.previous,
      releaseRoot,
      previousCandidateId: selection.current,
    };
  } finally {
    owner.release();
  }
}
/** Uninstall refuses any live candidate use, then removes only this managed artifact root. */
export function uninstallTerminalBundle(prefix: string) {
  if (process.platform === 'win32') return uninstallWindowsTerminalBundle(prefix);
  const root = resolve(prefix);
  installed(root);
  const lock = acquireFileLock(join(root, '.install.lock'), 'exclusive'),
    uses: ReturnType<typeof acquireArtifactAccess>[] = [];
  let removed: string | undefined;
  try {
    readCLIRegistration(root);
    const selection = active(root);
    if (!selection) error('active_invalid');
    const bin = join(root, 'bin');
    ownedDirectory(bin);
    if (readdirSync(bin).sort().join(',') !== 'kite,kite-tui') error('install_unknown_entry');
    for (const [file, name] of [
      ['kite', 'cli'],
      ['kite-tui', 'tui'],
    ] as const) {
      const path = join(bin, file);
      privateRegular(path);
      if (
        ![launcher(name), transitionalLauncher(name), legacyLauncher(name)].includes(
          readFileSync(path, 'utf8'),
        ) ||
        (lstatSync(path).mode & 0o777) !== 0o755
      )
        error('launcher_changed');
    }
    ownedDirectory(join(root, 'releases'));
    const entries = readdirSync(join(root, 'releases'));
    const candidates = new Set(entries.filter((name) => candidatePattern.test(name)));
    if (
      !candidates.has(selection.current) ||
      (selection.previous && !candidates.has(selection.previous))
    )
      error('active_invalid');
    for (const name of entries) {
      if (/^\.use-[a-f0-9]{64}\.lock$/.test(name)) {
        if (!candidates.has(name.slice(5, -5))) error('install_unknown_entry');
        const path = join(root, 'releases', name);
        privateRegular(path);
        if ((lstatSync(path).mode & 0o777) !== 0o600 || lstatSync(path).size !== 0)
          error('install_file_unsafe');
        continue;
      }
      if (!candidatePattern.test(name)) error('install_unknown_entry');
      const candidate = join(root, 'releases', name);
      uses.push(acquireArtifactAccess({ root: candidate, mode: 'exclusive' }));
      if (verifyTerminalBundle(candidate).digest !== name) error('candidate_changed');
    }
    if (
      readdirSync(root).some(
        (name) =>
          ![
            'releases',
            'bin',
            'active',
            markerName,
            '.install.lock',
            CLI_REGISTRATION_FILE,
          ].includes(name),
      )
    )
      error('install_unknown_entry');
    removed = join(dirname(root), `.terminal-uninstall-${randomUUID()}`);
    renameSync(root, removed);
    syncDirectory(dirname(root));
  } finally {
    for (const use of uses.reverse()) use.release();
    lock.release();
  }
  if (removed) {
    rmSync(removed, { recursive: true, force: false });
    syncDirectory(dirname(root));
  }
}
