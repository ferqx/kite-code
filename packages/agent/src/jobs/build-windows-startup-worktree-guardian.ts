import { resolve } from 'node:path';

export async function buildWindowsStartupWorktreeGuardian(outdir: string, desktop = false) {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, 'windows-startup-worktree-guardian.ts')],
    outdir: resolve(outdir, 'platform/process'),
    target: 'node',
    external: ['koffi', 'bun:ffi'],
    ...(desktop ? { define: { __KITE_DESKTOP_ASSETS__: 'true' } } : {}),
    naming: 'windows-startup-worktree-guardian.js',
  });
  if (!result.success)
    throw new AggregateError(result.logs, 'windows_startup_worktree_guardian_build_failed');
}
