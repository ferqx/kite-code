import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopMarkdownDecoderAlias } from './markdown-worker-resolution';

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
  const plugins = [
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
          publicPath: './',
          path: outdir,
          filename: (d) => (d.chunk?.name === 'main' ? 'renderer.js' : '[name]-renderer.js'),
          assetModuleFilename: 'assets/[hash][ext]',
        },
        resolve: {
          extensions: ['.tsx', '.ts', '.js', '.mjs', '.json'],
          alias: { 'decode-named-character-reference$': desktopMarkdownDecoderAlias().replacement },
        },
        optimization: { splitChunks: { chunks: 'all' } },
        performance: false,
        module: {
          rules: [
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
