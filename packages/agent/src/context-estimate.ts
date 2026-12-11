import { createHash } from 'node:crypto';
import type { Json, ModelMessage, ModelRequest, ModelTool } from '@kite-ai/ai';
import { skillCatalogueSourceIds } from './context';
import { canonicalJson } from './json';

/** Default presentation and compression window when a configured model declares none. */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 256 * 1024;

type CountTokenChunk = (text: string) => number;
let tokenizer: CountTokenChunk | undefined;

function countTokenChunk(text: string) {
  // Keep vocabulary initialization off the startup path and out of capacity-only reads.
  tokenizer ??= (
    require('gpt-tokenizer/encoding/cl100k_base') as typeof import('gpt-tokenizer/encoding/cl100k_base')
  ).countTokens;
  return tokenizer(text);
}

/** Prime the process-local vocabulary with a fixed string; request counts stay lazy. */
export function prewarmModelTokenizer(): void {
  if (!tokenizer) countTokenChunk('ready');
}

export interface ContextProjectionInput {
  request: Pick<ModelRequest, 'modelId' | 'messages' | 'tools'>;
  baseline?: ContextTokenBaseline;
  breakdown?: {
    sourceIds: ReadonlySet<string>;
    toolBindings: Parameters<typeof estimateContextBreakdown>[2];
    workspaceId: string;
    publicToolOrder: boolean;
    skillResultIds?: ReadonlySet<string>;
    runtimeState?: ModelMessage;
  };
}

export interface ContextProjectionResult {
  projection: ContextTokenProjection;
  breakdown?: ReturnType<typeof estimateContextBreakdown>;
}

type BackgroundProjection = (
  input: ContextProjectionInput,
  priority: 'execution' | 'observation',
  signal?: AbortSignal,
) => Promise<ContextProjectionResult | undefined>;
let backgroundProjection: BackgroundProjection | undefined;

/** A paired host can supply an async transport for the same pure estimate. */
export function registerBackgroundContextProjection(project: BackgroundProjection): () => void {
  backgroundProjection = project;
  return () => {
    if (backgroundProjection === project) backgroundProjection = undefined;
  };
}

/** Use the exact same calculation on demand when no background estimator is available. */
export async function projectModelContextAsync(
  request: ContextProjectionInput['request'],
  baseline?: ContextTokenBaseline,
  signal?: AbortSignal,
): Promise<ContextTokenProjection> {
  signal?.throwIfAborted();
  const result = await backgroundProjection?.({ request, baseline }, 'execution', signal);
  signal?.throwIfAborted();
  return result?.projection ?? projectModelContext(request, baseline);
}

/** A configured host handles optional observations without a synchronous fallback. */
export async function projectContextObservationAsync(
  input: ContextProjectionInput,
  countChunk: CountTokenChunk,
  signal?: AbortSignal,
): Promise<ContextProjectionResult | undefined> {
  signal?.throwIfAborted();
  const result = backgroundProjection
    ? await backgroundProjection(input, 'observation', signal)
    : computeContextProjection(input, countChunk);
  signal?.throwIfAborted();
  return result;
}

export function computeContextProjection(
  { request, baseline, breakdown }: ContextProjectionInput,
  countChunk?: CountTokenChunk,
): ContextProjectionResult {
  const projection = projectModelContext(request, baseline, countChunk);
  if (!breakdown) return { projection };
  return {
    projection,
    breakdown: estimateContextBreakdown(
      request,
      breakdown.sourceIds,
      breakdown.toolBindings,
      breakdown.workspaceId,
      breakdown.publicToolOrder,
      countChunk,
      breakdown.skillResultIds,
      breakdown.runtimeState,
    ),
  };
}

/** A bounded Runtime-local cache of numeric counts, keyed without retaining input text. */
export function createContextObservationCounter(): CountTokenChunk {
  const counts = new Map<string, number>();
  return (text) => {
    const key = createHash('sha256').update(text, 'utf16le').digest('base64url');
    const previous = counts.get(key);
    if (previous !== undefined) {
      counts.delete(key);
      counts.set(key, previous);
      return previous;
    }
    const count = countTokenChunk(text);
    if (counts.size === 4096) counts.delete(counts.keys().next().value!);
    counts.set(key, count);
    return count;
  };
}

/** A measured original input, supplied only after its route and scope have been verified. */
export interface ContextTokenBaseline {
  readonly executionId: string;
  readonly request: Pick<ModelRequest, 'modelId' | 'messages' | 'tools'>;
  readonly inputTokens: number;
}

export interface ContextTokenProjection {
  source: 'reported_baseline' | 'local_estimate';
  measuredInputTokens: number;
  estimatedInputTokens: number;
  totalInputTokens: number;
  baselineExecutionId?: string;
}

/** An unchanged measured request may acquire new messages, including insertions before trailing sources. */
export function projectModelContext(
  request: Pick<ModelRequest, 'modelId' | 'messages' | 'tools'>,
  baseline?: ContextTokenBaseline,
  countChunk?: CountTokenChunk,
): ContextTokenProjection {
  const fallback = (): ContextTokenProjection => {
    const tokens = estimateModelContext(request, undefined, undefined, countChunk).estimate
      .totalInputTokens;
    return {
      source: 'local_estimate',
      measuredInputTokens: 0,
      estimatedInputTokens: tokens,
      totalInputTokens: tokens,
    };
  };
  if (
    !baseline ||
    !Number.isSafeInteger(baseline.inputTokens) ||
    baseline.inputTokens < 0 ||
    baseline.request.modelId !== request.modelId ||
    canonicalJson(JSON.parse(JSON.stringify(baseline.request.tools)) as Json) !==
      canonicalJson(JSON.parse(JSON.stringify(request.tools)) as Json)
  )
    return fallback();
  const same = (a: ModelMessage, b: ModelMessage) =>
    a.role === b.role &&
    a.content === b.content &&
    (a.images?.length ?? 0) === (b.images?.length ?? 0) &&
    (a.images ?? []).every((image, index) => {
      const other = b.images?.[index];
      return other?.mediaType === image.mediaType && other.data === image.data;
    }) &&
    a.toolCallId === b.toolCallId &&
    (a.toolCalls?.length ?? 0) === (b.toolCalls?.length ?? 0) &&
    (a.toolCalls ?? []).every((call, index) => {
      const other = b.toolCalls?.[index];
      return (
        other?.id === call.id && other.name === call.name && other.arguments === call.arguments
      );
    }) &&
    JSON.stringify(a.sourceIds ?? []) === JSON.stringify(b.sourceIds ?? []);
  const added: ModelMessage[] = [];
  let matched = 0;
  for (const message of request.messages) {
    const previous = baseline.request.messages[matched];
    if (previous && same(previous, message)) matched++;
    else added.push(message);
  }
  // Deletions, edits, rewinds and compaction cannot inherit the old measured count.
  if (matched !== baseline.request.messages.length) return fallback();
  const estimated = estimateModelContext(
    { messages: added, tools: [] },
    undefined,
    undefined,
    countChunk,
  ).estimate.totalInputTokens;
  const total = baseline.inputTokens + estimated;
  if (!Number.isSafeInteger(total)) return fallback();
  return {
    source: 'reported_baseline',
    measuredInputTokens: baseline.inputTokens,
    estimatedInputTokens: estimated,
    totalInputTokens: total,
    baselineExecutionId: baseline.executionId,
  };
}

/** Approximate cl100k accounting of the saved request, never Provider billing or admission. */
export interface ContextTokenEstimate {
  systemTokens: number;
  transcriptTokens: number;
  toolSchemaTokens: number;
  framingTokens: number;
  totalInputTokens: number;
}
export interface ModelContextEstimate {
  estimate: ContextTokenEstimate;
  contextWindowTokens?: number;
  reservedOutputTokens?: number;
  providerSafetyMarginTokens: number;
  usableInputTokens?: number;
  utilization?: number;
}

/** Local token accounting by the provenance recorded with the selected request. */
export function estimateContextBreakdown(
  request: Pick<ModelRequest, 'messages' | 'tools'>,
  sourceIds: ReadonlySet<string>,
  toolBindings: readonly { id: string; definitionVersion: string; extensionId: string }[],
  workspaceId: string,
  publicToolOrder = false,
  countChunk?: CountTokenChunk,
  skillResultIds?: ReadonlySet<string>,
  runtimeState?: ModelMessage,
) {
  type Group = 'mcpTools' | 'systemTools' | 'systemPrompt' | 'skills' | 'messages' | 'projectFiles';
  const groups: Record<Group, { messages: ModelMessage[]; tools: ModelTool[] }> = {
    mcpTools: { messages: [], tools: [] },
    systemTools: { messages: [], tools: [] },
    systemPrompt: { messages: [], tools: [] },
    skills: { messages: [], tools: [] },
    messages: { messages: [], tools: [] },
    projectFiles: { messages: [], tools: [] },
  };
  const projectPrefix = `project:${workspaceId}:`;
  const projectFiles = new Set<string>();
  for (const message of request.messages) {
    const ids = message.sourceIds ?? [];
    const id = ids.length === 1 && sourceIds.has(ids[0]!) ? ids[0] : undefined;
    if (id?.startsWith(projectPrefix) && id.length > projectPrefix.length) {
      groups.projectFiles.messages.push(message);
      projectFiles.add(id.slice(projectPrefix.length));
    } else if (
      id === 'skills.catalogue' ||
      id === skillCatalogueSourceIds.builtin ||
      id === skillCatalogueSourceIds.external ||
      id?.startsWith('skill.body:') ||
      id?.startsWith('skill.resource:') ||
      (message.role === 'tool' && ids.length === 1 && skillResultIds?.has(ids[0]!))
    ) {
      groups.skills.messages.push(message);
    } else if (
      message.role === 'system' ||
      message === runtimeState ||
      (ids.length > 0 && ids.every((source) => sourceIds.has(source)))
    ) {
      groups.systemPrompt.messages.push(message);
    } else {
      groups.messages.messages.push(message);
    }
  }
  const toolGroup = (binding: { extensionId: string }) =>
    binding.extensionId.startsWith('builtin.mcp.remote.') ? 'mcpTools' : 'systemTools';
  const bindingById = new Map(toolBindings.map((binding) => [binding.id, binding]));
  // The public projection preserves order and versions, including when it renames
  // or hides a tool. With omissions, only a version exclusive to MCP proves MCP ownership.
  const sameOrder =
    publicToolOrder &&
    request.tools.length === toolBindings.length &&
    request.tools.every(
      (tool, index) => tool.definitionVersion === toolBindings[index]?.definitionVersion,
    );
  const groupByVersion = new Map<string, 'mcpTools' | 'systemTools'>();
  if (publicToolOrder && !sameOrder) {
    for (const binding of toolBindings) {
      const group = toolGroup(binding);
      if (group === 'systemTools' || !groupByVersion.has(binding.definitionVersion))
        groupByVersion.set(binding.definitionVersion, group);
    }
  }
  const mcpToolNames: string[] = [];
  for (const [index, tool] of request.tools.entries()) {
    const binding = sameOrder ? toolBindings[index] : bindingById.get(tool.id);
    const group =
      publicToolOrder && !sameOrder
        ? (groupByVersion.get(tool.definitionVersion) ?? 'systemTools')
        : binding?.definitionVersion === tool.definitionVersion
          ? toolGroup(binding)
          : 'systemTools';
    groups[group].tools.push(tool);
    if (group === 'mcpTools') mcpToolNames.push(tool.id);
  }
  const count = (group: keyof typeof groups) =>
    estimateModelContext(groups[group], undefined, undefined, countChunk).estimate.totalInputTokens;
  return {
    mcpTools: count('mcpTools'),
    systemTools: count('systemTools'),
    systemPrompt: count('systemPrompt'),
    skills: count('skills'),
    messages: count('messages'),
    projectFiles: count('projectFiles'),
    other: 0, // Retained for clients that read the original breakdown shape.
    mcpToolCount: groups.mcpTools.tools.length,
    mcpToolNames: mcpToolNames.slice(0, 100),
    projectFileCount: projectFiles.size,
    projectFileNames: [...projectFiles].slice(0, 100),
  };
}
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function modelInputCapacity(
  capabilities: { contextWindowTokens?: unknown; maxOutputTokens?: unknown } = {},
  requestMaxOutputTokens?: unknown,
) {
  const contextWindowTokens = positive(capabilities.contextWindowTokens)
    ? capabilities.contextWindowTokens
    : undefined;
  const reservedOutputTokens = positive(requestMaxOutputTokens)
    ? requestMaxOutputTokens
    : positive(capabilities.maxOutputTokens)
      ? capabilities.maxOutputTokens
      : undefined;
  const budgetKnown = contextWindowTokens !== undefined && reservedOutputTokens !== undefined;
  const providerSafetyMarginTokens = budgetKnown
    ? Math.max(1024, Math.floor(contextWindowTokens * 0.02))
    : 0;
  const usableInputTokens = budgetKnown
    ? Math.max(0, contextWindowTokens - reservedOutputTokens - providerSafetyMarginTokens)
    : undefined;
  return {
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    ...(reservedOutputTokens === undefined ? {} : { reservedOutputTokens }),
    providerSafetyMarginTokens,
    ...(usableInputTokens === undefined ? {} : { usableInputTokens }),
  };
}

export function frozenTokenModel(configuration: unknown, modelId?: string) {
  const frozen = configuration as {
    modelId?: string;
    configuration?: { models?: Record<string, Json>[] };
    snapshot?: { configuration?: { models?: Record<string, Json>[] } };
  } | null;
  const models = (frozen?.snapshot?.configuration ?? frozen?.configuration)?.models;
  const id = modelId ?? frozen?.modelId;
  if (typeof id !== 'string' || !Array.isArray(models)) return;
  const matches = models.filter((model) => model?.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

export function frozenTokenModelBinding(configuration: unknown, modelId: string) {
  const manifest = configuration as {
    modelId?: string;
    snapshot?: { contextTokenModelBindingDigest?: unknown; modelBindingDigest?: unknown };
  } | null;
  if (manifest?.modelId !== modelId) return;
  const digest =
    manifest.snapshot?.contextTokenModelBindingDigest ?? manifest.snapshot?.modelBindingDigest;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? digest : undefined;
}

export function frozenModelInputLimit(configuration: unknown, modelId?: string) {
  const model = frozenTokenModel(configuration, modelId);
  const capabilities = model?.modelCapabilities as
    | { contextWindowTokens?: unknown; maxOutputTokens?: unknown }
    | undefined;
  const options = model?.options as { maxOutputTokens?: unknown } | undefined;
  const capacity = modelInputCapacity(capabilities ?? undefined, options?.maxOutputTokens);
  return capacity.usableInputTokens ?? capacity.contextWindowTokens;
}

/** Pure local estimate. Capabilities must be explicit facts from the original frozen Model. */
export function estimateModelContext(
  request: Pick<ModelRequest, 'messages' | 'tools'>,
  capabilities: { contextWindowTokens?: unknown; maxOutputTokens?: unknown } = {},
  requestMaxOutputTokens?: number,
  countChunk = countTokenChunk,
): ModelContextEstimate {
  // BPE on one multi-megabyte word can grow quadratically. Display accounting
  // includes every character, but bounds each tokenizer input. Counts at long
  // chunk seams are approximate; short strings retain the original tokenization.
  const chunkCharacters = 1024;
  const counts = new Map<string, number>();
  const countText = (text: string) => {
    let total = 0;
    for (let start = 0; start < text.length; ) {
      let end = Math.min(start + chunkCharacters, text.length);
      // Never turn one Unicode scalar into two replacement characters.
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      const chunk = text.slice(start, end);
      let count = counts.get(chunk);
      if (count === undefined) {
        count = countChunk(chunk);
        if (counts.size === 128) counts.delete(counts.keys().next().value!);
        counts.set(chunk, count);
      }
      total += count;
      start = end;
    }
    return total;
  };
  let systemTokens = 0,
    transcriptTokens = 0;
  for (const message of request.messages) {
    const tokens =
      countText(message.content) +
      (message.toolCalls?.length ? countText(JSON.stringify(message.toolCalls)) : 0) +
      (message.toolCallId ? countText(message.toolCallId) : 0);
    if (message.role === 'system') systemTokens += tokens;
    else transcriptTokens += tokens;
  }
  const toolSchemaTokens = request.tools.reduce(
    (total, tool) =>
      total +
      countText(
        JSON.stringify({
          name: tool.id,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
      ),
    0,
  );
  const framingTokens = request.messages.length * 4 + request.tools.length * 8;
  const estimate = {
    systemTokens,
    transcriptTokens,
    toolSchemaTokens,
    framingTokens,
    totalInputTokens: systemTokens + transcriptTokens + toolSchemaTokens + framingTokens,
  };
  const capacity = modelInputCapacity(capabilities, requestMaxOutputTokens);
  return {
    estimate,
    ...capacity,
    ...(capacity.usableInputTokens
      ? { utilization: estimate.totalInputTokens / capacity.usableInputTokens }
      : {}),
  };
}
