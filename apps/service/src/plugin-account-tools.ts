import { createHash } from 'node:crypto';
import { describePluginTool } from '@kite-ai/agent/mcp';
import { Client } from '@modelcontextprotocol/client';
import { ListToolsResultSchema } from '@modelcontextprotocol/core';
import { openAppCatalogueTransport } from './mcp-http-port';
import { McpOAuthSessionError } from './mcp-oauth-session';
import type { McpSourceConfigurationOptions } from './mcp-sources/shared';
import type { AppAccountInput, PluginAuthorizationPort } from './plugin-authorization';

const unavailable = () => new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');

// A short-lived, metadata-only view of the installed account. This client is
// never published to the Agent, a workspace, or the session readiness index.
export async function readAppTools(
  input: Pick<AppAccountInput, 'expectedStoreId' | 'pluginId' | 'installation'>,
  server: Parameters<typeof openAppCatalogueTransport>[0]['server'],
  http: McpSourceConfigurationOptions['http'],
  verify: () => Promise<void>,
  assertCurrent: () => void,
  signal: AbortSignal,
  publicAccessDenied?: () => void,
) {
  const check = () => {
    signal.throwIfAborted();
    assertCurrent();
  };
  const client = new Client(
    { name: 'kite-agent-mcp', version: '1' },
    {
      capabilities: {},
      versionNegotiation: { mode: 'auto', probe: { maxRetries: 0, timeoutMs: 5000 } },
    },
  );
  const channel = await openAppCatalogueTransport(
    { ...http, server, admit: verify, assertFresh: check, publicAccessDenied },
    {
      originalStoreId: input.expectedStoreId,
      pluginId: input.pluginId,
      installation: input.installation,
    },
    signal,
  );
  let stopped = false;
  let result: Extract<Awaited<ReturnType<PluginAuthorizationPort>>, { kind: 'tools' }>;
  try {
    await client.connect(channel.transport, { signal, timeout: 10000 });
    const tools: ReturnType<typeof describePluginTool>[] = [];
    const seen = new Set<string>();
    const names = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    if (client.getProtocolEra() !== 'modern' || client.getServerCapabilities()?.tools) {
      do {
        check();
        if (seen.size >= 32) throw unavailable();
        const page = await client.request(
          { method: 'tools/list', params: cursor ? { cursor } : {} },
          ListToolsResultSchema,
          { signal, timeout: 10000 },
        );
        for (const tool of page.tools) {
          const summary = describePluginTool(tool);
          bytes += Buffer.byteLength(JSON.stringify(summary));
          if (tools.length >= 1024 || bytes > 2 * 1024 * 1024 || names.has(tool.name))
            throw unavailable();
          names.add(tool.name);
          tools.push(summary);
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw unavailable();
        if (cursor) seen.add(cursor);
      } while (cursor);
    }
    await verify();
    check();
    const protocol = client.getNegotiatedProtocolVersion();
    if (!protocol) throw unavailable();
    const snapshot = createHash('sha256')
      .update(JSON.stringify([input.installation, protocol, tools]))
      .digest('hex');
    result = { kind: 'tools' as const, snapshot, protocol, tools };
  } finally {
    await client.close().catch(() => {});
    stopped = (await channel.stop()).status === 'stopped';
  }
  check();
  if (!stopped) throw unavailable();
  return result;
}
