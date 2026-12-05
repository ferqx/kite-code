import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { assertAgentPluginFilePath } from './agent-plugin-files';

export const marketplaceCommit = /^[a-f0-9]{40}$/u;
const jsonLimit = 8 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const githubSlug = /^\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100})$/iu;
const exec = promisify(execFile);

export type MarketplaceFetch = (url: string, init: RequestInit) => Promise<Response>;
export type GitIndexRequest = {
  repository: string;
  ref?: string;
  indexPaths: readonly string[];
  maximumBlobBytes?: number;
  raw?: true;
  previewFiles?: {
    root: string;
    select(relativePaths: string[]): string[];
  };
  signal: AbortSignal;
};
export type ReadMarketplaceGitIndex = (
  request: GitIndexRequest,
) => Promise<{ revision: string; indexes: ReadonlyMap<string, unknown>; partial?: boolean }>;

export function marketplaceGitProxyEnv(environment = process.env) {
  return {
    https_proxy: environment.https_proxy ?? environment.HTTPS_PROXY,
    no_proxy: environment.no_proxy ?? environment.NO_PROXY,
  };
}

export function normalizeMarketplaceRepository(raw: string): string {
  const input = raw.trim();
  const isSlug = githubSlug.test(`/${input.replace(/\/$/u, '')}`);
  let url: URL;
  try {
    url = new URL(isSlug ? `https://github.com/${input}` : input);
  } catch {
    throw Error('marketplace_repository_invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    !url.hostname.includes('.') ||
    !/^\/[a-z0-9_.~/-]+$/iu.test(url.pathname) ||
    /(?:^|\/)\.{1,2}(?:\/|$)|\/\//u.test(url.pathname)
  )
    throw Error('marketplace_repository_invalid');
  const path = url.pathname.replace(/\/$/u, '');
  if (url.hostname === 'github.com') {
    const repositoryPath = path.replace(/\.git$/iu, '');
    if (!githubSlug.test(repositoryPath) || /(?:^|\/)\.{1,2}$/u.test(repositoryPath))
      throw Error('marketplace_repository_invalid');
    return url.origin + repositoryPath.toLowerCase();
  }
  return url.origin + path;
}

export function marketplaceGitRef(value: string) {
  if (
    value.length > 256 ||
    !/^[a-z0-9_./][a-z0-9._/-]*$/iu.test(value) ||
    value.includes('..') ||
    value.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.'))
  )
    throw Error('marketplace_git_ref_invalid');
  return /^[a-f0-9]{40}$/iu.test(value) ? value.toLowerCase() : value;
}

export function marketplacePluginPath(value: string): string | undefined {
  if (value === '.' || value === './') return undefined;
  const path = value.replace(/^\.\//u, '').replace(/\/$/u, '');
  try {
    assertAgentPluginFilePath(path);
  } catch {
    throw Error('marketplace_plugin_path_invalid');
  }
  return path;
}

export function parseMarketplaceJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes)) as unknown;
  } catch {
    throw Error('marketplace_response_invalid');
  }
}

export async function fetchMarketplaceBytes(
  fetch: MarketplaceFetch,
  url: string,
  signal: AbortSignal,
  maximumBytes = jsonLimit,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      credentials: 'omit',
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'Kite-Marketplace' },
    });
  } catch {
    signal.throwIfAborted();
    throw Error('marketplace_source_unavailable');
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (
      response.status === 429 ||
      (response.status === 503 && response.headers.has('retry-after'))
    ) {
      const retry = response.headers.get('retry-after');
      const delay =
        retry && /^\d+$/u.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
      throw Object.assign(Error('marketplace_source_rate_limited'), {
        retryAfterMs: Number.isFinite(delay) && delay > 0 ? delay : 60_000,
      });
    }
    throw Error(
      response.status === 404
        ? 'marketplace_index_missing'
        : response.status === 403 || response.status === 429
          ? 'marketplace_source_rate_limited'
          : 'marketplace_source_unavailable',
    );
  }
  if (Number(response.headers.get('content-length')) > maximumBytes) {
    await response.body.cancel().catch(() => {});
    throw Error('marketplace_response_limit');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > maximumBytes) throw Error('marketplace_response_limit');
      chunks.push(item.value);
    }
    return Buffer.concat(chunks, total);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function fetchMarketplaceJson(
  fetch: MarketplaceFetch,
  url: string,
  signal: AbortSignal,
  maximumBytes = jsonLimit,
): Promise<unknown> {
  return parseMarketplaceJson(await fetchMarketplaceBytes(fetch, url, signal, maximumBytes));
}

export function marketplaceRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
  return undefined;
}

function blobPath(path: string) {
  if (marketplacePluginPath(path) !== path) throw Error('marketplace_index_path_invalid');
  return path.split('/').map(encodeURIComponent).join('/');
}

// A catalogue preview reads only the metadata selected by the package inspector.
// Cap both fan-out and retained bytes even when a repository advertises thousands of skills.
async function readPreviewFiles(
  preview: NonNullable<GitIndexRequest['previewFiles']>,
  paths: string[],
  read: (path: string) => Promise<Uint8Array>,
  signal: AbortSignal,
) {
  const prefix = preview.root ? `${preview.root}/` : '';
  const relative = paths
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length));
  const requested = preview.select(relative);
  const selected = requested.slice(0, 256);
  const indexes = new Map<string, unknown>();
  let bytesRead = 0;
  for (let offset = 0; offset < selected.length; offset += 4) {
    if (bytesRead >= jsonLimit) break;
    await Promise.all(
      selected.slice(offset, offset + 4).map(async (name) => {
        try {
          const path = prefix + name;
          blobPath(path);
          const bytes = await read(path);
          bytesRead += bytes.length;
          if (bytesRead <= jsonLimit) indexes.set(name, bytes);
        } catch {
          signal.throwIfAborted();
        }
      }),
    );
  }
  return { indexes, partial: indexes.size < requested.length };
}

async function readGithubIndexes(request: GitIndexRequest, fetch: MarketplaceFetch) {
  const { repository, ref, indexPaths, signal, maximumBlobBytes } = request;
  const slug = new URL(repository).pathname.slice(1);
  const api = `https://api.github.com/repos/${slug}`;
  let revision = ref;
  if (!revision || !marketplaceCommit.test(revision)) {
    const refName =
      revision ?? marketplaceRecord(await fetchMarketplaceJson(fetch, api, signal))?.default_branch;
    if (typeof refName !== 'string') throw Error('marketplace_response_invalid');
    const result = await fetchMarketplaceJson(
      fetch,
      `${api}/commits/${encodeURIComponent(marketplaceGitRef(refName))}`,
      signal,
    );
    const sha = marketplaceRecord(result)?.sha;
    if (typeof sha !== 'string' || !marketplaceCommit.test(sha))
      throw Error('marketplace_response_invalid');
    revision = sha;
  }
  if (request.previewFiles) {
    const tree = marketplaceRecord(
      await fetchMarketplaceJson(fetch, `${api}/git/trees/${revision}?recursive=1`, signal),
    );
    if (!Array.isArray(tree?.tree)) throw Error('marketplace_response_invalid');
    const paths = tree.tree.flatMap((row: unknown) => {
      const item = marketplaceRecord(row);
      return item?.type === 'blob' &&
        (item.mode === '100644' || item.mode === '100755') &&
        typeof item.path === 'string'
        ? [item.path]
        : [];
    });
    const files = await readPreviewFiles(
      request.previewFiles,
      paths,
      (path) =>
        fetchMarketplaceBytes(
          fetch,
          `https://raw.githubusercontent.com/${slug}/${revision}/${blobPath(path)}`,
          signal,
          maximumBlobBytes,
        ),
      signal,
    );
    return { revision, ...files, partial: files.partial || tree.truncated === true };
  }
  const indexes = new Map<string, unknown>();
  for (const path of indexPaths) {
    try {
      const url = `https://raw.githubusercontent.com/${slug}/${revision}/${blobPath(path)}`;
      const bytes = await fetchMarketplaceBytes(fetch, url, signal, maximumBlobBytes);
      indexes.set(path, request.raw ? bytes : parseMarketplaceJson(bytes));
      if (!request.raw) break;
    } catch (error) {
      if ((error as Error).message !== 'marketplace_index_missing') throw error;
    }
  }
  return { revision, indexes };
}

async function readGitIndexes(
  request: GitIndexRequest,
  profilePath: string,
  githubFetch?: MarketplaceFetch,
) {
  const { repository, ref, indexPaths, signal, maximumBlobBytes } = request;
  const proxyEnv = marketplaceGitProxyEnv();
  const profile = await realpath(profilePath);
  const staging = await mkdtemp(join(profile, '.market-index-'));
  const git = async (args: string[]) => {
    signal.throwIfAborted();
    try {
      const operation = exec(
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
          cwd: staging,
          encoding: 'buffer',
          maxBuffer: maximumBlobBytes ?? jsonLimit,
          signal,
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
      const closed = new Promise<void>((resolve) => operation.child.once('close', () => resolve()));
      try {
        return (await operation).stdout;
      } finally {
        await closed;
      }
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      throw Error(
        code === 'ENOENT'
          ? 'marketplace_git_unavailable'
          : code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ? 'marketplace_response_limit'
            : 'marketplace_source_unavailable',
      );
    }
  };
  try {
    await git(['init', '--quiet', '--template=']);
    // Git-only hosts can expose a blob-filtered shallow snapshot. No checkout,
    // submodule initialization, executable hooks, or inherited credentials.
    await git(['remote', 'add', 'origin', repository]);
    await git(['config', '--local', 'remote.origin.promisor', 'true']);
    await git(['config', '--local', 'remote.origin.partialCloneFilter', 'blob:none']);
    await git([
      'fetch',
      '--quiet',
      '--depth=1',
      '--no-tags',
      '--filter=blob:none',
      'origin',
      ref ?? 'HEAD',
    ]);
    const revision = (await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']))
      .toString()
      .trim();
    if (
      !marketplaceCommit.test(revision) ||
      (ref && marketplaceCommit.test(ref) && ref !== revision)
    )
      throw Error('marketplace_response_invalid');
    if (request.previewFiles) {
      const root = request.previewFiles.root;
      if (root) blobPath(root);
      const listing = await git([
        '--literal-pathspecs',
        'ls-tree',
        '-r',
        '-z',
        revision,
        '--',
        ...(root ? [root] : []),
      ]);
      const blobs = new Map<string, string>();
      for (const row of listing.toString('utf8').split('\0')) {
        const match = /^(?:100644|100755) blob ([a-f0-9]{40})\t(.+)$/u.exec(row);
        if (match) blobs.set(match[2]!, match[1]!);
      }
      const files = await readPreviewFiles(
        request.previewFiles,
        [...blobs.keys()],
        (path) =>
          githubFetch
            ? fetchMarketplaceBytes(
                githubFetch,
                `https://raw.githubusercontent.com${new URL(repository).pathname}/${revision}/${blobPath(path)}`,
                signal,
                maximumBlobBytes,
              )
            : git(['cat-file', 'blob', blobs.get(path)!]),
        signal,
      );
      return { revision, ...files };
    }
    const indexes = new Map<string, unknown>();
    for (const path of indexPaths) {
      blobPath(path);
      const row = (
        await git(['--literal-pathspecs', 'ls-tree', '-z', revision, '--', path])
      ).toString('utf8');
      if (!row) continue;
      const blob = /^(?:100644|100755) blob ([a-f0-9]{40})\t/u.exec(row)?.[1];
      if (!blob || row.slice(row.indexOf('\t') + 1) !== `${path}\0`)
        throw Error('marketplace_index_path_invalid');
      const bytes = await git(['cat-file', 'blob', blob]);
      indexes.set(path, request.raw ? bytes : parseMarketplaceJson(bytes));
      if (!request.raw) break;
    }
    return { revision, indexes };
  } finally {
    const actual = await realpath(staging).catch(() => undefined);
    if (
      actual &&
      !relative(actual, staging) &&
      !relative(profile, dirname(actual)) &&
      /^\.market-index-[a-z0-9]+$/iu.test(basename(actual))
    )
      await rm(actual, { recursive: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }
}

export function createMarketplaceGitReader(
  profilePath: string,
  fetch: MarketplaceFetch,
): ReadMarketplaceGitIndex {
  return async (request) => {
    const repository = normalizeMarketplaceRepository(request.repository);
    const ref = request.ref === undefined ? undefined : marketplaceGitRef(request.ref);
    const input = { ...request, repository, ref };
    if (new URL(repository).hostname === 'github.com') {
      try {
        return await readGithubIndexes(input, fetch);
      } catch (error) {
        const code = (error as Error).message;
        if (
          request.previewFiles &&
          (code === 'marketplace_source_rate_limited' ||
            code === 'marketplace_source_unavailable' ||
            code === 'marketplace_response_limit')
        )
          return readGitIndexes(input, profilePath, fetch);
        if (code !== 'marketplace_source_unavailable') throw error;
      }
    }
    return readGitIndexes(input, profilePath);
  };
}
