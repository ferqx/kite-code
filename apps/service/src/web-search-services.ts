export const bailianSearchURL = 'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp';

/** Service-owned allowlist. A renderer preset, provider label or arbitrary OpenAI-compatible
 * gateway never grants permission to send a model credential to a search endpoint. */
const services = [
  {
    adapter: 'deepseek-search',
    provider: 'deepseek',
    baseURL: 'https://api.deepseek.com',
    url: 'https://api.deepseek.com/v1/tools/search',
  },
  {
    adapter: 'perplexity-search',
    provider: 'compatible',
    baseURL: 'https://api.perplexity.ai',
    url: 'https://api.perplexity.ai/search',
  },
  {
    adapter: 'glm-search',
    provider: 'compatible',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    url: 'https://open.bigmodel.cn/api/paas/v4/web_search',
  },
  {
    adapter: 'zai-search',
    provider: 'compatible',
    baseURL: 'https://api.z.ai/api/paas/v4',
    url: 'https://api.z.ai/api/paas/v4/web_search',
  },
  {
    adapter: 'kimi-search',
    provider: 'compatible',
    baseURL: 'https://api.moonshot.cn/v1',
    url: 'https://api.moonshot.cn/v1/search',
  },
  {
    adapter: 'kimi-search',
    provider: 'compatible',
    baseURL: 'https://api.kimi.com/coding/v1',
    url: 'https://api.kimi.com/coding/v1/search',
  },
  {
    adapter: 'bailian-search',
    provider: 'compatible',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    url: bailianSearchURL,
  },
  {
    adapter: 'qianfan-search',
    provider: 'compatible',
    baseURL: 'https://qianfan.baidubce.com/v2',
    url: 'https://qianfan.baidubce.com/v2/ai_search/web_search',
  },
  {
    adapter: 'ollama-search',
    provider: 'compatible',
    baseURL: 'https://ollama.com/v1',
    url: 'https://ollama.com/api/web_search',
  },
  {
    adapter: 'jina-search',
    provider: 'compatible',
    baseURL: 'https://deepsearch.jina.ai/v1',
    url: 'https://s.jina.ai/search',
  },
  {
    adapter: 'minimax-search',
    provider: 'compatible',
    baseURL: 'https://api.minimax.cn/v1',
    url: 'https://api.minimax.cn/v1/coding_plan/search',
  },
  {
    adapter: 'minimax-search',
    provider: 'compatible',
    baseURL: 'https://api.minimax.io/v1',
    url: 'https://api.minimax.io/v1/coding_plan/search',
  },
] as const;

export type DirectSearchAdapter = (typeof services)[number]['adapter'];

export function isDirectSearchAdapter(adapter: unknown): adapter is DirectSearchAdapter {
  return services.some((service) => service.adapter === adapter);
}

export function directSearchService(baseURL: unknown) {
  if (typeof baseURL !== 'string') return;
  const base = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL;
  return services.find(
    (service) =>
      service.baseURL === base ||
      ((service.adapter === 'deepseek-search' || service.adapter === 'perplexity-search') &&
        base === `${service.baseURL}/v1`),
  );
}

export function modelSearchService(provider: unknown, baseURL: unknown) {
  const service = directSearchService(baseURL);
  if (
    service &&
    (service.provider === provider ||
      (service.adapter === 'ollama-search' && provider === 'ollama'))
  )
    return service;
  return undefined;
}

export const directSearchQueryLimits: Partial<Record<DirectSearchAdapter, number>> = {
  'deepseek-search': 128,
  'glm-search': 70,
  'qianfan-search': 256,
};

// MiniMax's metered and subscription models share a URL. Bailian MCP requires a standard
// Model Studio key even when a subscription includes a search allowance.
export function matchesSearchPlan(adapter: DirectSearchAdapter, secret: unknown): boolean {
  if (typeof secret !== 'string') return false;
  if (adapter === 'minimax-search') return /^sk-cp-\S+$/.test(secret);
  if (adapter === 'bailian-search') return /^sk-(?!sp-)\S+$/.test(secret);
  return true;
}

/** Safe classification of the key just written. Never read the vault for discovery.
 * Bind the marker to that reference so a later key change cannot inherit an old plan. */
export type SearchCredentialHint = {
  credentialRef: string;
  kind: 'minimax-plan' | 'unavailable';
};

export function directSearchBody(
  adapter: Exclude<DirectSearchAdapter, 'bailian-search'>,
  query: string,
  limit: number,
) {
  switch (adapter) {
    case 'deepseek-search':
      return { query, count: limit, need_content: false };
    case 'perplexity-search':
    case 'ollama-search':
      return { query, max_results: limit };
    case 'glm-search':
      return {
        search_query: query,
        search_engine: 'search_std',
        search_intent: false,
        count: limit,
      };
    case 'zai-search':
      return { search_query: query, search_engine: 'search-prime', count: limit };
    case 'kimi-search':
      return { text_query: query, limit, enable_page_crawling: false, timeout_seconds: 30 };
    case 'minimax-search':
      return { q: query };
    case 'jina-search':
      return { q: query, num: limit };
    case 'qianfan-search':
      return {
        messages: [{ role: 'user', content: query }],
        search_source: 'baidu_search_v2',
        resource_type_filter: [{ type: 'web', top_k: limit }],
      };
  }
}

/** Field names of first-party organic web results. No raw response objects cross the port. */
export const directSearchFields = {
  'bailian-search': { rows: 'pages', link: 'url', text: 'snippet', date: 'date' },
  'deepseek-search': { rows: 'results', link: 'url', text: 'summary', date: 'date' },
  'perplexity-search': { rows: 'results', link: 'url', text: 'snippet', date: 'date' },
  'glm-search': { rows: 'search_result', link: 'link', text: 'content', date: 'publish_date' },
  'zai-search': { rows: 'search_result', link: 'link', text: 'content', date: 'publish_date' },
  'kimi-search': { rows: 'search_results', link: 'url', text: 'snippet', date: 'date' },
  'qianfan-search': { rows: 'references', link: 'url', text: 'snippet', date: 'date' },
  'ollama-search': { rows: 'results', link: 'url', text: 'content', date: 'date' },
  'jina-search': { rows: 'data', link: 'url', text: 'description', date: 'date' },
  'minimax-search': { rows: 'organic', link: 'link', text: 'snippet', date: 'date' },
} satisfies Record<DirectSearchAdapter, { rows: string; link: string; text: string; date: string }>;
