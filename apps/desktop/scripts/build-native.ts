import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { acquireArtifactAccess, retainWindowsCandidateFiles } from '@kite-ai/agent/artifact-access';
import { defaultWindowsPathSecurity, privateDirectory } from '@kite-ai/agent/windows-path-security';
import {
  type NativeBundleManifest,
  nativeBundleEntries,
  verifyNativeRuntimeBundle,
  windowsNativeElectronResources,
} from '@kite-ai/service/native-runtime-assets';
import {
  type EmbeddedRuntimeManifest,
  readEmbeddedRuntimeBundleContent,
  retainWindowsTerminalRuntimeFiles,
  standaloneTerminalElectronLaunchers,
  terminalEmptyAssetDirectories,
  type VerifiedTerminalRuntimeBundle,
  verifyEmbeddedRuntimeBundle,
} from '@kite-ai/service/runtime-assets';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build as buildRenderer } from 'vite';
import { copyPluginBrandNotices } from '../../../packages/plugins/scripts/copy-brand-notices';
import { copyDesktopFileIconAssets } from '../../../packages/ui/scripts/desktop-file-icon-assets';
import { type DesktopDevelopment, parseDesktopDevelopment } from '../electron/development';
import type { MacosElectronResize } from '../electron/macos-electron-resize';
import { type NativeAssets, parseNativeAssets, verifyNativeAsset } from '../electron/native-assets';
import { buildImageDisplay } from './build-image-display';
import { buildMacosAddressPopup } from './build-macos-address-popup';
import { buildMacosMenuIcons } from './build-macos-menu-icons';
import { buildNativeBundle } from './build-native-bundle';
import { buildOfficePreviews } from './build-office-previews';
import { buildWindowsAccess } from './build-windows-access';
import { buildWindowsVisual } from './build-windows-visual';
import {
  loadGoogleOAuthForDesktopPackage,
  verifyPackagedGoogleOAuth,
} from './google-oauth-package';
import {
  fingerprintPatchedMacosElectron,
  patchMacosElectronRuntime,
} from './macos-electron-runtime';
import { desktopMarkdownDecoderAlias } from './markdown-worker-resolution';
import { probeNativeSqliteEngine } from './sqlite-engine';

/** The v1 file inventory omits fixed empty assets; preserve them in file-only copies. */
export function copyWindowsNativeTerminal(
  terminal: VerifiedTerminalRuntimeBundle<EmbeddedRuntimeManifest>,
  target: string,
): string {
  privateDirectory(target);
  const security = defaultWindowsPathSecurity()!;
  const embedded =
    terminal.manifest.electronRuntime && 'cli' in terminal.manifest.entries
      ? {
          ...terminal.manifest,
          files: terminal.manifest.files.filter(
            ({ path }) => !/^(?:electron|windows-frontdoor)\//u.test(path),
          ),
          electronDirectories: [],
        }
      : undefined;
  const manifest = embedded ?? terminal.manifest;
  security.copyPrivateArtifactFiles(terminal.root, target, [
    ...(embedded ? [] : ['terminal-manifest.json']),
    ...manifest.files.map((file) => file.path),
  ]);
  for (const directory of terminalEmptyAssetDirectories(manifest))
    privateDirectory(join(target, directory));
  if (!embedded) return terminal.digest;
  const bytes = Buffer.from(`${JSON.stringify(embedded, null, 2)}\n`);
  security.writePrivateArtifactFile(join(target, 'terminal-manifest.json'), bytes);
  return createHash('sha256').update(bytes).digest('hex');
}

export async function buildNativeDesktop(
  input: NativeAssets,
  outdir: string,
  options: {
    readonly development?: DesktopDevelopment;
    readonly nodeService?: boolean;
    readonly testDiagnostics?: boolean;
    readonly macosResize?: MacosElectronResize | null;
  } = {},
) {
  const assets = parseNativeAssets(input);
  const prepared = parseDesktopDevelopment(options.development, assets.kind === 'development');
  if (!isAbsolute(outdir)) throw Error('native_outdir_must_be_absolute');
  verifyNativeAsset(assets.serviceEntrypoint, assets.serviceSha256);
  verifyNativeAsset(assets.bunExecutable, assets.bunSha256);
  return buildNativeApp(
    assets,
    outdir,
    options.testDiagnostics === true,
    prepared,
    options.macosResize ?? null,
    options.nodeService,
  );
}
async function buildNativeApp(
  assets: NativeAssets | { kind: 'candidate'; nodeAdapter?: 'desktop' | 'terminal' },
  outdir: string,
  testDiagnostics = false,
  development: DesktopDevelopment | null = null,
  macosResize: MacosElectronResize | null = null,
  nodeService = false,
  macosSignCode?: (file: string) => void,
) {
  const googleClient = await loadGoogleOAuthForDesktopPackage(
    process.env,
    assets.kind === 'candidate' && !testDiagnostics,
  );
  if (process.platform === 'win32') privateDirectory(outdir);
  else await mkdir(outdir, { recursive: true });
  const root = resolve(import.meta.dir, '..');
  await buildOfficePreviews(outdir);
  const imageDisplayAsset = await buildImageDisplay(outdir, macosSignCode);
  await writeFile(join(outdir, 'app-icon.ico'), await readFile(join(root, 'app-icon.ico')));
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/sips', [
      '-s',
      'format',
      'png',
      join(root, 'app-icon.icns'),
      '--out',
      join(outdir, 'app-icon.png'),
    ]);
  }
  const visualAsset = process.platform === 'win32' ? await buildWindowsVisual(outdir) : null;
  const windowsAccessAsset = process.platform === 'win32' ? await buildWindowsAccess(outdir) : null;
  const macosAddressAsset =
    process.platform === 'darwin' ? buildMacosAddressPopup(outdir, macosSignCode) : null;
  const helper = await buildNativeBundle({
    entrypoints: [join(root, 'electron/profile-access-helper.ts')],
    target: nodeService ? 'node' : 'bun',
    external: ['koffi', 'bun:ffi'],
    ...(assets.kind === 'candidate' && assets.nodeAdapter
      ? { define: { __KITE_NATIVE_ACCESS_HELPER__: JSON.stringify(assets.nodeAdapter) } }
      : {}),
    format: 'esm',
    packages: 'bundle',
    outdir,
    naming: 'profile-access.js',
  });
  if (!helper.success) throw new AggregateError(helper.logs, 'native_profile_helper_build_failed');
  const artifactHelper = await buildNativeBundle({
    entrypoints: [join(root, 'electron/artifact-access-helper.ts')],
    target: nodeService ? 'node' : 'bun',
    external: ['koffi', 'bun:ffi'],
    ...(assets.kind === 'candidate' && assets.nodeAdapter
      ? { define: { __KITE_NATIVE_ACCESS_HELPER__: JSON.stringify(assets.nodeAdapter) } }
      : {}),
    format: 'esm',
    packages: 'bundle',
    outdir,
    naming: 'artifact-access.js',
  });
  if (!artifactHelper.success)
    throw new AggregateError(artifactHelper.logs, 'native_artifact_helper_build_failed');
  const profileAccessAsset = {
    relativePath: 'profile-access.js',
    sha256: createHash('sha256')
      .update(await readFile(join(outdir, 'profile-access.js')))
      .digest('hex'),
  };
  const runtimeAssets = assets.kind === 'candidate' ? { kind: assets.kind } : assets;
  for (const entry of [
    'main',
    'git-worker',
    'agent-plugin-worker',
    'preload',
    'global-dialog-preload',
    'image-gallery-preload',
    'preview-menu-preload',
    'session-search-preload',
    'settings-preload',
    'trajectory-preload',
  ]) {
    const result = await buildNativeBundle({
      entrypoints: [join(root, 'electron', `${entry}.ts`)],
      target: 'node',
      format: 'cjs',
      external: ['electron'],
      outdir,
      naming: `${entry}.cjs`,
      define: {
        ...(entry === 'main' && {
          ...(await buildMacosMenuIcons()),
          __KITE_GOOGLE_DESKTOP_OAUTH__: JSON.stringify(googleClient),
        }),
        __KITE_DESKTOP_NATIVE_ASSETS__: JSON.stringify(runtimeAssets),
        __KITE_DESKTOP_IMAGE_DISPLAY__: JSON.stringify(imageDisplayAsset),
        __KITE_DESKTOP_DEVELOPMENT__: JSON.stringify(development),
        __KITE_DESKTOP_PROFILE_ACCESS__: JSON.stringify(profileAccessAsset),
        __KITE_DESKTOP_WINDOWS_VISUAL__: JSON.stringify(visualAsset),
        __KITE_DESKTOP_WINDOWS_ACCESS__: JSON.stringify(windowsAccessAsset),
        __KITE_DESKTOP_MACOS_ADDRESS__: JSON.stringify(macosAddressAsset),
        __KITE_DESKTOP_MACOS_RESIZE__: JSON.stringify(macosResize),
      },
    });
    if (!result.success) throw new AggregateError(result.logs, 'native_build_failed');
  }
  await verifyPackagedGoogleOAuth(outdir, process.env);
  // Development loads Root and the fixed modal renderers from its Vite server.
  // Only fixed renderers need production HTML, CSS/fonts and JavaScript here.
  if (process.platform === 'win32') privateDirectory(join(outdir, 'assets'));
  if (!development) {
    await buildRenderer({
      root,
      configFile: false,
      plugins: [react(), tailwindcss()],
      resolve: { alias: [desktopMarkdownDecoderAlias()] },
      base: './',
      clearScreen: false,
      logLevel: 'warn',
      // Formal renderer bytes must not inherit the invoking process's test/dev
      // environment. Development keeps its separate Vite server.
      esbuild: { jsxDev: false },
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
        __KITE_DESKTOP_TEST_DIAGNOSTICS__: JSON.stringify(testDiagnostics),
      },
      build: {
        target: 'es2022',
        outDir: outdir,
        emptyOutDir: false,
        rollupOptions: {
          input: {
            main: join(root, 'index.html'),
            'global-dialog': join(root, 'global-dialog.html'),
            'image-gallery': join(root, 'image-gallery.html'),
            'preview-menu': join(root, 'preview-menu.html'),
            'session-search': join(root, 'session-search.html'),
            settings: join(root, 'settings.html'),
            trajectory: join(root, 'trajectory.html'),
          },
          output: {
            entryFileNames: (chunk) =>
              chunk.name === 'main' ? 'renderer.js' : `${chunk.name}-renderer.js`,
          },
        },
      },
    });
    await Promise.all([copyDesktopFileIconAssets(outdir), copyPluginBrandNotices(outdir)]);
  }
  await writeFile(
    join(outdir, 'package.json'),
    JSON.stringify({ name: 'kite-native', version: '0.1.0', main: 'main.cjs' }),
  );
  return windowsAccessAsset;
}
export type WindowsNativeBuildResource = { verify?(): void; release(): void };
export interface WindowsNativeCandidateBuildPort {
  copyElectronExecutable(source: string, target: string): void;
  buildFrontdoors(
    root: string,
    terminal: VerifiedTerminalRuntimeBundle<EmbeddedRuntimeManifest>,
    resources: { pins: WindowsNativeBuildResource[]; locks: WindowsNativeBuildResource[] },
  ): Promise<void>;
}
// A close uncertainty retains the actual source owners and candidate scratch, including its SH.
const pendingWindowsNativeBuilds = new Set<{
  pins: WindowsNativeBuildResource[];
  locks: WindowsNativeBuildResource[];
}>();
function windowsBuildCloseUnknown(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'windows_path_security_denied' ||
      /(?:close|release|acquire).*?(?:unknown|failed)/u.test(error.message) ||
      (error instanceof AggregateError && error.errors.some(windowsBuildCloseUnknown)) ||
      windowsBuildCloseUnknown(error.cause))
  );
}
/** Formal candidate uses the existing complete terminal closure and installed Electron dist. */
export async function buildNativeCandidate(input: {
  terminalRoot: string;
  requireTerminal?: boolean;
  electronDist: string;
  outdir: string;
  windowsBuildPort?: WindowsNativeCandidateBuildPort;
  macosSignElectron?: (app: string) => void;
  macosSignCode?: (file: string) => void;
  /** Explicit renderer diagnostics for automated fixture candidates only. */
  testDiagnostics?: boolean;
}) {
  if (process.platform === 'win32' && !input.windowsBuildPort)
    throw Error('native_windows_build_port_required');
  if (
    (input.macosSignElectron || input.macosSignCode) &&
    (process.platform !== 'darwin' || process.arch !== 'arm64')
  )
    throw Error('native_macos_signing_target_invalid');
  if (!isAbsolute(input.outdir) || existsSync(input.outdir))
    throw Error('native_outdir_must_be_new_absolute');
  const terminal = (
    process.platform === 'win32' ? readEmbeddedRuntimeBundleContent : verifyEmbeddedRuntimeBundle
  )(input.terminalRoot);
  if (input.requireTerminal && !('cli' in terminal.manifest.entries))
    throw Error('native_combined_requires_terminal');
  const electron = realpathSync(input.electronDist);
  if (
    process.platform === 'win32' &&
    windowsNativeElectronResources.some((path) => {
      const resource = join(electron, path.slice('electron/'.length));
      const stat = lstatSync(resource, { throwIfNoEntry: false });
      return !stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size === 0;
    })
  )
    throw Error('native_electron_resources_incomplete');
  let parent = resolve(input.outdir);
  while (!existsSync(parent)) parent = dirname(parent);
  const actualDestination = join(realpathSync(parent), relative(parent, input.outdir));
  if (
    [terminal.root, electron].some(
      (source) => actualDestination === source || actualDestination.startsWith(source + sep),
    )
  )
    throw Error('native_output_inside_source');
  function copy(source: string, destination: string, omitted?: ReadonlySet<string>) {
    if (omitted?.has(source)) return;
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) {
      if (process.platform === 'win32') throw Error('native_bundle_link_invalid');
      symlinkSync(readlinkSync(source), destination);
    } else if (stat.isDirectory()) {
      if (process.platform === 'win32') privateDirectory(destination);
      else mkdirSync(destination, { recursive: true, mode: 0o700 });
      for (const name of readdirSync(source))
        copy(join(source, name), join(destination, name), omitted);
    } else if (stat.isFile()) {
      if (process.platform === 'win32') {
        if (source.startsWith(electron + sep) && /\.(?:exe|dll)$/iu.test(source))
          input.windowsBuildPort!.copyElectronExecutable(source, destination);
        else defaultWindowsPathSecurity()!.copyPrivateFile(source, destination);
      } else {
        copyFileSync(source, destination);
        chmodSync(destination, stat.mode & 0o111 ? 0o755 : 0o644);
      }
    } else throw Error('native_copy_unsupported');
  }
  const resources = {
    pins: [] as WindowsNativeBuildResource[],
    locks: [] as WindowsNativeBuildResource[],
  };
  let failed = false;
  let failure: unknown;
  let succeeded: ReturnType<typeof verifyNativeRuntimeBundle> | undefined;
  let unsafe = false;
  try {
    if (process.platform === 'win32') {
      pendingWindowsNativeBuilds.add(resources);
      resources.locks.push(acquireArtifactAccess({ root: terminal.root, mode: 'shared' }));
      resources.pins.push(retainWindowsTerminalRuntimeFiles(terminal.root));
      if (verifyEmbeddedRuntimeBundle(terminal.root).digest !== terminal.digest)
        throw Error('native_terminal_source_changed');
      const electronFiles: string[] = [],
        emptyElectronDirectories: string[] = [];
      const collect = (directory: string) => {
        const names = readdirSync(directory);
        if (!names.length) emptyElectronDirectories.push(directory);
        for (const name of names) {
          const path = join(directory, name),
            stat = lstatSync(path);
          if (stat.isSymbolicLink()) throw Error('native_bundle_link_invalid');
          if (stat.isDirectory()) collect(path);
          else if (stat.isFile()) electronFiles.push(relative(electron, path).split(sep).join('/'));
          else throw Error('native_copy_unsupported');
        }
      };
      collect(electron);
      resources.pins.push(retainWindowsCandidateFiles(electron, electronFiles));
      for (const directory of emptyElectronDirectories)
        resources.pins.push(retainWindowsCandidateFiles(directory, []));
      privateDirectory(input.outdir);
    } else mkdirSync(input.outdir, { mode: 0o700 });
    const root = realpathSync(input.outdir);
    const terminalOutput = join(root, 'terminal');
    let terminalDigest = terminal.digest;
    if (process.platform === 'win32') {
      terminalDigest = copyWindowsNativeTerminal(terminal, terminalOutput);
    } else if (terminal.manifest.electronRuntime && 'cli' in terminal.manifest.entries) {
      const omit = ['electron', 'terminal-manifest.json', ...standaloneTerminalElectronLaunchers];
      const omitted = new Set(omit.map((path) => join(terminal.root, path)));
      const embedded = {
        ...terminal.manifest,
        files: terminal.manifest.files.filter(
          ({ path }) => !path.startsWith('electron/') && !omitted.has(join(terminal.root, path)),
        ),
        links: terminal.manifest.links.filter(({ path }) => !path.startsWith('electron/')),
        electronDirectories: [],
      };
      const bytes = `${JSON.stringify(embedded, null, 2)}\n`;
      copy(terminal.root, terminalOutput, omitted);
      writeFileSync(join(terminalOutput, 'terminal-manifest.json'), bytes, {
        mode: 0o644,
        flag: 'wx',
      });
      terminalDigest = createHash('sha256').update(bytes).digest('hex');
    } else copy(terminal.root, terminalOutput);
    copy(electron, join(root, 'electron'));
    let macosResize =
      process.platform === 'darwin' && process.arch === 'arm64'
        ? patchMacosElectronRuntime({ sourceDist: electron, targetDist: join(root, 'electron') })
        : null;
    if (input.macosSignElectron) {
      input.macosSignElectron(join(root, 'electron/Electron.app'));
      macosResize = fingerprintPatchedMacosElectron(join(root, 'electron'));
    }
    const electronVersion = readFileSync(join(electron, 'version'), 'utf8').trim();
    const entries = nativeBundleEntries(process.platform);
    const sqlite = await probeNativeSqliteEngine({
      executable: join(root, entries.electron),
      root,
      electronVersion,
      nodeVersion: terminal.manifest.electronRuntime?.nodeVersion,
    });
    if (verifyEmbeddedRuntimeBundle(terminalOutput).digest !== terminalDigest)
      throw Error('native_terminal_copy_mismatch');
    const nodeAdapter = 'daemon' in terminal.manifest.entries ? 'terminal' : 'desktop';
    await buildNativeApp(
      terminal.manifest.electronRuntime
        ? { kind: 'candidate', nodeAdapter }
        : { kind: 'candidate' },
      join(root, 'app'),
      input.testDiagnostics === true,
      null,
      macosResize,
      !!terminal.manifest.electronRuntime,
      input.macosSignCode,
    );
    if (process.platform === 'win32') {
      await input.windowsBuildPort!.buildFrontdoors(root, terminal, resources);
      defaultWindowsPathSecurity()!.writePrivateFile(
        join(root, '.use-terminal.lock'),
        new Uint8Array(),
      );
    } else writeFileSync(join(root, '.use-terminal.lock'), '', { mode: 0o600, flag: 'wx' });
    const files: NativeBundleManifest['files'][number][] = [],
      links: NativeBundleManifest['links'][number][] = [],
      directories: string[] = [];
    function walk(directory: string) {
      for (const name of readdirSync(directory).sort()) {
        const path = join(directory, name),
          item = relative(root, path).split(sep).join('/');
        if (item === 'terminal') continue;
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) {
          if (process.platform === 'win32') throw Error('native_bundle_link_invalid');
          links.push({ path: item, target: readlinkSync(path) });
        } else if (stat.isDirectory()) {
          if (readdirSync(path).length === 0 && item.startsWith('electron/'))
            directories.push(item);
          else walk(path);
        } else if (stat.isFile()) {
          const mode =
            item === '.use-terminal.lock'
              ? 384
              : (
                    process.platform === 'win32'
                      ? item.toLowerCase().endsWith('.exe')
                      : stat.mode & 0o111
                  )
                ? 493
                : 420;
          if (process.platform === 'win32') defaultWindowsPathSecurity()!.verifyFile(path);
          else chmodSync(path, mode);
          const bytes = readFileSync(path);
          files.push({
            path: item,
            size: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            mode,
          });
        } else throw Error('native_copy_unsupported');
      }
    }
    walk(root);
    const manifest: NativeBundleManifest = {
      version: 1,
      apiMajor: 1,
      target: { platform: process.platform, arch: process.arch },
      electronVersion,
      sqlite,
      terminalRoot: 'terminal',
      terminalManifestSha256: terminalDigest,
      entries,
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
      links: links.sort((a, b) => a.path.localeCompare(b.path)),
      directories: directories.sort(),
    };
    const manifestBytes = `${JSON.stringify(manifest, null, 2)}\n`;
    if (process.platform === 'win32')
      defaultWindowsPathSecurity()!.writePrivateFile(
        join(root, 'native-manifest.json'),
        Buffer.from(manifestBytes),
      );
    else
      writeFileSync(join(root, 'native-manifest.json'), manifestBytes, { mode: 0o644, flag: 'wx' });
    for (const pin of resources.pins) pin.verify?.();
    succeeded = verifyNativeRuntimeBundle(root);
  } catch (error) {
    failed = true;
    failure = error;
    unsafe = windowsBuildCloseUnknown(error);
  }
  const cleanup: unknown[] = [];
  try {
    // A nested owner may still consume these exact sources: do not hand back its SH.
    if (unsafe) throw Error('native_windows_nested_owner_close_unknown');
    while (resources.pins.length) {
      resources.pins.at(-1)!.release();
      resources.pins.pop();
    }
    while (resources.locks.length) {
      resources.locks.at(-1)!.release();
      resources.locks.pop();
    }
    pendingWindowsNativeBuilds.delete(resources);
  } catch (error) {
    cleanup.push(error);
    unsafe = true;
  }
  if (failed || cleanup.length) {
    if (!unsafe) rmSync(input.outdir, { recursive: true, force: true });
    if (cleanup.length)
      throw new AggregateError(
        [...(failed ? [failure] : []), ...cleanup],
        'native_windows_build_close_unknown',
      );
    throw failure;
  }
  return succeeded!;
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (
    args.length !== 4 ||
    args[0] !== '--assets' ||
    args[2] !== '--outdir' ||
    !isAbsolute(args[1]!) ||
    !isAbsolute(args[3]!)
  )
    throw Error('usage_build_native_assets_absolute_outdir_absolute');
  await buildNativeDesktop(JSON.parse(await readFile(args[1]!, 'utf8')), args[3]!);
}
