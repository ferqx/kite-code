import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { nativeText } from './native-copy';
import type { NativeProcessOwner } from './native-processes';
export interface BranchSnapshot {
  workspace: string;
  repository: boolean;
  root: string | null;
  current: string | null;
  head: string | null;
  branches: readonly string[];
  dirty: boolean;
  changeId?: string;
  untracked?: { name: string; identity: string }[];
  discardConfirmed?: boolean;
  canSwitch: boolean;
}

export type BranchListing = Pick<BranchSnapshot, 'repository' | 'current' | 'head' | 'branches'>;

const GIT_OUTPUT_LIMIT = 1_048_576;
const GIT_TIMEOUT_MS = 15_000;

async function runGit(
  path: string,
  args: readonly string[],
  processes: NativeProcessOwner,
  localExecutable?: string,
): Promise<[boolean, string]> {
  const running = processes.start(
    localExecutable ?? 'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd: path,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        ...(localExecutable ? { GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
    {
      timeoutMs: GIT_TIMEOUT_MS,
      timeoutError: nativeText('gitTimeout'),
      launchError: nativeText('gitStartFailed'),
    },
  );
  const { child } = running;
  const output: Buffer[] = [];
  let outputBytes = 0;
  let errorBytes = 0;
  child.stdout!.on('data', (value: Buffer) => {
    outputBytes += value.length;
    if (outputBytes <= GIT_OUTPUT_LIMIT) output.push(value);
    else {
      running.stop(new Error(nativeText('gitOutputIsTooLargeToVerifyProject')));
    }
  });
  child.stderr!.on('data', (value: Buffer) => {
    errorBytes += value.length;
    if (errorBytes > GIT_OUTPUT_LIMIT) {
      running.stop(new Error(nativeText('gitOutputIsTooLargeToVerifyProject')));
    }
  });
  const code = await running.result;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(output));
  } catch {
    throw new Error(nativeText('unsupportedGitOutputEncoding'));
  }
  return [code === 0, text];
}

/** Link only a regular file recorded in a locally known GitHub remote-tracking revision. */
export async function githubFileUrl(path: string, processes: NativeProcessOwner) {
  const cwd = dirname(path);
  if (!findGitMarker(cwd)) return;
  const executable = (process.env.PATH ?? '/usr/bin:/bin')
    .split(delimiter)
    .filter(isAbsolute)
    .map((directory) => join(directory, process.platform === 'win32' ? 'git.exe' : 'git'))
    .find(existsSync);
  if (!executable) return;
  const git = (args: string[]) => runGit(cwd, args, processes, executable);
  const [rootOk, root] = await git(['rev-parse', '--show-toplevel']);
  if (!rootOk) return;
  const file = relative(realpathSync.native(root.trimEnd()), path);
  if (!file || file === '..' || file.startsWith(`..${sep}`) || isAbsolute(file)) return;
  const gitPath = file.split(sep).join('/');
  const [upstreamOk, upstream] = await git(['rev-parse', '--symbolic-full-name', '@{upstream}']);
  const ref = upstream.trimEnd();
  const tracking = upstreamOk && ref.startsWith('refs/remotes/') ? ref : 'refs/remotes/origin/HEAD';
  const remote = tracking.slice('refs/remotes/'.length).split('/', 1)[0];
  if (!remote || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(remote)) return;
  const [remoteOk, address] = await git(['remote', 'get-url', remote]);
  const repository =
    remoteOk &&
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+?)\/?$/.exec(
      address.trimEnd(),
    );
  if (!repository) return;
  const name = repository[2]!.replace(/\.git$/, '');
  if (!name || name === '.' || name === '..') return;
  const [commitOk, revision] = await git([
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${tracking}^{commit}`,
  ]);
  const commit = revision.trimEnd();
  if (!commitOk || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit)) return;
  const [treeOk, entry] = await git([
    '--literal-pathspecs',
    'ls-tree',
    '-z',
    '--full-tree',
    commit,
    '--',
    gitPath,
  ]);
  if (
    !treeOk ||
    !/^100(?:644|755) blob [a-f0-9]+\t/.test(entry) ||
    entry.slice(entry.indexOf('\t') + 1) !== `${gitPath}\0`
  )
    return;
  return `https://github.com/${repository[1]}/${name}/blob/${commit}/${gitPath.split('/').map(encodeURIComponent).join('/')}`;
}

async function readBranchFacts(
  path: string,
  processes: NativeProcessOwner,
): Promise<Omit<BranchSnapshot, 'dirty'>> {
  let canonical: string;
  try {
    canonical = realpathSync.native(path);
  } catch {
    throw new Error(nativeText('projectFolderUnavailable'));
  }
  if (canonical !== path) throw new Error(nativeText('projectPathChangedAddTheProjectAgain'));
  const markerRoot = findGitMarker(path);
  if (!markerRoot) return ordinaryDirectory(path);

  let repository: boolean;
  let rootOutput: string;
  try {
    [repository, rootOutput] = await runGit(path, ['rev-parse', '--show-toplevel'], processes);
  } catch {
    return ordinaryDirectory(path);
  }
  if (!repository) return ordinaryDirectory(path);
  const root = rootOutput.trimEnd();
  const [[hasBranch, branch], [hasHead, head], [refsOk, refs]] = await Promise.all([
    runGit(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], processes),
    runGit(path, ['rev-parse', '--verify', 'HEAD'], processes),
    runGit(path, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], processes),
  ]);
  if (!refsOk) throw new Error(nativeText('couldNotVerifyTheGitBranchOrWorkspace'));
  let canonicalRoot: string | undefined;
  try {
    canonicalRoot = realpathSync.native(root);
  } catch {
    canonicalRoot = undefined;
  }
  return {
    workspace: path,
    repository: true,
    root,
    current: hasBranch ? branch.trimEnd() : null,
    head: hasHead ? head.trimEnd() : null,
    branches: refs.split('\n').filter(Boolean),
    canSwitch: canonicalRoot === path,
  };
}

export async function listBranches(
  path: string,
  processes: NativeProcessOwner,
): Promise<BranchListing> {
  const { repository, current, head, branches } = await readBranchFacts(path, processes);
  return { repository, current, head, branches };
}

export async function queryBranch(
  path: string,
  processes: NativeProcessOwner,
): Promise<BranchSnapshot> {
  const branch = await readBranchFacts(path, processes);
  if (!branch.repository) return { ...branch, dirty: false };
  const [statusOk, status] = await runGit(
    path,
    [
      'status',
      '--porcelain=v2',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    processes,
  );
  if (!statusOk) throw new Error(nativeText('couldNotVerifyTheGitBranchOrWorkspace'));
  if (!status) return { ...branch, dirty: false };
  // Include staged blob IDs and the physical file revision, even for edits that leave XY unchanged.
  const digest = createHash('sha256').update(status);
  const untracked: NonNullable<BranchSnapshot['untracked']> = [];
  for (const row of status.split('\0')) {
    if (!row) continue;
    const name = row.startsWith('? ')
      ? row.slice(2)
      : /^1 [^ ]+ N[^ ]* (?:[^ ]+ ){5}(.+)$/su.exec(row)?.[1];
    if (!name || name.endsWith('/') || isAbsolute(name) || name.split('/').includes('..'))
      return { ...branch, dirty: true };
    if (/^\? \.kite-discard-[a-zA-Z0-9]{6}\//u.test(row)) throw Error('branch_cleanup_incomplete');
    const identity = fileRevision(join(path, name));
    digest.update(identity);
    if (row.startsWith('? ')) untracked.push({ name, identity });
  }
  return { ...branch, dirty: true, changeId: digest.digest('hex'), untracked };
}

function fileRevision(path: string) {
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!file) return 'missing';
  return [file.dev, file.ino, file.size, file.mode, file.mtimeNs, file.ctimeNs].join(':');
}

export async function switchBranch(
  path: string,
  branch: string,
  expected: BranchSnapshot,
  processes: NativeProcessOwner,
): Promise<BranchSnapshot> {
  const current = await queryBranch(path, processes);
  if (
    current.workspace !== expected.workspace ||
    current.root !== expected.root ||
    current.current !== expected.current ||
    current.head !== expected.head
  )
    throw new Error(nativeText('theProjectOrBranchChangedRefreshAndSelect'));
  if (current.current === branch) return current;
  if (!current.canSwitch) throw new Error(nativeText('openTheGitRepositoryRootToSwitchBranches'));
  if (current.dirty && !expected.discardConfirmed)
    throw new Error(nativeText('resolveUncommittedChangesAndUntrackedFilesBeforeSwitching'));
  if (expected.discardConfirmed && (!expected.changeId || current.changeId !== expected.changeId))
    throw new Error(nativeText('theProjectOrBranchChangedRefreshAndSelect'));
  if (!current.branches.includes(branch)) throw new Error(nativeText('localBranchMissing'));
  const args = [
    'switch',
    '--no-guess',
    '--no-overwrite-ignore',
    ...(expected.discardConfirmed ? ['--discard-changes'] : []),
    '--',
    branch,
  ];
  // Move only confirmed files aside so Git can check out a tracked file at the same
  // path. Keep overwrite protection for ignored files and any unexpected new files.
  const files = expected.discardConfirmed ? current.untracked : undefined;
  const holding = files?.length ? mkdtempSync(join(path, '.kite-discard-')) : undefined;
  const moved: { original: string; saved: string; revision: string }[] = [];
  const folders = new Set<string>();
  let switched = false;
  let failure: unknown;
  try {
    if (holding && files) {
      for (const { name, identity } of files) {
        const original = join(path, name);
        if (
          identity === 'missing' ||
          fileRevision(original) !== identity ||
          realpathSync.native(dirname(original)) !== dirname(original)
        )
          throw new Error(nativeText('theProjectOrBranchChangedRefreshAndSelect'));
        const saved = join(holding, name);
        for (let parent = dirname(saved); parent !== holding; parent = dirname(parent))
          folders.add(parent);
        mkdirSync(dirname(saved), { recursive: true });
        renameSync(original, saved);
        const movedFile = { original, saved, revision: '' };
        moved.push(movedFile);
        movedFile.revision = fileRevision(saved);
        // Rename changes ctime. The file identity, size, mode and mtime must still match.
        if (movedFile.revision.split(':', 5).join(':') !== identity.split(':', 5).join(':'))
          throw new Error(nativeText('theProjectOrBranchChangedRefreshAndSelect'));
      }
    }
    [switched] = await runGit(path, args, processes);
    if (!switched) throw new Error(nativeText('gitCouldNotSwitchBranchesAnotherWorkingFolder'));
  } catch (error) {
    failure = error;
  }
  if (holding) {
    let incomplete = false;
    for (const { original, saved, revision } of moved) {
      try {
        // Editors may still write to the moved inode through an open descriptor.
        if (switched && fileRevision(saved) !== revision) {
          incomplete = true;
          continue;
        }
        // Never overwrite a file recreated while Git was running.
        if (!switched) linkSync(saved, original);
        unlinkSync(saved);
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw Error('branch_cleanup_incomplete');
    try {
      for (const folder of [...folders].sort((a, b) => b.length - a.length)) rmdirSync(folder);
      rmdirSync(holding);
    } catch {
      throw Error('branch_cleanup_incomplete');
    }
  }
  if (failure) throw failure;
  const actual = await queryBranch(path, processes);
  if (actual.current !== branch) throw new Error(nativeText('branchSwitchUnconfirmed'));
  return actual;
}

function ordinaryDirectory(workspace: string): Omit<BranchSnapshot, 'dirty'> {
  return {
    workspace,
    repository: false,
    root: null,
    current: null,
    head: null,
    branches: [],
    canSwitch: false,
  };
}

function findGitMarker(path: string): string | undefined {
  for (let current = path; ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
  }
}
