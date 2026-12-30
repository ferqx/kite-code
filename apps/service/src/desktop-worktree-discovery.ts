import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { inspectWorktreeSource, worktreeDigest } from '@kite-ai/agent/permissions/shell';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';

async function directory(path: string) {
  try {
    if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) return false;
    defaultWindowsPathSecurity()?.verifyScopeDirectory(path);
    return true;
  } catch {
    return false;
  }
}

// Bind the list identity to this checkout, not just a path that could be reused.
export async function discoverDesktopWorktrees(root: string | undefined, registered: Set<string>) {
  const base = root ?? join(homedir(), '.kite-code', 'worktrees');
  const rows: { commandId: string; path: string; status: 'unmanaged' }[] = [];
  async function scan(parent: string, nested: boolean) {
    if (!(await directory(parent))) return;
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.kite-startup') continue;
      const path = join(parent, entry.name);
      if (registered.has(worktreePathKey(path)) || !(await directory(path))) continue;
      try {
        if (!(await lstat(join(path, '.git'))).isFile()) continue;
        const checkout = inspectWorktreeSource(path);
        if (checkout.kind !== 'linked') continue;
        const { dev, ino, birthtimeNs } = checkout.rootIdentity;
        rows.push({
          commandId: `disk-${worktreeDigest([path, dev, ino, birthtimeNs, checkout.commonDir])}`,
          path,
          status: 'unmanaged',
        });
      } catch {
        // Windows slots and older layouts have one extra directory above the checkout.
        if (!nested && /^(?:worktree-[a-f0-9]{64}|[a-f0-9]{4}|new-conversation)$/i.test(entry.name))
          await scan(path, true);
      }
    }
  }
  await scan(base, false);
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

export function worktreePathKey(path: string) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
