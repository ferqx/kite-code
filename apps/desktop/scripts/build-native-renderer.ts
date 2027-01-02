import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopMarkdownDecoderAlias } from './markdown-worker-resolution';
import { buildSnapshotValidators } from './snapshot-validators';

export const nativeRendererPages = [
  'index',
  'global-dialog',
  'image-gallery',
  'preview-menu',
  'session-search',
  'settings',
  'trajectory',
] as const;

export async function buildNativeRenderer(root: string, outdir: string, testDiagnostics: boolean) {
  const { rspack } = await import('@rspack/core');
  const { default: tailwind } = await import('@tailwindcss/postcss');
  const entry: Record<string, string> = {};
  const validatorPath = join(root, 'snapshot-validators.js');
  const plugins = [
    new rspack.experiments.VirtualModulesPlugin({ [validatorPath]: buildSnapshotValidators(root) }),
    new rspack.DefinePlugin({ __KITE_DESKTOP_TEST_DIAGNOSTICS__: JSON.stringify(testDiagnostics) }),
  ] as import('@rspack/core').RspackPluginInstance[];
  for (const page of nativeRendererPages) {
    const name = page === 'index' ? 'main' : page;
    const filename = `${page}.html`;
    const html = readFileSync(join(root, filename), 'utf8');
    const script = html.match(/<script type="module" src="(\.\/src\/[\w-]+\.tsx)"><\/script>/);
    if (!script?.[1]) throw Error(`missing_renderer_entry: ${filename}`);
    entry[name] = script[1];
    plugins.push(
      new rspack.HtmlRspackPlugin({
        filename,
        chunks: [name],
        templateContent: html.replace(script[0], ''),
      }),
    );
  }
  await new Promise<void>((resolve, reject) => {
    rspack(
      {
        mode: 'production',
        context: root,
        target: ['web', 'es2022'],
        entry,
        plugins,
        output: {
          // The Markdown Worker runs as a module. Keep its parser in the entry
          // script rather than using a classic worker's importScripts loader.
          workerChunkLoading: false,
          publicPath: './',
          path: outdir,
          filename: (d) => (d.chunk?.name === 'main' ? 'renderer.js' : '[name]-renderer.js'),
          assetModuleFilename: 'assets/[hash][ext]',
        },
        resolve: {
          extensions: ['.tsx', '.ts', '.js', '.mjs', '.json'],
          alias: { 'decode-named-character-reference$': desktopMarkdownDecoderAlias().replacement },
        },
        optimization: {
          splitChunks: { chunks: 'initial' },
          // Electron 44 supports logical properties. Legacy CSS lowering expands each
          // inline edge into multiple direction checks on every style recalculation.
          minimizer: [
            new rspack.SwcJsMinimizerRspackPlugin(),
            new rspack.LightningCssMinimizerRspackPlugin({
              minimizerOptions: { targets: ['chrome 150'] },
            }),
          ],
        },
        performance: false,
        module: {
          parser: { javascript: { importExportsPresence: 'error' } },
          rules: [
            // The Client entry only re-exports bindings and defines the HTTP client factory.
            // Keep unused transports and the complete API table out of isolated views.
            { test: /packages[\\/]client[\\/]src[\\/]index\.ts$/, sideEffects: false },
            {
              test: /packages[\\/]client[\\/]src[\\/]snapshot-response\.ts$/,
              resolve: { alias: { './snapshot-validators$': validatorPath } },
            },
            // AJV standalone emits ESM exports and CommonJS Unicode helpers.
            { test: /snapshot-validators\.js$/, type: 'javascript/auto' },
            {
              test: /\.tsx?$/,
              use: {
                loader: 'builtin:swc-loader',
                options: {
                  jsc: {
                    parser: { syntax: 'typescript', tsx: true },
                    transform: { react: { runtime: 'automatic', development: false } },
                  },
                },
              },
            },
            {
              test: /\.css$/,
              type: 'css',
              use: {
                loader: require.resolve('postcss-loader'),
                options: { postcssOptions: { config: false, plugins: [tailwind({ base: root })] } },
              },
            },
            { test: /\.(woff2?|svg|ico|png|ttf)$/, type: 'asset/resource' },
          ],
        },
      },
      (err, stats) => {
        if (err) return reject(err);
        if (!stats || stats.hasErrors())
          return reject(
            Error(stats?.toString({ all: false, errors: true }) ?? 'renderer_build_failed'),
          );
        for (const warning of stats.toJson({ all: false, warnings: true }).warnings ?? [])
          console.warn(warning.message);
        resolve();
      },
    );
  });
}
