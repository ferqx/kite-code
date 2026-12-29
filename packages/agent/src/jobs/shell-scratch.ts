import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { privateDirectory } from '../maintenance/files';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTemp,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';

import { type ScratchOwner, trackScratch } from './scratch-recovery';

type Entry = { root: LaunchIdentity; users: number; record?: ReturnType<typeof trackScratch> };

function contains(root: string, path: string) {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
}

export class ProjectChangeBudget {
  protected closed = false;
  closeBudget() {
    this.closed = true;
  }
  private remainingFiles = 32;
  private remainingBytes = 4 * 1024 * 1024;
  consumeProjectChanges(files: number, bytes: number) {
    if (this.closed || files > this.remainingFiles || bytes > this.remainingBytes)
      throw Error('project_change_limit');
    this.remainingFiles -= files;
    this.remainingBytes -= bytes;
  }
}

/** One instance per command binding. Never derive paths from session IDs or command text. */
export class ShellScratch extends ProjectChangeBudget {
  private entries = new Map<string, Entry>();
  private readonly owner?: ScratchOwner;
  constructor(owner?: ScratchOwner) {
    super();
    this.owner = owner;
  }

  /** A reader can only borrow the directory already allocated for its exact scope. */
  existingDirectory(session: string, workspace: string) {
    const entry = this.entries.get(JSON.stringify([session, workspace]));
    if (this.closed || !entry) return null;
    verifyLaunchIdentities([entry.root]);
    return { ...entry.root };
  }

  directory(session: string, workspace: string, base: string) {
    if (this.closed) throw Error('shell_scratch_closed');
    const key = JSON.stringify([session, workspace]);
    let entry = this.entries.get(key);
    if (!entry) {
      // Windows recovery verifies the profile's coordination root. A custom
      // Runner control directory only owns the per-process temporary files.
      const staging =
        process.platform === 'win32' && this.owner
          ? privateDirectory(this.owner.coordinationPath)
          : base;
      const parent = contains(workspace, staging) ? realpathSync.native(tmpdir()) : staging;
      if (contains(workspace, parent)) throw Error('shell_scratch_overlaps_workspace');
      const path = mkdtempSync(join(parent, 'kite-scratch-'));
      const root = launchIdentity(path);
      if (root.canonical !== path) throw Error('shell_scratch_changed');
      try {
        const record = this.owner && trackScratch(this.owner, session, workspace, root);
        entry = { root, users: 0, record };
      } catch (error) {
        removeRuntimeTemp(root);
        throw error;
      }
      this.entries.set(key, entry);
    }
    verifyLaunchIdentities([entry.root]);
    const current = entry;
    return {
      root: current.root,
      check: current.record?.check,
      acquire: (job = '') => {
        if (this.closed) throw Error('shell_scratch_closed');
        verifyLaunchIdentities([current.root]);
        current.record?.start(job);
        current.users++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          current.users--;
          current.record?.stop(job);
          if (this.closed && !current.users) {
            current.record?.release();
            removeRuntimeTemp(current.root);
            current.record?.forget();
          }
        };
      },
    };
  }

  async dispose() {
    this.closed = true;
    const idle = [...this.entries.values()].filter((entry) => !entry.users);
    this.entries.clear();
    // An unconfirmed process tree keeps its directory until a late stop proof.
    const settled = await Promise.allSettled(
      idle.map(async (entry) => {
        entry.record?.release();
        for (const backoff of [0, 50, 200]) {
          if (backoff) await delay(backoff);
          try {
            await removeRuntimeTempAsync(entry.root);
            break;
          } catch (error) {
            if (
              backoff === 200 ||
              !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')
            )
              throw error;
          }
        }
        entry.record?.forget();
      }),
    );
    for (const item of settled) if (item.status === 'rejected') throw item.reason;
  }
}
