import type { CapabilityDescription } from '@kite-ai/agent/permissions';

/** Applied only after actual MCP ownership/registration is resolved by the host. */
export function mcpToolPermissionDescription(
  description: CapabilityDescription,
): CapabilityDescription {
  // Connection Jobs and settings management retain their existing authority.
  if (description.kind !== 'tool') return description;
  // Only host-captured local catalogues qualify. Connections and remote
  // catalogue reads are separately registered capabilities.
  if (
    description.definitionVersion === '1' &&
    description.safeRead &&
    description.effects.length === 1 &&
    description.effects[0] === 'read' &&
    !description.untrustedMcpTool &&
    ((description.definitionId === 'mcp.result.read' &&
      description.revision === 'builtin.mcp.result-read:1') ||
      (description.definitionId === 'mcp.tools.search' &&
        description.revision === 'builtin.mcp.discovery:1:1') ||
      (description.definitionId === 'mcp.sources.list' &&
        description.revision === 'builtin.mcp.sources:1'))
  )
    return description;
  return {
    ...description,
    revision: `${description.revision}:mcp-tool-review`,
    // Remote reads retain their external effects. Auto decides on the
    // exact query once the host has applied mandatory checks.
    effects: description.effects.some((effect) => effect !== 'read' && effect !== 'workspace_write')
      ? description.effects
      : [...description.effects, 'external'],
    safeRead: false,
    autoReview: description.autoReview === 'check' ? 'check' : undefined,
    autoTimeoutScope: 'stop',
  };
}
