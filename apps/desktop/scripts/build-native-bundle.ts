import { dirname } from 'node:path';

// jsonc-parser's Node entry is a UMD factory. Its parameter named "require"
// hides relative imports from Bun. Resolve the static ESM graph from the
// importing package so each workspace retains its own dependency version.
export async function buildNativeBundle(options: Parameters<typeof Bun.build>[0]) {
  const result = await Bun.build({
    ...options,
    plugins: [
      {
        name: 'desktop-jsonc-esm',
        setup(build) {
          build.onResolve({ filter: /^jsonc-parser$/ }, ({ importer }) => ({
            path: Bun.resolveSync('jsonc-parser/lib/esm/main.js', dirname(importer)),
          }));
        },
      },
      ...(options.plugins ?? []),
    ],
  });
  if (result.success) {
    for (const output of result.outputs) {
      if (output.kind !== 'entry-point' && output.kind !== 'chunk') continue;
      const code = await output.text();
      if (
        /jsonc-parser[\\/]lib[\\/]umd[\\/]/.test(code) ||
        /\brequire\d*\(\s*["']\.\/impl\/(?:format|edit|scanner|parser)["']\s*\)/.test(code)
      )
        throw Error(`Unbundled jsonc-parser UMD dependency in ${output.path}`);
    }
  }
  return result;
}
