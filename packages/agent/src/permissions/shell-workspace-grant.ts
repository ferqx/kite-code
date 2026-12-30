import { execFile } from 'node:child_process';
import { type BigIntStats, constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CapabilityBinding, GrantCandidate } from '../permission-grants';
import { grantDigest, grantScopeDigest } from '../permission-grants';

// Keep the actual network target fixed. Only the name of a single branch can vary.
// Reject quotes, separators, options, wildcards, userinfo, custom transports and aliases.
export function branchQuery(command: string) {
  const match =
    /^git ls-remote (https:\/\/[a-z0-9]+(?:[.-][a-z0-9]+)+\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+(?:\.git)?) (?:HEAD|refs\/heads\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)$/u.exec(
      command,
    );
  return match?.[0] === command && command.length <= 1024 ? match[1] : undefined;
}

const inspectGit = promisify(execFile);

// Allow Git itself to parse its local config. Never load referenced files,
// inherit login settings, invoke a transport, or put config values in grants.
export async function localGitConfiguration(cwd: string, git: string, signal: AbortSignal) {
  const directory = join(cwd, '.git');
  const config = join(directory, 'config');
  const identity = async () => {
    const entry = await lstat(directory, { bigint: true });
    if (!entry.isDirectory()) return;
    const file = await lstat(config, { bigint: true });
    if (!file.isFile() || file.size > 65536n) return;
    return [entry.dev, entry.ino, file.dev, file.ino, file.ctimeNs, file.mtimeNs, file.size].map(
      String,
    );
  };
  try {
    const stamp = await identity();
    if (!stamp) return;
    const { stdout } = await inspectGit(
      git,
      [
        '--no-pager',
        '--no-optional-locks',
        'config',
        '--file',
        config,
        '--no-includes',
        '--null',
        '--list',
      ],
      {
        cwd,
        env: {
          PATH: process.env.SystemRoot ? process.env.SystemRoot + '\\System32' : '/usr/bin:/bin',
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          GIT_CEILING_DIRECTORIES: cwd,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          GIT_ALLOW_PROTOCOL: '',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
        },
        timeout: 2500,
        maxBuffer: 65536,
        signal,
        windowsHide: true,
      },
    );
    const records = stdout.split('\0');
    if (
      records.some((r) =>
        /^(?:include|extensions\.|url\.|core\.worktree|remote\..*\.(?:pushurl|receivepack|vcs)\n)/iu.test(
          r,
        ),
      )
    )
      return;
    if ((await identity())?.join(':') !== stamp.join(':')) return;
    return { stamp, records };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

export function workspaceCommand(
  capability: CapabilityBinding,
  url: string,
  verified: { prefix: string[]; environmentDigest: string },
): GrantCandidate | undefined {
  if (
    verified.prefix.length !== 2 ||
    verified.prefix[0] !== 'git' ||
    verified.prefix[1] !== 'ls-remote' ||
    !/^[a-f0-9]{64}$/.test(verified.environmentDigest)
  )
    return;
  const candidate = {
    ruleId: 'builtin.shell.command',
    contractId: 'builtin.shell.workspace-command',
    scope: {
      prefix: verified.prefix,
      environmentDigest: grantDigest({ environment: verified.environmentDigest, url }),
    },
    bindings: [capability],
    presentation: {
      label: '此工作区以后允许查询该仓库的分支',
      details: [
        url,
        '仅允许 git ls-remote 查询 HEAD 或单个 refs/heads/ 分支。仅限同一用户、工作区、程序与执行范围。',
      ],
    },
  };
  return { ...candidate, scopeDigest: grantScopeDigest(candidate) };
}

const scriptFile =
  /^(?:node|bun|python3?|sh|bash) (?:\.\/)?([a-zA-Z0-9_-]+\.(?:mjs|cjs|ts|js|py|sh))$/u;
const fileIdentity = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String);

// Parse only a bounded regular manifest. Never run scripts, inspect their
// contents, or place package commands in the grant or its presentation.
async function packageEntries(file: string, info: BigIntStats, name: string) {
  if (info.size > 262144n || info.nlink !== 1n) return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const unchanged = async () =>
      fileIdentity(await handle.stat({ bigint: true })).join(':') === fileIdentity(info).join(':');
    if (!(await unchanged())) return;
    const body = Buffer.alloc(Number(info.size));
    if (
      (await handle.read(body, 0, body.length, 0)).bytesRead !== body.length ||
      !(await unchanged())
    )
      return;
    const scripts: unknown = JSON.parse(body.toString('utf8'))?.scripts;
    if (!scripts || typeof scripts !== 'object' || !Object.hasOwn(scripts, name)) return;
    const entries = new Set<string>();
    for (const key of [`pre${name}`, name, `post${name}`]) {
      if (!Object.hasOwn(scripts, key)) continue;
      const value = (scripts as Record<string, unknown>)[key];
      const entry = typeof value === 'string' ? scriptFile.exec(value)?.[1] : undefined;
      if (!entry) return;
      entries.add(entry);
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/** Only consider direct, workspace-root script entries. Never follow links or open script contents. */
export async function scriptRevision(
  cwd: string,
  command: string,
  workdir: unknown,
): Promise<Record<string, string> | null> {
  // Bun's built-in test runner discovers arbitrary files, unlike 'bun run test'.
  if (command === 'bun test') return null;
  const script = scriptFile.exec(command)?.[1];
  const packageScript = /^(?:npm|bun|pnpm|yarn) (?:test|run ([a-zA-Z0-9_-]+))$/u.exec(command);
  if (!script && !packageScript) {
    if (
      /(?:^|[;&|])\s*(?:\.{0,2}\/|[a-z]:[\\/])/iu.test(command.trim()) ||
      /(?:^|[\s;&|/])(?:npm|bun|yarn|pnpm|python(?:[0-9.]+)?|node|sh|bash|zsh|dash|ruby|perl|deno|pwsh|powershell|cmd|source)(?:\.exe)?(?:\s|$)|\.(?:[mc]?js|ts|py|sh|zsh|rb|pl|ps1|bat|cmd)(?:\s|$)/iu.test(
        command.replace(/['"`]/gu, ''),
      )
    )
      return null;
    return {};
  }
  if (workdir !== undefined && workdir !== '.') return null;
  const stamps: string[][] = [];
  const required = new Set(script ? [script] : ['package.json']);
  const files = new Set([
    'package.json',
    'bun.lock',
    'bun.lockb',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    ...required,
  ]);
  for (const name of files) {
    try {
      const file = join(cwd, name);
      const info = await lstat(file, { bigint: true });
      if (!info.isFile()) return null;
      stamps.push([name, ...fileIdentity(info)]);
      if (packageScript && name === 'package.json') {
        const entries = await packageEntries(file, info, packageScript[1] ?? 'test');
        if (!entries) return null;
        for (const entry of entries) {
          required.add(entry);
          files.add(entry);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || required.has(name)) return null;
    }
  }
  return { scriptDigest: grantDigest(stamps) };
}
