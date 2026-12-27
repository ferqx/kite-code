import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Package build companion: a standalone Worker bundle and reviewed migration assets. */
export async function buildStorageAssets(outdir: string, desktop = false): Promise<void> {
  const workerDirectory = join(resolve(outdir), 'storage', 'worker');
  const migrations = join(resolve(outdir), 'storage', 'migrations');
  mkdirSync(workerDirectory, { recursive: true });
  mkdirSync(migrations, { recursive: true });
  const result = await Bun.build({
    entrypoints: [
      fileURLToPath(new URL('./main.ts', import.meta.url)),
      fileURLToPath(new URL('./agent-loop.ts', import.meta.url)),
      fileURLToPath(new URL('./observer-preload.ts', import.meta.url)),
    ],
    outdir: workerDirectory,
    target: 'node',
    external: ['bun:ffi', 'bun:sqlite', 'koffi'],
    packages: 'bundle',
    ...(desktop ? { define: { __KITE_DESKTOP_ASSETS__: 'true' } } : {}),
  });
  if (!result.success) throw new AggregateError(result.logs, 'Storage Worker build failed.');
  for (const name of [
    '0001-baseline.sql',
    '0002-trajectory-facts.sql',
    '0003-model-body-parts.sql',
    '0004-session-state-indexes.sql',
    '0005-startup-worktrees.sql',
    '0006-startup-worktree-failure-retry.sql',
    '0007-startup-worktree-cancellation-retry.sql',
    '0008-turn-context-estimates.sql',
    '0009-pending-turn-context.sql',
    '0010-session-project-instructions.sql',
    '0011-startup-foreign-key-indexes.sql',
    '0012-approval-input-archive.sql',
    '0013-recovery-directory-indexes.sql',
    '0014-trajectory-evidence.sql',
    '0015-model-body-compression.sql',
    '0016-history-bodies.sql',
    '0017-request-bodies.sql',
    '0018-event-history.sql',
    '0019-indexed-facts.sql',
    '0020-event-lookup-indexes.sql',
    '0021-context-calibration.sql',
    '0022-retire-model-authorization.sql',
    '0023-shell-review.sql',
    '0024-shell-review-stop.sql',
    '0025-shell-assessment.sql',
    '0026-shell-recovery.sql',
    '0027-tool-review.sql',
  ])
    copyFileSync(new URL(`../migrations/${name}`, import.meta.url), join(migrations, name));
}
if (import.meta.main)
  await buildStorageAssets(
    process.argv[2] ?? fileURLToPath(new URL('../../../dist', import.meta.url)),
    process.argv.includes('--desktop'),
  );
