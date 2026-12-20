import { beforeAll, expect, test } from 'bun:test';
import { realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { ensureWindowsElectronPermissions } from '../../../../scripts/development/windows-electron-permissions';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildMacosAddressPopup } from '../../scripts/build-macos-address-popup';
import { buildWindowsAccess } from '../../scripts/build-windows-access';
import { prepareMacosElectronRuntime } from '../../scripts/macos-electron-runtime';

// Hosted runners get more time for the whole scenario. Stage assertions keep their limits.
const hostedCi = process.env.GITHUB_ACTIONS === 'true';
const browserDriverWatchdogMs = hostedCi ? 135_000 : 75_000;
const browserScenarioTimeoutMs = hostedCi ? 150_000 : 90_000;

function phaseLogger() {
  const started = performance.now();
  return (name: string) =>
    console.log(`native_browser_phase:${name} +${Math.round(performance.now() - started)}ms`);
}

async function prepareFixture() {
  const stage = phaseLogger();
  stage('prepare');
  const directory = realpathSync(temporaryDirectory('kite-sidebar-browser-'));
  const desktop = resolve(import.meta.dir, '../..');
  const require = createRequire(join(desktop, 'package.json'));
  const installed = realpathSync(require('electron') as string);
  ensureWindowsElectronPermissions({
    executable: installed,
    packageDirectory: resolve(require.resolve('electron/package.json'), '..'),
  });
  const runtime =
    process.platform === 'darwin' && process.arch === 'arm64'
      ? await prepareMacosElectronRuntime({
          sourceDist: join(dirname(realpathSync(require.resolve('electron/package.json'))), 'dist'),
          outdir: join(directory, 'electron-runtime'),
        })
      : { executable: installed, resize: null };
  stage('prepare-electron-done');
  const addressAsset =
    process.platform === 'darwin'
      ? buildMacosAddressPopup(directory)
      : process.platform === 'win32'
        ? await buildWindowsAccess(directory)
        : null;
  const mainEntry = join(directory, 'browser-main.ts');
  writeFileSync(
    mainEntry,
    [
      "import { app } from 'electron';",
      `import { configureMacosElectronResize } from ${JSON.stringify(join(desktop, 'electron/macos-electron-resize.ts'))};`,
      `configureMacosElectronResize(app, ${JSON.stringify(runtime.resize)});`,
      // A runtime require keeps the original fixture's app.whenReady after the
      // same engine admission and feature selection used by production Main.
      `require(${JSON.stringify(join(desktop, 'test/native-browser-electron.fixture.ts'))});`,
    ].join('\n'),
    { flag: 'wx' },
  );
  stage('bundle-ui-start');
  await build({
    configFile: false,
    root: desktop,
    logLevel: 'error',
    plugins: [react(), tailwind()],
    esbuild: { jsxDev: false },
    define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: directory,
      emptyOutDir: false,
      target: 'esnext',
      lib: {
        entry: join(desktop, 'test/native-browser-ui.fixture.tsx'),
        formats: ['es'],
        fileName: () => 'browser-ui.js',
        cssFileName: 'browser-ui',
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  stage('bundle-ui-done');
  for (const [input, output, format] of [
    [join(desktop, 'electron/preload.ts'), 'preload.cjs', 'cjs'],
    [mainEntry, 'main.cjs', 'cjs'],
    [join(desktop, 'test/native-browser-driver.fixture.ts'), 'driver.mjs', 'esm'],
  ] as const) {
    stage(`bundle-${output}-start`);
    const built = await Bun.build({
      entrypoints: [input],
      outdir: directory,
      naming: output,
      target: 'node',
      format,
      external: ['electron', 'playwright'],
      define: { __KITE_TEST_ADDRESS_ASSET__: JSON.stringify(addressAsset) },
    });
    if (!built.success) throw new AggregateError(built.logs, 'browser_fixture_build_failed');
    stage(`bundle-${output}-done`);
  }
  stage('prepare-done');
  return { directory, desktop, runtime };
}

let fixture: Awaited<ReturnType<typeof prepareFixture>> | undefined;
// Hosted build latency is not a signal that the Electron scenario hung.
beforeAll(
  async () => {
    fixture = await prepareFixture();
  },
  { timeout: 180_000 },
);

test(
  'real sandboxed manual browser owners preserve exact pages across scope changes without exposing app authority',
  async () => {
    if (!fixture) throw Error('browser_fixture_not_prepared');
    const { directory, desktop, runtime } = fixture;
    const stage = phaseLogger();
    stage('spawn-driver');
    const child = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        join(directory, 'driver.mjs'),
        join(desktop, 'package.json'),
        directory,
        runtime.executable,
        runtime.resize ? 'macos-resize' : 'stock',
      ],
      { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' },
    );
    const timer = setTimeout(() => {
      stage('driver-watchdog');
      child.kill();
    }, browserDriverWatchdogMs);
    // Keep collecting the original diagnostics while making them visible before
    // the driver exits or either inherited pipe closes.
    const relay = async (
      stream: ReadableStream<Uint8Array>,
      output: NodeJS.WriteStream,
      name: 'stdout' | 'stderr',
    ) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let text = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          output.write(value);
          text += decoder.decode(value, { stream: true });
        }
        stage(`${name}-eof`);
        return text + decoder.decode();
      } finally {
        reader.releaseLock();
      }
    };
    try {
      const [code, out, err] = await Promise.all([
        child.exited.then((code) => {
          stage(`child-exit:${code}`);
          return code;
        }),
        relay(child.stdout, process.stdout, 'stdout'),
        relay(child.stderr, process.stderr, 'stderr'),
      ]);
      if (code !== 0) throw Error(`browser_fixture_failed:${code}\n${out}\n${err}`);
      expect(out).toContain('browser_electron_pass');
    } finally {
      clearTimeout(timer);
      child.kill();
    }
  },
  browserScenarioTimeoutMs,
);
