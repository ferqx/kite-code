import type { Json, ToolDefinition } from '../../packages/agent/src/extensions';
import { inheritToolBehaviorDefinition } from '../../packages/agent/src/tool-behavior';

// Seed scope-bearing calls under their original declaration, without changing the
// actual executor, its permission policy or the current public tool catalogue.
export function historicalShellTool(tool: ToolDefinition): ToolDefinition {
  if (tool.id !== 'shell.execute') return tool;
  const original = tool.model!.inputSchema!;
  const properties = { ...(original.properties as Record<string, Json>) };
  for (const [key, value] of Object.entries(tool.inputSchema.properties as Record<string, Json>)) {
    if (['filesystem', 'network', 'access', 'max_output_tokens'].includes(key))
      properties[key] = value;
  }
  const copy = {
    ...tool,
    model: { ...tool.model!, inputSchema: { ...original, properties } },
  };
  inheritToolBehaviorDefinition(tool, copy);
  return copy;
}
