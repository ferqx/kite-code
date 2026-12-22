import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTemp,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';

type Entry = { root: LaunchIdentity; users: number };

function contains(root: string, path: string) {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
}

/** One instance per command binding. Never derive paths from session IDs or command text. */
export class ShellScratch {
  private entries = new Map<string, Entry>();
  private closed = false;

  directory(session: string, workspace: string, base: string) {
    if (this.closed) throw Error('shell_scratch_closed');
    const key = JSON.stringify([session, workspace]);
    let entry = this.entries.get(key);
    if (!entry) {
      const parent = contains(workspace, base) ? realpathSync.native(tmpdir()) : base;
      if (contains(workspace, parent)) throw Error('shell_scratch_overlaps_workspace');
      const path = mkdtempSync(join(parent, 'kite-scratch-'));
      const root = launchIdentity(path);
      if (root.canonical !== path) throw Error('shell_scratch_changed');
      entry = { root, users: 0 };
      this.entries.set(key, entry);
    }
    verifyLaunchIdentities([entry.root]);
    const current = entry;
    return {
      root: current.root,
      acquire: () => {
        if (this.closed) throw Error('shell_scratch_closed');
        verifyLaunchIdentities([current.root]);
        current.users++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          current.users--;
          if (this.closed && !current.users) removeRuntimeTemp(current.root);
        };
      },
    };
  }

  async dispose() {
    this.closed = true;
    const idle = [...this.entries.values()].filter((entry) => !entry.users);
    this.entries.clear();
    // An unconfirmed process tree keeps its directory until a late stop proof.
    await Promise.all(idle.map((entry) => removeRuntimeTempAsync(entry.root)));
  }
}
