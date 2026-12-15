import { z } from 'zod';

// Bundled service adapter, not a configurable HTTP proxy. See Yuque's OpenAPI
// metadata and its official MCP capability contract for the four REST reads.
const yuqueOrigin = 'https://www.yuque.com';
const apiPath = '/api/v2';
const maxRpcBytes = 16 * 1024;
const maxResponseBytes = 1024 * 1024;
const docKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const repoKey = z.string().regex(/^(?:[0-9]{1,20}|[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128})$/u);

function api(path: string, query?: Record<string, string>) {
  const url = new URL(apiPath + path, yuqueOrigin);
  if (query) url.search = new URLSearchParams(query).toString();
  return url;
}

const account = api('/user');
const operations = {
  yuque_get_user: {
    description: 'Read the Yuque account bound to the current connection.',
    input: z.strictObject({}),
    url: () => new URL(account),
  },
  yuque_search: {
    description: 'Search Yuque documents or knowledge bases visible to the connected account.',
    input: z.strictObject({
      q: z.string().min(1).max(200),
      type: z.enum(['doc', 'repo']),
      scope: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}(?:\/[A-Za-z0-9_-]{1,128})?$/u)
        .optional(),
      page: z.number().int().min(1).max(100).optional(),
    }),
    url: ({ q, type, scope, page }: { q: string; type: string; scope?: string; page?: number }) =>
      api('/search', { q, type, ...(scope ? { scope } : {}), page: String(page ?? 1) }),
  },
  yuque_list_docs: {
    description: 'List documents in a Yuque knowledge base by numeric ID or owner/book slug.',
    input: z.strictObject({
      repo: repoKey,
      offset: z.number().int().min(0).max(10000).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    url: ({ repo, offset, limit }: { repo: string; offset?: number; limit?: number }) =>
      api(`/repos/${repo}/docs`, { offset: String(offset ?? 0), limit: String(limit ?? 20) }),
  },
  yuque_get_doc: {
    description: 'Read the detail and content of a Yuque document by repository and document slug.',
    input: z.strictObject({ repo: repoKey, slug: docKey }),
    url: ({ repo, slug }: { repo: string; slug: string }) => api(`/repos/${repo}/docs/${slug}`),
  },
} as const;

const tools = Object.entries(operations).map(([name, operation]) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(operation.input);
  return {
    name,
    inputSchema,
    description: operation.description,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  };
});

function operationUrl(name: string, args: unknown): URL | undefined {
  switch (name) {
    case 'yuque_get_user':
      return operations[name].input.safeParse(args).success ? operations[name].url() : undefined;
    case 'yuque_search':
    case 'yuque_list_docs':
    case 'yuque_get_doc': {
      // Parsing and routing must stay paired; avoid dynamic property lookup or arbitrary URLs.
      if (name === 'yuque_search') {
        const parsed = operations[name].input.safeParse(args);
        return parsed.success ? operations[name].url(parsed.data) : undefined;
      }
      if (name === 'yuque_list_docs') {
        const parsed = operations[name].input.safeParse(args);
        return parsed.success ? operations[name].url(parsed.data) : undefined;
      }
      const parsed = operations[name].input.safeParse(args);
      return parsed.success ? operations[name].url(parsed.data) : undefined;
    }
    default:
      return undefined;
  }
}

type RecordValue = Record<string, unknown>;
const object = (x: unknown): x is RecordValue =>
  x !== null && typeof x === 'object' && !Array.isArray(x);

class YuqueResponseError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

async function responseData(response: Response) {
  if (
    response.redirected ||
    !response.ok ||
    !response.headers.get('content-type')?.match(/^application\/json(?:\s*;|$)/i) ||
    !response.body
  ) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new YuqueResponseError(
      response.status === 401 || response.status === 403
        ? 'yuque_credential_or_access_denied'
        : response.status === 429
          ? 'yuque_rate_limited'
          : response.status === 404
            ? 'yuque_not_found'
            : 'yuque_response_unavailable',
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxResponseBytes) throw new YuqueResponseError('yuque_response_too_large');
      json += decoder.decode(chunk.value, { stream: true });
    }
    json += decoder.decode();
    const responseJson: unknown = JSON.parse(json);
    if (!object(responseJson) || !Object.hasOwn(responseJson, 'data') || responseJson.data == null)
      throw new YuqueResponseError('yuque_invalid_response');
    return responseJson.data;
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof YuqueResponseError) throw error;
    throw new YuqueResponseError('yuque_invalid_response');
  } finally {
    reader.releaseLock();
  }
}

function accountProof(value: unknown) {
  if (
    !object(value) ||
    typeof value.id !== 'number' ||
    !Number.isSafeInteger(value.id) ||
    value.id < 1 ||
    typeof value.login !== 'string' ||
    value.login.trim().length < 1
  )
    throw new YuqueResponseError('yuque_account_not_verified');
  const { id, login, name, type } = value;
  return {
    id,
    login,
    ...(typeof name === 'string' && { name }),
    ...(typeof type === 'string' && { type }),
  };
}

type RpcId = string | number | null;
function rpcError(id: RpcId, code: number, message: string) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } });
}
function rpcResult(id: RpcId, result: RecordValue) {
  return Response.json({ jsonrpc: '2.0', id, result });
}
const rpcId = (id: unknown): id is Exclude<RpcId, null> =>
  (typeof id === 'string' && id.length <= 256) ||
  (typeof id === 'number' && Number.isSafeInteger(id));

/** Translate only the admitted bundled connector's JSON-RPC. `read` is the host's pinned,
 * no-redirect GET; credentials are not seen by this module or exposed to MCP. */
export async function handleYuqueMcpRequest(input: {
  method?: string;
  body?: Uint8Array;
  allowToolCalls: boolean;
  read: (url: URL) => Promise<Response>;
}): Promise<Response> {
  if (input.method !== 'POST') return new Response(null, { status: 405 });
  if (!input.body || input.body.byteLength > maxRpcBytes)
    return new Response(null, { status: input.body ? 413 : 400 });
  let rpc: unknown;
  try {
    rpc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.body));
  } catch {
    return rpcError(null, -32700, 'Parse error');
  }
  if (!object(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string')
    return rpcError(null, -32600, 'Invalid Request');
  if (!Object.hasOwn(rpc, 'id')) {
    return new Response(null, {
      status: ['notifications/initialized', 'notifications/cancelled'].includes(rpc.method)
        ? 202
        : 400,
    });
  }
  if (!rpcId(rpc.id)) return rpcError(null, -32600, 'Invalid Request');

  const id = rpc.id;
  const fetchData = async (url: URL) => responseData(await input.read(url));
  const accountData = async () => accountProof(await fetchData(new URL(account)));
  if (rpc.method === 'initialize') {
    if (!object(rpc.params) || typeof rpc.params.protocolVersion !== 'string')
      return rpcError(id, -32602, 'Invalid params');
    try {
      await accountData();
    } catch (error) {
      if (error instanceof YuqueResponseError) return rpcError(id, -32000, error.code);
      throw error; // Preserve the host port's credential rejection, abort and socket failures.
    }
    return rpcResult(id, {
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'Kite Yuque read-only', version: '0.1.0' },
    });
  }
  // The official SDK's server/discover probe falls back to initialize on -32601.
  if (rpc.method === 'ping') return rpcResult(id, {});
  if (rpc.method === 'tools/list') return rpcResult(id, { tools });
  if (rpc.method !== 'tools/call' || !input.allowToolCalls)
    return rpcError(id, -32601, 'Method not found');

  const params = rpc.params;
  if (!object(params) || typeof params.name !== 'string')
    return rpcError(id, -32602, 'Invalid tool arguments');
  const url = operationUrl(params.name, params.arguments === undefined ? {} : params.arguments);
  if (!url) return rpcError(id, -32602, 'Unknown read-only tool or invalid arguments');
  try {
    const data = params.name === 'yuque_get_user' ? await accountData() : await fetchData(url);
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(data) }] });
  } catch (error) {
    if (error instanceof YuqueResponseError) {
      return rpcResult(id, { isError: true, content: [{ type: 'text', text: error.code }] });
    }
    throw error;
  }
}
