import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  invalidResponse,
  maxResponseBytes,
  type SearchTransport,
  statusError,
  WebSearchProviderError,
} from './web-search-http';
import { bailianSearchURL as url } from './web-search-services';

/** Fixed one-shot RPC to the official Beijing WebSearch service. The existing MCP SDK owns
 * version negotiation and JSON/SSE decoding. No general MCP registration, tool discovery,
 * model prompt, background stream, OAuth, redirects or retry of a paid call. */
export async function searchBailian(input: {
  fetch: SearchTransport;
  apiKey: string;
  query: string;
  maxResults: number;
  signal: AbortSignal;
}) {
  const { signal } = input;
  const client = new Client({ name: 'kite-agent-mcp', version: '1' }, { capabilities: {} });
  const steps = ['initialize', 'notifications/initialized', 'tools/call'];
  let step = 0;
  let remaining = maxResponseBytes;
  let failure: WebSearchProviderError | undefined;
  // The SDK reports event stream errors out of band. Closing this one-shot client also
  // settles its pending RPC so the catch below can report the original failure immediately.
  client.onerror = () => {
    void client.close().catch(() => {});
  };
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    reconnectionOptions: {
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
      maxRetries: 0,
    },
    async fetch(target, init) {
      signal.throwIfAborted();
      // Decline the SDK's optional server-initiated event channel locally.
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      if (String(target) !== url || init?.method !== 'POST' || typeof init.body !== 'string')
        return invalidResponse();
      const request = JSON.parse(init.body);
      if (
        !request.method ||
        request.method !== steps[step++] ||
        (request.method === 'tools/call' && request.params?.name !== 'bailian_web_search')
      )
        return invalidResponse();
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${input.apiKey}`);
      const response = await input
        .fetch(url, {
          method: 'POST',
          body: init.body,
          headers,
          credentials: 'omit',
          redirect: 'manual',
          signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
        })
        .catch(() => {
          failure = new WebSearchProviderError('search_network_error', 'unknown');
          throw failure;
        });
      const notification = request.method === 'notifications/initialized';
      if (
        response.status !== 200 &&
        !(notification && (response.status === 202 || response.status === 204))
      ) {
        void response.body?.cancel().catch(() => {});
        failure = statusError(response.status);
        throw failure;
      }
      if (notification) {
        void response.body?.cancel().catch(() => {});
        return new Response(null, { status: 202 });
      }
      if (!response.body) return invalidResponse();
      const tooLarge = () => {
        failure = new WebSearchProviderError('search_response_too_large', 'unknown');
        return failure;
      };
      if (Number(response.headers.get('content-length')) > remaining) {
        void response.body.cancel().catch(() => {});
        throw tooLarge();
      }
      const bounded = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            remaining -= chunk.byteLength;
            if (remaining < 0) throw tooLarge();
            controller.enqueue(chunk);
          },
        }),
      );
      return new Response(bounded, { headers: response.headers });
    },
  });
  try {
    await client.connect(transport, { signal });
    signal.throwIfAborted();
    const result = await client.request(
      {
        method: 'tools/call',
        params: {
          name: 'bailian_web_search',
          arguments: { query: input.query, count: input.maxResults },
        },
      },
      CallToolResultSchema,
      { signal },
    );
    if (failure) throw failure;
    if (result.isError) throw new WebSearchProviderError('search_failed', 'unknown');
    const pages: unknown[] = [];
    let found = false;
    for (const block of result.content) {
      if (block.type !== 'text') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(block.text);
      } catch {
        continue;
      }
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !('pages' in parsed) ||
        !Array.isArray(parsed.pages)
      )
        continue;
      found = true;
      // One extra row is enough for the shared normalizer to report truncation.
      for (const row of parsed.pages) {
        if (pages.length > input.maxResults) break;
        pages.push(row);
      }
    }
    if (!found) return invalidResponse();
    return { pages };
  } catch (error) {
    signal.throwIfAborted();
    if (failure) throw failure;
    if (error instanceof WebSearchProviderError) throw error;
    return invalidResponse();
  } finally {
    await client.close().catch(() => {});
  }
}
