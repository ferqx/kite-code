import { CODEX_BASE_URL } from './codex-auth';
import { providerModelNames, safeProviderEndpoint } from './model-providers';

import { searchBailian } from './web-search-bailian';
import {
  boundedJson,
  invalidResponse,
  type SearchTransport,
  statusError,
  WebSearchProviderError,
} from './web-search-http';
import {
  type DirectSearchAdapter,
  directSearchBody,
  directSearchFields,
  directSearchQueryLimits,
  directSearchService,
  matchesSearchPlan,
} from './web-search-services';

export { WebSearchProviderError };

/** Service-only transports. The configuration owner verifies the chosen credential's service,
 * account and authentication kind, then supplies a resolver bound to that exact reference.
 * No process environment, current model, history, workspace or ambient account fallback. */
export type SearchAdapter = DirectSearchAdapter | 'openai-search';
type PortAdapter = SearchAdapter | 'codex-search' | 'responses-search';

type WebSource = {
  title?: string;
  url: string;
  snippet?: string;
  publishedAt?: string;
  updatedAt?: string;
};

type SearchAnswer = {
  kind: 'answer';
  query: string;
  text: string;
  citations: WebSource[];
  sources: WebSource[];
  searchPerformed: true;
  truncated: boolean;
};

type SearchResult =
  | { kind: 'results'; query: string; items: WebSource[]; truncated: boolean }
  | SearchAnswer;

type TokenUsage = { inputTokens: number | null; outputTokens: number | null; totalTokens?: number };
export type WebSearchProviderUsage = {
  executionId: string;
  adapter: PortAdapter;
  /** One dispatch attempt, not a claim about billable use or the number of server-side searches. */
  requests: 1;
  searchModelTokens?: TokenUsage;
};

type OpenAISearch = (input: {
  query: string;
  baseURL: string;
  apiKey: string | undefined;
  modelId: string;
  signal: AbortSignal;
}) => Promise<SearchAnswer & { usage?: TokenUsage }>;

export type WebSearchProviderOptions = {
  readonly adapter: PortAdapter;
  readonly baseURL: string;
  readonly maxResults?: number;
  readonly modelId?: string;
  readonly resolveApiKey: () => string | undefined | Promise<string | undefined>;
  /** Trusted host injection, never exposed via a user preference or model argument. */
  readonly openaiSearch?: OpenAISearch;
  /** Optional local accounting sink. Never exposed in the result fed back to the model. */
  readonly onUsage?: (usage: WebSearchProviderUsage) => void;
  readonly fetch?: SearchTransport;
  readonly timeoutMs?: number;
};

const maxModelBytes = 16 * 1024;

/** Accept only literal first-party bases (not a gateway with a similar name or normalized path).
 * Return constants, not a URL derived from untrusted path/query/fragment text. */
export function webSearchProviderBaseURL(adapter: SearchAdapter, baseURL: string): string {
  if (adapter === 'openai-search') {
    const origin = 'https://api.openai.com';
    if ([origin, `${origin}/`, `${origin}/v1`, `${origin}/v1/`].includes(baseURL))
      return `${origin}/v1`;
  } else {
    const service = directSearchService(baseURL);
    if (service && service.adapter === adapter) return service.baseURL;
  }
  throw new WebSearchProviderError('search_provider_invalid');
}

export function isWebSearchApiKey(key: unknown): key is string {
  // Real keys are opaque bearer tokens. Reject known sentinels, reference expressions,
  // control characters and redact/mask placeholders before constructing any headers.
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 4096 &&
    /^[A-Za-z0-9._~+/=-]+$/.test(key) &&
    !/^(?:none|null|undefined|no[-_]?key|not[-_]?(?:required|configured)|not[-_]?needed|missing|dummy(?:[-_]key)?|placeholder|redacted|changeme|your[-_].*key|[a-z0-9_]+_api_key|x{3,}|\.{3,})$/i.test(
      key,
    )
  );
}

function normalizeQuery(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') throw new WebSearchProviderError('search_query_invalid');
  const query = value.trim();
  if (query.length > maxChars * 2) throw new WebSearchProviderError('search_query_too_long');
  if (!query || /[\uD800-\uDFFF]/u.test(query))
    throw new WebSearchProviderError('search_query_invalid');
  if (Array.from(query).length > maxChars)
    throw new WebSearchProviderError('search_query_too_long');
  return query;
}

function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalidResponse();
  return raw as Record<string, unknown>;
}

function link(raw: unknown): string | undefined {
  if (
    typeof raw !== 'string' ||
    !/^https?:\/\//i.test(raw) ||
    Buffer.byteLength(raw) > 2048 ||
    /[\s\\]/u.test(raw) ||
    [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    return raw;
  } catch {
    return;
  }
}

function jsonSize(value: SearchResult): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function withoutCredential(result: SearchResult, apiKey: string): SearchResult {
  // A misbehaving provider could echo the Authorization value in an otherwise valid
  // title, link or answer. Never publish that value as a result or evidence.
  if (JSON.stringify(result).includes(apiKey)) return invalidResponse();
  return result;
}

function limitedText(raw: unknown, max: number, state: { truncated: boolean }): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return;
  const value = raw.trim();
  if (value.length <= max) return value;
  state.truncated = true;
  // Avoid splitting a surrogate pair, including at chunk/byte-budget boundaries.
  const end = /[\uD800-\uDBFF]/.test(value.charAt(max - 1)) ? max - 1 : max;
  return value.slice(0, end);
}

function directResult(
  raw: unknown,
  query: string,
  adapter: DirectSearchAdapter,
  maxResults: number,
): SearchResult {
  const body = record(raw);
  if (adapter === 'minimax-search') {
    const status = record(body.base_resp).status_code;
    if (status === 1004) throw new WebSearchProviderError('search_auth_failed', 'unknown');
    if (status === 2038) throw new WebSearchProviderError('search_forbidden', 'unknown');
    if (status !== 0) throw new WebSearchProviderError('search_failed', 'unknown');
  }
  if (body.error || body.error_code) throw new WebSearchProviderError('search_failed', 'unknown');
  const fields = directSearchFields[adapter];
  const rows = body[fields.rows];
  if (!Array.isArray(rows)) return invalidResponse();
  const result: Extract<SearchResult, { kind: 'results' }> = {
    kind: 'results',
    query,
    items: [],
    truncated: rows.length > maxResults,
  };
  for (const item of rows.slice(0, maxResults)) {
    const row = record(item);
    if (typeof row[fields.link] !== 'string' || typeof row.title !== 'string')
      return invalidResponse();
    const url = link(row[fields.link]);
    if (!url) {
      result.truncated = true;
      continue;
    }
    const title = limitedText(row.title, 512, result) ?? url;
    const snippet =
      limitedText(row[fields.text], 2048, result) ??
      (adapter === 'deepseek-search' ? limitedText(row.snippet, 2048, result) : undefined);
    const publishedAt = limitedText(row[fields.date], 64, result);
    const updatedAt =
      adapter === 'perplexity-search' ? limitedText(row.last_updated, 64, result) : undefined;
    const source: WebSource = {
      title,
      url,
      ...(snippet ? { snippet } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    };
    result.items.push(source);
    if (jsonSize(result) > maxModelBytes) {
      result.truncated = true;
      delete source.snippet;
      if (jsonSize(result) > maxModelBytes) result.items.pop();
    }
  }
  return result;
}

function boundedAnswer(answer: SearchAnswer, query: string): SearchAnswer {
  if (answer?.kind !== 'answer' || answer.searchPerformed !== true)
    throw new WebSearchProviderError('search_not_performed', 'unknown');
  if (
    answer.query !== query ||
    typeof answer.text !== 'string' ||
    !answer.text.trim() ||
    !Array.isArray(answer.citations) ||
    !Array.isArray(answer.sources)
  )
    return invalidResponse();
  const result: SearchAnswer = {
    kind: 'answer',
    searchPerformed: true,
    query,
    text: '',
    citations: [],
    sources: [],
    truncated: answer.truncated,
  };
  // Retain the answer even for very large outputs. Coordinates in the model's original
  // answer do not refer to the main model's reworded reply. Links alone can cross this port.
  result.text = limitedText(answer.text, 8192, result) ?? '';
  while (jsonSize(result) > maxModelBytes) {
    result.text =
      limitedText(result.text, Math.max(1, Math.floor(result.text.length * 0.75)), result) ?? '';
  }
  for (const kind of ['citations', 'sources'] as const) {
    const rows = answer[kind];
    if (rows.length > 64) result.truncated = true;
    for (const source of rows.slice(0, 64)) {
      const url = link(source?.url);
      if (!url) {
        result.truncated = true;
        continue;
      }
      const title = limitedText(source.title, 512, result);
      result[kind].push({ url, ...(title ? { title } : {}) });
      if (jsonSize(result) > maxModelBytes) {
        result[kind].pop();
        result.truncated = true;
        break;
      }
    }
  }
  return result;
}

function openAIError(error: unknown): WebSearchProviderError {
  if (!(error instanceof Error))
    return new WebSearchProviderError('search_network_error', 'unknown');
  const details = error as Error & {
    retrySafety?: unknown;
    statusCode?: unknown;
    detail?: unknown;
    reason?: unknown;
  };
  const safety = details.retrySafety === 'unsafe' ? 'unsafe' : 'unknown';
  const message = error.message;
  if (message === 'search_http_error' && typeof details.statusCode === 'number')
    return statusError(details.statusCode, safety);
  if (details.detail === 'rate_limited')
    return new WebSearchProviderError('search_rate_limited', safety);
  if (
    details.detail === 'request_timeout' ||
    details.detail === 'connection_timeout' ||
    error.name === 'TimeoutError'
  )
    return new WebSearchProviderError('search_timeout', safety);
  if (details.reason === 'provider_unavailable')
    return new WebSearchProviderError('search_provider_unavailable', safety);
  if (details.reason === 'stream_incomplete')
    return new WebSearchProviderError('search_incomplete', safety);
  switch (message) {
    case 'search_not_performed':
    case 'search_failed':
    case 'search_incomplete':
    case 'search_auth_failed':
    case 'search_forbidden':
    case 'search_rate_limited':
    case 'search_provider_unavailable':
    case 'search_payment_required':
      return new WebSearchProviderError(message, safety);
    default:
      return new WebSearchProviderError('search_network_error', safety);
  }
}

export function createWebSearchProviderPort(options: WebSearchProviderOptions) {
  const { adapter, modelId, resolveApiKey, openaiSearch, onUsage } = options;
  const codex = adapter === 'codex-search';
  const responses = adapter === 'responses-search';
  if (codex && options.baseURL !== CODEX_BASE_URL)
    throw new WebSearchProviderError('search_provider_invalid');
  const baseURL = responses
    ? safeProviderEndpoint(options.baseURL)
    : codex
      ? CODEX_BASE_URL
      : webSearchProviderBaseURL(adapter, options.baseURL);
  const openAI = responses || codex || adapter === 'openai-search';
  const direct = openAI ? undefined : directSearchService(baseURL);
  const validModel =
    modelId &&
    (responses || codex
      ? providerModelNames([modelId])[0] === modelId
      : /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(modelId));
  const maxResults = options.maxResults ?? 5;
  const defaultTimeout = openAI ? 60_000 : 30_000;
  const timeoutMs = options.timeoutMs ?? defaultTimeout;
  const transport = options.fetch ?? globalThis.fetch;
  if (
    !Number.isInteger(maxResults) ||
    maxResults < 1 ||
    maxResults > 10 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > defaultTimeout ||
    (openAI && (!openaiSearch || !validModel))
  )
    throw new WebSearchProviderError('search_provider_invalid');
  return {
    async search(
      input: { readonly query: string },
      context: { readonly signal: AbortSignal; readonly executionId: string },
    ): Promise<SearchResult> {
      const maxChars = direct ? (directSearchQueryLimits[direct.adapter] ?? 1024) : 1024;
      const query = normalizeQuery(input?.query, maxChars);
      const callerSignal = context.signal;
      if (callerSignal.aborted) throw new WebSearchProviderError('search_cancelled');
      const controller = new AbortController();
      let dispatched = false;
      let searchModelTokens: TokenUsage | undefined;
      const retrySafety = () => (dispatched ? ('unknown' as const) : ('safe' as const));
      const cancel = () =>
        controller.abort(new WebSearchProviderError('search_cancelled', retrySafety()));
      const timer = setTimeout(
        () => controller.abort(new WebSearchProviderError('search_timeout', retrySafety())),
        timeoutMs,
      );
      callerSignal.addEventListener('abort', cancel, { once: true });
      const stopped = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
          once: true,
        });
      });
      const run = async (): Promise<SearchResult> => {
        let secret: unknown;
        try {
          secret = await resolveApiKey();
        } catch {
          throw new WebSearchProviderError('search_credential_unavailable');
        }
        controller.signal.throwIfAborted();
        const apiKey = isWebSearchApiKey(secret) ? secret : undefined;
        if (apiKey === undefined && (!responses || secret !== undefined))
          throw new WebSearchProviderError('search_credential_unavailable');
        if (direct && !matchesSearchPlan(direct.adapter, apiKey))
          throw new WebSearchProviderError('search_credential_unavailable');
        if (apiKey && query.includes(apiKey))
          throw new WebSearchProviderError('search_query_invalid');
        dispatched = true;
        if (openAI) {
          let answer: Awaited<ReturnType<OpenAISearch>>;
          try {
            answer = await openaiSearch!({
              query,
              modelId: modelId!,
              baseURL,
              apiKey,
              signal: controller.signal,
            });
          } catch (e) {
            throw openAIError(e);
          }
          if (answer?.usage) {
            const count = (n: unknown) =>
              typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
            const totalTokens = count(answer.usage.totalTokens);
            searchModelTokens = {
              inputTokens: count(answer.usage.inputTokens),
              outputTokens: count(answer.usage.outputTokens),
              ...(totalTokens === null ? {} : { totalTokens }),
            };
          }
          const result = boundedAnswer(answer, query);
          return apiKey === undefined ? result : withoutCredential(result, apiKey);
        }
        if (apiKey === undefined) throw new WebSearchProviderError('search_credential_unavailable');
        if (!direct || direct.adapter !== adapter)
          throw new WebSearchProviderError('search_provider_invalid');
        if (adapter === 'bailian-search') {
          const result = await searchBailian({
            fetch: transport,
            apiKey,
            query,
            maxResults,
            signal: controller.signal,
          });
          return withoutCredential(directResult(result, query, adapter, maxResults), apiKey);
        }
        const response = await transport(direct.url, {
          method: 'POST',
          redirect: 'manual',
          credentials: 'omit',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(adapter === 'jina-search' ? { 'X-Respond-With': 'no-content' } : {}),
          },
          body: JSON.stringify(directSearchBody(adapter, query, maxResults)),
        });
        try {
          return withoutCredential(
            directResult(await boundedJson(response), query, adapter, maxResults),
            apiKey,
          );
        } finally {
          if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
        }
      };
      try {
        return await Promise.race([run(), stopped]);
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (error instanceof WebSearchProviderError) throw error;
        throw new WebSearchProviderError('search_network_error', retrySafety());
      } finally {
        clearTimeout(timer);
        callerSignal.removeEventListener('abort', cancel);
        controller.abort();
        if (dispatched) {
          try {
            onUsage?.({
              executionId: context.executionId,
              adapter,
              requests: 1,
              ...(searchModelTokens ? { searchModelTokens } : {}),
            });
          } catch {
            /* Local telemetry must never turn a paid request into a retry. */
          }
        }
      }
    },
  };
}
