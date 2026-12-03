import type { MessagePort } from 'node:worker_threads';
import {
  createAgentMarketplace,
  type MarketplaceCatalogue,
  marketplacePluginPackageOptions,
  marketplaceSingleComponent,
  resolveRegistryMcpOptions,
} from '@kite-ai/service/agent-plugins';
import type { NativeMarketplaceQuery } from '../src/plugin-bridge';
import {
  type CatalogueMainMessage,
  type CatalogueWorkerMessage,
  type MarketplaceCatalogueCommand,
  type MarketplaceCataloguePage,
  type MarketplaceCatalogueResults,
  marketplaceReplyByteLimit,
} from './marketplace-catalogue-contract';

const pageSize = 64;

function cataloguePage(
  catalogue: MarketplaceCatalogue,
  query: NativeMarketplaceQuery,
  matches?: ReadonlySet<string>,
): MarketplaceCataloguePage {
  const search = query.search?.trim().toLowerCase();
  const offset = query.offset ?? 0;
  const entries: MarketplaceCataloguePage['entries'] = [];
  const categories = new Set<string>();
  let total = 0;
  for (const entry of catalogue.entries) {
    const { description, displayName, distribution } = entry;
    if (
      entry.sourceId !== query.sourceId ||
      (query.component && !entry.componentTypes?.includes(query.component)) ||
      (search &&
        !matches?.has(entry.id) &&
        ![entry.name, displayName, description, entry.category, entry.upstreamId].some((value) =>
          value?.toLowerCase().includes(search),
        ))
    )
      continue;
    const labels =
      distribution.type === 'skills-sh'
        ? [distribution.repository]
        : entry.categories?.length
          ? entry.categories
          : entry.category
            ? [entry.category]
            : entry.tags?.length
              ? entry.tags
              : ['未分类'];
    for (const label of labels) categories.add(label);
    if (query.category && !labels.includes(query.category)) continue;
    if (total >= offset && entries.length < pageSize) {
      const { id, sourceId, name, version, componentTypes, compatibility, previousUpstreamIds } =
        entry;
      entries.push({
        id,
        sourceId,
        name,
        displayName,
        description,
        version,
        category: query.category ?? labels[0],
        componentTypes,
        components: marketplaceSingleComponent(entry),
        compatibility,
        previousUpstreamIds,
      });
    }
    total++;
  }
  return {
    kind: 'settings.plugins.marketplace',
    sources: catalogue.sources.map(({ id, name, type, builtin, enabled, lastSyncedAt }) => ({
      id,
      name,
      type,
      builtin,
      enabled,
      lastSyncedAt,
    })),
    entries,
    categories: [...categories].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    failures: catalogue.failures,
    total,
    ...(offset + entries.length < total ? { nextOffset: offset + entries.length } : {}),
  };
}

/** The worker owns one Profile's catalogue and projects only bounded results. */
export function runMarketplaceCatalogue(port: MessagePort, profilePath: string) {
  const send = (message: CatalogueWorkerMessage) => port.postMessage(message);
  const operations = new Map<number, { abort: AbortController; done: Promise<void> }>();
  const responses = new Map<
    number,
    {
      resolve: (value: Response) => void;
      reject: (reason: unknown) => void;
      detach: () => void;
    }
  >();
  let nextFetch = 0;
  let closing = false;
  let searchGeneration = 0;

  const catalogue = createAgentMarketplace({
    profilePath,
    fetch(url, { signal }) {
      signal?.throwIfAborted();
      const id = ++nextFetch;
      return new Promise((resolve, reject) => {
        const abort = () => {
          responses.delete(id);
          send({ kind: 'cancelFetch', id });
          reject(signal?.reason);
        };
        const detach = () => signal?.removeEventListener('abort', abort);
        responses.set(id, { resolve, reject, detach });
        signal?.addEventListener('abort', abort, { once: true });
        send({ kind: 'fetch', id, url });
      });
    },
  });

  async function run(
    command: MarketplaceCatalogueCommand,
    signal: AbortSignal,
  ): Promise<MarketplaceCatalogueResults[keyof MarketplaceCatalogueResults]> {
    signal.throwIfAborted();
    switch (command.method) {
      case 'list': {
        const source =
          command.query.sourceId ?? catalogue.list(null).sources.find((s) => s.enabled)?.id;
        const query = { ...command.query, sourceId: source };
        const generation = ++searchGeneration;
        if (
          query.search?.trim() &&
          !query.offset &&
          query.component !== 'mcp' &&
          (source === 'clawhub' || source === 'skills-sh')
        ) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          signal.throwIfAborted();
          if (generation !== searchGeneration)
            return cataloguePage(catalogue.list(source ?? null), query);
        }
        const { catalogue: results, matches } = await catalogue.browse(query, signal);
        let page = cataloguePage(results, query, matches);
        if (query.search?.trim() || query.component === 'mcp' || source !== 'clawhub') return page;
        let cursor = catalogue.clawCursor();
        // A category may have no matches on a continuation. Read a bounded batch per click.
        let pagesRead = 0;
        while (
          cursor &&
          query.offset !== undefined &&
          query.offset >= page.total &&
          pagesRead < 4
        ) {
          pagesRead++;
          await catalogue.moreClaw(signal);
          page = cataloguePage(catalogue.list(source), query);
          cursor = catalogue.clawCursor();
        }
        return cursor
          ? { ...page, moreRemote: true, nextOffset: page.nextOffset ?? page.total }
          : page;
      }
      case 'refresh':
        await catalogue.refresh(command.sourceId, { force: command.force, signal });
        return undefined;
      case 'describe':
        return catalogue.describe(command.entryId, signal);
      case 'add': {
        const result = command.registry
          ? await catalogue.addRegistrySource(command.address, signal)
          : await catalogue.addGitSource(command.address, {
              ref: command.ref,
              indexPath: command.indexPath,
              signal,
            });
        return result.addedSourceId;
      }
      case 'remove':
        catalogue.removeSource(command.sourceId);
        return undefined;
      case 'setEnabled':
        catalogue.setSourceEnabled(command.sourceId, command.enabled);
        return undefined;
      case 'resolve': {
        const { entry, claudeEntry, registryServer } = command.latest
          ? await catalogue.resolveLatest(command.entryId, signal)
          : await catalogue.resolve(command.entryId, signal);
        if (entry.distribution.type === 'mcp-registry') {
          return {
            entry,
            registryOptions: resolveRegistryMcpOptions(registryServer, entry.distribution),
          };
        }
        const sourceType = catalogue.list().sources.find(({ id }) => id === entry.sourceId)?.type;
        const projected = marketplacePluginPackageOptions({ claudeEntry });
        return { entry, sourceType, claudeEntry: projected.claudeEntry };
      }
    }
  }

  port.on('message', (message: CatalogueMainMessage) => {
    if (message.kind === 'fetchResult') {
      const response = responses.get(message.id);
      if (!response) return;
      responses.delete(message.id);
      response.detach();
      if (message.state === 'overLimit') {
        // Keep the service's response-limit diagnostic and cancellation policy.
        response.resolve(
          new Response(new Uint8Array(), {
            headers: { 'content-length': String(marketplaceReplyByteLimit + 1) },
          }),
        );
      } else if (message.state === 'response') {
        response.resolve(
          new Response(message.bytes ?? null, {
            status: message.status,
            headers: message.retryAfter ? { 'Retry-After': message.retryAfter } : undefined,
          }),
        );
      } else response.reject(Error('marketplace_source_unavailable'));
      return;
    }
    if (message.kind === 'cancel') {
      operations.get(message.id)?.abort.abort();
      return;
    }
    if (message.kind === 'close') {
      if (closing) return;
      closing = true;
      for (const operation of operations.values()) operation.abort.abort();
      void Promise.allSettled([...operations.values()].map(({ done }) => done)).then(() =>
        port.close(),
      );
      return;
    }
    if (closing) return;
    const abort = new AbortController();
    const done = run(message.command, abort.signal)
      .then((value) => {
        abort.signal.throwIfAborted();
        send({ kind: 'result', id: message.id, value });
      })
      .catch((reason) => {
        if (abort.signal.aborted) return;
        const error = (reason as Error)?.message;
        const code = /^[a-z][a-z0-9_]{0,119}$/u.test(error)
          ? error
          : 'marketplace_worker_operation_failed';
        send({ kind: 'error', id: message.id, code });
      })
      .finally(() => operations.delete(message.id));
    operations.set(message.id, { abort, done });
  });
}
