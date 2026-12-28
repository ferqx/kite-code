import { isDeepStrictEqual } from 'node:util';
import type { ModelMessage, ModelRequest, ModelTool } from '@kite-ai/ai';
import {
  isBudgetedToolPresentation,
  markBudgetedToolPresentation,
  projectAssembledToolHistory,
} from '../context-estimate';
import type { ScopedBindings } from '../execution';
import { canonicalJson } from '../json';
import { modelExecutionId } from '../model-identifier';
import type { createModelToolSurface } from '../model-tools';
import { AgentError, type Json } from '../storage/types';
import type { ModelInputSnapshot } from './contracts';
import {
  decodeMcp,
  projectMcp,
  restoredGateway,
  searchBinding,
  worktreeSearchGateway,
} from './session-mcp';
import { type DiscoveryCatalogue, evictedTools } from './tool-discovery';
import {
  type OptimizationTool,
  replayToolHistory,
  ToolHistoryChanges,
} from './tool-history-optimization';

const unavailable = (snapshot: Json | undefined) =>
  !!snapshot &&
  typeof snapshot === 'object' &&
  !Array.isArray(snapshot) &&
  snapshot.workspaceUnavailable === true;

const same = (first: ModelTool | undefined, current: ModelTool | undefined) =>
  first &&
  current &&
  canonicalJson(first as unknown as Json) === canonicalJson(current as unknown as Json);

type Surface = ReturnType<typeof createModelToolSurface>;
const key = (m: ModelMessage) =>
  JSON.stringify([m.role, m.sourceIds, m.toolCallId, m.toolCalls?.map((call) => call.id)]);

/** Presentation only. Current selection, ownership, schemas and permissions remain live. */
export class SessionPrefix {
  private reused = new ToolHistoryChanges();

  get reusedHistory() {
    return this.reused;
  }

  /** Use only the original receipts in this specific summary window. A retained
   * tail, an archived image or an excerpt cannot supply a reference target. */
  summaryHistory(messages: readonly ModelMessage[]) {
    return this.reused.project(messages);
  }
  optimization?: {
    projectedInputTokens: number;
    changes: ReadonlyMap<string, string>;
    accounting: import('@kite-ai/trajectory').CompressionAccounting;
  };
  private system?: readonly ModelMessage[];
  private previous?: readonly ModelMessage[];
  private baseline?: { ids: readonly string[]; tools: readonly ModelTool[] };
  private originals = new Map<string, ModelTool>();
  private owners = new Map<string, string>();
  nativeSearch?: boolean;
  catalogue: DiscoveryCatalogue = { local: [], plugins: new Set() };
  private loaded = new Map<string, { schema: Json; server?: string; version?: string }>();

  // Only successful discovery receipts can add definitions. A result never supplies executable code.
  loadTools(content: string) {
    let parsed: { source?: string; status?: string; items?: Record<string, Json>[] };
    try {
      parsed = JSON.parse(content);
    } catch {
      return;
    }
    if (
      parsed?.source !== 'selected_tools' ||
      !Array.isArray(parsed.items) ||
      parsed.status === 'incomplete'
    )
      return;
    const page = new Set<string>();
    for (const item of parsed.items) {
      const name = item.modelName ?? item.name;
      if (typeof name !== 'string') continue;
      page.add(name);
      if (item.available === true || item.fallback === 'none') continue;
      const schema = item.inputSchema ?? item.input_schema;
      const server = item.serverId ?? item.server_id;
      if (
        !schema ||
        typeof schema !== 'object' ||
        (server !== undefined && typeof server !== 'string')
      )
        continue;
      const version =
        typeof item.definitionVersion === 'string' ? item.definitionVersion : undefined;
      this.loaded.set(name, { schema, server, version });
    }
    this.trimLoaded(page);
  }

  private loadedNames() {
    return new Map([...this.loaded].map(([name, item]) => [name, !!item.server]));
  }

  private trimLoaded(page: Set<string>) {
    for (const name of evictedTools(this.loadedNames(), page)) this.loaded.delete(name);
  }

  tools?: readonly ModelTool[];

  async restoreAnchors(
    anchors: { firstId: string; latestId?: string; firstWorkspaceModelId?: string | null },
    read: (id: string) => Promise<ModelInputSnapshot>,
  ) {
    const first = await read(anchors.firstId);
    const { latestId, firstWorkspaceModelId: toolsId } = anchors;
    const latest =
      latestId === anchors.firstId ? first : latestId ? await read(latestId) : undefined;
    const workspace =
      typeof toolsId === 'string' ? (toolsId === latestId ? latest : await read(toolsId)) : toolsId;
    this.restore(first, latest, workspace);
  }

  restore(
    first: ModelInputSnapshot,
    previous?: ModelInputSnapshot,
    workspace: ModelInputSnapshot | null = first,
  ) {
    this.system = first.request.messages.filter((message) => message.role === 'system');
    this.previous = previous?.request.messages;
    // The first degraded turn preserves the system prefix, but never freezes a reduced tool list.
    if (!workspace) return;
    const context = workspace.metadata.context;
    if (
      !context?.toolSurface ||
      !context.toolBindingIds ||
      context.toolSurface.length !== context.toolBindingIds.length
    )
      throw new AgentError('session_prefix_unavailable');
    for (const tool of workspace.request.tools) this.originals.set(tool.id, tool);
    for (const binding of workspace.metadata.assembly?.tools ?? [])
      this.owners.set(binding.id, binding.extensionId);
    this.tools = context.toolSurface.map((tool, index) =>
      restoredGateway(context.toolBindingIds![index]!, tool),
    );
    this.baseline = { ids: context.toolBindingIds, tools: this.tools };
    const latest = previous?.metadata.context;
    if (
      latest?.toolSurface &&
      latest.toolBindingIds &&
      this.tools.some((t) => t.id === 'search_tools')
    ) {
      const prior = new Map(previous?.metadata.assembly?.tools.map((t) => [t.id, t.extensionId]));
      latest.toolSurface.forEach((tool, i) => {
        const id = latest.toolBindingIds![i]!;
        if (this.baseline!.ids.includes(id)) return;
        const owner = prior.get(id);
        if (!owner) return;
        this.loaded.set(tool.id, {
          schema: tool.inputSchema as Json,
          version: tool.definitionVersion,
          server: owner.startsWith('builtin.mcp.remote.')
            ? owner.slice('builtin.mcp.remote.'.length)
            : undefined,
        });
      });
      this.trimLoaded(new Set());
    }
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

  // Preserve original identities and order across temporary loss of a workspace.
  // Planning is selected per Run. MCP gateways are already projected by projectMcp.
  private project(live: Surface, current: Map<string, string>, bindings: ScopedBindings) {
    const snapshot = bindings.capabilitySnapshot;
    const selected = (
      snapshot as { catalogue?: { selected?: { id: string; plugin?: boolean }[] } } | undefined
    )?.catalogue?.selected;
    const catalogue: DiscoveryCatalogue = {
      local: [],
      plugins: new Set(selected?.filter((s) => s.plugin).map((s) => s.id)),
    };
    const projected = projectMcp(live, current, catalogue);
    const fixed = this.fixed(projected, current, snapshot);
    const tools = [...fixed.tools],
      ids = [...fixed.ids];
    // Do not return local aliases that would be refused by the frozen session binding.
    if (this.baseline) {
      catalogue.local = catalogue.local.filter(({ tool, deferred }) => {
        const id = live.bindingIds[live.tools.indexOf(tool)]!;
        const original = this.originals.get(id);
        const active = bindings.tools.get(id);
        if (!active || !original) return false;
        const definition = {
          id,
          description: active.description,
          definitionVersion: active.version,
          inputSchema: active.inputSchema,
        };
        if (current.get(id) !== this.owners.get(id) || !same(original, definition)) return false;
        if (deferred || fixed.ids[fixed.tools.findIndex((t) => t.id === tool.id)] === id)
          return true;
        // Older sessions selected this same tool but kept it outside the fixed prefix.
        if (
          id !== 'browser.execute' ||
          tool.id !== 'browser_execute' ||
          current.get(id) !== 'builtin.browser' ||
          unavailable(snapshot) ||
          !ids.includes(searchBinding) ||
          ids.includes(id) ||
          tools.some((t) => t.id === tool.id)
        )
          return false;
        tools.push(tool);
        ids.push(id);
        return true;
      });
    }
    if (
      ids.includes(searchBinding) &&
      tools.some((t) => t.id === 'search_tools') &&
      !unavailable(snapshot)
    ) {
      for (const [name, loaded] of this.loaded) {
        const index = live.tools.findIndex((t) => t.id === name);
        const id = live.bindingIds[index],
          tool = live.tools[index];
        if (
          !id ||
          !tool ||
          (loaded.version !== undefined && tool.definitionVersion !== loaded.version) ||
          ids.includes(id) ||
          tools.some((t) => t.id === name) ||
          canonicalJson(tool.inputSchema as Json) !== canonicalJson(loaded.schema)
        )
          continue;
        if (loaded.server) {
          if (current.get(id) !== 'builtin.mcp.remote.' + loaded.server) continue;
        } else {
          const local = catalogue.local.find((item) => item.tool.id === name);
          if (!local || local.available || current.get(id) !== this.owners.get(id)) continue;
          local.available = true;
        }
        tools.push(tool);
        ids.push(id);
      }
    }
    const gateway = ids.indexOf(searchBinding);
    if (gateway >= 0) {
      const worktree = live.tools[live.bindingIds.indexOf('git.worktree')];
      tools[gateway] = worktreeSearchGateway(
        tools[gateway]!,
        !unavailable(snapshot) &&
          current.get('git.worktree') === 'builtin.shell' &&
          worktree?.id === 'git_worktree' &&
          catalogue.local.some(({ tool, deferred }) => deferred && tool === worktree),
      );
    }
    // Budget and dispatch must serialize schemas in the same key order.
    return {
      tools: JSON.parse(canonicalJson(tools as unknown as Json)) as ModelTool[],
      ids,
      fixed,
      catalogue,
    };
  }

  private fixed(
    projected: ReturnType<typeof projectMcp>,
    current: Map<string, string>,
    snapshot: Json | undefined,
  ) {
    const retained = this.baseline;
    if (!retained) return projected;
    // A disabled ordinary question must not be advertised from the historical
    // prefix. Keep the original anchor intact so this does not rewrite history.
    const revokedQuestion =
      this.owners.get('ask_user') === 'builtin.ask-user' &&
      (current.get('ask_user') !== 'builtin.ask-user' || !projected.ids.includes('ask_user'));
    const baseline = revokedQuestion
      ? {
          ids: retained.ids.filter((id) => id !== 'ask_user'),
          tools: retained.tools.filter((_, index) => retained.ids[index] !== 'ask_user'),
        }
      : retained;
    const restricted = unavailable(snapshot);
    if (
      !restricted &&
      isDeepStrictEqual(
        baseline.ids.filter((id) => this.owners.get(id) === 'builtin.planning'),
        projected.ids.filter((id) => current.get(id) === 'builtin.planning'),
      )
    )
      return baseline;
    const available = restricted
      ? new Map(projected.ids.map((id, i) => [id, projected.tools[i]]))
      : undefined;
    const ids: string[] = [];
    const tools: ModelTool[] = [];
    baseline.ids.forEach((id, index) => {
      const owner = this.owners.get(id);
      if (owner === 'builtin.planning') return;
      const original = baseline.tools[index]!;
      if (available && (owner !== current.get(id) || !same(original, available.get(id)))) return;
      ids.push(id);
      tools.push(original);
    });
    projected.ids.forEach((id, index) => {
      if (current.get(id) !== 'builtin.planning') return;
      const tool = projected.tools[index]!;
      if (tools.some((t) => t.id === tool.id)) throw new AgentError('model_tool_name_collision');
      ids.push(id);
      tools.push(tool);
    });
    return { ids, tools };
  }

  budgetTools(live: Surface, bindings: ScopedBindings) {
    return this.project(live, this.ownersFor(bindings), bindings).tools;
  }

  surface(live: Surface, request: ModelRequest, bindings: ScopedBindings) {
    const currentOwners = this.ownersFor(bindings);
    const {
      tools,
      ids: bindingIds,
      fixed,
      catalogue,
    } = this.project(live, currentOwners, bindings);
    for (const tool of request.tools) {
      const extension = currentOwners.get(tool.id);
      if (this.baseline && extension !== 'builtin.planning') continue;
      this.originals.set(tool.id, tool);
      if (extension) this.owners.set(tool.id, extension);
    }
    if (!unavailable(bindings.capabilitySnapshot))
      this.baseline ??= { ids: fixed.ids, tools: tools.slice(0, fixed.tools.length) };
    this.tools = tools;
    const owners = this.owners;
    const originals = this.originals;
    const loaded = this.loadedNames();
    this.catalogue = {
      ...catalogue,
      loaded,
      loadedDescriptions: new Map(
        tools
          .filter((t) => loaded.has(t.id))
          .map((t) => [t.id, (t.description ?? '').slice(0, 240)]),
      ),
    };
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
          catalogue,
          tools.find((t) => t.id === call.name),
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
          ((extension?.startsWith('builtin.mcp.remote.') && !fixed.ids.includes(decoded.name)) ||
            (same(
              originals.get(decoded.name),
              request.tools.find((t) => t.id === decoded.name),
            ) &&
              extension &&
              extension === owners.get(decoded.name)))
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
    this.optimization = undefined;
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
  append(
    assembled: ModelMessage[],
    history: readonly ModelMessage[],
    summary?: ModelMessage,
    executions?: ReadonlyMap<string, OptimizationTool>,
    signal?: AbortSignal,
  ) {
    this.optimization = undefined;
    this.reused = new ToolHistoryChanges();
    // Dynamic sources can sort ahead of the builtin catalogue. Preserve first delivery order.
    this.system ??= assembled.filter((message) => message.role === 'system');
    assembled = [...this.system, ...assembled.filter((message) => message.role !== 'system')];
    const previous = this.previous;
    if (!previous) return projectAssembledToolHistory(assembled, history);
    // A reset expands selected history. As on publication, the previous
    // summary window cannot be used as the prefix of the new one.
    // A normal command ID can also start with "compression-". A reset removes
    // an actual summary identifier, including a projected Fork summary.
    const changedWindow = summary
      ? !previous.some((message) => key(message) === key(summary))
      : previous.some((message) => {
          const id = message.sourceIds?.[0];
          return (
            message.role === 'user' &&
            message.sourceIds?.length === 1 &&
            id !== undefined &&
            /^(?:compression-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|fork-compression-[a-f0-9]{64})$/.test(
              id,
            ) &&
            !history.some((item) => key(item) === key(message))
          );
        });
    if (changedWindow && (summary || history.length))
      return projectAssembledToolHistory(assembled, history);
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
    const sent = new Map<string, string>();
    const originals = new Map<number, ModelMessage>();
    const lastContext = new Map<string, ModelMessage>();
    let used = 0;
    for (const message of previous) {
      const identity = key(message);
      if (ids.has(identity)) {
        const fresh = incoming[used++];
        if (!fresh || key(fresh) !== identity) throw new AgentError('session_prefix_mismatch');
        if (
          message.role === 'tool' &&
          message.sourceIds?.length === 1 &&
          executions?.has(message.sourceIds[0]!)
        ) {
          sent.set(message.sourceIds[0]!, message.content);
          if (message.content !== fresh.content) originals.set(prior.length, fresh);
        }
        // Images and private continuations are requalified for every delivery.
        const projected = {
          ...fresh,
          content: isBudgetedToolPresentation(fresh) ? fresh.content : message.content,
          ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
        };
        prior.push(
          isBudgetedToolPresentation(fresh) ? markBudgetedToolPresentation(projected) : projected,
        );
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
    const combined = [...prior, ...additions, ...incoming.slice(used)];
    if (!originals.size || !executions) return projectAssembledToolHistory(combined, history);
    const verified = replayToolHistory(incoming.slice(0, used), sent, executions, signal);
    for (const [index, fresh] of originals) {
      if (!verified.has(fresh.sourceIds![0]!)) combined[index] = fresh;
    }
    const bounded = projectAssembledToolHistory(combined, history);
    const targets = verified.targets();
    if (
      bounded.some(
        (m) =>
          m.role === 'tool' &&
          m.sourceIds?.length === 1 &&
          isBudgetedToolPresentation(m) &&
          (verified.has(m.sourceIds[0]!) || targets.has(modelExecutionId(m.sourceIds[0]!))),
      )
    ) {
      for (const [index, fresh] of originals) combined[index] = fresh;
      return projectAssembledToolHistory(combined, history);
    }
    this.reused = verified;
    return bounded;
  }
}
