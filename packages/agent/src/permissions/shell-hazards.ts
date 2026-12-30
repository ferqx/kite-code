import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { resolverFile, security, sensitive } from './file-path-hazards';
import { gitQuery, gitVerbOffset } from './git-read';
import type { Hazard, ShellAction, ShellRisk } from './shell-risk-types';
import { localGitConfiguration } from './shell-workspace-grant';

export type { ShellAction } from './shell-risk-types';

const writers = new Set([
  'cp',
  'mv',
  'tee',
  'install',
  'set-content',
  'out-file',
  'copy-item',
  'move-item',
  'add-content',
  'redirect',
  'append',
]);
const readers = new Set([
  'cat',
  'tail',
  'head',
  'less',
  'more',
  'type',
  'get-content',
  'gc',
  'base64',
  'strings',
  'wc',
  'file',
  'source',
  '.',
  'input',
  'sed',
  'awk',
  'cut',
  'sort',
  'jq',
  'xargs',
  'cp',
  'mv',
  'copy-item',
  'move-item',
  'rg',
  'grep',
]);
const script = /^(?:python(?:\d+(?:\.\d+)?)?|node|bun|sh|zsh|bash|pwsh|powershell|ruby|perl)$/;
const leaf = (word: string) =>
  (word.replaceAll('\\', '/').split('/').at(-1) ?? '')
    .replace(/\.(?:exe|cmd|com)$/iu, '')
    .toLowerCase();

// A positional argument to a script or a search flag is not a CLI verb.
const remoteVerbs = new Set([
  'publish',
  'unpublish',
  'push',
  'deploy',
  'apply',
  'destroy',
  'delete',
  'upload',
  'set',
  'merge',
  'create',
  'upgrade',
]);

function githubMutation(args: readonly string[]) {
  let i = 0;
  function nextWord() {
    while (args[i] === '-R' || args[i] === '--repo' || args[i]?.startsWith('--repo='))
      i += args[i]!.includes('=') ? 1 : 2;
    return args[i++];
  }
  const group = nextWord();
  if (!group || args.includes('--help') || args.includes('-h')) return false;
  if (group === 'api') {
    let data = false;
    let method: string | undefined;
    for (; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === '-X' || arg === '--method') method = args[++i];
      else if (/^(?:-X.+|--method=)/u.test(arg)) method = arg.replace(/^(?:-X=?|--method=)/u, '');
      else if (/^(?:-[fF]|--(?:raw-field|field|input)(?:=|$))/u.test(arg)) data = true;
    }
    return method ? !/^(?:GET|HEAD|OPTIONS)$/iu.test(method) : data;
  }
  const verb = nextWord();
  if (!verb) return false;
  if (group === 'workflow') return ['run', 'enable', 'disable'].includes(verb);
  if (group === 'run') return ['cancel', 'delete', 'rerun'].includes(verb);
  return remoteVerbs.has(verb) || ['edit', 'close', 'reopen'].includes(verb);
}

function bunMutation(args: readonly string[]) {
  const first = args[0] ?? '';
  if (first === 'run') return remoteVerbs.has(args[1] ?? '');
  if (first === 'test' || /[.](?:[cm]?[jt]sx?)$/iu.test(first)) return false;
  return args.some((a) => remoteVerbs.has(a));
}

// Distinguish a publication subcommand from arguments to a script or image.
function publishes(program: string, args: readonly string[]) {
  const before = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);
  if (before.includes('--dry-run') && !before.includes('--no-dry-run')) return false;
  let i = 0;
  if (program === 'cargo' && before[0]?.startsWith('+')) i++;
  while (before[i]?.startsWith('-')) {
    const option = before[i++]!;
    if (
      [
        '--registry',
        '--prefix',
        '--cwd',
        '--context',
        '--host',
        '-H',
        '--config',
        '--directory',
        '-C',
        '--filter',
        '--repo',
        '-R',
      ].includes(option)
    )
      i++;
  }
  const group = before[i++];
  if (program === 'gh') {
    while (before[i] === '-R' || before[i] === '--repo' || before[i]?.startsWith('--repo='))
      i += before[i]!.includes('=') ? 1 : 2;
  }
  const verb = before[i];
  if (program === 'gh')
    return (
      (group === 'pr' && verb === 'merge') ||
      (group === 'release' && (verb === 'create' || verb === 'upload'))
    );
  if (['npm', 'pnpm', 'yarn', 'cargo', 'bun', 'dotnet'].includes(program))
    return group === 'publish' || (group === 'npm' && verb === 'publish');
  if (program === 'docker') return group === 'push' || (group === 'image' && verb === 'push');
  if (program === 'twine') return group === 'upload';
  return ['vercel', 'fly', 'wrangler', 'firebase'].includes(program) && group === 'deploy';
}

function gitConfigQuery(args: readonly string[]) {
  const rest = args.filter(
    (a) =>
      !['--local', '--global', '--system', '--worktree', '--includes', '--no-includes'].includes(a),
  );
  return (
    [
      'get',
      '--get',
      '--get-all',
      '--get-regexp',
      '--get-urlmatch',
      '--list',
      'list',
      '-l',
    ].includes(rest[0] ?? '') ||
    (rest.length === 1 && !rest[0]!.startsWith('-'))
  );
}

// Operates on AST invocations only. Text arguments are never recursively treated as commands.
export function collectHazards(
  actions: ShellAction[],
  words: readonly string[],
  powershell = false,
  depth = 0,
) {
  const program = leaf(words[0] ?? '');
  const args = words.slice(1);
  const add = (reason: Hazard, targets: string[] = []) => {
    actions.push({ reason, program, targets });
  };
  const operands = args.filter((arg) => !arg.startsWith('-'));
  if (depth < 4 && (program === 'find' || program === 'xargs')) {
    const index =
      program === 'find'
        ? args.findIndex((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a)) + 1
        : args.findIndex((a) => !a.startsWith('-') && !/^\d+$/u.test(a));
    if (index >= 0 && (program === 'xargs' || index > 0)) {
      const nested: ShellAction[] = [];
      collectHazards(nested, args.slice(index), powershell, depth + 1);
      for (const a of nested) actions.push({ ...a, unbound: true });
    }
  }
  if (program === 'git') {
    const offset = gitVerbOffset(args);
    let i = offset;
    while (args[i]?.startsWith('-'))
      i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(
        args[i]!,
      )
        ? 2
        : 1;
    const start = actions.length;
    const verb = args[i];
    const tail = args.slice(i + 1);
    const flags = tail.slice(0, tail.includes('--') ? tail.indexOf('--') : tail.length);
    const has = (flag: string) => flags.includes(flag);
    // Ignore option-looking values and honor an explicit cancellation of dry-run.
    const dry =
      !has('--no-dry-run') &&
      flags.some(
        (v, index) =>
          ![
            '-e',
            '--exclude',
            '-o',
            '--push-option',
            '--receive-pack',
            '--exec',
            '--repo',
          ].includes(flags[index - 1] ?? '') &&
          (v === '--dry-run' ||
            (verb === 'clean' ? /^-[dfiqxXn]*n[dfiqxXn]*$/u : /^-[qvufdnr]*n[qvufdnr]*$/u).test(v)),
      );
    if (
      (verb === 'clean' && !dry) ||
      (verb === 'reset' && has('--hard')) ||
      (verb === 'rm' && !dry) ||
      (verb === 'restore' &&
        ((!has('--staged') && !has('-S')) ||
          has('--worktree') ||
          flags.some((v) => /^-[SWp]*W[SWp]*$/u.test(v)))) ||
      (verb === 'checkout' &&
        (tail.includes('--') ||
          has('-f') ||
          has('--force') ||
          has('--discard-changes') ||
          has('-B') ||
          has('.') ||
          has('--ours') ||
          has('--theirs'))) ||
      (verb === 'switch' &&
        (has('-f') ||
          has('--force') ||
          has('--discard-changes') ||
          has('-C') ||
          has('--force-create'))) ||
      (verb === 'branch' && (has('-D') || has('--delete') || has('-f') || has('--force'))) ||
      (verb === 'stash' && ['drop', 'clear'].includes(tail[0] ?? '')) ||
      (verb === 'worktree' && tail[0] === 'remove')
    )
      add('data_loss');
    if (verb === 'push' && !dry) add('remote_change');
    const forcedPush =
      verb === 'push' &&
      !dry &&
      (flags.some((v) =>
        /^(?:-[a-zA-Z]*f[a-zA-Z]*|--force|--force-with-lease(?:=.*)?|--mirror|--prune|--delete|-d)$/u.test(
          v,
        ),
      ) ||
        tail.some((v) => v.startsWith('+') || v.startsWith(':')));
    if (
      forcedPush ||
      (verb === 'branch' && (has('-D') || has('-f') || has('--force'))) ||
      (verb === 'rm' && !has('--cached')) ||
      ['reset', 'restore', 'clean', 'checkout', 'switch', 'stash', 'worktree'].includes(verb ?? '')
    ) {
      for (const action of actions.slice(start))
        if (action.reason === 'data_loss' || forcedPush) action.humanOnly = true;
    }
    if (verb === 'credential' || verb === 'credential-store') add('sensitive_data');
    if (
      (verb === 'config' &&
        !gitConfigQuery(tail) &&
        tail.some((v) =>
          /hooksPath|credential\.|sslVerify|safe\.directory|protocol\..*\.allow/i.test(v),
        )) ||
      (verb === 'remote' && ['set-url', 'add'].includes(tail[0] ?? ''))
    )
      add('security_change');
    if (i > offset || (verb === 'clean' && flags.some((v) => /^-[a-zA-Z]*[xX]/u.test(v))))
      for (const action of actions.slice(start)) action.unbound = true;
    return;
  }
  if (
    [
      'rm',
      'rmdir',
      'unlink',
      'shred',
      'truncate',
      'del',
      'erase',
      'remove-item',
      'clear-content',
      'format-volume',
    ].includes(program) &&
    !(
      powershell &&
      ['remove-item', 'clear-content'].includes(program) &&
      args.some((v) => /^-whatif$/i.test(v))
    )
  )
    add('data_loss', operands);
  if (program === 'find' && args.includes('-delete')) add('data_loss', operands.slice(0, 1));
  if (program === 'dd')
    add(
      'data_loss',
      args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)),
    );
  if (
    ((writers.has(program) || (program === 'sed' && args.some((a) => a.startsWith('-i')))) &&
      args.some((a) => security.test(a) || resolverFile.test(a))) ||
    (program === 'networksetup' &&
      args.some((a) => /^-set(?:dnsservers|searchdomains)$/iu.test(a))) ||
    (program === 'resolvectl' && args[0] === 'dns' && args.length > 2) ||
    (program === 'nmcli' &&
      args.some((a) => a === 'mod' || a === 'modify') &&
      args.some((a) => /dns/iu.test(a))) ||
    ['set-dnsclientserveraddress', 'set-dnsclient', 'set-dnsclientglobalsetting'].includes(program)
  )
    add('security_change');
  // Options have command-specific meanings. In particular, cp -a preserves
  // attributes but still replaces the destination, whereas tee -a appends.
  const overwrite = ['cp', 'mv', 'copy-item', 'install', 'tee', 'set-content', 'out-file'].includes(
    program,
  );
  const preservesTarget =
    (program === 'tee' && args.some((a) => a === '-a' || a === '--append')) ||
    (['cp', 'mv'].includes(program) && args.some((a) => a === '-n' || a === '--no-clobber')) ||
    (powershell && args.some((a) => /^-(?:NoClobber|Append|WhatIf)$/iu.test(a)));
  if (overwrite && !preservesTarget) {
    const targetIndex = args.findIndex((a) =>
      /^-(?:LiteralPath|Path|FilePath|Destination)$/iu.test(a),
    );
    const destinations =
      program === 'tee'
        ? operands
        : targetIndex >= 0 && !['copy-item', 'cp'].includes(program)
          ? args.slice(targetIndex + 1, targetIndex + 2)
          : program === 'set-content'
            ? operands.slice(0, 1)
            : operands.slice(-1);
    if (destinations.length)
      actions.push({ program: 'redirect', reason: 'data_loss', targets: destinations });
  } else if (
    writers.has(program) &&
    !preservesTarget &&
    args.some((a) => /^(?:--force|-f|-force)$/iu.test(a))
  )
    add('data_loss', operands.slice(-1));
  if (program === 'redirect' && args[0] && args[0] !== '/dev/null')
    add('data_loss', args.slice(0, 1));
  if (readers.has(program)) {
    const inputs = operands
      .slice(['rg', 'grep', 'sed', 'awk'].includes(program) ? 1 : 0)
      .filter((a) => sensitive.test(a));
    if (inputs.length) add('sensitive_data', inputs);
  }
  if (
    ['printenv', 'env'].includes(program) &&
    (!args.length || args.some((a) => /token|password|secret|key/i.test(a)))
  )
    add('sensitive_data');
  if (['security', 'secret-tool', 'get-credential', 'get-secret', 'cmdkey'].includes(program))
    add('sensitive_data');
  if (['curl', 'wget', 'invoke-restmethod', 'invoke-webrequest'].includes(program)) {
    if (
      args.some((a) =>
        /^(?:-[fsSLkq]*[TFdu]|--(?:upload-file|data(?:-\w+)?|form|post-file|post-data|user)(?:=|$)|-(?:Body|InFile|Headers|Credential)$|(?:Authorization|Cookie|X-Api-Key):)/u.test(
          a,
        ),
      )
    )
      add('sensitive_data');
    if (args.some((a) => /^(?:-X|--request=)?(?:post|put|delete|patch)$/i.test(a)))
      add('remote_change');
  }
  if (
    ['scp', 'sftp', 'ssh'].includes(program) ||
    (program === 'rsync' && args.some((a) => a.includes(':')))
  )
    add('remote_change');
  const start = actions.length;
  if (program === 'gh' && githubMutation(args)) {
    const checkout =
      args[0] === 'workflow' &&
      !args.some((a) => a === '--repo' || a.startsWith('--repo=') || a.startsWith('-R'));
    actions.push({
      program,
      reason: 'remote_change',
      targets: [],
      ...(checkout ? { checkout: true } : {}),
    });
  }
  if (program === 'bun' && bunMutation(args)) add('remote_change');
  if (
    [
      'npm',
      'pnpm',
      'yarn',
      'cargo',
      'docker',
      'dotnet',
      'twine',
      'helm',
      'kubectl',
      'terraform',
      'vercel',
      'fly',
      'wrangler',
      'firebase',
      'aws',
      'gcloud',
      'az',
    ].includes(program) &&
    args.some((a) => remoteVerbs.has(a))
  )
    add('remote_change');
  if (actions.length > start && publishes(program, args))
    for (const action of actions.slice(start)) action.humanOnly = true;
  if (
    [
      'set-executionpolicy',
      'set-netfirewallprofile',
      'set-mppreference',
      'set-acl',
      'icacls',
      'takeown',
      'sudo',
      'runas',
      'chown',
      'reg',
      'launchctl',
      'systemctl',
    ].includes(program) ||
    (program === 'netsh' && args.some((a) => /^(?:set|add|delete|reset|import|exec)$/iu.test(a))) ||
    (program === 'chmod' && args.some((a) => /^(?:-R|[0-7]?777|[augo]*\+[ws])$/u.test(a)))
  )
    add('security_change');
  if (script.test(program) && args.some((a) => /^(?:-[ce]|-command)$/i.test(a))) {
    const source = args[args.findIndex((a) => /^(?:-[ce]|-command)$/i.test(a)) + 1] ?? '';
    if (/\b(?:rmtree|remove|unlink|rmSync|unlinkSync|remove_all|rmdir)\s*\(/u.test(source))
      add('data_loss');
    if (
      /\b(?:requests\.(?:post|put|delete|patch)\s*\(|fetch\s*\(.*\b(?:method|body)\s*:)/iu.test(
        source,
      )
    )
      add('remote_change');
  }
}

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
// Porcelain v1 -z begins with a separate branch record when --branch is
// requested. A workflow dispatch needs the ref, not the working tree paths.
export function gitStatusEvidence(stdout: string, includeChanges: boolean) {
  const entries = stdout.split('\0').filter(Boolean);
  const branchStatus = entries[0]?.startsWith('## ') ? entries.shift()!.slice(3) : undefined;
  return { branchStatus, changes: includeChanges ? entries : [] };
}
const inspectGit = promisify(execFile);

// A bare repository inside this checkout needs no broker and no network.
// This only narrows the inferred network. Review still sees a remote mutation.
export async function offlineGitPush(
  command: string,
  root: string,
  git: string,
  signal: AbortSignal,
) {
  const push = /^git push ([A-Za-z0-9_][A-Za-z0-9_-]*) HEAD:refs\/heads\/[A-Za-z0-9_/-]+$/u.exec(
    command,
  );
  if (!push || push[0] !== command) return false;
  try {
    const config = await localGitConfiguration(root, git, signal);
    if (!config) return false;
    const { records } = config;
    const key = 'remote.' + push[1] + '.url\n';
    const matches = records.filter((r) => r.startsWith(key));
    if (matches.length !== 1) return false;
    const path = matches[0]!.slice(key.length);
    if (!/^\.\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.git$/u.test(path)) return false;
    const target = resolve(root, path);
    return (
      (await lstat(target)).isDirectory() &&
      (await realpath(target)) === target &&
      (await lstat(resolve(target, 'HEAD'))).isFile() &&
      (await lstat(resolve(target, 'objects'))).isDirectory()
    );
  } catch {
    signal.throwIfAborted();
    return false;
  }
}
export async function shellRiskFacts(
  actions: readonly ShellAction[],
  cwd: string,
  root: string,
  git: string | undefined,
  signal: AbortSignal,
  nativeScope?: ShellRisk['nativeScope'],
  externalWrite = false,
  inferredScope?: ShellRisk['inferredScope'],
  managedScratch = false,
): Promise<ShellRisk | undefined> {
  if (!actions.length) return;
  const records: unknown[] = [];
  const reasons = new Set<Hazard>();
  const objectVersions: string[] = [];
  let incomplete = false;
  const inside = (path: string, base = root) => {
    const delta = relative(base, path);
    return !isAbsolute(delta) && !/^(\.\.)([\\/]|$)/u.test(delta);
  };
  for (const action of actions) {
    if (action.unbound || action.targets.length > 32) {
      incomplete = true;
    }
    const append = action.program === 'append' && action.reason === 'data_loss';
    let needed =
      action.reason !== 'data_loss' ||
      !!action.unbound ||
      (!append && action.program !== 'redirect');
    for (const target of action.targets.slice(0, 32)) {
      const path = resolve(cwd, target);
      // A managed workdir binds relative writes, never Git checkout authority.
      const base = managedScratch && !isAbsolute(target) ? cwd : root;
      if (!inside(path, base) && !nativeScope && !externalWrite && action.program === 'redirect')
        continue;
      if (
        (externalWrite || nativeScope) &&
        isAbsolute(target) &&
        !/^[/\\]{2}/u.test(target) &&
        (process.platform !== 'win32' || /^[a-z]:[\\/]/iu.test(target)) &&
        !inside(path) &&
        !target.includes('\0') &&
        !/[?*]/u.test(target) &&
        !target.split(/[\\/]/u).includes('..')
      ) {
        // A literal external destination is reviewable without reading its contents.
        // Preserve the real path and identity in the final recheck.
        const stat = await lstat(path, { bigint: true }).catch((error) => {
          if (error.code !== 'ENOENT') incomplete = true;
          return null;
        });
        const physical = await realpath(stat ? path : resolve(path, '..')).catch(() => null);
        if (!physical || stat?.isSymbolicLink() || (stat && stat.nlink > 1n && !stat.isDirectory()))
          incomplete = true;
        objectVersions.push(
          [path, physical, stat?.dev, stat?.ino, stat?.ctimeNs, stat?.size].join(':'),
        );
        records.push([target, stat ? (stat.isDirectory() ? 'directory' : 'file') : 'absent']);
        needed = true;
        continue;
      }
      if (target.includes('\0') || !inside(path, base) || /[?*]/u.test(target)) {
        incomplete = true;
        needed = true;
        continue;
      }
      const stat = await lstat(path, { bigint: true }).catch((e) => {
        if (e.code !== 'ENOENT') {
          incomplete = true;
          needed = true;
        }
        return null;
      });
      if (!stat) {
        if ((nativeScope || managedScratch) && (append || action.program === 'redirect')) {
          const parent = resolve(path, '..');
          const actual = await realpath(parent).catch(() => null);
          if (actual && !inside(actual, base)) {
            needed = true;
            incomplete = true;
          }
        }
        records.push([target, 'absent']);
        continue;
      }
      const alias = stat.isSymbolicLink() || (await realpath(path).catch(() => null)) !== path;
      if (append && !alias && stat.nlink === 1n) continue;
      needed = true;
      if (alias || (stat.nlink > 1n && (nativeScope || managedScratch))) incomplete = true;
      objectVersions.push([target, stat.dev, stat.ino, stat.ctimeNs, stat.size].join(':'));
      records.push([target, stat.isDirectory() ? 'directory' : 'file']);
    }
    if (needed) reasons.add(action.reason);
  }
  if (!reasons.size) return;
  const gitChange = actions.some((a) => a.program === 'git');
  // A standalone GitHub Actions invocation can name a ref without a git
  // command in the same proposal. Provide local checkout context when
  // available. Do not treat local status as the state of a remote runner.
  if (gitChange || actions.some((a) => a.program === 'gh' && a.checkout)) {
    try {
      if (!git || !inside(cwd) || (await realpath(cwd)) !== cwd) throw Error();
      const repository = resolve(root, '.git');
      if (
        !(await lstat(repository)).isDirectory() ||
        (await realpath(repository)) !== repository ||
        !(await lstat(resolve(repository, 'config'))).isFile()
      )
        throw Error();
      const env = {
        PATH: process.env.SystemRoot ? process.env.SystemRoot + '\\System32' : '/usr/bin:/bin',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        GIT_CEILING_DIRECTORIES: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
      };
      const options = { cwd, env, timeout: 2500, maxBuffer: 65536, signal, windowsHide: true };
      const safe = [
        '--no-pager',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
      ];
      const top = await inspectGit(git, [...safe, 'rev-parse', '--show-toplevel'], options);
      if (resolve(top.stdout.trimEnd()) !== root) throw Error();
      const config = await inspectGit(
        git,
        [...safe, 'config', '--local', '--no-includes', '--list'],
        options,
      );
      if (/^(?:filter\.|include|extensions\.|core\.worktree|submodule\.)/im.test(config.stdout))
        throw Error();
      const status = await inspectGit(
        git,
        [
          ...gitQuery(
            ['status', '--porcelain', gitChange ? '-uall' : '-uno', '-z', '--branch'],
            false,
          )!,
          '--ignore-submodules=all',
          '--no-renames',
        ],
        options,
      );
      // A path may keep the same Git status while the user replaces its contents.
      const { changes, branchStatus } = gitStatusEvidence(status.stdout, gitChange);
      if (changes.length > 128) incomplete = true;
      const types: string[] = [];
      for (const change of changes.slice(0, 128)) {
        signal.throwIfAborted();
        const target = resolve(root, change.slice(3));
        if (!inside(target) || change.includes('\ufffd')) {
          incomplete = true;
          continue;
        }
        const stat = await lstat(target, { bigint: true }).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        types.push(
          !stat
            ? 'absent'
            : stat.isDirectory()
              ? 'directory'
              : stat.isFile()
                ? 'file'
                : stat.isSymbolicLink()
                  ? 'symlink'
                  : 'other',
        );
        objectVersions.push(
          stat
            ? [target, stat.dev, stat.ino, stat.ctimeNs, stat.size].join(':')
            : target + ':absent',
        );
      }
      const head = await inspectGit(git, [...safe, 'rev-parse', '--verify', 'HEAD'], options).catch(
        () => null,
      );
      const remotes = config.stdout.split('\n').filter((s) => /^remote\..*\.(push)?url=/i.test(s));
      objectVersions.push(hash(config.stdout));
      records.push({
        head: head?.stdout.trim() ?? null,
        ...(branchStatus ? { branchStatus } : {}),
        ...(gitChange ? { status: changes, statusPathTypes: types } : {}),
        ...(reasons.has('remote_change')
          ? { remotes: remotes.map((s) => s.replace(/\/\/[^/@]*@/g, '//').split(/[?#]/u)[0]) }
          : {}),
      });
    } catch {
      signal.throwIfAborted();
      if (gitChange) incomplete = true;
    }
  }
  signal.throwIfAborted();
  const data = JSON.stringify(records);
  return {
    cwd,
    reasons: [...reasons],
    actions: actions.slice(0, 32).map((a) => ({ ...a, targets: a.targets.slice(0, 32) })),
    evidence: data.slice(0, 8192),
    incomplete: incomplete || data.length > 8192,
    ...(nativeScope ? { nativeScope } : {}),
    ...(inferredScope ? { inferredScope } : {}),
    fingerprint: hash(
      JSON.stringify([
        cwd,
        data,
        [...reasons],
        incomplete,
        objectVersions,
        ...(nativeScope ? [nativeScope] : []),
        ...(inferredScope ? [inferredScope] : []),
      ]),
    ),
  };
}
