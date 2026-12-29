import { existsSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { processProfile } from '../files-native-binding';

// The N-API layout matches native/process-policy/src/seatbelt.rs. The host supplies
// only paths and typed grants. No path is interpreted as a profile fragment.
interface Profile {
  reads?: string[];
  readFiles?: string[];
  resourceRoot?: string;
  selectedFiles?: string[];
  metadata?: string[];
  maps: string[];
  executables: string[];
  writes: string[];
  create?: string[];
  locked: string[];
  lockedFiles: string[];
  privateRoots: string[];
  deniedFiles: string[];
  missing: string[];
  ancestors: string[];
  temp: string[];
  hidden?: string[];
  source?: string;
  sourceAncestors?: string[];
  managed?: string[];
  managedParents?: string[];
  full?: boolean;
  fork?: boolean;
  network?: 'none' | 'internet' | 'localhost' | 'proxy' | 'loopback';
  executableTemp?: string;
}
export function compileProfile(p: Profile, port = 0) {
  return processProfile(
    [
      p.reads ?? [],
      p.readFiles ?? [],
      p.metadata ?? [],
      p.maps,
      p.executables,
      p.writes,
      p.create ?? [],
      p.locked,
      p.lockedFiles,
      p.privateRoots,
      p.deniedFiles,
      p.missing,
      p.ancestors,
      p.temp,
      p.hidden ?? [],
      p.sourceAncestors ?? [],
      p.managed ?? [],
      p.managedParents ?? [],
      ...(p.executableTemp ? [[p.executableTemp]] : p.selectedFiles?.length ? [[]] : []),
      ...(p.selectedFiles?.length ? [[p.resourceRoot!], p.selectedFiles] : []),
    ],
    !!p.fork,
    !!p.full,
    p.network ?? 'none',
    port,
    p.source,
  );
}

/** Fixed restricted macOS policy. No caller-supplied profile or network/filesystem mode. */
export function confinedProfile(
  workspace: string,
  temp: string,
  readonlyRoots: readonly string[],
  executables: readonly string[],
  protectedRoots: readonly string[],
  protectedFiles: readonly string[] = [],
  missingPrivateParents: readonly string[] = [],
  host?: {
    maps: string[];
    publish?: string;
    resourceRoot?: string;
    selectedFiles?: string[];
    lockedInput?: string;
    readFiles?: string[];
    metadata?: string[];
    loopback?: boolean;
    localConnect?: boolean;
    executableTemp?: boolean;
  },
): string {
  const system = [
    '/System',
    '/bin',
    '/sbin',
    '/usr/bin',
    '/usr/sbin',
    '/usr/lib',
    '/usr/libexec',
    '/usr/share',
  ]
    .filter(existsSync)
    .map((path) => realpathSync.native(path));
  const systemFiles = ['/private/var/select/sh']
    .filter(existsSync)
    .flatMap((path) => [path, realpathSync.native(path)]);
  const reads = [...new Set([workspace, temp, ...system, ...readonlyRoots])];
  const ancestors = new Set<string>();
  for (const root of [...reads, ...executables, ...systemFiles]) {
    let current = root;
    while (dirname(current) !== current) {
      current = dirname(current);
      ancestors.add(current);
    }
  }
  const parents = new Set<string>();
  for (const path of protectedFiles)
    for (let current = dirname(path); dirname(current) !== current; current = dirname(current))
      parents.add(current);
  return compileProfile({
    reads,
    resourceRoot: host?.resourceRoot,
    selectedFiles: host?.selectedFiles,
    readFiles: [
      ...executables,
      ...systemFiles,
      ...(host?.readFiles ?? []),
      ...(host?.selectedFiles ?? []),
    ],
    metadata: [...ancestors, ...(host?.metadata ?? [])],
    maps: [...system, ...(host?.maps ?? [])],
    executables: [...executables],
    writes: [workspace, temp],
    create: host?.publish ? [host.publish] : [],
    locked: [...readonlyRoots, ...(host?.lockedInput ? [host.lockedInput] : [])],
    lockedFiles: [...executables],
    privateRoots: [...protectedRoots],
    deniedFiles: [...protectedFiles],
    missing: [...missingPrivateParents],
    ancestors: [...parents],
    temp: [temp],
    network: host?.loopback ? 'loopback' : host?.localConnect ? 'localhost' : 'none',
    ...(host?.executableTemp ? { executableTemp: temp } : {}),
    fork: !!host,
  });
}
