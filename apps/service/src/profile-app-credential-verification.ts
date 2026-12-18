import { McpAdapterError } from '@kite-ai/agent/mcp';
import { Client } from '@modelcontextprotocol/client';
import { ListToolsResultSchema } from '@modelcontextprotocol/core';
import { openProfileAppCredentialControl } from './mcp-http-port';

export const profileAppCredentialUnverified = () =>
  new McpAdapterError('mcp_app_credentials_unverified');

// A catalogue is only evidence of authentication if the exact route also
// refuses the same metadata RPC without credentials. Never issue a tool call.
export async function requireProtectedAppCatalogue(
  options: Parameters<typeof openProfileAppCredentialControl>[0],
  scope: Parameters<typeof openProfileAppCredentialControl>[1],
  acceptedMethods: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const controlSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  const client = new Client(
    { name: 'kite-agent-mcp', version: '1' },
    {
      capabilities: {},
      // Match the era that actually answered, rather than guessing from app identity.
      versionNegotiation: acceptedMethods.has('initialize')
        ? { mode: 'legacy' }
        : { mode: 'auto', probe: { maxRetries: 0, timeoutMs: 4_000 } },
    },
  );
  const denied = new Set<string>();
  try {
    const channel = await openProfileAppCredentialControl(
      {
        ...options,
        onAccessDenied: (method) => {
          if (acceptedMethods.has(method)) denied.add(method);
        },
      },
      scope,
      controlSignal,
    );
    let stopped: boolean;
    try {
      await client.connect(channel.transport, { signal: controlSignal, timeout: 4_000 });
      await client.request({ method: 'tools/list', params: {} }, ListToolsResultSchema, {
        signal: controlSignal,
        timeout: 4_000,
      });
    } catch {
      // Only socket-observed 401/403 on an eligible POST can verify the control.
      // Connection errors, timeout, or an application JSON-RPC error give no proof.
    } finally {
      await client.close().catch(() => {});
      stopped = (await channel.stop()).status === 'stopped';
    }
    if (!stopped) throw profileAppCredentialUnverified();
  } catch {
    signal.throwIfAborted();
    throw profileAppCredentialUnverified();
  }
  signal.throwIfAborted();
  if (controlSignal.aborted || !denied.size) throw profileAppCredentialUnverified();
  return denied;
}
