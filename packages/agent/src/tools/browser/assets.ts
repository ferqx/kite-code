import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { desktopAsset } from '../../platform/desktop-assets';

export const agentBrowserVersion = '0.45.1';
const require = createRequire(import.meta.url);
const unavailable = () =>
  Object.assign(Error('browser_runtime_unavailable'), { code: 'browser_runtime_unavailable' });

/** The native dependency and the release copier select the same host executable. */
function browserTarget() {
  let platform: string = process.platform;
  let architecture: string = process.arch;
  if (platform === 'linux') {
    const report = process.report?.getReport();
    const header =
      typeof report === 'object' && report && 'header' in report ? report.header : undefined;
    if (
      !header ||
      typeof header !== 'object' ||
      !('glibcVersionRuntime' in header) ||
      !header.glibcVersionRuntime
    )
      platform = 'linux-musl';
  }
  if (platform === 'win32' && architecture === 'arm64') architecture = 'x64';
  if (
    !['linux', 'linux-musl', 'darwin', 'win32'].includes(platform) ||
    !['x64', 'arm64'].includes(architecture)
  )
    return undefined;
  const suffix =
    platform === 'linux-musl'
      ? `linux-${architecture}-musl`
      : platform === 'linux'
        ? `linux-${architecture}-gnu`
        : platform === 'win32'
          ? 'win32-x64-msvc'
          : `darwin-${architecture}`;
  return {
    packageName: `@agent-browser/cli-${suffix}`,
    executableName: `agent-browser-${platform}-${architecture}${platform === 'win32' ? '.exe' : ''}`,
  };
}

export function agentBrowserNativePackageName() {
  return browserTarget()?.packageName;
}

export function agentBrowserExecutableName() {
  return browserTarget()?.executableName;
}

/** Installed native dependency only. Never execute a PATH entry, project script or npx fallback. */
function installedAssets(ownedManifest?: string) {
  try {
    const packaged = ownedManifest ?? desktopAsset('assets/agent-browser/package.json');
    const manifest = realpathSync(packaged ?? require.resolve('agent-browser/package.json'));
    if (statSync(manifest).size > 65536) throw unavailable();
    const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
    if (metadata.name !== 'agent-browser' || metadata.version !== agentBrowserVersion)
      throw unavailable();
    const target = browserTarget();
    if (!target) throw unavailable();
    const root = dirname(manifest);
    let binaryRoot = root;
    let binary = join(root, 'bin', target.executableName);
    // Release bundles materialize a single named binary under the main package.
    // Ordinary installs resolve the exact optional package from that package.
    const marker = join(root, 'bin', '.kite-agent-browser-version');
    if (!packaged && existsSync(marker)) {
      if (statSync(marker).size > 64 || readFileSync(marker, 'utf8').trim() !== agentBrowserVersion)
        throw unavailable();
    } else if (!packaged) {
      if (metadata.optionalDependencies?.[target.packageName] !== agentBrowserVersion)
        throw unavailable();
      const nativeManifest = realpathSync(
        createRequire(manifest).resolve(`${target.packageName}/package.json`),
      );
      if (statSync(nativeManifest).size > 65536) throw unavailable();
      const native = JSON.parse(readFileSync(nativeManifest, 'utf8'));
      if (native.name !== target.packageName || native.version !== agentBrowserVersion)
        throw unavailable();
      binaryRoot = dirname(nativeManifest);
      binary = join(
        binaryRoot,
        'bin',
        process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser',
      );
    }
    const executable = realpathSync(binary);
    const stat = statSync(executable);
    if (!executable.startsWith(binaryRoot + sep) || !stat.isFile() || !stat.size)
      throw unavailable();
    const license = realpathSync(join(root, 'LICENSE'));
    return { executable, files: [manifest, executable, license] as const };
  } catch {
    throw unavailable();
  }
}
export function agentBrowserExecutableAsset(ownedManifest?: string): string {
  return installedAssets(ownedManifest).executable;
}
/** Host includes these exact immutable installation paths in its existing runtime protection. */
export function agentBrowserRuntimeAssets(ownedManifest?: string) {
  return installedAssets(ownedManifest).files;
}
