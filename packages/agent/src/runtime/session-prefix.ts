import { isDeepStrictEqual } from 'node:util';
import type { ModelMessage, ModelRequest, ModelTool } from '@kite-ai/ai';
import type { ScopedBindings } from '../execution';
import { canonicalJson } from '../json';
import type { createModelToolSurface } from '../model-tools';
import { AgentError, type Json } from '../storage/types';
import type { ModelInputSnapshot } from './contracts';
import { decodeMcp, projectMcp } from './session-mcp';

type Surface = ReturnType<typeof createModelToolSurface>;
const key = (m: ModelMessage) =>
  JSON.stringify([m.role, m.sourceIds, m.toolCallId, m.toolCalls?.map((call) => call.id)]);

/** Presentation only. Current selection, ownership, schemas and permissions remain live. */
export class SessionPrefix {
  private system?: readonly ModelMessage[];
  private previous?: readonly ModelMessage[];
  private bindingIds: readonly string[] = [];
  private originals = new Map<string, ModelTool>();
  private owners = new Map<string, string>();
  nativeSearch?: boolean;
  tools?: readonly ModelTool[];

  restore(first: ModelInputSnapshot, previous?: ModelInputSnapshot) {
    const context = first.metadata.context;
    if (
      !context?.toolSurface ||
      !context.toolBindingIds ||
      context.toolSurface.length !== context.toolBindingIds.length
    )
      throw new AgentError('session_prefix_unavailable');
    for (const tool of first.request.tools) this.originals.set(tool.id, tool);
    for (const binding of first.metadata.assembly?.tools ?? [])
      this.owners.set(binding.id, binding.extensionId);
    this.tools = context.toolSurface;
    this.bindingIds = context.toolBindingIds;
    this.system = first.request.messages.filter((message) => message.role === 'system');
    this.previous = previous?.request.messages;
  }

  private ownersFor(bindings: ScopedBindings) {
    const owners = new Map<string, string>();
    for (const extension of bindings.extensions)
      for (const tool of extension.tools ?? []) {
        if (tool.version === bindings.tools.get(tool.id)?.version)
          owners.set(tool.id, extension.id);
      }
    return owners;
  }

  budgetTools(live: Surface, bindings: ScopedBindings) {
    return this.tools ?? projectMcp(live, this.ownersFor(bindings)).tools;
  }

  surface(live: Surface, request: ModelRequest, bindings: ScopedBindings) {
    const currentOwners = this.ownersFor(bindings);
    if (!this.tools) {
      const { tools: visible, ids } = projectMcp(live, currentOwners);
      this.bindingIds = ids;
      this.tools = JSON.parse(canonicalJson(visible as unknown as Json)) as ModelTool[];
      for (const tool of request.tools) {
        this.originals.set(tool.id, tool);
        const extension = currentOwners.get(tool.id);
        if (extension) this.owners.set(tool.id, extension);
      }
    }
    const tools = this.tools;
    const bindingIds = this.bindingIds;
    const owners = this.owners;
    const originals = this.originals;
    const same = (first: ModelTool | undefined, current: ModelTool | undefined) =>
      first &&
      current &&
      canonicalJson(first as unknown as Json) === canonicalJson(current as unknown as Json);
    return {
      ...live,
      bindingIds,
      changed: true,
      tools,
      request: { ...live.request, tools },
      decode(call: Parameters<Surface['decode']>[0]) {
        const routed = decodeMcp(
          call,
          bindingIds[tools.findIndex((t) => t.id === call.name)],
          live,
          bindings.capabilitySnapshot,
          currentOwners,
          (id) =>
            owners.get(id) === currentOwners.get(id) &&
            !!same(
              originals.get(id),
              request.tools.find((t) => t.id === id),
            ),
        );
        if (routed) return routed;
        const decoded = live.decode(call);
        const extension = currentOwners.get(decoded.name);
        if (
          bindingIds[tools.findIndex((t) => t.id === call.name)] === decoded.name &&
          same(
            tools.find((t) => t.id === call.name),
            live.tools.find((t) => t.id === call.name),
          ) &&
          same(
            originals.get(decoded.name),
            request.tools.find((t) => t.id === decoded.name),
          ) &&
          extension &&
          extension === owners.get(decoded.name)
        ) {
          return decoded;
        }
        return {
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          model: { name: call.name, error: 'tool_not_available' as const },
        };
      },
    };
  }

  get hasWorkspaceUpdate() {
    return this.previous?.some((m) => m.sourceIds?.[0] === 'agent:current-workspace');
  }

  remember(messages: readonly ModelMessage[]) {
    this.previous = messages;
  }

  /** Late stop confirmation belongs after the old receipt, never in its place. */
  appendInterruptUpdates(original: readonly ModelMessage[], refreshed: readonly ModelMessage[]) {
    const sent = new Set(this.previous?.filter((m) => m.role === 'tool').map(key));
    const result = [...original];
    refreshed.forEach((message, index) => {
      const prior = original[index]!;
      if (message === prior) return;
      if (!sent.has(key(prior))) {
        result[index] = message;
        return;
      }
      const id = 'agent:interrupt-result:' + prior.sourceIds![0];
      if (!result.some((m) => m.sourceIds?.[0] === id))
        result.push({ role: 'user', sourceIds: [id], content: message.content });
    });
    return result;
  }

  /** Match durable message identities, never plain text or an old branch's position. */
  append(assembled: ModelMessage[], history: readonly ModelMessage[], summary?: ModelMessage) {
    // Dynamic sources can sort ahead of the builtin catalogue. Preserve first delivery order.
    this.system ??= assembled.filter((message) => message.role === 'system');
    assembled = [...this.system, ...assembled.filter((message) => message.role !== 'system')];
    const previous = this.previous;
    if (!previous) return assembled;
    if (summary && !previous.some((message) => key(message) === key(summary))) return assembled;
    if (!history.length) throw new AgentError('session_prefix_mismatch');
    const start = assembled.length - history.length;
    const context = assembled.slice(0, start);
    const incoming = assembled.slice(start);
    const system = (messages: readonly ModelMessage[]) =>
      messages.filter((m) => m.role === 'system').map((m) => [m.sourceIds, m.content]);
    if (!isDeepStrictEqual(system(previous), system(context)))
      throw new AgentError('session_prefix_mismatch');
    const ids = new Set(incoming.map(key));
    const prior: ModelMessage[] = [];
    const lastContext = new Map<string, ModelMessage>();
    let used = 0;
    for (const message of previous) {
      const identity = key(message);
      if (ids.has(identity)) {
        const fresh = incoming[used++];
        if (!fresh || key(fresh) !== identity) throw new AgentError('session_prefix_mismatch');
        // Images and private continuations are requalified for every delivery.
        prior.push({
          ...fresh,
          content: message.content,
          ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
        });
      } else {
        if (message.role === 'assistant' || message.role === 'tool' || message.images?.length)
          throw new AgentError('session_prefix_mismatch');
        lastContext.set(identity, message);
        prior.push(message);
      }
    }
    const additions = context.filter(
      (message) => !isDeepStrictEqual(lastContext.get(key(message)), message),
    );
    // Keep the complete new assistant/tool group together after its new sources.
    return [...prior, ...additions, ...incoming.slice(used)];
  }
}
