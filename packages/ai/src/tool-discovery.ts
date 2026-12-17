import type { Json, ModelRequest } from './index';

export function supportsResponsesToolSearch(model: string) {
  return /^gpt-(?:5\.(?:[4-9]|[1-9]\d+)|6(?:\.\d+)?)(?:-|$)/.test(model);
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only the current validated definitions supply names, schemas and descriptions.
// Preserve ordinary function history when a receipt carries information that a
// Responses tool_search_output cannot express (like connection refs or errors).
export function discoveryPlan(request: ModelRequest, binding?: string) {
  const search = request.tools.find((t) => t.id === 'search_tools');
  if (
    !search ||
    !object(search.inputSchema.properties) ||
    !('server_name' in search.inputSchema.properties) ||
    request.tools.some((t) => t.id === 'tool_search')
  )
    return;
  // A mixed directory also returns non-executable guides, pagination and errors.
  // Keep one ordinary, repeatable function for this surface. Native search
  // outputs can carry only executable definitions.
  const kind = search.inputSchema.properties.type;
  if (object(kind) && Array.isArray(kind.enum) && kind.enum.includes('skill')) return;
  const declared = new Map(request.tools.map((t) => [t.id, t]));
  // The SDK falls back to call_id as the item id when a tool_search_call is
  // synthesized. Only replay genuine provider items from this exact binding.
  const nativeIds = new Set<string>();
  const outputs = new Map<string, Record<string, Json>[]>();
  const seen = new Set<string>();
  const pending = new Set<string>();
  const loaded = new Set<string>();
  history: for (const message of request.messages) {
    if (message.role === 'assistant') {
      const c = message.continuation;
      if (
        binding &&
        object(c) &&
        c.version === 1 &&
        c.protocol === 'responses' &&
        c.binding === binding &&
        c.modelId === request.modelId &&
        Array.isArray(c.content)
      ) {
        for (const part of c.content) {
          if (
            !object(part) ||
            part.type !== 'tool-call' ||
            part.providerExecuted === true ||
            typeof part.toolCallId !== 'string' ||
            !object(part.input) ||
            part.input.call_id !== part.toolCallId ||
            !('arguments' in part.input)
          )
            continue;
          const options = object(part.providerOptions) ? part.providerOptions.openai : undefined;
          const metadata = object(part.providerMetadata) ? part.providerMetadata.openai : undefined;
          const id =
            (object(options) ? options.itemId : undefined) ??
            (object(metadata) ? metadata.itemId : undefined);
          if (typeof id === 'string' && /^tsc_[a-zA-Z0-9_-]+$/.test(id))
            nativeIds.add(part.toolCallId);
        }
      }
      for (const call of message.toolCalls ?? []) {
        if (call.name !== search.id) continue;
        if (seen.has(call.id)) return;
        seen.add(call.id);
        pending.add(call.id);
      }
    }
    if (message.role !== 'tool' || !message.toolCallId || !pending.delete(message.toolCallId))
      continue;
    if (!nativeIds.has(message.toolCallId)) continue;
    let value: unknown;
    try {
      value = JSON.parse(message.content);
    } catch {
      continue;
    }
    if (
      !object(value) ||
      value.source !== 'selected_tools' ||
      value.status !== 'matched' ||
      value.complete === false ||
      value.no_longer_loaded ||
      !Array.isArray(value.items) ||
      !value.items.length ||
      value.has_more ||
      value.unconnected_server_ids ||
      value.connection_ref ||
      message.images?.length
    )
      continue;
    const definitions: Record<string, Json>[] = [];
    for (const item of value.items) {
      if (!object(item) || typeof item.name !== 'string' || item.loading !== 'on_demand')
        continue history;
      const tool = declared.get(item.name);
      if (!tool || tool.id === search.id || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.id))
        continue history;
      definitions.push({
        type: 'function',
        name: tool.id,
        description: tool.description ?? '',
        parameters: tool.inputSchema,
        strict: false,
      });
    }
    for (const definition of definitions) loaded.add(definition.name as string);
    outputs.set(message.toolCallId, definitions);
  }
  if (pending.size) return;
  return { outputs, loaded };
}
