import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  createWriteStream,
  fstatSync,
  mkdtempSync,
  openSync,
  realpathSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import {
  marketplaceGitProxyEnv,
  marketplaceGitRef,
  normalizeMarketplaceRepository,
} from './agent-marketplace-git';
import {
  type AgentPluginFiles,
  assertAgentPluginFilePath,
  diskPluginFiles,
  visitFileRange,
} from './agent-plugin-files';
import {
  documentBytes,
  registerSkillSnapshotPath,
  safeSegment,
  fileLimit as skillBlobLimit,
  skillDepthLimit,
  snapshotBytes as skillSnapshotLimit,
} from './skill-snapshot-limits';

export { assertAgentPluginFilePath } from './agent-plugin-files';

const metadataLimit = 1024 * 1024;
const maximumSkillTreeEntries = 4096;
const githubOwner = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?';
const githubRepo = '[A-Za-z0-9_.-]{1,100}';
const githubSource = new RegExp(
  `^(?:https://github\\.com/)?(${githubOwner})/(${githubRepo})/?$`,
  'u',
);
const shaPattern = /^[a-f0-9]{40}$/u;
const inputShaPattern = /^[a-f0-9]{40}$/iu;
const text = new TextDecoder('utf-8', { fatal: true });

interface GithubPackage<Files> {
  source: string;
  revision: string;
  files: Files;
}
export type GithubAgentPlugin = GithubPackage<AgentPluginFiles> & { dispose(): Promise<void> };

function archiveInvalid(): never {
  throw Error('plugin_archive_invalid');
}

function parseGithubSource(input: string) {
  const match = githubSource.exec(input.trim());
  if (!match) throw Error('plugin_github_source_invalid');
  const owner = match[1];
  const repo = match[2]?.replace(/\.git$/iu, '');
  if (!owner || !repo || repo === '.' || repo === '..') throw Error('plugin_github_source_invalid');
  return `${owner}/${repo}`;
}

function checkRef(ref: string) {
  if (
    ref.length > 256 ||
    !/^[A-Za-z0-9._/-]+$/u.test(ref) ||
    ref.includes('..') ||
    ref.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.'))
  )
    throw Error('plugin_github_ref_invalid');
  return ref;
}

async function responseBody(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 403 || response.status === 429)
      throw Error('plugin_github_unavailable');
    if (response.status === 404) throw Error('plugin_github_not_found');
    throw Error('plugin_github_download_failed');
  }
  return response.body;
}

async function boundedResponse(response: Response, limit: number) {
  const announced = response.headers.get('content-length');
  const body = await responseBody(response);
  if (announced !== null && Number(announced) > limit) {
    await body.cancel().catch(() => {});
    throw Error('plugin_github_download_limit');
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.length;
      if (length > limit) throw Error('plugin_github_download_limit');
      chunks.push(item.value);
    }
    return Buffer.concat(chunks, length);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function octal(bytes: Uint8Array) {
  const value = tarText(bytes).trim();
  if (!/^[0-7]+$/u.test(value)) archiveInvalid();
  const parsed = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(parsed)) archiveInvalid();
  return parsed;
}

function tarText(bytes: Uint8Array) {
  const end = bytes.indexOf(0);
  return text.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

function paxFields(body: Uint8Array) {
  if (body.length > 16_384) archiveInvalid();
  const fields = new Map<string, string>();
  for (let start = 0; start < body.length; ) {
    const space = body.indexOf(32, start);
    if (space < 0) archiveInvalid();
    const digits = text.decode(body.subarray(start, space));
    if (!/^[1-9][0-9]{0,5}$/u.test(digits)) archiveInvalid();
    const end = start + Number(digits);
    if (end > body.length || end <= space + 1 || body[end - 1] !== 10) archiveInvalid();
    const record = text.decode(body.subarray(space + 1, end - 1));
    const equal = record.indexOf('=');
    if (equal < 1) archiveInvalid();
    const key = record.slice(0, equal);
    if (fields.has(key)) archiveInvalid();
    fields.set(key, record.slice(equal + 1));
    start = end;
  }
  return fields;
}

/** Parse ustar and PAX records without extracting links or special entries. */
function archiveFiles(
  fd: number,
  expected: { revision: string; repositoryName: string } | { pinnedPython: true },
  signal: AbortSignal,
) {
  const python = 'pinnedPython' in expected;
  const length = fstatSync(fd).size;
  const files = new Map<string, { offset: number; length: number }>();
  const header = Buffer.alloc(512);
  const read = (start: number, buffer: Buffer) => {
    let offset = 0;
    visitFileRange(fd, start, buffer.length, (chunk) => {
      buffer.set(chunk, offset);
      offset += chunk.length;
    });
  };
  const paths = new Map<
    string,
    { name: string; kind: 'file' | 'dir' | 'ignored'; explicit: boolean }
  >();
  let root: string | undefined = python ? 'python' : undefined;
  let pythonRootSeen = false;
  let filePax: Map<string, string> | undefined;
  let revision: string | undefined;
  const add = (name: string, kind: 'file' | 'dir' | 'ignored', explicit: boolean) => {
    const key = name.normalize('NFC').toUpperCase().normalize('NFC');
    const old = paths.get(key);
    if (
      old &&
      (old.name !== name || old.kind !== 'dir' || kind !== 'dir' || (old.explicit && explicit))
    )
      archiveInvalid();
    if (!old || explicit) paths.set(key, { name, kind, explicit });
  };
  for (let offset = 0; offset + 512 <= length; ) {
    signal.throwIfAborted();
    read(offset, header);
    if (header.every((byte) => byte === 0)) {
      if (filePax || !root || (!python && !revision) || length - offset < 1024) archiveInvalid();
      visitFileRange(fd, offset + 512, length - offset - 512, (chunk) => {
        if (chunk.some(Boolean)) archiveInvalid();
      });
      return { files, revision };
    }
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (
      octal(header.subarray(148, 156)) !== checksum ||
      tarText(header.subarray(257, 263)) !== 'ustar'
    )
      archiveInvalid();
    const size = octal(header.subarray(124, 136));
    const start = offset + 512;
    const next = start + Math.ceil(size / 512) * 512;
    if (!Number.isSafeInteger(next) || next > length) archiveInvalid();
    const type = header[156];
    offset = next;

    if (type === 103 || type === 120) {
      if (size > 16_384 || filePax || (type === 103 && root)) archiveInvalid();
      const body = Buffer.alloc(size);
      read(start, body);
      const metadata = paxFields(body);
      if (type === 103) {
        // GitHub publishes the exact commit as a global PAX comment. Do not
        // recognize any global path/size overrides for these source archives.
        const comment = metadata.get('comment');
        if (
          python ||
          revision ||
          metadata.size !== 1 ||
          !comment ||
          !shaPattern.test(comment) ||
          (expected.revision !== 'HEAD' && comment !== expected.revision)
        )
          archiveInvalid();
        revision = comment;
      } else {
        if (
          [...metadata.keys()].some((key) => !['path', 'linkpath', 'mtime', 'size'].includes(key))
        )
          archiveInvalid();
        filePax = metadata;
      }
      continue;
    }

    if (type !== 0 && type !== 48 && type !== 53 && type !== 49 && type !== 50) archiveInvalid();
    if (type !== 0 && type !== 48 && size !== 0) archiveInvalid();
    if (filePax?.has('size') && filePax.get('size') !== String(size)) archiveInvalid();
    if (filePax?.has('linkpath') && type !== 49 && type !== 50) archiveInvalid();
    const prefix = tarText(header.subarray(345, 500));
    const basename = tarText(header.subarray(0, 100));
    const archived = filePax?.get('path') ?? (prefix ? `${prefix}/${basename}` : basename);
    filePax = undefined;
    const name = type === 53 && archived.endsWith('/') ? archived.slice(0, -1) : archived;
    assertAgentPluginFilePath(name);
    const parts = name.split('/');
    if (python && name === root && type === 53 && !pythonRootSeen && paths.size === 0) {
      pythonRootSeen = true;
      continue;
    }
    if (!root) {
      if (
        python ||
        !revision ||
        type !== 53 ||
        parts.length !== 1 ||
        name.toLowerCase() !==
          `${expected.repositoryName.toLowerCase()}-${expected.revision.toLowerCase()}`
      )
        archiveInvalid();
      root = name;
      continue;
    }
    if (parts[0] !== root || parts.length < 2) archiveInvalid();
    const relative = parts.slice(1).join('/');
    for (let depth = 2; depth < parts.length; depth++)
      add(parts.slice(1, depth).join('/'), 'dir', false);
    if (type === 0 || type === 48) {
      add(relative, 'file', true);
      files.set(relative, { offset: start, length: size });
    } else {
      // External links are never resolved, and even contained links are omitted
      // from Kite's managed regular-file snapshot rather than materialized.
      add(relative, type === 53 ? 'dir' : 'ignored', true);
    }
  }
  archiveInvalid();
}

export function readGitPluginArchive(
  archive: string,
  revision: string,
  repositoryName: string,
  signal: AbortSignal,
) {
  const fd = openSync(archive, 'r');
  try {
    const parsed = archiveFiles(fd, { revision, repositoryName }, signal);
    if (!parsed.revision) return archiveInvalid();
    return { revision: parsed.revision, files: diskPluginFiles(archive, parsed.files) };
  } finally {
    closeSync(fd);
  }
}

/** Used only after the exact bundled Python archive digest is verified. */
export function readPinnedPythonArchive(archive: string, signal: AbortSignal) {
  const fd = openSync(archive, 'r');
  try {
    return diskPluginFiles(archive, archiveFiles(fd, { pinnedPython: true }, signal).files);
  } finally {
    closeSync(fd);
  }
}

function pluginStage(profilePath: string) {
  const profile = realpathSync.native(profilePath);
  const staging = mkdtempSync(join(profile, '.plugin-stage-'));
  const checkout = join(staging, 'repo');
  const archive = join(staging, 'package.tar');
  const removeOwned = async () => {
    const actual = realpathSync.native(staging);
    const name = relative(profile, actual).replaceAll('\\', '/');
    if (relative(staging, actual) || !/^\.plugin-stage-[a-zA-Z0-9]+$/u.test(name))
      throw Error('plugin_store_unavailable');
    // Electron's synchronous removal can fail on Git's read-only Windows packs.
    await rm(staging, { recursive: true, maxRetries: 3, retryDelay: 100 });
  };
  let retirement: Promise<void> | undefined;
  const dispose = () => (retirement ??= removeOwned());
  return { profile, checkout, archive, dispose };
}

type PluginAcquisition = {
  profilePath: string;
  signal: AbortSignal;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

type StagedGitPlugin = {
  source: string;
  revision: string;
  archive: string;
  archiveRoot: string;
  dispose(): Promise<void>;
};

/** Clone the exact Git commit without checkout filters or submodules. */
async function stageGitClone(
  source: string,
  url: string,
  archiveRoot: string,
  ref: string | undefined,
  options: PluginAcquisition,
  proxyEnv?: ReturnType<typeof marketplaceGitProxyEnv>,
): Promise<StagedGitPlugin> {
  const refValue = ref?.trim();
  if (refValue) checkRef(refValue);
  const { signal } = options;
  signal.throwIfAborted();
  const { profile, checkout, archive, dispose } = pluginStage(options.profilePath);
  const run = promisify(execFile);
  const git = async (args: readonly string[]) => {
    signal.throwIfAborted();
    try {
      const execution = run(
        process.platform === 'win32' ? 'git.exe' : 'git',
        [
          '--no-pager',
          '-c',
          'credential.helper=',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'protocol.allow=never',
          '-c',
          'protocol.https.allow=always',
          '-c',
          'http.followRedirects=false',
          ...(process.platform === 'win32' ? ['-c', 'http.sslBackend=schannel'] : []),
          ...args,
        ],
        {
          cwd: profile,
          signal,
          maxBuffer: 64 * 1024,
          windowsHide: true,
          env: {
            ...proxyEnv,
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            SystemRoot: process.env.SystemRoot,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
            GIT_TERMINAL_PROMPT: '0',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_ATTR_NOSYSTEM: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            LC_ALL: 'C',
          },
        },
      );
      const closed = new Promise<void>((resolve) => execution.child.once('close', () => resolve()));
      try {
        return (await execution).stdout.trim();
      } finally {
        await closed;
      }
    } catch (error) {
      signal.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & { stderr?: string };
      if (failure.code === 'ENOENT') throw Error('plugin_git_unavailable');
      if (
        /repository not found|could not read username|remote branch .* not found/u.test(
          failure.stderr?.toLowerCase() ?? '',
        )
      )
        throw Error('plugin_github_not_found');
      if (failure.code === 'ENOSPC' || /no space left on device/iu.test(failure.stderr ?? ''))
        throw Error('plugin_disk_full');
      throw Error('plugin_git_clone_failed');
    }
  };
  try {
    const version = (await git(['--version'])).match(/\bgit version (\d+)\.(\d+)/u);
    const revisionClone =
      Number(version?.[1]) > 2 || (Number(version?.[1]) === 2 && Number(version?.[2]) >= 49);
    const pinned = refValue && inputShaPattern.test(refValue) ? refValue.toLowerCase() : undefined;
    const exactRef = pinned ?? (refValue?.startsWith('refs/') ? refValue : undefined);
    await git([
      'clone',
      '--quiet',
      '--no-checkout',
      '--depth=1',
      '--no-tags',
      '--template=',
      ...(exactRef && revisionClone ? [`--revision=${exactRef}`] : []),
      ...(refValue && !exactRef ? [`--branch=${refValue}`] : []),
      '--',
      url,
      checkout,
    ]);
    const resolveCommit = (value: 'HEAD' | 'FETCH_HEAD') =>
      git(['-C', checkout, 'rev-parse', '--verify', `${value}^{commit}`]);
    let revision = await resolveCommit('HEAD');
    if (exactRef && !revisionClone && pinned !== revision) {
      await git(['-C', checkout, 'fetch', '--quiet', '--depth=1', '--no-tags', url, exactRef]);
      revision = await resolveCommit('FETCH_HEAD');
    }
    if (!shaPattern.test(revision) || (pinned && pinned !== revision)) archiveInvalid();
    await git([
      '-C',
      checkout,
      'archive',
      '--format=tar',
      `--prefix=${archiveRoot}-${revision}/`,
      `--output=${archive}`,
      revision,
    ]);
    // The Windows checkout can still have locked pack files after Git exits.
    // Retire it with the staging directory after the caller consumes the archive.
    return { source, revision, archive, archiveRoot, dispose };
  } catch (error) {
    try {
      await dispose();
    } catch {
      // Staging cleanup must not replace the exact acquisition failure.
    }
    throw error;
  }
}

function stageGithubClone(
  repository: string,
  ref: string | undefined,
  options: PluginAcquisition,
  proxyEnv?: ReturnType<typeof marketplaceGitProxyEnv>,
) {
  const source = parseGithubSource(repository);
  return stageGitClone(
    source,
    `https://github.com/${source}.git`,
    source.slice(source.indexOf('/') + 1),
    ref,
    options,
    proxyEnv,
  );
}

export async function stageGithubPlugin(
  repository: string,
  ref: string | undefined,
  options: PluginAcquisition,
): Promise<StagedGitPlugin> {
  try {
    return await stageGithubClone(repository, ref, options);
  } catch (error) {
    const code = (error as Error).message;
    if (code !== 'plugin_git_unavailable' && code !== 'plugin_git_clone_failed') throw error;
  }
  const source = parseGithubSource(repository);
  const fetcher = options.fetch ?? fetch;
  const { signal } = options;
  const request = async (url: string) => {
    signal.throwIfAborted();
    try {
      return await fetcher(url, { credentials: 'omit', redirect: 'error', signal });
    } catch {
      signal.throwIfAborted();
      throw Error('plugin_github_download_failed');
    }
  };
  const optionalRef = ref?.trim();
  let revision = 'HEAD';
  if (optionalRef && inputShaPattern.test(optionalRef)) revision = optionalRef.toLowerCase();
  else if (optionalRef) {
    const response = await request(
      `https://api.github.com/repos/${source}/commits/${encodeURIComponent(optionalRef)}`,
    );
    const body = await boundedResponse(response, metadataLimit);
    try {
      const commit = JSON.parse(body.toString('utf8')) as { sha?: unknown } | null;
      if (typeof commit?.sha !== 'string' || !shaPattern.test(commit.sha))
        throw Error('invalid_git_commit');
      revision = commit.sha;
    } catch {
      throw Error('plugin_github_response_invalid');
    }
  }
  const { archive, dispose } = pluginStage(options.profilePath);
  try {
    const response = await request(`https://codeload.github.com/${source}/tar.gz/${revision}`);
    const body = await responseBody(response);
    try {
      await pipeline(
        Readable.fromWeb(body as unknown as import('node:stream/web').ReadableStream),
        createGunzip(),
        createWriteStream(archive, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
    } catch (error) {
      signal.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw Error('plugin_disk_full');
      throw Error('plugin_archive_invalid');
    }
    return {
      source,
      revision,
      archive,
      archiveRoot: source.slice(source.indexOf('/') + 1),
      dispose,
    };
  } catch (error) {
    // A cleanup failure must not replace the download or validation error.
    await dispose().catch(() => {});
    throw error;
  }
}

/** Stage a catalogue distribution at the same pinned identity used by its index adapter. */
export async function stageMarketplaceGitPlugin(
  repository: string,
  ref: string | undefined,
  options: PluginAcquisition,
): Promise<StagedGitPlugin> {
  const source = normalizeMarketplaceRepository(repository);
  const revision = ref === undefined ? undefined : marketplaceGitRef(ref);
  const proxyEnv = marketplaceGitProxyEnv();
  if (new URL(source).hostname === 'github.com') {
    // An archive fallback can use a different network route from the configured Git proxy.
    const stage = proxyEnv.https_proxy
      ? await stageGithubClone(source, revision, options, proxyEnv)
      : await stageGithubPlugin(source, revision, options);
    return { ...stage, source };
  }
  return stageGitClone(source, source, 'marketplace', revision, options, proxyEnv);
}

async function openStagedPlugin(
  stage: StagedGitPlugin,
  signal: AbortSignal,
): Promise<GithubAgentPlugin> {
  const { source, revision, archive, archiveRoot, dispose } = stage;
  try {
    return {
      source,
      ...readGitPluginArchive(archive, revision, archiveRoot, signal),
      dispose,
    };
  } catch (error) {
    await dispose().catch(() => {});
    throw error;
  }
}

export async function cloneGithubPlugin(
  repository: string,
  ref: string | undefined,
  options: PluginAcquisition,
): Promise<GithubAgentPlugin> {
  return openStagedPlugin(await stageGithubClone(repository, ref, options), options.signal);
}

export async function acquireGithubPlugin(
  repository: string,
  ref: string | undefined,
  options: PluginAcquisition,
): Promise<GithubAgentPlugin> {
  return openStagedPlugin(await stageGithubPlugin(repository, ref, options), options.signal);
}

const skillRequestsLimit = 320;
const skillJsonLimit = 16 * 1024 * 1024;

type SkillTreeEntry = {
  path: string;
  mode: '040000' | '100644' | '100755' | '120000' | '160000';
  type: 'tree' | 'blob' | 'commit';
  sha: string;
  size?: number;
};

function gitObjectSha(kind: 'tree' | 'blob', bytes: Uint8Array): string {
  return createHash('sha1').update(`${kind} ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

function githubSkillError(): never {
  throw Error('github_skill_snapshot_invalid');
}

function skillObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return githubSkillError();
  return value as Record<string, unknown>;
}

function skillSha(value: unknown): string {
  if (typeof value !== 'string' || !shaPattern.test(value)) return githubSkillError();
  return value;
}

function verifySkillTree(response: Record<string, unknown>, expected: string): SkillTreeEntry[] {
  if (
    response.sha !== expected ||
    response.truncated !== false ||
    !Array.isArray(response.tree) ||
    response.tree.length > maximumSkillTreeEntries
  )
    return githubSkillError();
  const seen = new Set<string>();
  const rows: SkillTreeEntry[] = response.tree.map((raw) => {
    const entry = skillObject(raw);
    const { path, mode, type, size } = entry;
    if (
      typeof path !== 'string' ||
      !path ||
      /[/\0]/u.test(path) ||
      Buffer.byteLength(path) > 1024 ||
      Buffer.from(path).toString('utf8') !== path ||
      seen.has(path)
    )
      return githubSkillError();
    seen.add(path);
    if (
      !(
        (mode === '040000' && type === 'tree') ||
        ((mode === '100644' || mode === '100755' || mode === '120000') && type === 'blob') ||
        (mode === '160000' && type === 'commit')
      )
    )
      return githubSkillError();
    if (type === 'blob' && (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0))
      return githubSkillError();
    return { path, mode, type, sha: skillSha(entry.sha), size } as SkillTreeEntry;
  });
  const key = (entry: SkillTreeEntry) =>
    Buffer.from(entry.path + (entry.type === 'tree' ? '/' : ''));
  const bytes = Buffer.concat(
    rows
      .slice()
      .sort((left, right) => Buffer.compare(key(left), key(right)))
      .flatMap((entry) => [
        Buffer.from(`${entry.mode === '040000' ? '40000' : entry.mode} ${entry.path}\0`),
        Buffer.from(entry.sha, 'hex'),
      ]),
  );
  if (gitObjectSha('tree', bytes) !== expected) return githubSkillError();
  return rows;
}

/**
 * Conversation Skill only. Resolve the requested ref once, then walk immediate
 * tree entries for its exact directory. Read no sibling subtree or archive.
 */
export async function acquireGithubSkillDirectory(
  repository: string,
  ref: string,
  directory: string,
  options?: { fetch?: (url: string, init: RequestInit) => Promise<Response>; signal?: AbortSignal },
): Promise<GithubPackage<ReadonlyMap<string, Uint8Array>>> {
  const source = parseGithubSource(repository);
  checkRef(ref);
  if (typeof directory !== 'string' || Buffer.byteLength(directory) > 400)
    return githubSkillError();
  const segments = directory ? directory.split('/') : [];
  if (segments.length > 10 || segments.some((item) => !safeSegment(item)))
    return githubSkillError();
  if (directory) assertAgentPluginFilePath(directory);
  const fetcher = options?.fetch ?? fetch;
  const budget = AbortSignal.timeout(45_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, budget]) : budget;
  const api = `https://api.github.com/repos/${source}`;
  let requests = 0;
  let jsonBytes = 0;
  const get = async (endpoint: string, limit: number) => {
    signal.throwIfAborted();
    if (++requests > skillRequestsLimit || jsonBytes >= skillJsonLimit)
      throw Error('github_skill_request_limit');
    let response: Response;
    try {
      response = await fetcher(api + endpoint, {
        credentials: 'omit',
        redirect: 'error',
        headers: { accept: 'application/vnd.github+json' },
        signal,
      });
    } catch {
      signal.throwIfAborted();
      throw Error('plugin_github_download_failed');
    }
    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after')))
    ) {
      await response.body?.cancel().catch(() => {});
      throw Error('github_skill_rate_limited');
    }
    if (response.redirected) {
      await response.body?.cancel().catch(() => {});
      return githubSkillError();
    }
    const bytes = await boundedResponse(response, Math.min(limit, skillJsonLimit - jsonBytes));
    jsonBytes += bytes.byteLength;
    signal.throwIfAborted();
    let value: unknown;
    try {
      value = JSON.parse(text.decode(bytes));
    } catch {
      return githubSkillError();
    }
    return skillObject(value);
  };
  const revision = inputShaPattern.test(ref)
    ? ref.toLowerCase()
    : skillSha((await get(`/commits/${encodeURIComponent(ref)}`, metadataLimit)).sha);
  const commit = await get(`/git/commits/${revision}`, metadataLimit);
  if (commit.sha !== revision) return githubSkillError();
  let root = skillSha(skillObject(commit.tree).sha);
  const tree = async (sha: string) =>
    verifySkillTree(await get(`/git/trees/${sha}`, metadataLimit), sha);
  for (const segment of segments) {
    const row = (await tree(root)).find((entry) => entry.path === segment);
    if (!row || row.type !== 'tree') return githubSkillError();
    root = row.sha;
  }
  const blobs: Array<{ path: string; sha: string; size: number }> = [];
  let size = 0;
  const paths = new Map<string, { spelling: string; file: boolean }>();
  const scan = async (sha: string, relative: string, depth: number) => {
    if (depth > skillDepthLimit) return githubSkillError();
    for (const entry of await tree(sha)) {
      const path = relative + entry.path;
      if (!registerSkillSnapshotPath(paths, path, entry.type !== 'tree')) return githubSkillError();
      if (entry.mode === '040000') await scan(entry.sha, path + '/', depth + 1);
      else {
        if (entry.mode !== '100644' && entry.mode !== '100755') return githubSkillError();
        const expectedSize = entry.size!;
        size += expectedSize;
        if (
          blobs.length >= skillBlobLimit ||
          size > skillSnapshotLimit ||
          (path === 'SKILL.md' && expectedSize > documentBytes)
        )
          throw Error('github_skill_snapshot_limit');
        blobs.push({ path, sha: entry.sha, size: expectedSize });
      }
    }
  };
  await scan(root, '', 1);
  if (!blobs.some((entry) => entry.path === 'SKILL.md')) return githubSkillError();
  const files = new Map<string, Uint8Array>();
  // Sequential physical reads avoid fan-out on the unauthenticated GitHub API.
  for (const entry of blobs) {
    const blob = await get(`/git/blobs/${entry.sha}`, Math.ceil(entry.size / 3) * 5 + 8192);
    if (
      blob.sha !== entry.sha ||
      blob.size !== entry.size ||
      blob.encoding !== 'base64' ||
      typeof blob.content !== 'string'
    )
      return githubSkillError();
    const content = blob.content.replace(/\r?\n/g, '');
    const bytes = Buffer.from(content, 'base64');
    if (
      bytes.byteLength !== entry.size ||
      bytes.toString('base64') !== content ||
      gitObjectSha('blob', bytes) !== entry.sha
    )
      return githubSkillError();
    files.set(directory ? directory + '/' + entry.path : entry.path, bytes);
  }
  signal.throwIfAborted();
  return { source, revision, files };
}
