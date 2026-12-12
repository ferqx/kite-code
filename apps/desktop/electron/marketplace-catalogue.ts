import { Worker } from 'node:worker_threads';
import {
  type CatalogueFetchResult,
  type CatalogueMainMessage,
  type CatalogueWorkerMessage,
  type MarketplaceCatalogueCommand,
  type MarketplaceCatalogueResults,
  marketplaceFetchTimeout,
  marketplaceReplyByteLimit,
} from './marketplace-catalogue-contract';

const simultaneousFetchLimit = 8;
const fetchQueueLimit = 64;

type FetchPort = (url: string, init: RequestInit) => Promise<Response>;
type Operation = {
  resolve: (value: MarketplaceCatalogueResults[keyof MarketplaceCatalogueResults]) => void;
  reject: (reason: unknown) => void;
  detach: () => void;
};
type NetworkRequest = { url: string; abort: AbortController; started: boolean };

function marketplaceFetchUrl(value: string) {
  if (value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
      return undefined;
    if (
      url.hostname === 'api.github.com' &&
      !url.search &&
      /^\/repos\/[a-z0-9-]+\/[a-z0-9_.-]+(?:\/commits\/[^/]+)?$/iu.test(url.pathname)
    )
      return url.href;
    if (
      url.hostname === 'api.github.com' &&
      url.search === '?recursive=1' &&
      /^\/repos\/[a-z0-9-]+\/[a-z0-9_.-]+\/git\/trees\/[a-f0-9]{40}$/iu.test(url.pathname)
    )
      return url.href;
    if (
      url.hostname === 'clawhub.ai' &&
      /^\/api\/v1\/skills\/[A-Za-z0-9._-]+\/file$/u.test(url.pathname) &&
      url.searchParams.get('path') === 'SKILL.md' &&
      [...url.searchParams.keys()].every((key) => ['version', 'ownerHandle', 'path'].includes(key))
    )
      return url.href;
    if (
      url.hostname === 'skills.sh' &&
      url.pathname === '/api/search' &&
      [...url.searchParams.keys()].every((key) => key === 'q' || key === 'limit')
    )
      return url.href;
    if (
      url.hostname === 'clawhub.ai' &&
      /^\/api\/v1\/(?:skills(?:\/[A-Za-z0-9._-]+)?|search)$/u.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) =>
        ['q', 'limit', 'sort', 'cursor', 'nonSuspiciousOnly', 'ownerHandle'].includes(key),
      )
    )
      return url.href;
    if (
      url.hostname === 'raw.githubusercontent.com' &&
      !url.search &&
      /^\/[a-z0-9-]+\/[a-z0-9_.-]+\/[a-f0-9]{40}\/.+$/iu.test(url.pathname)
    )
      return url.href;
    if (
      /\/v0\.1\/servers(?:\/[^/]+\/versions(?:\/[^/]+)?)?$/u.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) => ['version', 'limit', 'cursor'].includes(key))
    )
      return url.href;
  } catch {
    // Only exact public catalogue requests constructed by the worker are brokered.
  }
  return undefined;
}

async function getResponse(
  fetch: FetchPort,
  id: number,
  job: NetworkRequest,
): Promise<CatalogueFetchResult> {
  const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(marketplaceFetchTimeout)]);
  try {
    const response = await fetch(job.url, {
      signal,
      credentials: 'omit',
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'Kite-Marketplace' },
    });
    const { status, body } = response;
    if (status < 200 || status > 599 || !Number.isInteger(status)) throw Error();
    const result = { kind: 'fetchResult', id, state: 'response', status } as const;
    if (!response.ok || !body) {
      await body?.cancel().catch(() => {});
      const retryAfter = response.headers.get('retry-after');
      return retryAfter && retryAfter.length <= 100 ? { ...result, retryAfter } : result;
    }
    const overLimit = { kind: 'fetchResult', id, state: 'overLimit' } as const;
    if (Number(response.headers.get('content-length')) > marketplaceReplyByteLimit) {
      await body.cancel().catch(() => {});
      return overLimit;
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const item = await reader.read();
        if (item.done) break;
        length += item.value.length;
        if (length > marketplaceReplyByteLimit) return overLimit;
        chunks.push(item.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return { ...result, bytes: bytes.buffer };
  } catch {
    return { kind: 'fetchResult', id, state: 'failed' };
  }
}

/** Broker only bounded catalogue reads through the existing isolated Electron fetch session. */
export function createMarketplaceCatalogueDriver({
  profilePath,
  workerPath,
  fetch: fetcher = fetch,
}: {
  profilePath: string;
  workerPath: string;
  fetch?: FetchPort;
}) {
  let connection: ReturnType<typeof start> | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;
  let next = 0;

  function start() {
    const worker = new Worker(workerPath, { workerData: { kind: 'marketplace', profilePath } });
    const exited = Promise.withResolvers<void>();
    const operations = new Map<number, Operation>();
    const network = new Map<number, NetworkRequest>();
    const active = { worker, exited: exited.promise, operations };
    let retiring = false;
    let inFlight = 0;
    function fail() {
      retiring = true;
      for (const operation of operations.values()) {
        operation.detach();
        operation.reject(Error('marketplace_worker_unavailable'));
      }
      operations.clear();
      for (const job of network.values()) job.abort.abort();
      network.clear();
      if (connection === active) connection = undefined;
    }
    function post(message: CatalogueMainMessage, transfer?: ArrayBuffer[]) {
      worker.postMessage(message, transfer);
    }
    function pump() {
      if (retiring || closed) return;
      for (const [id, job] of network) {
        if (inFlight >= simultaneousFetchLimit) return;
        if (job.started) continue;
        job.started = true;
        inFlight++;
        void getResponse(fetcher, id, job)
          .then((message) => {
            if (retiring || job.abort.signal.aborted) return;
            post(
              message,
              message.state === 'response' && message.bytes ? [message.bytes] : undefined,
            );
          })
          .catch(() => {
            fail();
            void worker.terminate().catch(() => {});
          })
          .finally(() => {
            network.delete(id);
            inFlight--;
            pump();
          });
      }
    }
    worker.on('message', (message: CatalogueWorkerMessage) => {
      if (retiring) return;
      if (message.kind === 'fetch') {
        const url = marketplaceFetchUrl(message.url);
        if (closed || !url || network.size >= fetchQueueLimit || network.has(message.id)) {
          post({ kind: 'fetchResult', id: message.id, state: 'failed' });
          return;
        }
        network.set(message.id, { url, abort: new AbortController(), started: false });
        pump();
        return;
      }
      if (message.kind === 'cancelFetch') {
        const job = network.get(message.id);
        job?.abort.abort();
        if (job && !job.started) network.delete(message.id);
        return;
      }
      const operation = operations.get(message.id);
      if (!operation) return;
      operations.delete(message.id);
      operation.detach();
      if (message.kind === 'error') operation.reject(Error(message.code));
      else operation.resolve(message.value);
      if (!closed && operations.size === 0) worker.unref();
    });
    worker.on('error', fail);
    worker.once('exit', () => {
      fail();
      exited.resolve();
    });
    worker.unref();
    return active;
  }

  async function request<Command extends MarketplaceCatalogueCommand>(
    command: Command,
    signal?: AbortSignal,
  ): Promise<MarketplaceCatalogueResults[Command['method']]> {
    signal?.throwIfAborted();
    if (closed) throw Error('marketplace_worker_unavailable');
    connection ??= start();
    const { worker, operations } = connection;
    const id = ++next;
    worker.ref();
    const result =
      Promise.withResolvers<MarketplaceCatalogueResults[keyof MarketplaceCatalogueResults]>();
    const abort = () => {
      operations.delete(id);
      try {
        worker.postMessage({ kind: 'cancel', id } satisfies CatalogueMainMessage);
      } catch {
        // A stopped worker cannot apply a queued operation.
      }
      if (!closed && operations.size === 0) worker.unref();
      result.reject(signal?.reason);
    };
    const detach = () => signal?.removeEventListener('abort', abort);
    operations.set(id, { resolve: result.resolve, reject: result.reject, detach });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      worker.postMessage({ kind: 'request', id, command } satisfies CatalogueMainMessage);
      return (await result.promise) as MarketplaceCatalogueResults[Command['method']];
    } finally {
      detach();
      operations.delete(id);
      if (!closed && operations.size === 0) worker.unref();
    }
  }

  function close() {
    if (closing) return closing;
    closed = true;
    const active = connection;
    if (!active) return Promise.resolve();
    active.worker.ref();
    closing = active.exited;
    try {
      active.worker.postMessage({ kind: 'close' } satisfies CatalogueMainMessage);
    } catch {
      void active.worker.terminate().catch(() => {});
    }
    return closing;
  }

  return { request, close };
}
