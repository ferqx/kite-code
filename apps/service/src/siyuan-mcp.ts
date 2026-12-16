import { z } from 'zod';

const block = z.string().regex(/^[0-9]{14}-[a-z0-9]{7}$/);
const tools = [
  {
    name: 'siyuan_search',
    description: 'Search local SiYuan blocks by keyword.',
    path: '/api/search/fullTextSearchBlock',
    schema: z.strictObject({ query: z.string().trim().min(1).max(512) }),
  },
  {
    name: 'siyuan_read_block',
    description: 'Read a SiYuan block as Kramdown.',
    path: '/api/block/getBlockKramdown',
    schema: z.strictObject({ id: block }),
  },
  {
    name: 'siyuan_update_block',
    description: 'Replace a SiYuan block with Markdown.',
    path: '/api/block/updateBlock',
    schema: z.strictObject({
      id: block,
      data: z.string().min(1).max(65536),
      dataType: z.literal('markdown'),
    }),
  },
];
const rpcSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(256), z.number().int()]).optional(),
  method: z.string(),
  params: z
    .object({
      name: z.string().optional(),
      arguments: z.unknown().optional(),
      protocolVersion: z.string().optional(),
    })
    .optional(),
});

// Only these fixed kernel routes can be reached from a verified installation.
export async function siyuanRequest(
  method: string | undefined,
  bytes: Uint8Array | undefined,
  allowCalls: boolean,
  post: (path: string, args: unknown) => Promise<Response>,
) {
  if (method !== 'POST') return new Response(null, { status: 405 });
  let rpc: z.infer<typeof rpcSchema>;
  try {
    rpc = rpcSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return new Response(null, { status: 400 });
  }
  const { id, params } = rpc;
  if (id === undefined)
    return new Response(null, { status: rpc.method.startsWith('notifications/') ? 202 : 400 });
  const result = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
  const error = (code: number, message: string) =>
    Response.json({ jsonrpc: '2.0', id, error: { code, message } });
  if (rpc.method === 'ping') return result({});
  if (rpc.method === 'tools/list')
    return result({
      tools: tools.map(({ name, description, schema }) => ({
        name,
        description,
        inputSchema: z.toJSONSchema(schema),
      })),
    });
  const init = rpc.method === 'initialize';
  if (!init && (rpc.method !== 'tools/call' || !allowCalls))
    return error(-32601, 'Method not found');
  const tool = tools.find((t) => t.name === params?.name);
  const parsed = tool?.schema.safeParse(params?.arguments);
  if (!init && (!tool || !parsed?.success)) return error(-32602, 'Invalid params');
  const response = await post(
    init ? '/api/notebook/lsNotebooks' : tool!.path,
    init ? {} : parsed!.data,
  );
  if (!response.ok) {
    await response.body?.cancel();
    return error(-32000, 'SiYuan request failed');
  }
  const value = await response.json().catch(() => null);
  if (!value || value.code !== 0 || (init && !Array.isArray(value.data?.notebooks)))
    return error(-32000, 'SiYuan request failed');
  if (init)
    return result({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'SiYuan', version: '0.1.0' },
    });
  return result({ content: [{ type: 'text', text: JSON.stringify(value.data ?? null) }] });
}
