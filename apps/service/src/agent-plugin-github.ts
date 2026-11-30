import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import {
  documentBytes,
  registerSkillSnapshotPath,
  safeSegment,
  fileLimit as skillBlobLimit,
  skillDepthLimit,
  snapshotBytes as skillSnapshotLimit,
} from './skill-snapshot-limits';

const metadataLimit = 1024 * 1024;
const compressedLimit = 16 * 1024 * 1024;
const archiveLimit = 64 * 1024 * 1024;
const fileLimit = 16 * 1024 * 1024;
const maximumArchiveEntries = 4096;
const githubOwner = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?';
const githubRepo = '[A-Za-z0-9_.-]{1,100}';
const githubSource = new RegExp(
  `^(?:https://github\\.com/)?(${githubOwner})/(${githubRepo})/?$`,
  'u',
);
const shaPattern = /^[a-f0-9]{40}$/u;
const inputShaPattern = /^[a-f0-9]{40}$/iu;
const text = new TextDecoder('utf-8', { fatal: true });

export interface GithubAgentPlugin {
  source: string;
  revision: string;
  files: ReadonlyMap<string, Uint8Array>;
}

function archiveInvalid(): never {
  throw Error('plugin_archive_invalid');
}

/** Files accepted into a package must be unambiguous on macOS and Windows. */
export function assertAgentPluginFilePath(path: string): void {
  const parts = path.split('/');
  if (
    Buffer.byteLength(path) > 1024 ||
    parts.length > 24 ||
    parts.some(
      (part) =>
        !part ||
        Buffer.byteLength(part) > 240 ||
        /[\\\p{Cc}<>:"|?*]/u.test(part) ||
        /[ .]$/u.test(part) ||
        /^\.git$/iu.test(part) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part),
    )
  )
    archiveInvalid();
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

async function boundedResponse(response: Response, limit: number) {
  const announced = response.headers.get('content-length');
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 403 || response.status === 429)
      throw Error('plugin_github_unavailable');
    if (response.status === 404) throw Error('plugin_github_not_found');
    throw Error('plugin_github_download_failed');
  }
  const body = response.body;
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

/** Parse Git archive's ustar and PAX records without extracting links or special entries. */
function githubFiles(tar: Uint8Array, archiveRef: string, repositoryName: string) {
  const files = new Map<string, Uint8Array>();
  const paths = new Map<
    string,
    { name: string; kind: 'file' | 'dir' | 'ignored'; explicit: boolean }
  >();
  let root: string | undefined;
  let filePax: Map<string, string> | undefined;
  let totalEntries = 0;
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
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      if (
        filePax ||
        !root ||
        !revision ||
        tar.length - offset < 1024 ||
        tar.subarray(offset).some(Boolean)
      )
        archiveInvalid();
      return { files, revision };
    }
    if (++totalEntries > maximumArchiveEntries) archiveInvalid();
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (
      octal(header.subarray(148, 156)) !== checksum ||
      tarText(header.subarray(257, 263)) !== 'ustar'
    )
      archiveInvalid();
    const size = octal(header.subarray(124, 136));
    const start = offset + 512;
    const next = start + Math.ceil(size / 512) * 512;
    if (next > tar.length || size > fileLimit) archiveInvalid();
    const body = tar.subarray(start, start + size);
    const type = header[156];
    offset = next;

    if (type === 103 || type === 120) {
      if (filePax || (type === 103 && root)) archiveInvalid();
      const metadata = paxFields(body);
      if (type === 103) {
        // GitHub publishes the exact commit as a global PAX comment. Do not
        // recognize any global path/size overrides for these source archives.
        const comment = metadata.get('comment');
        if (
          revision ||
          metadata.size !== 1 ||
          !comment ||
          !shaPattern.test(comment) ||
          (archiveRef !== 'HEAD' && comment !== archiveRef)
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
    if (!root) {
      if (
        !revision ||
        type !== 53 ||
        parts.length !== 1 ||
        name.toLowerCase() !== `${repositoryName.toLowerCase()}-${archiveRef.toLowerCase()}`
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
      files.set(relative, body);
    } else {
      // External links are never resolved, and even contained links are omitted
      // from Kite's managed regular-file snapshot rather than materialized.
      add(relative, type === 53 ? 'dir' : 'ignored', true);
    }
  }
  archiveInvalid();
}

/** Fetch only GitHub's fixed API and codeload endpoints; no git process, redirects or credentials. */
export async function acquireGithubPlugin(
  repository: string,
  ref?: string,
  options?: { fetch?: (url: string, init: RequestInit) => Promise<Response>; signal?: AbortSignal },
): Promise<GithubAgentPlugin> {
  const source = parseGithubSource(repository);
  const providedRef = ref?.trim();
  if (providedRef) checkRef(providedRef);
  const fetcher = options?.fetch ?? fetch;
  const budget = AbortSignal.timeout(45_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, budget]) : budget;
  const request = async (url: string, limit: number, accept: string) => {
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await fetcher(url, {
        credentials: 'omit',
        redirect: 'error',
        headers: { accept },
        signal,
      });
    } catch {
      signal.throwIfAborted();
      throw Error('plugin_github_download_failed');
    }
    return boundedResponse(response, limit);
  };
  const api = `https://api.github.com/repos/${source}`;
  const metadata = async (url: string) => {
    const bytes = await request(url, metadataLimit, 'application/vnd.github+json');
    try {
      const value: unknown = JSON.parse(text.decode(bytes));
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw Error('invalid_github_response');
      return value as Record<string, unknown>;
    } catch {
      throw Error('plugin_github_response_invalid');
    }
  };
  let archiveRef = 'HEAD';
  if (providedRef && inputShaPattern.test(providedRef)) {
    // A complete content-addressed ref can be requested directly. The archive
    // verifier also requires Git's exact commit comment and repository root.
    archiveRef = providedRef.toLowerCase();
  } else if (providedRef) {
    const resolved = await metadata(`${api}/commits/${encodeURIComponent(providedRef)}`);
    if (typeof resolved.sha !== 'string' || !shaPattern.test(resolved.sha))
      throw Error('plugin_github_response_invalid');
    archiveRef = resolved.sha;
  }
  const bytes = await request(
    `https://codeload.github.com/${source}/tar.gz/${archiveRef}`,
    compressedLimit,
    'application/octet-stream',
  );
  signal.throwIfAborted();
  let parsed: ReturnType<typeof githubFiles>;
  try {
    parsed = githubFiles(
      gunzipSync(bytes, { maxOutputLength: archiveLimit }),
      archiveRef,
      source.slice(source.indexOf('/') + 1),
    );
  } catch {
    throw Error('plugin_archive_invalid');
  }
  signal.throwIfAborted();
  return { source, ...parsed };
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
    response.tree.length > maximumArchiveEntries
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
): Promise<GithubAgentPlugin> {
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
