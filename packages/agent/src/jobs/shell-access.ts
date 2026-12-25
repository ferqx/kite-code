import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ShellAccess } from '../shell-access';
import { launchIdentity } from './launch-identity';

export function creationParents(access?: ShellAccess) {
  return (access?.write_paths ?? [])
    .filter((p) => p.startsWith('/'))
    .map((path) => {
      const parent = dirname(path);
      const identity = launchIdentity(parent);
      if (identity.canonical !== parent || lstatSync(path, { throwIfNoEntry: false }))
        throw Error('shell_target_unavailable');
      return identity;
    });
}
