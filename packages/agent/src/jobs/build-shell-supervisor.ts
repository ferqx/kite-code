import { resolve } from 'node:path';

export async function buildShellSupervisor(outdir: string, desktop = false) {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, '../platform/process/shell-supervisor.ts')],
    outdir: resolve(outdir, 'platform/process'),
    target: 'node',
    external: ['koffi', 'bun:ffi'],
    ...(desktop ? { define: { __KITE_DESKTOP_ASSETS__: 'true' } } : {}),
    naming: 'shell-supervisor.js',
  });
  if (!result.success) throw new AggregateError(result.logs, 'shell_supervisor_build_failed');
}
