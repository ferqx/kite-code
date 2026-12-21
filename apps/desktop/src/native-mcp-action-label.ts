import { displayText } from '@kite-ai/ui/desktop/messages';

// Stable host definition IDs, never remote descriptions, request arguments or
// model-authored labels. Both the transcript and approval card use this vocabulary.
const modelActionKeys = {
  'mcp.source.register': 'addMcpServer',
  'mcp.sources.list': 'viewMcpServers',
  'mcp.connect': 'connectMcpServer',
  'mcp.source.connection': 'connectMcpServer',
  'mcp.reconnect': 'reconnectMcpServer',
  'mcp.catalogue.refresh': 'refreshMcpTools',
  'mcp.reconnection': 'viewMcpReconnectionHistory',
  'mcp.tools.search': 'searchMcpTools',
  'mcp.resources.list': 'listMcpResources',
  'mcp.resources.read': 'readMcpResource',
  'mcp.prompts.list': 'viewMcpPrompts',
  'mcp.prompts.get': 'readMcpPrompt',
  'mcp.result.read': 'readMcpResult',
} as const;

export function nativeMcpModelAction(
  definitionId: string,
): readonly [readonly string[], string] | undefined {
  if (!Object.hasOwn(modelActionKeys, definitionId)) return undefined;
  return [
    ['1'],
    displayText('activity', modelActionKeys[definitionId as keyof typeof modelActionKeys]),
  ] as const;
}

/** Existing Action/Job identities may qualify the same action with an owner.
 * This affects presentation only, never approval policy or option binding. */
export function nativeMcpApprovalAction(
  definitionId: string,
  definitionVersion: string,
  input: Record<string, unknown> | undefined,
) {
  const builtin = definitionId.startsWith('builtin.mcp/')
    ? definitionId.slice('builtin.mcp/'.length)
    : definitionId;
  const model = nativeMcpModelAction(builtin);
  if (model) return model[1];
  // Static connection jobs have the exact captured configuration digest as
  // their version. A remote tool on a server named "connection" is not a Job.
  if (
    /^mcp\.connection\.[A-Za-z0-9_-]{1,128}$/u.test(definitionId) &&
    /^[a-f0-9]{64}$/u.test(definitionVersion) &&
    input?.configDigest === definitionVersion &&
    typeof input.serverId === 'string' &&
    definitionId === `mcp.connection.${input.serverId}`
  )
    return displayText('activity', 'connectMcpServer');
  if (/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/u.test(definitionId))
    return displayText('activity', 'callMcpTool');
  return undefined;
}
