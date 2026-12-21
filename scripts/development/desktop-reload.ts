import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  constants,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import type { DevelopmentServiceReload } from '../../apps/desktop/electron/development';
import { buildDesktopAssets } from '../../apps/service/scripts/build-desktop-assets';
import { buildTraceEngineAssets } from '../../apps/service/src/trace-extensions/engine/build-assets';
import { copySkillAssets } from '../../packages/agent/scripts/copy-skill-assets';
import { buildShellSupervisor } from '../../packages/agent/src/jobs/build-shell-supervisor';
import { buildWindowsStartupWorktreeGuardian } from '../../packages/agent/src/jobs/build-windows-startup-worktree-guardian';
import { buildStorageAssets } from '../../packages/agent/src/storage/worker/build-assets';
import { buildGitWorktreeAssets } from '../../packages/agent/src/tools/git-worktree/build-assets';
import { prepareDesktopSqliteEngine } from './desktop-sqlite';

export {
  startDesktopRenderer,
  startDevelopmentServiceWatcher,
} from '../../apps/desktop/scripts/development-renderer';

/** Private, per-launch parent control. Windows Electron GUI stdin is not a reliable pipe. */
export async function startDesktopControl() {
  const token = randomBytes(32).toString('hex');
  let socket: Socket | undefined;
  let stopping = false;
  let channel: ReturnType<typeof createDesktopReloadChannel> | undefined;
  let accept: ((peer: Socket) => void) | undefined;
  let rejectStartup: ((error: Error) => void) | undefined;
  const ready = new Promise<Socket>((resolve, reject) => {
    accept = resolve;
    rejectStartup = reject;
  });
  void ready.catch(() => {});
  const candidates = new Set<Socket>();
  const server = createServer((peer) => {
    candidates.add(peer);
    let buffer = '';
    const timeout = setTimeout(() => peer.destroy(), 45000);
    const receive = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer) > 512) {
        peer.destroy();
        return;
      }
      const end = buffer.indexOf('\n');
      if (end === -1) return;
      let value: unknown;
      try {
        value = JSON.parse(buffer.slice(0, end));
      } catch {
        peer.destroy();
        return;
      }
      if (
        socket ||
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !('kind' in value) ||
        !['desktop.ready', 'desktop.failed'].includes(String(value.kind)) ||
        Object.keys(value).length !== (value.kind === 'desktop.ready' ? 2 : 3) ||
        (value.kind === 'desktop.failed' &&
          (!('code' in value) ||
            typeof value.code !== 'string' ||
            !/^[a-z][a-z0-9_]{0,80}$/.test(value.code))) ||
        !('token' in value) ||
        typeof value.token !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.token) ||
        !timingSafeEqual(Buffer.from(value.token), Buffer.from(token)) ||
        buffer.slice(end + 1)
      ) {
        peer.destroy();
        return;
      }
      clearTimeout(timeout);
      peer.off('data', receive);
      peer.pause();
      socket = peer;
      if (stopping) peer.end();
      if (value.kind === 'desktop.failed')
        rejectStartup!(Error(String(Reflect.get(value, 'code'))));
      else accept!(peer);
    };
    peer.on('data', receive);
    peer.on('error', () => {});
    peer.once('close', () => {
      clearTimeout(timeout);
      candidates.delete(peer);
    });
  });
  server.maxConnections = 4;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('development_control_unavailable');
  return {
    configuration: { port: address.port, token },
    async attach(exited: Promise<number>) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const peer = await Promise.race([
          ready,
          exited.then(() => {
            throw Error('development_desktop_exited');
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('development_control_unavailable')), 45000);
          }),
        ]);
        let writing = Promise.resolve();
        channel = createDesktopReloadChannel({
          stdin: {
            write(value) {
              writing = new Promise<void>((resolve, reject) =>
                peer.write(value, (error) => (error ? reject(error) : resolve())),
              );
            },
            flush: () => writing,
          },
          stdout: Readable.toWeb(peer),
          exited,
        });
        if (stopping) channel.stop();
        return channel;
      } finally {
        clearTimeout(timer);
      }
    },
    stop() {
      if (stopping) return;
      stopping = true;
      channel?.stop();
      socket?.end();
    },
    async close() {
      rejectStartup!(Error('development_desktop_stopping'));
      for (const peer of candidates) peer.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const serviceWorkspaces = [
  'apps/service',
  'packages/agent',
  'packages/ai',
  'packages/client',
  'packages/trajectory',
  'packages/plugins',
];
const serviceSources = [
  ...serviceWorkspaces.map((workspace) => `${workspace}/src`),
  'packages/agent/assets/skills',
];
export function developmentServiceSourceRoots(root: string): string[] {
  return serviceSources.map((source) => join(root, source));
}
const sourceFile = /\.(?:[cm]?[jt]sx?|json|sql|toml|rs)$/;

/** External workspace imports do not change the generated entry bytes. */
export function developmentSourceSha256(root: string): string {
  const hash = createHash('sha256');
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && isDevelopmentServiceSource(root, path)) {
        const bytes = readFileSync(path);
        hash
          .update(relative(root, path).replaceAll('\\', '/'))
          .update('\0')
          .update(String(bytes.byteLength))
          .update('\0')
          .update(bytes);
      }
    }
  }
  for (const directory of developmentServiceSourceRoots(root))
    if (existsSync(directory)) visit(directory);
  return hash.digest('hex');
}

/** Build current JS exports and their workers beside the admitted native assets. */
async function buildDevelopmentWorkspaceGeneration(
  root: string,
  directory: string,
  loader: string,
) {
  const outputs: Record<string, string> = {};
  for (const workspace of serviceWorkspaces.slice(1)) {
    const packageRoot = join(root, workspace);
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      name: string;
      exports: Record<string, string>;
    };
    const dist = join(packageRoot, 'dist');
    const destination = join(directory, 'code', manifest.name);
    const agent = manifest.name === '@kite-ai/agent';
    const generatedAssets = agent
      ? new Set([
          join(dist, 'skills/office'),
          // Never copy installer scripts left behind by a previous Agent build.
          join(dist, 'skills/skill-installer'),
          join(dist, 'tools/git-worktree'),
          // buildStorageAssets emits the current workers and the reviewed migration list below.
          join(dist, 'storage/migrations'),
          join(dist, 'storage/worker/main.js'),
          join(dist, 'storage/worker/agent-loop.js'),
          join(dist, 'storage/worker/observer-preload.js'),
          join(dist, 'platform/process/shell-supervisor.js'),
          join(dist, 'platform/process/windows-startup-worktree-guardian.js'),
        ])
      : undefined;
    // Plugins' Service exports are source-only; the checkout's dist may be absent or stale.
    if (manifest.name !== '@kite-ai/plugins') {
      cpSync(dist, destination, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        ...(generatedAssets ? { filter: (source) => !generatedAssets.has(source) } : {}),
      });
    }
    const built = await Bun.build({
      entrypoints: Object.values(manifest.exports).map((entry) => join(packageRoot, entry)),
      root: join(packageRoot, 'src'),
      outdir: destination,
      target: 'node',
      packages: 'external',
      splitting: true,
      define: { __KITE_DEVELOPMENT_WORKSPACE_LOADER__: JSON.stringify(loader) },
    });
    if (!built.success) throw new AggregateError(built.logs, 'development_workspace_build_failed');
    if (agent) {
      copySkillAssets(join(packageRoot, 'assets/skills'), join(destination, 'skills'));
      await prepareDesktopSqliteEngine(destination, join(root, '.cache/desktop-sqlite'));
      await buildShellSupervisor(destination);
      await buildStorageAssets(destination);
      await buildGitWorktreeAssets(destination);
      if (process.platform === 'win32') await buildWindowsStartupWorktreeGuardian(destination);
      const launcher = await Bun.build({
        entrypoints: [join(packageRoot, 'src/mcp/registry-local-launcher.ts')],
        target: 'node',
        outdir: join(destination, 'mcp'),
        naming: '[name].js',
      });
      if (!launcher.success)
        throw new AggregateError(launcher.logs, 'development_registry_launcher_build_failed');
    }
    outputs[manifest.name] = destination;
  }
  return outputs;
}

/** Check the built tools and external dependencies in a fresh process without starting Service. */
async function verifyDevelopmentService(
  entrypoint: string,
  root: string,
  shellModuleUrl: string | undefined,
  electron?: string,
): Promise<void> {
  const checkShell = shellModuleUrl
    ? `
const shell = await import(${JSON.stringify(shellModuleUrl)});
if (typeof shell.bundledOfficeCliAsset !== 'function' || typeof shell.ripgrepAsset !== 'function')
  throw Error('Built Agent Shell module is out of date. Run \`bun run build\`.');
try {
  if (!shell.bundledOfficeCliAsset()) throw Error('officecli_asset_unavailable');
  shell.ripgrepAsset();
} catch {
  console.error('Built Agent Shell tools (OfficeCLI and ripgrep) are missing or invalid. Run bun install to restore tools for an existing build, or bun run build to rebuild Agent.');
  process.exit(1);
}
`
    : '';
  const loadService = `await import(${JSON.stringify(pathToFileURL(entrypoint).href)});`;
  const checkContext =
    process.platform === 'win32'
      ? `
const { startVerifiedContextProjection } = await import(${JSON.stringify(pathToFileURL(join(dirname(entrypoint), 'service.js')).href)});
const closeProjection = await startVerifiedContextProjection();
await closeProjection();
`
      : '';
  const checkSqlite = `
const { initializeDefaultSqliteEngine, SqliteEngineError } = await import('@kite-ai/agent/sqlite-engine');
try {
  initializeDefaultSqliteEngine();
} catch (error) {
  const code = error instanceof SqliteEngineError ? error.code : 'sqlite_engine_initialization_failed';
  console.error('Electron Node could not load the SQLite engine (' + code + '). Check the development SQLite assets, then restart desktop:dev.');
  process.exit(1);
}
`;
  const command = electron
    ? [
        electron,
        '--input-type=module',
        '--eval',
        loadService + checkContext + checkShell + checkSqlite,
      ]
    : [process.execPath, '--no-install', '--eval', checkShell + loadService];
  const child = Bun.spawn(command, {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: homedir(),
      LANG: 'C.UTF-8',
      ...(process.platform === 'win32' ? { USERPROFILE: homedir() } : {}),
      ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }),
    },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, 10000);
  let diagnostic = '';
  const read = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) {
      if (diagnostic.length < 16384)
        diagnostic += decoder.decode(chunk, { stream: true }).slice(0, 16384 - diagnostic.length);
    }
  })();
  try {
    const [code] = await Promise.all([child.exited, read]);
    if (code !== 0 || timedOut) {
      const failure = timedOut
        ? 'development_service_load_timeout'
        : 'development_service_load_failed';
      throw Object.assign(Error(diagnostic.trim() || failure), { code: failure });
    }
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.allSettled([child.exited, read]);
  }
}

export async function buildDevelopmentService(
  root: string,
  outdir: string,
  electron?: string,
): Promise<DevelopmentServiceReload & { readonly sourceSha256: string }> {
  const sourceSha256 = developmentSourceSha256(root);
  const id = randomUUID().replaceAll('-', ''),
    services = join(outdir, 'services'),
    directory = join(services, id);
  privateDirectory(outdir);
  privateDirectory(services);
  privateDirectory(directory);
  try {
    const sha256 = await buildDevelopmentServiceGeneration(root, directory, electron);
    if (developmentSourceSha256(root) !== sourceSha256)
      throw Error('development_service_source_changed');
    return { id, sourceSha256, sha256 };
  } catch (error) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'development_service_generation_cleanup_failed');
    }
    throw error;
  }
}

async function buildDevelopmentServiceGeneration(
  root: string,
  directory: string,
  electron: string | undefined,
) {
  const loader = join(directory, 'workspace-loader.js');
  const generations: Record<string, string> = electron
    ? {
        ...(await buildDevelopmentWorkspaceGeneration(root, directory, pathToFileURL(loader).href)),
        '@kite-ai/service': directory,
      }
    : {};
  const browserConfiguration = join(root, 'apps/service/src/browser-configuration.ts');
  const computerExecutor = join(root, 'apps/service/src/windows-computer-executor.ts');
  const browserExecutor = join(root, 'apps/service/src/windows-browser-executor.ts');
  if (existsSync(browserConfiguration)) {
    // Both locators are compiled into this exact Service entry. Its guardian and
    // executor worker must share the same current sources on first load and reload.
    try {
      const assets = await Bun.build({
        entrypoints: [
          join(root, 'packages/agent/src/mcp/stdio-guardian.ts'),
          join(root, 'packages/agent/src/mcp/windows-stdio-guardian.ts'),
        ],
        target: electron ? 'node' : 'bun',
        external: ['koffi', 'bun:ffi'],
        outdir: directory,
        naming: '[name].js',
      });
      if (!assets.success) throw new AggregateError(assets.logs);
      // Same build contract as tools/browser/executor/build-assets.ts, scoped to
      // this immutable Service version rather than the checkout's earlier dist.
      const executor = await Bun.build({
        entrypoints: [join(root, 'packages/agent/src/tools/browser/executor/worker.ts')],
        target: electron ? 'node' : 'bun',
        external: ['koffi', 'bun:ffi'],
        outdir: join(directory, 'tools/browser/executor'),
        naming: 'worker.js',
      });
      if (!executor.success) throw new AggregateError(executor.logs);
    } catch (error) {
      throw new AggregateError([error], 'development_browser_assets_build_failed');
    }
  }
  let result: Awaited<ReturnType<typeof Bun.build>>;
  let shellModuleUrl: string | undefined;
  // Keep jsonc-parser's UMD relative imports beside the installed package.
  const external = ['@kite-ai/*', 'undici', 'ws', 'koffi', 'jsonc-parser'];
  try {
    result = await Bun.build({
      entrypoints: [join(root, 'apps/service/src/main.ts')],
      target: electron ? 'node' : 'bun',
      packages: 'bundle',
      external,
      define: {
        __KITE_SERVICE_STARTUP_TIMING__: 'true',
      },
      plugins: [
        {
          name: 'development-process-assets',
          setup(build) {
            if (!electron) {
              // The isolated Bun Service runs outside the service workspace.
              build.onResolve({ filter: /^@kite-ai\/plugins(?:\/|$)/ }, ({ path }) => ({
                path: Bun.resolveSync(path, join(root, 'apps/service')),
                external: true,
              }));
            }
            build.onResolve({ filter: /^@kite-ai\/agent\/mcp$/ }, (args) => {
              if (args.importer !== browserConfiguration) return;
              // Only Browser's locator is bundled. Other MCP users retain source
              // imports; no source locator is permitted to impersonate a JS asset.
              return { path: join(root, 'packages/agent/src/mcp/stdio-port.ts'), external: false };
            });
            build.onResolve({ filter: /^@kite-ai\/agent\/browser\/executor$/ }, (args) => {
              if (
                ![browserConfiguration, computerExecutor, browserExecutor].includes(args.importer)
              )
                return;
              return {
                path: join(root, 'packages/agent/src/tools/browser/executor/index.ts'),
                external: false,
              };
            });
            // The packaged locator must keep its original module URL next to built assets.
            // Other workspace imports continue using current sources during development.
            build.onResolve({ filter: /^@kite-ai\/agent\/jobs\/shell$/ }, () => {
              shellModuleUrl = pathToFileURL(
                join(
                  generations['@kite-ai/agent'] ?? join(root, 'packages/agent/dist'),
                  'jobs/shell.js',
                ),
              ).href;
              return { path: shellModuleUrl, external: true };
            });
          },
        },
      ],
      outdir: directory,
      naming: electron ? 'service.js' : 'main.js',
    });
  } catch (error) {
    throw new AggregateError([error], 'development_service_build_failed');
  }
  if (!result.success) throw new AggregateError(result.logs, 'development_service_build_failed');
  // Minimal watcher fixtures omit the actual Service workspace.
  if (existsSync(join(root, 'apps/service/src/desktop-runtime.ts')))
    buildDesktopAssets(directory, join(root, 'apps/service'));
  if (process.platform === 'win32' && existsSync(computerExecutor))
    await buildTraceEngineAssets(join(directory, 'trace-extensions/engine/runtime'));
  if (electron) {
    const workers = [
      ['desktopWorkerEntrypoint', 'desktop-model-worker'],
      ['desktopEventWorkerEntrypoint', 'desktop-event-worker'],
    ] as const;
    const workerSources = workers.map(([, name]) => join(root, 'apps/service/src', `${name}.ts`));
    // Minimal generation fixtures omit these Service sources.
    const hasDesktopWorkers =
      process.platform === 'win32' && workerSources.some((file) => existsSync(file));
    if (hasDesktopWorkers) {
      const workerBuild = await Bun.build({
        entrypoints: workerSources,
        target: 'node',
        packages: 'bundle',
        external,
        outdir: directory,
        naming: '[name].js',
      });
      if (!workerBuild.success)
        throw new AggregateError(workerBuild.logs, 'development_service_workers_build_failed');
    }
    const workerOptions = hasDesktopWorkers
      ? workers.map(([key, name]) => {
          const file = `${name}.js`;
          const sha256 = createHash('sha256')
            .update(readFileSync(join(directory, file)))
            .digest('hex');
          return `${key}: checkedFile(${JSON.stringify(file)}, ${JSON.stringify(sha256)}, 'development_service_worker_changed')`;
        })
      : [];
    const resolver = pathToFileURL(
      join(root, 'dist/node-development/node-workspace-resolution.js'),
    ).href;
    const loaderSource = `
import { registerDevelopmentWorkspaces } from ${JSON.stringify(resolver)};
registerDevelopmentWorkspaces(${JSON.stringify(root)}, ${JSON.stringify(generations)});
`;
    writeFileSync(loader, loaderSource);
    writeFileSync(
      join(directory, 'main.js'),
      `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
function checkedFile(name, digest, errorCode) {
  const file = new URL(name, import.meta.url);
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== digest)
    throw Error(errorCode);
  return file;
}
const loader = checkedFile('./workspace-loader.js', ${JSON.stringify(createHash('sha256').update(loaderSource).digest('hex'))}, 'development_workspace_loader_changed');
const workerOptions = { ${workerOptions.join(', ')} };
await import(loader.href);
const { runServiceProcess } = await import('./service.js');
if (import.meta.main) await runServiceProcess(workerOptions);
`,
    );
  }
  await verifyDevelopmentService(join(directory, 'main.js'), root, shellModuleUrl, electron);
  return createHash('sha256')
    .update(readFileSync(join(directory, 'main.js')))
    .digest('hex');
}

export function isDevelopmentServiceSource(root: string, file: string): boolean {
  const path = relative(root, file).replaceAll('\\', '/');
  if (path.startsWith('packages/agent/assets/skills/')) return true;
  return serviceSources.some((source) => path.startsWith(`${source}/`)) && sourceFile.test(path);
}

export function isDevelopmentServiceSourceEvent(
  root: string,
  event: string,
  file: string,
): boolean {
  if (isDevelopmentServiceSource(root, file)) return true;
  if (event !== 'addDir' && event !== 'unlinkDir') return false;
  const path = relative(root, file).replaceAll('\\', '/');
  return serviceSources.some((source) => {
    return path === source || path.startsWith(`${source}/`) || source.startsWith(`${path}/`);
  });
}

/** Coalesce saves and serialize builds/reloads; a failed build can be retried by the next save. */
export function createDesktopReloadQueue(input: {
  reload: () => Promise<void> | Promise<false | undefined>;
  failed: (error: unknown) => void;
  debounceMs?: number;
  retryMs?: number;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    running: Promise<void> | undefined,
    pending = false,
    closed = false;
  const drain = () => {
    timer = undefined;
    if (running || closed) return;
    running = (async () => {
      while (pending && !closed) {
        pending = false;
        try {
          if ((await input.reload()) === false && !closed) {
            pending = true;
            clearTimeout(timer);
            timer = setTimeout(drain, input.retryMs ?? 2000);
            return;
          }
        } catch (error) {
          input.failed(error);
        }
      }
    })().finally(() => {
      running = undefined;
      if (pending && !closed && !timer) drain();
    });
  };
  return {
    changed() {
      if (closed) return;
      pending = true;
      clearTimeout(timer);
      timer = setTimeout(drain, input.debounceMs ?? 150);
    },
    async close() {
      closed = true;
      pending = false;
      clearTimeout(timer);
      await running;
    },
  };
}

/** A missing acknowledgement is unknown; do not issue another reload against that Main. */
export function createDesktopReloadChannel(
  child: {
    stdin: { write(value: string): unknown; flush(): unknown };
    stdout: {
      getReader(): { read(): Promise<{ done?: boolean; value?: Uint8Array }>; releaseLock(): void };
    };
    exited: Promise<number>;
  },
  timeoutMs = 45000,
) {
  type PendingReload = {
    id: string;
    resolve: (result?: false) => void;
    reject: (error: Error) => void;
  };
  let pending: PendingReload | undefined, failure: Error | undefined;
  const assertAvailable = () => {
    if (failure) throw failure;
    if (pending) throw Error('development_service_reload_busy');
  };
  const fail = (error: Error) => {
    failure ??= error;
    pending?.reject(failure);
    pending = undefined;
  };
  const read = (async () => {
    const reader = child.stdout.getReader(),
      decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (!chunk.value) throw Error('development_service_reload_unconfirmed');
        buffer += decoder.decode(chunk.value, { stream: true });
        if (Buffer.byteLength(buffer) > 16384)
          throw Error('development_service_reload_unconfirmed');
        for (;;) {
          const index = buffer.indexOf('\n');
          if (index === -1) break;
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          let value: unknown;
          try {
            value = JSON.parse(line);
          } catch {
            continue;
          }
          if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            !('kind' in value) ||
            value.kind !== 'service.reloaded' ||
            !('id' in value) ||
            !pending ||
            value.id !== pending.id ||
            !('ok' in value) ||
            (typeof value.ok !== 'boolean' && value.ok !== 'deferred') ||
            Object.keys(value).length !== 3
          )
            continue;
          const original = pending;
          pending = undefined;
          // A matching negative acknowledgement settles this exact attempt.
          // A new save may ask Main to verify its original cleanup again;
          // transport loss and missing acknowledgements still fence the channel.
          if (!value.ok) original.reject(Error('development_service_reload_failed'));
          else original.resolve(value.ok === 'deferred' ? false : undefined);
        }
      }
    } catch {
      fail(Error('development_service_reload_unconfirmed'));
    } finally {
      reader.releaseLock();
    }
  })();
  void child.exited.then(() => fail(Error('development_desktop_exited')));
  return {
    read,
    stop: () => fail(Error('development_desktop_stopping')),
    assertAvailable,
    async reload(request: DevelopmentServiceReload) {
      assertAvailable();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let original: PendingReload | undefined;
      const acknowledged = new Promise<false | undefined>((resolve, reject) => {
        original = { id: request.id, resolve, reject };
        pending = original;
        timer = setTimeout(() => fail(Error('development_service_reload_unconfirmed')), timeoutMs);
      });
      void acknowledged.catch(() => {});
      try {
        child.stdin.write(`${JSON.stringify({ kind: 'service.reload', ...request })}\n`);
        await child.stdin.flush();
        return await acknowledged;
      } catch (error) {
        if (pending && pending === original) fail(Error('development_service_reload_unconfirmed'));
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
