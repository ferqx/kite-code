import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  type GitSnapshot,
  inside,
  PATCH_BYTES,
  type RepositoryRead,
  retireSnapshot,
  STATUS_BYTES,
} from './contracts';
import type { NativeWorkspaceChanges } from './core';

export async function git(
  this: Pick<NativeWorkspaceChanges, 'check' | 'processes'>,
  lease: RepositoryRead,
  cwd: string,
  args: string[],
  limit = STATUS_BYTES,
  original = false,
) {
  this.check(lease);
  const snapshot = original ? undefined : lease.snapshot;
  const sourceConfig = original && args[0] === 'config';
  const running = this.processes.start(
    'git',
    [
      '--no-pager',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      ...(sourceConfig ? [] : ['-c', 'core.attributesFile=/dev/null']),
      ...args,
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        SystemRoot: process.env.SystemRoot,
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        HOME: sourceConfig ? process.env.HOME : undefined,
        USERPROFILE: sourceConfig ? process.env.USERPROFILE : undefined,
        XDG_CONFIG_HOME: sourceConfig ? process.env.XDG_CONFIG_HOME : undefined,
        GIT_CONFIG_NOSYSTEM: sourceConfig ? undefined : '1',
        GIT_CONFIG_GLOBAL: sourceConfig ? undefined : '/dev/null',
        GIT_LITERAL_PATHSPECS: '1',
        GIT_ATTR_NOSYSTEM: '1',
        ...(snapshot
          ? {
              GIT_DIR: snapshot.path,
              GIT_COMMON_DIR: snapshot.path,
              GIT_WORK_TREE: cwd,
              GIT_INDEX_FILE: lease.index ?? join(snapshot.path, 'index'),
              GIT_OBJECT_DIRECTORY: lease.privateObjects
                ? join(snapshot.path, 'objects')
                : snapshot.objects,
            }
          : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
    {
      timeoutMs: 10000,
      timeoutError: 'workspace_changes_timeout',
      launchError: 'workspace_changes_git_unavailable',
    },
  );
  if (snapshot) snapshot.active++;
  const chunks: Buffer[] = [];
  let bytes = 0,
    errors = 0,
    truncated = false;
  const cancel = () => running.stop(Error('workspace_changes_stale'));
  lease.abort.signal.addEventListener('abort', cancel, { once: true });
  running.child.stdout!.on('data', (chunk: Buffer) => {
    const remaining = limit - bytes;
    if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
    bytes += chunk.length;
    if (bytes > limit) {
      truncated = true;
      running.stop(Error('workspace_changes_limit'));
    }
  });
  running.child.stderr!.on('data', (chunk: Buffer) => {
    errors += chunk.length;
    if (errors > PATCH_BYTES) running.stop(Error('workspace_changes_error_limit'));
  });
  let code: number | null;
  try {
    code = await running.result;
  } catch (error) {
    if (!truncated) throw error;
    code = null;
  } finally {
    lease.abort.signal.removeEventListener('abort', cancel);
    if (snapshot) {
      snapshot.active--;
      if (snapshot.retired) retireSnapshot(snapshot);
    }
  }
  this.check(lease);
  return {
    code,
    // Streaming decode retains an incomplete trailing code point instead of replacing it.
    text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks), {
      stream: truncated,
    }),
    truncated,
  };
}

export async function checkFilters(
  this: NativeWorkspaceChanges,
  lease: RepositoryRead,
  root: string,
) {
  const filters = await this.git(
    lease,
    root,
    [
      'config',
      '--show-scope',
      '--name-only',
      '--null',
      '--get-regexp',
      '^filter\\..*\\.(clean|process)$',
    ],
    65536,
    true,
  );
  if (filters.truncated) throw Error('workspace_changes_filters_unsupported');
  if (filters.code === 1) return false;
  if (filters.code !== 0) throw Error('workspace_changes_metadata_unavailable');
  const records = filters.text.split('\0');
  if (
    process.platform !== 'win32' ||
    records.pop() !== '' ||
    records.length === 0 ||
    records.length % 2 !== 0 ||
    !records.every((record, index) =>
      index % 2 === 0 ? record === 'system' : /^filter\.lfs\.(clean|process)$/.test(record),
    )
  )
    throw Error('workspace_changes_filters_unsupported');
  return true;
}

/** Git for Windows registers LFS system-wide. Check usage with the isolated Git config. */
export async function checkSystemLfs(
  this: NativeWorkspaceChanges,
  lease: RepositoryRead,
  root: string,
  paths?: string[],
) {
  const result = paths
    ? await this.git(lease, root, ['check-attr', '-z', 'filter', '--', ...paths])
    : await this.git(
        lease,
        root,
        [
          '--no-literal-pathspecs',
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '--',
          ':(attr:filter=lfs)',
        ],
        1,
      );
  if (
    result.truncated ||
    (paths
      ? result.text.split('\0').some((value, index) => index % 3 === 2 && value === 'lfs')
      : result.text)
  )
    throw Error('workspace_changes_filters_unsupported');
  if (result.code !== 0) throw Error('workspace_changes_metadata_unavailable');
}

export async function checkAttributes(
  this: NativeWorkspaceChanges,
  lease: RepositoryRead,
  root: string,
) {
  const [info, configured] = await Promise.all([
    this.git(
      lease,
      root,
      ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'],
      4096,
      true,
    ),
    this.git(lease, root, ['config', '--path', '--get', 'core.attributesfile'], 4096, true),
  ]);
  if (
    info.code !== 0 ||
    info.truncated ||
    ![0, 1].includes(configured.code ?? -1) ||
    configured.truncated
  )
    throw Error('workspace_changes_metadata_unavailable');
  const globalPath =
    configured.code === 0
      ? resolve(root, configured.text.replace(/\r?\n$/, ''))
      : join(
          process.env.XDG_CONFIG_HOME ||
            join(process.env.HOME || process.env.USERPROFILE || homedir(), '.config'),
          'git',
          'attributes',
        );
  for (const path of [info.text.replace(/\r?\n$/, ''), globalPath]) {
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size) throw Error('workspace_changes_attributes_unsupported');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export async function readExclude(this: NativeWorkspaceChanges, path: string) {
  let canonical: string;
  try {
    canonical = await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (this.protectedRoots.some((p) => inside(p, canonical)))
    throw Error('workspace_changes_protected_root');
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024)
      throw Error('workspace_changes_excludes_unsupported');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > stat.size) throw Error('workspace_changes_excludes_unsupported');
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** Never load source config or info/attributes in a command that inspects worktree bytes. */
export async function snapshotGit(
  this: NativeWorkspaceChanges,
  lease: RepositoryRead,
  root: string,
  managed?: { gitDirectory: string; commonDirectory: string },
) {
  const discover = async (args: string[]) => {
    const value = await this.git(lease, root, ['rev-parse', ...args], 4096);
    if (value.code !== 0 || value.truncated) throw Error('workspace_changes_metadata_unavailable');
    return value.text.replace(/\r?\n$/, '');
  };
  const scalarKeys: Record<string, readonly string[]> = {
    filemode: ['true', 'false'],
    ignorecase: ['true', 'false'],
    symlinks: ['true', 'false'],
    autocrlf: ['true', 'false', 'input'],
    eol: ['lf', 'crlf', 'native'],
  };
  const [systemLfs, , scalars, format, shared, infoExclude, excludes, index, objects] =
    await Promise.all([
      this.checkFilters(lease, root),
      this.checkAttributes(lease, root),
      Promise.all(
        Object.entries(scalarKeys).map(async ([key, allowed]) => {
          const value = await this.git(lease, root, ['config', '--get', `core.${key}`], 128, true);
          if (value.code === 1) return '';
          const scalar = value.text.trim().toLowerCase();
          if (value.code !== 0 || value.truncated || !allowed.includes(scalar))
            throw Error('workspace_changes_config_unsupported');
          return `${key} = ${scalar}\n`;
        }),
      ),
      discover(['--show-object-format']),
      discover(['--shared-index-path']),
      discover(['--path-format=absolute', '--git-path', 'info/exclude']).then((path) =>
        this.readExclude(path),
      ),
      this.git(lease, root, ['config', '--path', '--get', 'core.excludesfile'], 4096, true),
      discover(['--path-format=absolute', '--git-path', 'index']),
      discover(['--path-format=absolute', '--git-path', 'objects']).then((path) => realpath(path)),
    ]);
  const scalarConfig = scalars.join('');
  if (!['sha1', 'sha256'].includes(format)) throw Error('workspace_changes_unsupported_repository');
  if (shared) throw Error('workspace_changes_split_index_unsupported');
  if (![0, 1].includes(excludes.code ?? -1) || excludes.truncated)
    throw Error('workspace_changes_excludes_unsupported');
  const globalExcludePath =
    excludes.code === 0
      ? resolve(root, excludes.text.replace(/\r?\n$/, ''))
      : join(
          process.env.XDG_CONFIG_HOME ||
            join(process.env.HOME || process.env.USERPROFILE || homedir(), '.config'),
          'git',
          'ignore',
        );
  const globalExclude = await this.readExclude(globalExcludePath);
  if (this.protectedRoots.some((p) => inside(p, objects) || inside(p, index)))
    throw Error('workspace_changes_protected_root');
  if (
    managed &&
    (relative(join(managed.gitDirectory, 'index'), index) !== '' ||
      relative(join(managed.commonDirectory, 'objects'), objects) !== '')
  )
    throw Error('workspace_changes_unsafe_root');
  let indexBytes: Buffer | undefined;
  try {
    const handle = await open(index, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      const limit = 16 * 1024 * 1024;
      if (!stat.isFile() || stat.size > limit) throw Error('workspace_changes_index_too_large');
      const buffer = Buffer.alloc(Math.min(stat.size + 1, limit + 1));
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > stat.size || offset > limit) throw Error('workspace_changes_index_too_large');
      indexBytes = buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  this.check(lease);
  const path = await mkdtemp(join(tmpdir(), 'kite-git-observation-'));
  const snapshot: GitSnapshot = { path, objects, active: 1, retired: false };
  lease.snapshot = snapshot;
  try {
    this.check(lease);
    await mkdir(join(path, 'refs'));
    await mkdir(join(path, 'objects'));
    await mkdir(join(path, 'info'));
    if (infoExclude) await writeFile(join(path, 'info', 'exclude'), infoExclude, { mode: 0o600 });
    await writeFile(join(path, 'global-exclude'), globalExclude ?? Buffer.alloc(0), {
      mode: 0o600,
    });
    await writeFile(
      join(path, 'config'),
      `[core]\nrepositoryformatversion = ${format === 'sha256' ? 1 : 0}\nbare = false\nfilemode = ${process.platform !== 'win32'}\n${scalarConfig}excludesfile = ${JSON.stringify(join(path, 'global-exclude'))}\n${format === 'sha256' ? '[extensions]\nobjectformat = sha256\n' : ''}`,
      { mode: 0o600 },
    );
    await writeFile(
      join(path, 'HEAD'),
      lease.head ? `${lease.head}\n` : 'ref: refs/heads/unborn\n',
      { mode: 0o600 },
    );
    if (indexBytes) await writeFile(join(path, 'index'), indexBytes, { mode: 0o600 });
    if (systemLfs) await this.checkSystemLfs(lease, root);
    this.check(lease);
  } catch (error) {
    snapshot.retired = true;
    throw error;
  } finally {
    snapshot.active--;
    if (snapshot.retired) retireSnapshot(snapshot);
  }
}
