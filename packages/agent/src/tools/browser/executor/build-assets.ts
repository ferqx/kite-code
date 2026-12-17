import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const destination = resolve(process.argv[2] ?? 'dist', 'tools/browser/executor');
mkdirSync(destination, { recursive: true });
const built = await Bun.build({
  entrypoints: [resolve(import.meta.dir, 'worker.ts')],
  target: 'node',
  outdir: destination,
  define: {
    ...(process.argv.includes('--desktop') ? { __KITE_DESKTOP_ASSETS__: 'true' } : {}),
  },
  naming: 'worker.js',
});
if (!built.success) throw Error('browser_executor_asset_build_failed');
