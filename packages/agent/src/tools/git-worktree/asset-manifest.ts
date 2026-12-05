export const worktreeAssetFiles = ['worker.js', 'empty-bunfig.toml'] as const;

interface WorktreeAssetManifest {
  schemaVersion: 1;
  files: Record<(typeof worktreeAssetFiles)[number], string>;
  emptyHooks: 'empty-hooks';
  desktopStartupGate?: true;
}

export function parseWorktreeAssetManifest(value: unknown): WorktreeAssetManifest | undefined {
  if (!value || typeof value !== 'object') return;
  const manifest = value as WorktreeAssetManifest;
  const desktopStartupGate = manifest.desktopStartupGate === true;
  const fields = desktopStartupGate
    ? 'desktopStartupGate,emptyHooks,files,schemaVersion'
    : 'emptyHooks,files,schemaVersion';
  if (
    manifest.schemaVersion !== 1 ||
    manifest.emptyHooks !== 'empty-hooks' ||
    Object.keys(manifest).sort().join(',') !== fields ||
    !manifest.files ||
    Object.keys(manifest.files).sort().join(',') !== 'empty-bunfig.toml,worker.js' ||
    worktreeAssetFiles.some(
      (name) =>
        typeof manifest.files[name] !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.files[name]),
    )
  )
    return;
  return manifest;
}
