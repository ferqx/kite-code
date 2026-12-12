import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { worktreeAssetFiles } from './asset-manifest';

export async function buildGitWorktreeAssets(outdir: string, desktop = false): Promise<void> {
  const destination = resolve(outdir, 'tools/git-worktree');
  mkdirSync(destination, { recursive: true });
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, 'worker.ts')],
    outdir: destination,
    target: 'node',
    packages: 'bundle',
    external: ['koffi', 'bun:ffi'],
    ...(desktop ? { define: { __KITE_DESKTOP_ASSETS__: 'true' } } : {}),
    naming: 'worker.js',
  });
  if (!built.success) throw new Error('git_worktree_worker_build_failed');
  copyFileSync(
    resolve(import.meta.dir, 'empty-bunfig.toml'),
    resolve(destination, 'empty-bunfig.toml'),
  );
  mkdirSync(resolve(destination, 'empty-hooks'), { recursive: true });
  if (readdirSync(resolve(destination, 'empty-hooks')).length)
    throw new Error('git_worktree_hooks_asset_not_empty');
  const files = Object.fromEntries(
    worktreeAssetFiles.map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(resolve(destination, name)))
        .digest('hex'),
    ]),
  );
  const manifest = { schemaVersion: 1, files, emptyHooks: 'empty-hooks', desktopStartupGate: true };
  writeFileSync(resolve(destination, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (import.meta.main)
  await buildGitWorktreeAssets(process.argv[2] ?? 'dist', process.argv.includes('--desktop'));
