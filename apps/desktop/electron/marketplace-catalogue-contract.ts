import type {
  MarketplaceEntry,
  MarketplaceEntryDetail,
  MarketplaceSource,
  resolveRegistryMcpOptions,
} from '@kite-ai/service/agent-plugins';
import type { NativeMarketplaceQuery, NativeMarketplaceResult } from '../src/plugin-bridge';

export const marketplaceReplyByteLimit = 8 * 1024 * 1024;
export const marketplaceFetchTimeout = 20_000;

export type MarketplaceCataloguePage = Omit<NativeMarketplaceResult, 'entries'> & {
  entries: Array<
    NativeMarketplaceResult['entries'][number] & {
      previousUpstreamIds?: string[];
    }
  >;
};

export type MarketplaceCatalogueResolution = {
  entry: MarketplaceEntry;
  sourceType?: MarketplaceSource['type'];
  claudeEntry?: unknown;
  registryOptions?: ReturnType<typeof resolveRegistryMcpOptions>;
};

export type MarketplaceCatalogueCommand =
  | { method: 'list'; query: NativeMarketplaceQuery }
  | { method: 'refresh'; sourceId?: string; force: boolean }
  | { method: 'describe'; entryId: string }
  | { method: 'add'; address: string; registry?: boolean; ref?: string; indexPath?: string }
  | { method: 'remove'; sourceId: string }
  | { method: 'setEnabled'; sourceId: string; enabled: boolean }
  | { method: 'resolve'; entryId: string; latest: boolean };

export type MarketplaceCatalogueResults = {
  list: MarketplaceCataloguePage;
  refresh: undefined;
  describe: MarketplaceEntryDetail;
  add: string;
  remove: undefined;
  setEnabled: undefined;
  resolve: MarketplaceCatalogueResolution;
};

export type CatalogueRequest = {
  kind: 'request';
  id: number;
  command: MarketplaceCatalogueCommand;
};
export type CatalogueFetchResult =
  | { kind: 'fetchResult'; id: number; state: 'failed' | 'overLimit' }
  | {
      kind: 'fetchResult';
      id: number;
      state: 'response';
      status: number;
      bytes?: ArrayBuffer;
      retryAfter?: string;
    };
export type CatalogueMainMessage =
  | CatalogueRequest
  | CatalogueFetchResult
  | { kind: 'cancel'; id: number }
  | { kind: 'close' };
export type CatalogueWorkerMessage =
  | {
      kind: 'result';
      id: number;
      value: MarketplaceCatalogueResults[keyof MarketplaceCatalogueResults];
    }
  | { kind: 'error'; id: number; code: string }
  | { kind: 'fetch'; id: number; url: string }
  | { kind: 'cancelFetch'; id: number };
