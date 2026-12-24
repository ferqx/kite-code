import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gitQuery } from './git-read';

import type { Hazard, ShellAction, ShellRisk } from './shell-risk-types';

export type { ShellAction } from './shell-risk-types';

const sensitive =
  /(?:^|[\\/=:])(?:\.env(?:\.[^/\\]*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|ed25519|ecdsa)|[^/\\]+\.(?:pem|key|p12|pfx)|\.git[\\/]credentials)(?:[\\/]|$)/i;
const security =
  /(?:^|[\\/])(?:\.git[\\/](?:hooks|config)|\.github[\\/]workflows|\.ssh[\\/]authorized_keys|\.bashrc|\.zshrc|\.profile|sudoers|LaunchAgents|CurrentVersion[\\/]Run)(?:[\\/]|$)/i;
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

// Operates on AST invocations only. Text arguments are never recursively treated as commands.
export function collectHazards(
  actions: ShellAction[],
  words: readonly string[],
  powershell = false,
) {
  const program = leaf(words[0] ?? '');
  const args = words.slice(1);
  const add = (reason: Hazard, targets: string[] = []) => {
    actions.push({ reason, program, targets });
  };
  const operands = args.filter((arg) => !arg.startsWith('-'));
  if (program === 'git') {
    let i = 0;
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
    const dry = has('--dry-run') || flags.some((v) => /^-[a-zA-Z]*n[a-zA-Z]*$/u.test(v));
    if (
      (verb === 'clean' && !dry) ||
      (verb === 'reset' && has('--hard')) ||
      (verb === 'rm' && !dry) ||
      (verb === 'restore' &&
        ((!has('--staged') && !has('-S')) || has('--worktree') || has('-W'))) ||
      (verb === 'checkout' &&
        (tail.includes('--') ||
          has('-f') ||
          has('--force') ||
          has('.') ||
          has('--ours') ||
          has('--theirs'))) ||
      (verb === 'switch' && (has('-f') || has('--discard-changes'))) ||
      (verb === 'branch' && (has('-D') || has('--delete'))) ||
      (verb === 'stash' && ['drop', 'clear'].includes(tail[0] ?? '')) ||
      (verb === 'worktree' && tail[0] === 'remove')
    )
      add('data_loss');
    if (verb === 'push' && !dry) add('remote_change');
    if (verb === 'credential' || verb === 'credential-store') add('sensitive_data');
    if (
      (verb === 'config' &&
        !has('--get') &&
        !has('--list') &&
        tail.some((v) =>
          /hooksPath|credential\.|sslVerify|safe\.directory|protocol\..*\.allow/i.test(v),
        )) ||
      (verb === 'remote' && ['set-url', 'add'].includes(tail[0] ?? ''))
    )
      add('security_change');
    if (i > 0) for (const action of actions.slice(start)) action.unbound = true;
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
  if (writers.has(program) && args.some((a) => security.test(a))) add('security_change');
  if (writers.has(program) && args.some((a) => /^(?:--force|-f|-Force)$/u.test(a)))
    add('data_loss', operands.slice(-1));
  if (program === 'redirect' && args[0] && args[0] !== '/dev/null')
    add('data_loss', args.slice(0, 1));
  if (
    readers.has(program) &&
    operands
      .slice(['rg', 'grep', 'sed', 'awk'].includes(program) ? 1 : 0)
      .some((a) => sensitive.test(a))
  )
    add('sensitive_data');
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
        /^(?:-T|-F|-d|-H|-u|--(?:upload-file|data(?:-\w+)?|form|post-file|post-data|header|user)(?:=|$)|-(?:Body|InFile|Headers|Credential)$)/u.test(
          a,
        ),
      )
    )
      add('sensitive_data');
    if (args.some((a) => /^(?:-X)?(?:post|put|delete|patch)$/i.test(a))) add('remote_change');
  }
  if (
    ['scp', 'sftp', 'ssh'].includes(program) ||
    (program === 'rsync' && args.some((a) => a.includes(':')))
  )
    add('remote_change');
  if (
    [
      'npm',
      'pnpm',
      'yarn',
      'bun',
      'cargo',
      'docker',
      'dotnet',
      'twine',
      'helm',
      'kubectl',
      'terraform',
      'gh',
      'vercel',
      'fly',
      'wrangler',
      'firebase',
      'aws',
      'gcloud',
      'az',
    ].includes(program) &&
    args.some((a) =>
      [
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
      ].includes(a),
    )
  )
    add('remote_change');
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
      'netsh',
    ].includes(program) ||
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
const inspectGit = promisify(execFile);
export async function shellRiskFacts(
  actions: readonly ShellAction[],
  cwd: string,
  root: string,
  git: string | undefined,
  signal: AbortSignal,
): Promise<ShellRisk | undefined> {
  if (!actions.length) return;
  const records: unknown[] = [];
  const reasons = new Set<Hazard>();
  let incomplete = false;
  const inside = (path: string) => {
    const delta = relative(root, path);
    return !isAbsolute(delta) && !/^(\.\.)([\\/]|$)/u.test(delta);
  };
  for (const action of actions) {
    if (action.unbound || action.targets.length > 32) {
      incomplete = true;
    }
    let needed = action.program !== 'redirect';
    for (const target of action.targets.slice(0, 32)) {
      const path = resolve(cwd, target);
      if (action.program === 'redirect' && !inside(path)) continue;
      if (target.includes('\0') || !inside(path) || /[?*]/u.test(target)) {
        incomplete = true;
        needed = true;
        continue;
      }
      const stat = await lstat(path, { bigint: true }).catch(() => null);
      if (!stat) {
        records.push([target, 'absent']);
        continue;
      }
      needed = true;
      if (stat.isSymbolicLink() || (await realpath(path).catch(() => null)) !== path)
        incomplete = true;
      records.push([
        target,
        String(stat.dev),
        String(stat.ino),
        String(stat.ctimeNs),
        String(stat.size),
        stat.isDirectory() ? 'directory' : 'file',
      ]);
    }
    if (needed) reasons.add(action.reason);
  }
  if (!reasons.size) return;
  if (actions.some((a) => a.program === 'git')) {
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
        [...gitQuery(['status', '--porcelain', '-uall'], false)!, '--ignore-submodules=all'],
        options,
      );
      const head = await inspectGit(git, [...safe, 'rev-parse', '--verify', 'HEAD'], options).catch(
        () => null,
      );
      const remotes = config.stdout.split('\n').filter((s) => /^remote\..*\.(push)?url=/i.test(s));
      records.push({
        head: head?.stdout.trim() ?? null,
        status: status.stdout,
        config: hash(config.stdout),
        remotes: remotes.map((s) => s.replace(/\/\/[^/@]*@/g, '//[redacted]@')),
      });
    } catch {
      signal.throwIfAborted();
      incomplete = true;
    }
  }
  signal.throwIfAborted();
  const data = JSON.stringify(records);
  return {
    reasons: [...reasons],
    evidence: data.slice(0, 8192),
    incomplete: incomplete || data.length > 8192,
    fingerprint: hash(JSON.stringify([data, [...reasons], incomplete])),
  };
}
