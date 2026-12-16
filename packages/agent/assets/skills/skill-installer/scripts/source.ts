import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, opendir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { crc32, gunzipSync, inflateRawSync } from 'node:zlib';
import {
  documentBytes,
  fileLimit,
  registerSkillSnapshotPath,
  safeSegment,
  snapshotBytes,
} from './limits';
import { portableSkillMetadata } from './metadata';
import {
  acquireRemoteSkillDocument,
  normalizeRemoteSkillDocumentUrl,
} from './remote-skill-document';
export type SkillSourceSnapshot = {
  name: string;
  files: { path: string; bytes: Uint8Array }[];
  revision?: string;
};
type Source = { source: string; path?: string; ref?: string };
const maxBytes = 64 * 1024 * 1024;
const maxEntries = 8192;
const decoder = new TextDecoder('utf-8', { fatal: true });
function check(value: unknown, reason = 'skill_source_invalid'): asserts value {
  if (!value) throw Error(reason);
}
function safePath(path: string) {
  check(
    path.length <= 1024 && path.split('/').length <= 22 && path.split('/').every(safeSegment),
    'skill_source_unsafe_path',
  );
}

// Never extract into the filesystem. Validate names and file types before materializing data.
class Inventory {
  readonly files = new Map<string, Uint8Array>();
  private readonly paths = new Map<string, { spelling: string; file: boolean }>();
  private count = 0;
  private bytes = 0;
  add(path: string, bytes?: Uint8Array) {
    check(++this.count <= maxEntries, 'skill_source_limit');
    safePath(path);
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const spelling = parts.slice(0, i).join('/');
      const key = spelling.normalize('NFC').toLowerCase();
      const file = !!bytes && i === parts.length;
      const prior = this.paths.get(key);
      check(
        !prior || (!prior.file && !file && prior.spelling === spelling),
        'skill_source_path_collision',
      );
      this.paths.set(key, { spelling, file });
    }
    if (bytes) {
      this.bytes += bytes.length;
      check(this.bytes <= maxBytes, 'skill_source_limit');
      this.files.set(path, bytes);
    }
  }
  snapshot(prefix: string, revision?: string): SkillSourceSnapshot {
    const document = this.files.get(`${prefix}SKILL.md`);
    check(document && document.length <= documentBytes, 'skill_document_missing');
    const { name } = portableSkillMetadata(document);
    check(
      safeSegment(name) && name !== 'browser-use' && name !== 'computer-use',
      'skill_name_invalid',
    );
    const files: SkillSourceSnapshot['files'] = [];
    const paths = new Map<string, { spelling: string; file: boolean }>();
    let bytes = 0;
    for (const [key, data] of this.files) {
      if (!key.startsWith(prefix)) continue;
      const path = key.slice(prefix.length);
      check(registerSkillSnapshotPath(paths, path, true), 'skill_source_unsafe_path');
      bytes += data.length;
      check(bytes <= snapshotBytes && files.length < fileLimit, 'skill_source_limit');
      files.push({ path, bytes: data });
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { name, files, ...(revision ? { revision } : {}) };
  }
  select(path?: string, revision?: string) {
    const prefix = path && path !== '.' ? `${path}/` : '';
    if (prefix || this.files.has('SKILL.md')) return [this.snapshot(prefix, revision)];
    const matches = [...this.files.keys()].filter((file) => file.endsWith('/SKILL.md')).sort();
    check(matches.length, 'skill_document_missing');
    return matches.map((file) => this.snapshot(file.slice(0, -8), revision));
  }
}

async function checkedRead(path: string, limit: number) {
  const before = await lstat(path, { bigint: true });
  check(
    before.isFile() &&
      before.nlink === 1n &&
      before.size <= limit &&
      relative(path, await realpath(path)) === '',
    'skill_source_unsafe_file',
  );
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat({ bigint: true });
    check(
      stat.dev === before.dev &&
        stat.ino === before.ino &&
        stat.size === before.size &&
        stat.nlink === 1n,
      'skill_source_changed',
    );
    const bytes = Buffer.alloc(Number(stat.size));
    for (let offset = 0; offset < bytes.length; ) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead, 'skill_source_changed');
      offset += bytesRead;
    }
    const end = await file.stat({ bigint: true });
    check(end.ctimeNs === stat.ctimeNs && end.size === stat.size, 'skill_source_changed');
    return bytes;
  } finally {
    await file.close();
  }
}
async function localDirectory(root: string, exact = false) {
  const inventory = new Inventory();
  async function visit(dir: string, prefix: string) {
    const stat = await lstat(dir, { bigint: true });
    check(
      stat.isDirectory() && !stat.isSymbolicLink() && relative(dir, await realpath(dir)) === '',
      'skill_source_unsafe_directory',
    );
    for await (const entry of await opendir(dir)) {
      if (!exact && entry.name.toLowerCase() === '.git') continue;
      const path = prefix + entry.name;
      safePath(path);
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        inventory.add(path);
        await visit(full, `${path}/`);
      } else {
        check(entry.isFile(), 'skill_source_unsafe_file');
        inventory.add(path, await checkedRead(full, exact ? snapshotBytes : maxBytes));
      }
    }
    const after = await lstat(dir, { bigint: true });
    check(
      after.dev === stat.dev && after.ino === stat.ino && after.ctimeNs === stat.ctimeNs,
      'skill_source_changed',
    );
  }
  await visit(root, '');
  return inventory;
}
export async function readSkillDirectory(directory: string): Promise<SkillSourceSnapshot> {
  return (await localDirectory(resolve(directory), true)).snapshot('');
}

// ZIP32 only. Do not trust local header paths, archive permissions, or announced lengths.
function zip(data: Buffer, github: boolean) {
  const inv = new Inventory();
  let end = data.length - 22;
  for (; end >= Math.max(0, data.length - 65557); end--) {
    if (
      data.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + data.readUInt16LE(end + 20) === data.length
    )
      break;
  }
  check(end >= Math.max(0, data.length - 65557) && !data.readUInt32LE(end + 4));
  const count = data.readUInt16LE(end + 10);
  check(count <= maxEntries && data.readUInt16LE(end + 8) === count);
  let at = data.readUInt32LE(end + 16);
  const directory = at;
  check(at + data.readUInt32LE(end + 12) === end);
  const revision = github ? data.subarray(end + 22).toString('ascii') : undefined;
  if (github) check(revision && /^[a-f0-9]{40}$/.test(revision), 'skill_revision_invalid');
  let root: string | undefined;
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    check(at + 46 <= end && data.readUInt32LE(at) === 0x02014b50);
    const method = data.readUInt16LE(at + 10),
      flags = data.readUInt16LE(at + 8);
    const packed = data.readUInt32LE(at + 20),
      size = data.readUInt32LE(at + 24);
    const length = data.readUInt16LE(at + 28);
    const local = data.readUInt32LE(at + 42);
    const mode = data.readUInt16LE(at + 40) & 0xf000;
    const name = decoder.decode(data.subarray(at + 46, at + 46 + length));
    const dir = name.endsWith('/');
    check(
      !(flags & 1) &&
        (method === 0 || method === 8) &&
        (!mode || mode === (dir ? 0x4000 : 0x8000)) &&
        !(data.readUInt32LE(at + 38) & 0x400),
    );
    check(
      local + 30 <= directory &&
        data.readUInt32LE(local) === 0x04034b50 &&
        data.readUInt16LE(local + 8) === method &&
        data.readUInt16LE(local + 6) === flags &&
        data.readUInt16LE(local + 26) === length,
    );
    const start = local + 30 + length + data.readUInt16LE(local + 28);
    check(
      start + packed <= directory &&
        decoder.decode(data.subarray(local + 30, local + 30 + length)) === name,
    );
    expanded += size;
    check(expanded <= maxBytes && (!dir || size === 0), 'skill_source_limit');
    const path = dir ? name.slice(0, -1) : name;
    safePath(path);
    const payload = data.subarray(start, start + packed);
    const bytes =
      method === 8 ? inflateRawSync(payload, { maxOutputLength: Math.max(1, size) }) : payload;
    check(
      bytes.length === size && crc32(bytes) === data.readUInt32LE(at + 16),
      'skill_source_checksum',
    );
    if (github) {
      root ??= path.split('/')[0]!;
      check(path.startsWith(`${root}/`) || (dir && path === root));
      if (path !== root) inv.add(path.slice(root.length + 1), dir ? undefined : bytes);
    } else inv.add(path, dir ? undefined : bytes);
    at += 46 + length + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  check(at === end);
  return { inv, revision };
}

// Common POSIX tar writers use per-file PAX records even for short names
// (for example to retain fractional timestamps). Do not honor link or size overrides.
function paxPath(data: Buffer) {
  check(data.length <= 16_384);
  const seen = new Set<string>();
  let path: string | undefined;
  for (let offset = 0; offset < data.length; ) {
    const space = data.indexOf(32, offset);
    check(space > offset && space - offset <= 5);
    const digits = data.toString('utf8', offset, space);
    check(/^[1-9][0-9]*$/.test(digits));
    const end = offset + Number(digits);
    check(end > space + 1 && end <= data.length && data[end - 1] === 10);
    const field = decoder.decode(data.subarray(space + 1, end - 1));
    const key = field.slice(0, field.indexOf('='));
    check(field.includes('=') && !seen.has(key));
    seen.add(key);
    if (key === 'path') path = field.slice(key.length + 1);
    else check(['mtime', 'ctime', 'atime', 'uid', 'gid', 'uname', 'gname'].includes(key));
    offset = end;
  }
  return { path };
}

function tar(input: Buffer) {
  const data =
    input[0] === 31 && input[1] === 139 ? gunzipSync(input, { maxOutputLength: maxBytes }) : input;
  const inv = new Inventory();
  let pos = 0;
  let pax: ReturnType<typeof paxPath> | undefined;
  while (pos + 512 <= data.length) {
    const h = data.subarray(pos, pos + 512);
    if (!h.some(Boolean)) {
      check(!pax && data.length - pos >= 1024 && !data.subarray(pos).some(Boolean));
      return inv;
    }
    const field = (start: number, end: number) =>
      decoder.decode(h.subarray(start, end)).split('\0')[0]!;
    const octal = (start: number, end: number) => {
      const s = field(start, end).trim();
      check(/^[0-7]+$/.test(s));
      return Number.parseInt(s, 8);
    };
    check(
      h.reduce((sum, x, i) => sum + (i >= 148 && i < 156 ? 32 : x), 0) === octal(148, 156),
      'skill_source_checksum',
    );
    const size = octal(124, 136);
    if (h[156] === 120) {
      check(!pax && pos + 512 + size <= data.length);
      pax = paxPath(data.subarray(pos + 512, pos + 512 + size));
      pos += 512 + Math.ceil(size / 512) * 512;
      continue;
    }
    const dir = h[156] === 53;
    check(dir || h[156] === 0 || h[156] === 48, 'skill_source_unsafe_file');
    const prefix = field(345, 500);
    const path = (pax?.path ?? (prefix ? `${prefix}/` : '') + field(0, 100)).replace(/^\.\//, '');
    pax = undefined;
    pos += 512;
    check(pos + size <= data.length && (!dir || !size));
    if (!dir || (path && path !== './'))
      inv.add(
        dir ? path.replace(/\/$/, '') : path,
        dir ? undefined : data.subarray(pos, pos + size),
      );
    pos += Math.ceil(size / 512) * 512;
  }
  throw Error('skill_source_invalid');
}

async function codeload(repo: string, ref: string) {
  const url =
    'https://codeload.github.com/' +
    repo +
    '/zip/' +
    ref.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error('skill_github_unavailable');
  }
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      check(size <= maxBytes, 'skill_source_limit');
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// No checkout, repository hooks, user Git configuration, interactive auth or working tree filters.
async function gitZip(repo: string, ref: string) {
  const dir = await mkdtemp(join(tmpdir(), 'kite-skill-fetch-'));
  const run = promisify(execFile);
  const git = async (args: string[]) =>
    run(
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
        ...(process.platform === 'win32' ? ['-c', 'http.sslBackend=openssl'] : []),
        ...args,
      ],
      {
        cwd: dir,
        windowsHide: true,
        timeout: 45000,
        maxBuffer: maxBytes,
        encoding: 'buffer',
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_ATTR_NOSYSTEM: '1',
          GIT_NO_REPLACE_OBJECTS: '1',
          HOME: dir,
          LC_ALL: 'C',
        },
      },
    );
  try {
    await git(['init', '--bare', '--template=', '.']);
    await git([
      'fetch',
      '--quiet',
      '--depth=1',
      '--no-tags',
      '--',
      `https://github.com/${repo}.git`,
      ref,
    ]);
    return (await git(['archive', '--format=zip', '--prefix=source/', 'FETCH_HEAD'])).stdout;
  } catch {
    throw Error('skill_github_unavailable');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function github(url: URL, options: Source) {
  const [owner, raw, kind, ...parts] = url.pathname
    .slice(1)
    .replace(/\/$/, '')
    .split('/')
    .map(decodeURIComponent);
  const repo = raw?.replace(/\.git$/i, '');
  check(
    owner && repo && [owner, repo].every((s) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(s)),
    'skill_repository_invalid',
  );
  check(!kind || kind === 'tree' || kind === 'blob', 'skill_repository_invalid');
  let ref = options.ref ?? 'HEAD',
    path = options.path;
  if (kind) {
    check(parts.length, 'skill_ref_invalid');
    ref = options.ref ?? parts[0]!;
    const suffix = parts.join('/');
    check(suffix === ref || suffix.startsWith(`${ref}/`), 'skill_ref_invalid');
    const embedded = suffix.slice(ref.length + 1);
    if (kind === 'blob') check(basename(embedded) === 'SKILL.md', 'skill_document_missing');
    const directory = kind === 'blob' ? embedded.slice(0, -8).replace(/\/$/, '') : embedded;
    check(!path || !directory || directory === path, 'skill_path_conflict');
    path = directory || path;
  }
  check(
    ref.length <= 256 &&
      /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(ref) &&
      !ref.includes('..') &&
      !ref.includes('//'),
    'skill_ref_invalid',
  );
  if (path && path !== '.') safePath(path);
  const slug = `${owner}/${repo}`;
  const data = await codeload(slug, ref).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'skill_source_limit') throw error;
    return gitZip(slug, ref);
  });
  const { inv, revision } = zip(data, true);
  if (/^[a-f0-9]{40}$/i.test(ref)) check(revision === ref.toLowerCase(), 'skill_revision_mismatch');
  return inv.select(path, revision);
}

export async function resolveSkillSource(input: Source): Promise<SkillSourceSnapshot[]> {
  const { source, path, ref } = input;
  check(source, 'skill_source_invalid');
  if (path && path !== '.') safePath(path);
  if (/^https:\/\//i.test(source)) {
    const url = new URL(normalizeRemoteSkillDocumentUrl(source));
    if (url.hostname === 'github.com') return github(url, input);
    check(!path && !ref, 'skill_source_invalid');
    const result = await acquireRemoteSkillDocument(
      url.href,
      { executionId: 'cli', originStoreId: 'cli', sessionId: 'cli' },
      {
        signal: AbortSignal.timeout(20000),
        async admitHop(hop) {
          return {
            allowed: hop.hop === 0 && hop.url === url.href && hop.originalUrl === url.href,
            revision: 'cli',
          };
        },
      },
    );
    const inv = new Inventory();
    inv.add('SKILL.md', result.bytes);
    return inv.select();
  }
  check(!ref && !source.includes('://'), 'skill_source_invalid');
  const absolute = resolve(source);
  const st = await lstat(absolute);
  if (st.isDirectory()) {
    check(relative(absolute, await realpath(absolute)) === '', 'skill_source_unsafe_directory');
    if (path) return [(await localDirectory(resolve(absolute, path))).snapshot('')];
    return (await localDirectory(absolute)).select();
  }
  if (basename(absolute) === 'SKILL.md') {
    check(!path);
    const inv = new Inventory();
    inv.add('SKILL.md', await checkedRead(absolute, documentBytes));
    return inv.select();
  }
  const data = await checkedRead(absolute, maxBytes);
  check(data.length >= 4);
  return (data.readUInt32LE(0) === 0x04034b50 ? zip(data, false).inv : tar(data)).select(path);
}
