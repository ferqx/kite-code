import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const destination = resolve(process.argv[2] ?? 'dist', 'mcp');
mkdirSync(destination, { recursive: true });
const result = await Bun.build({
  entrypoints: [
    resolve(import.meta.dir, 'schema-worker.ts'),
    resolve(import.meta.dir, 'stdio-guardian.ts'),
    resolve(import.meta.dir, 'windows-stdio-guardian.ts'),
    resolve(import.meta.dir, 'registry-local-launcher.ts'),
  ],
  outdir: destination,
  target: 'node',
  ...(process.argv.includes('--desktop') ? { define: { __KITE_DESKTOP_ASSETS__: 'true' } } : {}),
  external: ['koffi', 'bun:ffi'],
  naming: '[name].js',
});
if (!result.success) throw new Error('mcp_stdio_guardian_build_failed');
const schemaHash = createHash('sha256')
  .update(readFileSync(resolve(destination, 'schema-worker.js')))
  .digest('hex');
writeFileSync(resolve(destination, 'schema-worker.sha256'), `${schemaHash}\n`);
