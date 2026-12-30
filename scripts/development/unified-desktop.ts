import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { releaseErrorCode } from '../release/release-arguments';
import { desktopOfficeRoots, officeChange, rebuildOfficePreviews } from './desktop-office-reload';
import { confirmInTerminal } from './development-profile-permissions';
import { selectDevelopmentServiceArtifact } from './development-service-artifact';
import { initializeDesktopBuildEnvironment } from './windows-desktop-environment';
import { ensureWindowsElectronPermissions } from './windows-electron-permissions';

const repositoryRoot = resolve(import.meta.dir, '../..');
const help = `Kite desktop development
  npm run desktop:dev
  npm run desktop:dev -- --data-root /absolute/test-directory
  npm run desktop:dev -- --help
Uses local Service sources, built workspace assets, and installed Electron.
UI changes use Vite HMR; Service source changes rebuild and restart the paired Service.
Development data stays in ~/.kite-code/development unless --data-root is set.
Incompatible development data can be backed up and replaced after interactive confirmation (default: No).
`;

function confirmDevelopmentProfileBackup(backup: string): Promise<boolean> {
  return confirmInTerminal(
    `[desktop:dev] The development Store is incompatible. Old history and attachments will stay in:\n${backup}\nGlobal model configuration is kept.\nBack up the old directory and start a fresh development profile? [y/N] `,
    'development_profile_confirmation_required',
  );
}

function needsDevelopmentWindowsPermissions(error: unknown): boolean {
  return (
    process.platform === 'win32' &&
    releaseErrorCode(error) === 'store_access_denied' &&
    error instanceof Error &&
    error.cause instanceof Error &&
    error.cause.message === 'windows_path_security_denied'
  );
}

function isSqliteCantOpen(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'SQLITE_CANTOPEN';
}

// The exclusive profile lease keeps other Kite readers and writers out while
// inspecting the header. Apple SQLite's readonly connection can use an existing
// WAL, but can fail to create the first empty WAL on a cold open (Bun #45171).
function prepareMissingDevelopmentWal(databasePath: string): boolean {
  const wal = `${databasePath}-wal`;
  if (
    lstatSync(wal, { throwIfNoEntry: false }) ||
    lstatSync(`${databasePath}-shm`, { throwIfNoEntry: false })
  )
    return false;
  const header = Buffer.alloc(20);
  const file = openSync(databasePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (readSync(file, header, 0, header.length, 0) !== header.length) return false;
  } finally {
    closeSync(file);
  }
  if (
    header.toString('latin1', 0, 16) !== 'SQLite format 3\0' ||
    header[18] !== 2 ||
    header[19] !== 2
  )
    return false;
  try {
    writeFileSync(wal, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  return true;
}

/** Development-only recovery; never migrate old authorization facts or delete user data. */
export async function prepareDevelopmentDesktopProfile(
  dataRoot: string,
  confirmBackup: (backup: string) => Promise<boolean> = confirmDevelopmentProfileBackup,
): Promise<string | undefined> {
  const options = { dataRoot, profile: 'development' };
  const { preflightSqliteStore, sqliteStorageAssets } = await import('@kite-ai/agent/sqlite');
  let coldWalFailure: Error | undefined;
  try {
    await preflightSqliteStore(options);
    return undefined;
  } catch (error) {
    const code = releaseErrorCode(error);
    if (
      process.platform === 'darwin' &&
      code === 'store_preflight_failed' &&
      error instanceof Error &&
      isSqliteCantOpen(error.cause)
    )
      coldWalFailure = error;
    else if (code !== 'store_incompatible') throw error;
  }
  // This repository-only host uses the original profile authority. Another client
  // must not be reading/writing the directory while it is moved out of service.
  const { acquireProfileAccess } = await import('../../packages/agent/src/platform/profile');
  const { preflightDatabase } = await import('../../packages/agent/src/storage/sqlite/connection');
  const access = acquireProfileAccess(options, 'exclusive');
  const { baseline } = sqliteStorageAssets();
  try {
    // A peer may have repaired/replaced the profile after the first check.
    try {
      try {
        preflightDatabase(access, baseline);
      } catch (error) {
        if (!coldWalFailure || !isSqliteCantOpen(error)) throw error;
        if (!prepareMissingDevelopmentWal(access.databasePath)) throw coldWalFailure;
        preflightDatabase(access, baseline);
      }
      return undefined;
    } catch (error) {
      // Missing legacy columns and malformed SQLite bytes also identify an
      // incompatible Store. Access/I/O, lock and cleanup failures must stop.
      if (
        releaseErrorCode(error) !== 'store_incompatible' &&
        !(
          error instanceof Error &&
          'code' in error &&
          ['SQLITE_ERROR', 'SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes(String(error.code))
        )
      )
        throw error;
    }
    const backup = join(access.dataRoot, `development-backup-${Date.now()}-${randomUUID()}`);
    if (!(await confirmBackup(backup))) throw Error('development_profile_reset_cancelled');
    try {
      if (existsSync(backup)) throw Error('development_profile_backup_exists');
      // Same-parent rename preserves the complete directory, sidecars and ACLs;
      // failure leaves the original profile in place and stops startup.
      renameSync(access.profilePath, backup);
    } catch (cause) {
      throw Error('development_profile_backup_failed', { cause });
    }
    return backup;
  } finally {
    access.lock.release();
  }
}

/** Create each application's private directory before Native verifies its permissions. */
export function createDevelopmentDesktopDirectory(root: string): string {
  const cache = join(root, '.cache');
  mkdirSync(cache, { recursive: true });
  if (process.platform !== 'win32') return mkdtempSync(join(cache, 'unified-desktop-'));
  const outdir = join(cache, `unified-desktop-${randomUUID()}`);
  privateDirectory(outdir);
  return outdir;
}

export function parseDesktopDevelopmentDataRoot(argv: readonly string[], home = homedir()): string {
  if (!argv.length) return join(home, '.kite-code');
  if (argv.length !== 2 || argv[0] !== '--data-root' || !argv[1] || !isAbsolute(argv[1]))
    throw Error('desktop_development_arguments_invalid');
  return resolve(argv[1]);
}

export async function runDevelopmentDesktop(
  input: {
    readonly argv?: readonly string[];
    readonly root?: string;
    readonly executable?: string;
    readonly spawnElectron?: (
      electron: string,
      outdir: string,
      env: NodeJS.ProcessEnv,
    ) => Bun.Subprocess<'pipe', 'pipe', 'inherit'>;
  } = {},
): Promise<number> {
  const argv = input.argv ?? process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--help') {
    process.stdout.write(help);
    return 0;
  }
  const dataRoot = parseDesktopDevelopmentDataRoot(argv);
  const startedAt = performance.now();
  const reportTiming = (step: string, since: number) =>
    process.stdout.write(
      `[desktop:dev] ${step} (${((performance.now() - since) / 1000).toFixed(2)}s).\n`,
    );
  const root = input.root ?? repositoryRoot;
  const artifact =
    input.executable === undefined
      ? undefined
      : selectDevelopmentServiceArtifact(root, input.executable);
  const profile = {
    dataRoot,
    profile: 'development',
  };
  const prepareProfile = async () => {
    const backup = await prepareDevelopmentDesktopProfile(profile.dataRoot);
    if (backup)
      process.stdout.write(
        `[desktop:dev] Incompatible development data preserved at ${backup}; starting a fresh development profile.\n`,
      );
  };
  let repairWindowsPermissions = false;
  try {
    await prepareProfile();
  } catch (error) {
    if (!needsDevelopmentWindowsPermissions(error)) throw error;
    repairWindowsPermissions = true;
  }
  let electron: string, electronPackageDirectory: string;
  try {
    const require = createRequire(join(root, 'apps/desktop/package.json'));
    const installed: unknown = require('electron');
    if (typeof installed !== 'string') throw Error('development_electron_asset_unavailable');
    electron = realpathSync(installed);
    if (!lstatSync(electron).isFile()) throw Error('development_electron_asset_unavailable');
    electronPackageDirectory = dirname(realpathSync(require.resolve('electron/package.json')));
  } catch {
    throw Error('development_electron_asset_unavailable');
  }
  const permissions = ensureWindowsElectronPermissions({
    executable: electron,
    packageDirectory: electronPackageDirectory,
  });
  if (permissions.repaired)
    process.stdout.write(
      `[desktop:dev] Electron sandbox permissions repaired (${permissions.repaired} entries).\n`,
    );
  initializeDesktopBuildEnvironment();
  const { buildNativeDesktop } = await import('../../apps/desktop/scripts/build-native');
  const {
    buildDevelopmentService,
    developmentSourceSha256,
    developmentServiceSourceRoots,
    startDesktopRenderer,
    startDevelopmentServiceWatcher,
    isDevelopmentServiceSourceEvent,
    createDesktopReloadQueue,
    createDesktopReloadChannel,
    startDesktopControl,
  } = await import('./desktop-reload');
  const outdir = createDevelopmentDesktopDirectory(root);
  let child: Pick<Bun.Subprocess, 'exited' | 'kill'> | undefined;
  let requested: number | undefined;
  let control: Awaited<ReturnType<typeof startDesktopControl>> | undefined;
  const watchAbort = new AbortController();
  const stopDesktop = () => {
    if (watchAbort.signal.aborted) return;
    watchAbort.abort();
    control?.stop();
    if (!child) return;
    // Main has four seconds to drain. Its own timer cannot run if its event loop stalls.
    const electron = child;
    const deadline = setTimeout(() => {
      electron.kill('SIGKILL');
      process.stderr.write('[desktop:dev] Electron did not exit within 5s; forced shutdown.\n');
    }, 5000);
    void electron.exited.then(() => clearTimeout(deadline));
  };
  const terminate = (code: number) => {
    requested ??= code;
    stopDesktop();
  };
  const interrupt = () => terminate(130);
  const stop = () => terminate(143);
  const hangup = () => terminate(129);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', stop);
  if (process.platform !== 'win32') process.on('SIGHUP', hangup);
  let renderer: Awaited<ReturnType<typeof startDesktopRenderer>> | undefined;
  let reloadQueue: ReturnType<typeof createDesktopReloadQueue> | undefined;
  let officeQueue: ReturnType<typeof createDesktopReloadQueue> | undefined;
  let officeChanged = false;
  let channel: ReturnType<typeof createDesktopReloadChannel> | undefined;
  let sourceWatcher: Awaited<ReturnType<typeof startDevelopmentServiceWatcher>> | undefined;
  let watchError: Error | undefined;
  let sourceChanged = false;
  let sourceRevision = 0;
  async function closeDesktop() {
    stopDesktop();
    // One failed close must not skip the other owners or race removal of their files.
    const cleanup = await Promise.allSettled([
      sourceWatcher?.close(),
      officeQueue?.close(),
      reloadQueue?.close(),
      renderer?.close(),
      control?.close(),
      child?.exited,
      channel?.read,
    ]);
    for (const result of cleanup) if (result.status === 'rejected') throw result.reason;
    rmSync(outdir, { recursive: true, force: true });
  }
  try {
    const runtimeStartedAt = performance.now();
    const macosRuntime =
      process.platform === 'darwin' && process.arch === 'arm64'
        ? (
            await import('../../apps/desktop/scripts/macos-electron-runtime')
          ).prepareMacosElectronRuntime({
            sourceDist: resolve(dirname(electron), '../../..'),
            outdir: join(outdir, 'electron'),
          })
        : null;
    if (macosRuntime) {
      electron = macosRuntime.executable;
      reportTiming('Electron runtime prepared', runtimeStartedAt);
    }
    const rendererStartedAt = performance.now();
    renderer = await startDesktopRenderer(root);
    control = await startDesktopControl();
    sourceWatcher = await startDevelopmentServiceWatcher({
      template: renderer.server.watcher,
      roots: [...developmentServiceSourceRoots(root), ...desktopOfficeRoots(root)],
      signal: watchAbort.signal,
      changed(event, file) {
        if (['add', 'change', 'unlink'].includes(event)) {
          const change = officeChange(root, file);
          if (change === 'bundle' || change === 'both') {
            if (officeQueue) officeQueue.changed();
            else officeChanged = true;
          }
          if (change === 'main' || change === 'both') {
            process.stderr.write(
              '[desktop:dev] Office host changed. Restart desktop:dev to load Main changes.\n',
            );
          }
        }
        if (!isDevelopmentServiceSourceEvent(root, event, file)) return;
        sourceRevision++;
        if (reloadQueue) reloadQueue.changed();
        else sourceChanged = true;
      },
      failed(error) {
        watchError ??= error;
        stopDesktop();
      },
    });
    if (requested) return requested;
    if (watchError) throw watchError;
    reportTiming('Renderer and source watcher ready', rendererStartedAt);
    const serviceStartedAt = performance.now();
    const nodeExecutable = input.executable === undefined ? electron : undefined;
    const service = await buildDevelopmentService(root, outdir, nodeExecutable);
    if (requested) return requested;
    if (watchError) throw watchError;
    reportTiming('Service built and checked', serviceStartedAt);
    let sourceSha256: string | undefined = service.sourceSha256;
    const serviceGenerations = new Set([service.id]);
    const removeGeneration = (id: string) => {
      rmSync(join(outdir, 'services', id), { recursive: true, force: true });
      serviceGenerations.delete(id);
    };
    const nativeStartedAt = performance.now();
    const accessAsset = await buildNativeDesktop(
      {
        kind: 'development',
        serviceEntrypoint: join(outdir, 'services', service.id, 'main.js'),
        serviceSha256: service.sha256,
        bunExecutable: artifact?.executable ?? electron,
        bunSha256:
          artifact?.executableSha256 ??
          createHash('sha256').update(readFileSync(electron)).digest('hex'),
        buildId: `development-${service.sha256}`,
        apiMajor: artifact?.apiMajor ?? 1,
        requiredCapabilities: ['file_recovery'],
        profile,
      },
      outdir,
      {
        development: { ...renderer.configuration, control: control.configuration },
        nodeService: nodeExecutable !== undefined,
        macosResize: macosRuntime?.resize ?? null,
      },
    );
    if (watchError) throw watchError;
    if (requested) return requested;
    reportTiming('Main and preloads built', nativeStartedAt);
    if (repairWindowsPermissions) {
      if (!accessAsset) throw Error('store_access_denied');
      // Let a dedicated process own the DLL and finish before this launcher cleans the application directory.
      const repair = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, 'development-profile-permissions.ts'),
          join(outdir, accessAsset.relativePath),
          accessAsset.sha256,
        ],
        { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
      );
      const repairExit = await repair.exited;
      if (requested) return requested;
      if (repairExit !== 0) return repairExit;
      await prepareProfile();
      if (requested) return requested;
      if (watchError) throw watchError;
    }
    const launchStartedAt = performance.now();
    const env = { ...process.env };
    for (const name of ['NODE_PATH', 'NODE_OPTIONS', 'BUN_OPTIONS', 'ELECTRON_RUN_AS_NODE'])
      delete env[name];
    child =
      input.spawnElectron?.(electron, outdir, env) ??
      Bun.spawn([electron, outdir], {
        cwd: root,
        env,
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      });
    channel = await control.attach(child.exited);
    void channel.read.then(stopDesktop);
    if (requested) return requested;
    reportTiming('Electron and Service handshake ready', launchStartedAt);
    if (watchError) throw watchError;
    let deferred:
      | { build: Awaited<ReturnType<typeof buildDevelopmentService>>; revision: number }
      | undefined;
    reloadQueue = createDesktopReloadQueue({
      async reload(): Promise<false | undefined> {
        channel!.assertAvailable();
        const revision = sourceRevision;
        if (deferred && deferred.revision !== revision) {
          removeGeneration(deferred.build.id);
          deferred = undefined;
        }
        if (!deferred && developmentSourceSha256(root) === sourceSha256) return;
        const fresh =
          deferred?.build ?? (await buildDevelopmentService(root, outdir, nodeExecutable));
        deferred = undefined;
        serviceGenerations.add(fresh.id);
        if (fresh.sourceSha256 === sourceSha256) {
          removeGeneration(fresh.id);
          return;
        }
        const result = await channel!
          .reload({ id: fresh.id, sha256: fresh.sha256 })
          .catch((error) => {
            sourceSha256 = undefined;
            throw error;
          });
        if (result === false) {
          deferred = { build: fresh, revision };
          return false;
        }
        sourceSha256 = fresh.sourceSha256;
        // Main accepts the replacement only after the previous Service has drained.
        for (const id of serviceGenerations) if (id !== fresh.id) removeGeneration(id);
        process.stdout.write('[desktop:dev] Service updated; page reloaded.\n');
        return undefined;
      },
      failed(error) {
        process.stderr.write(
          `[desktop:dev] ${releaseErrorCode(error, 'development_service_reload_failed')}\n`,
        );
        if (error instanceof Error && releaseErrorCode(error) === 'development_service_load_failed')
          process.stderr.write(`${error.message}\n`);
      },
    });
    if (sourceChanged) reloadQueue.changed();
    officeQueue = createDesktopReloadQueue({
      async reload() {
        const formats = await rebuildOfficePreviews(root, outdir, watchAbort.signal);
        if (formats.length && !watchAbort.signal.aborted) {
          renderer!.server.ws.send({ type: 'custom', event: 'kite:office-updated', data: formats });
          process.stdout.write(
            '[desktop:dev] Updated ' +
              formats.join(', ') +
              '. Reopen busy previews after saving.\n',
          );
        }
      },
      failed(error) {
        process.stderr.write('[desktop:dev] Office preview update failed: ' + String(error) + '\n');
      },
    });
    if (officeChanged) officeQueue.changed();
    process.stdout.write(
      `[desktop:dev] Service ready; UI hot update: ${renderer.configuration.rendererUrl}\n`,
    );
    reportTiming('Startup completed', startedAt);
    const code = await child.exited;
    if (watchError) throw watchError;
    return requested ?? code;
  } catch (error) {
    if (requested) return requested;
    if (watchError) throw watchError;
    if (
      process.platform === 'win32' &&
      child &&
      error instanceof Error &&
      error.message === 'development_desktop_exited' &&
      (await child.exited) === 0
    )
      return 0;
    throw error;
  } finally {
    try {
      await closeDesktop();
    } finally {
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', stop);
      if (process.platform !== 'win32') process.removeListener('SIGHUP', hangup);
    }
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await runDevelopmentDesktop();
  } catch (error) {
    const code = releaseErrorCode(error, 'desktop_development_failed');
    process.stderr.write(`${code}\n`);
    if (code === 'development_service_load_failed' && error instanceof Error)
      process.stderr.write(`${error.message}\n`);
    if (code === 'development_service_asset_unavailable')
      process.stderr.write('Build the local workspaces first: npm run build\n');
    if (code === 'store_incompatible')
      process.stderr.write(
        'The development Store is incompatible and could not be prepared automatically. Its data was preserved.\n',
      );
    if (code === 'store_access_denied') {
      process.stderr.write(
        'Check ownership and private permissions for the development data before retrying.\n',
      );
    }
    if (code === 'owner_busy')
      process.stderr.write('Close other clients using the development profile, then retry.\n');
    if (code === 'development_profile_confirmation_required')
      process.stderr.write(
        'Run npm run desktop:dev in an interactive terminal to confirm backing up the incompatible data and starting fresh. No data was changed.\n',
      );
    if (code === 'development_profile_reset_cancelled')
      process.stderr.write('Development profile recovery cancelled. No data was changed.\n');
    if (code === 'development_profile_backup_failed')
      process.stderr.write(
        'Could not preserve the incompatible development profile; startup stopped without resetting it.\n',
      );
    if (code === 'development_electron_runtime_scope_invalid')
      process.stderr.write(
        "Electron must use its installed package's physical dist directory without links or hard-linked files.\n",
      );
    if (
      code === 'development_electron_permissions_failed' ||
      code === 'development_electron_permissions_denied'
    )
      process.stderr.write(
        'Could not prepare Electron sandbox read/execute permissions. Check access to the installed Electron dist directory.\n',
      );
    if (
      code === 'windows_access_compiler_unavailable' ||
      code === 'windows_desktop_build_tools_unavailable'
    )
      process.stderr.write(
        'Install Visual Studio C++ Build Tools (x64/x86) and a Windows SDK, then run npm run desktop:dev again.\n',
      );
    if (code === 'windows_desktop_build_environment_failed')
      process.stderr.write('Visual Studio x64 build environment initialization failed.\n');
    if (code === 'windows_desktop_compiler_override_invalid')
      process.stderr.write('KITE_WINDOWS_MSVC must point to an existing absolute compiler path.\n');
    process.exitCode = 1;
  }
}
