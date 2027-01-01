import { createHash } from 'node:crypto';
import type { Json, ModelMessage, ModelRequest, ModelTool } from '@kite-ai/ai';
import { skillCatalogueSourceIds } from './context';
import { type Calibration, type CalibrationSample, forecast } from './context-calibration/estimate';
import { countTextChunk, type Measurement, measureProjection } from './context-calibration/measure';
import { canonicalJson } from './json';
import type { Store } from './storage/port';
import { AgentError, type RunRecord } from './storage/types';

/** Default presentation and compression window when a configured model declares none. */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 256 * 1024;
/** Derived presentation only; original model and compression receipts are unchanged. */
export const CONTEXT_ESTIMATE_VERSION = 5;

type CountTokenChunk = (text: string) => number;
export const countTokenChunk: CountTokenChunk = (text) => countTextChunk(text);
export async function contextCalibration(
  store: Store,
  run: Pick<RunRecord, 'configuration' | 'originStoreId'>,
  modelId: string,
): Promise<Calibration> {
  const identity = continuationBinding(run.configuration, modelId);
  if (!identity || !frozenTokenModel(run.configuration, modelId)) return {};
  const key = createHash('sha256')
    .update(JSON.stringify(['adaptive-3', run.originStoreId, modelId, identity]))
    .digest('hex');
  const state = await store
    .readContextCalibration?.({ expectedStoreId: run.originStoreId, key })
    .catch(() => undefined);
  return { key, state };
}
const decisions = new WeakMap<
  ContextTokenProjection,
  { buffer: number; sample?: CalibrationSample; calibration?: Calibration }
>();
export function contextDecision(projection: ContextTokenProjection) {
  return decisions.get(projection);
}
/** Absolute local comparison. Both sides of a replacement use the same snapshot, never the prior input baseline or safety buffer. */
export function localContextTokens(
  request: Pick<ModelRequest, 'messages' | 'tools'> & Partial<Pick<ModelRequest, 'modelId'>>,
  calibration?: Calibration,
  measuredOutputs?: ReadonlyMap<string, number>,
) {
  return computeContextProjection({
    request: { modelId: request.modelId ?? '', messages: request.messages, tools: request.tools },
    calibration,
    measuredOutputs,
  }).projection.totalInputTokens;
}
export interface ContextProjectionInput {
  calibration?: Calibration;
  request: Pick<ModelRequest, 'modelId' | 'messages' | 'tools'>;
  baseline?: ContextTokenBaseline;
  /** Verified same-Run originating model output usage for observation, never invented. */
  measuredOutputs?: ReadonlyMap<string, number>;
  breakdown?: {
    sourceIds: ReadonlySet<string>;
    toolBindings: Parameters<typeof estimateContextBreakdown>[2];
    workspaceId: string;
    publicToolOrder: boolean;
    skillResultIds?: ReadonlySet<string>;
    runtimeState?: ModelMessage;
  };
}

/** Transient, immutable projection of the complete prepared token surface. */
export interface PreparedContextBudget {
  binding: string;
  request: ContextProjectionInput['request'];
  baseline?: ContextTokenBaseline;
  measuredOutputs?: ReadonlyMap<string, number>;
  projection: ContextTokenProjection;
}

/** Process-local evidence of an actual local refusal; never a provider overflow. */
export class FinalContextBudgetRefusal extends AgentError {
  readonly executionId: string;
  readonly prepared: PreparedContextBudget;
  readonly final: PreparedContextBudget;
  readonly inputLimit: number;
  constructor(
    executionId: string,
    prepared: PreparedContextBudget,
    final: PreparedContextBudget,
    inputLimit: number,
  ) {
    super('compression_insufficient_space');
    this.executionId = executionId;
    this.prepared = prepared;
    this.final = final;
    this.inputLimit = inputLimit;
  }
}

export function verifiedFinalContextRefusal(
  refusal: FinalContextBudgetRefusal | undefined,
  run: Parameters<typeof contextBudgetBinding>[0],
  request: ContextProjectionInput['request'],
  inputLimit: number | undefined,
): PreparedContextBudget | undefined {
  if (!refusal || inputLimit === undefined || refusal.inputLimit !== inputLimit) return;
  const binding = contextBudgetBinding(run, request.modelId, inputLimit);
  if (
    refusal.prepared.binding !== binding ||
    refusal.final.binding !== binding ||
    refusal.final.request.modelId !== request.modelId ||
    !Number.isSafeInteger(refusal.final.projection.totalInputTokens) ||
    refusal.final.projection.totalInputTokens <= inputLimit ||
    !sameContextBudgetInput(request, refusal.prepared.request)
  )
    return;
  return refusal.final;
}

export interface ContextProjectionResult {
  projection: ContextTokenProjection;
  breakdown?: ReturnType<typeof estimateContextBreakdown>;
  measurement?: Measurement;
  buffer?: number;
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
  measuredOutputs?: ReadonlyMap<string, number>,
  calibration?: Calibration,
): Promise<ContextTokenProjection> {
  signal?.throwIfAborted();
  const input = { request, baseline, measuredOutputs, calibration };
  const result =
    (await backgroundProjection?.(input, 'execution', signal)) ?? computeContextProjection(input);
  signal?.throwIfAborted();
  if (result.measurement && result.buffer !== undefined)
    decisions.set(result.projection, {
      buffer: result.buffer,
      calibration,
      sample: calibration?.key
        ? { key: calibration.key, measurement: result.measurement }
        : undefined,
    });
  return result.projection;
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
  input: ContextProjectionInput,
  counter?: CountTokenChunk,
): ContextProjectionResult {
  const { request, baseline, breakdown, measuredOutputs, calibration } = input;
  const countChunk = counter ?? countTokenChunk;
  const result: ContextProjectionResult = calibration
    ? measureProjection(input, calibration.state?.usageMissing === true && !baseline)
    : { projection: projectModelContext(request, baseline, countChunk, measuredOutputs) };
  const { projection, measurement } = result;
  if (measurement) {
    const { value, buffer } = forecast(measurement, calibration?.state);
    projection.totalInputTokens = value;
    projection.estimatedInputTokens = value - projection.measuredInputTokens;
    result.buffer = buffer;
  }
  if (!breakdown) return result;
  const groups = estimateContextBreakdown(
    request,
    breakdown.sourceIds,
    breakdown.toolBindings,
    breakdown.workspaceId,
    breakdown.publicToolOrder,
    countChunk,
    breakdown.skillResultIds,
    breakdown.runtimeState,
    measurement?.unreliable ? undefined : measuredOutputs,
  );
  // The provider reports a total, not per-source usage. Apportion local weights
  // by rounded cumulative boundaries so the displayed rows add up exactly.
  if (measurement || projection.source === 'reported_baseline') {
    const keys = [
      'mcpTools',
      'systemTools',
      'systemPrompt',
      'projectFiles',
      'skills',
      'messages',
    ] as const;
    const total = keys.reduce((sum, key) => sum + groups[key], 0);
    if (!total && projection.totalInputTokens) return result;
    if (total) {
      let weight = 0,
        previous = 0;
      for (const key of keys) {
        weight += groups[key];
        const boundary = Math.round((weight / total) * projection.totalInputTokens);
        groups[key] = boundary - previous;
        previous = boundary;
      }
    }
  }
  return { ...result, breakdown: groups };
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
  /** Provider-reported output for the originating assistant receipt, including reasoning. */
  readonly outputTokens?: number;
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
  measuredOutputs?: ReadonlyMap<string, number>,
): ContextTokenProjection {
  const fallback = (): ContextTokenProjection => {
    const tokens = estimateModelContext(request, undefined, undefined, countChunk, measuredOutputs)
      .estimate.totalInputTokens;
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
  const same = sameContextMessage;
  const added: ModelMessage[] = [];
  let matched = 0;
  for (const message of request.messages) {
    const previous = baseline.request.messages[matched];
    if (previous && same(previous, message)) matched++;
    else added.push(message);
  }
  // Deletions, edits, rewinds and compaction cannot inherit the old measured count.
  if (matched !== baseline.request.messages.length) return fallback();
  const estimated = added.reduce((sum, message) => {
    if (
      message.role === 'assistant' &&
      message.sourceIds?.length === 1 &&
      message.sourceIds[0] === baseline.executionId &&
      simpleOpaqueResponses(message, request.modelId) &&
      typeof baseline.outputTokens === 'number' &&
      Number.isSafeInteger(baseline.outputTokens) &&
      baseline.outputTokens >= 0
    ) {
      // Only retained opaque reasoning can need the original measured output allowance.
      const visible = estimateModelContext(
        { messages: [{ ...message, continuation: undefined }], tools: [] },
        undefined,
        undefined,
        countChunk,
      ).estimate.totalInputTokens;
      return sum + Math.max(visible, baseline.outputTokens + 4);
    }
    return (
      sum +
      estimateModelContext(
        { messages: [message], tools: [], modelId: request.modelId },
        undefined,
        undefined,
        countChunk,
        measuredOutputs,
      ).estimate.totalInputTokens
    );
  }, 0);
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

/** Compare exact private transport state without exposing it to public inspectors. */
export const sameContextMessage = (a: ModelMessage, b: ModelMessage) =>
  a.role === b.role &&
  a.content === b.content &&
  (a.images?.length ?? 0) === (b.images?.length ?? 0) &&
  (a.images ?? []).every((image, index) => {
    const other = b.images?.[index];
    return other?.mediaType === image.mediaType && other.data === image.data;
  }) &&
  canonicalJson(a.continuation ?? null) === canonicalJson(b.continuation ?? null) &&
  a.toolCallId === b.toolCallId &&
  (a.toolCalls?.length ?? 0) === (b.toolCalls?.length ?? 0) &&
  (a.toolCalls ?? []).every((call, index) => {
    const other = b.toolCalls?.[index];
    return other?.id === call.id && other.name === call.name && other.arguments === call.arguments;
  }) &&
  JSON.stringify(a.sourceIds ?? []) === JSON.stringify(b.sourceIds ?? []);
/** Reuse a projection only for identical inputs to the shared token policy. */
export function sameContextBudgetInput(
  a: ContextProjectionInput['request'],
  b: ContextProjectionInput['request'],
): boolean {
  return (
    a.modelId === b.modelId &&
    canonicalJson(JSON.parse(JSON.stringify(a.tools)) as Json) ===
      canonicalJson(JSON.parse(JSON.stringify(b.tools)) as Json) &&
    a.messages.length === b.messages.length &&
    a.messages.every((message, index) => sameContextMessage(message, b.messages[index]!))
  );
}

/** Approximate local accounting of the saved request, never Provider billing or admission. */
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
  request: Pick<ModelRequest, 'messages' | 'tools'> & Partial<Pick<ModelRequest, 'modelId'>>,
  sourceIds: ReadonlySet<string>,
  toolBindings: readonly { id: string; definitionVersion: string; extensionId: string }[],
  workspaceId: string,
  publicToolOrder = false,
  countChunk?: CountTokenChunk,
  skillResultIds?: ReadonlySet<string>,
  runtimeState?: ModelMessage,
  measuredOutputs?: ReadonlyMap<string, number>,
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
    } else if (id === 'global:AGENTS.md' || id === 'global:CLAUDE.md') {
      groups.projectFiles.messages.push(message);
      projectFiles.add('~/.kite-code/' + id.slice('global:'.length));
    } else if (id?.startsWith('agent:instruction-scopes:')) {
      groups.projectFiles.messages.push(message);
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
    estimateModelContext(
      { ...groups[group], modelId: request.modelId },
      undefined,
      undefined,
      countChunk,
      measuredOutputs,
    ).estimate.totalInputTokens;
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

/** Runtime safety policy: a configured (or explicitly defaulted) window still
 * needs headroom when the provider does not declare its output allowance.
 * This reserve is an estimate, not a change to the provider request preset. */
export function effectiveModelInputCapacity(
  capabilities: { contextWindowTokens?: unknown; maxOutputTokens?: unknown } = {},
  requestMaxOutputTokens?: unknown,
  fallbackWindow?: number,
) {
  const window = positive(capabilities.contextWindowTokens)
    ? capabilities.contextWindowTokens
    : fallbackWindow;
  const reserve = positive(requestMaxOutputTokens)
    ? requestMaxOutputTokens
    : positive(capabilities.maxOutputTokens)
      ? capabilities.maxOutputTokens
      : positive(window)
        ? Math.max(1, Math.min(4096, Math.floor(window * 0.1)))
        : undefined;
  return modelInputCapacity({ contextWindowTokens: window, maxOutputTokens: reserve }, reserve);
}

export function instructionTokenBudget(configuration: unknown, modelId?: string) {
  const model = frozenTokenModel(configuration, modelId);
  const window = (model?.modelCapabilities as { contextWindowTokens?: unknown } | undefined)
    ?.contextWindowTokens;
  return Math.min(
    16_384,
    Math.floor((positive(window) ? window : DEFAULT_CONTEXT_WINDOW_TOKENS) / 10),
  );
}

export function runtimeModelInputLimit(
  configuration: unknown,
  modelId: string,
  hostLimit?: number,
) {
  const model = frozenTokenModel(configuration, modelId);
  const capabilities = model?.modelCapabilities as
    | { contextWindowTokens?: unknown; maxOutputTokens?: unknown }
    | undefined;
  const options = model?.options as { maxOutputTokens?: unknown } | undefined;
  const declared = effectiveModelInputCapacity(
    capabilities,
    options?.maxOutputTokens,
    model ? DEFAULT_CONTEXT_WINDOW_TOKENS : undefined,
  ).usableInputTokens;
  return declared === undefined
    ? hostLimit
    : hostLimit === undefined
      ? declared
      : Math.min(declared, hostLimit);
}

/** Route/selection and effective window proof for reuse within one dispatch. */
export function contextBudgetBinding(
  run: Pick<
    RunRecord,
    'id' | 'sessionId' | 'originStoreId' | 'contextSelectionId' | 'configuration'
  >,
  modelId: string,
  inputLimit: number,
): string {
  return canonicalJson([
    run.originStoreId,
    run.sessionId,
    run.id,
    run.contextSelectionId ?? null,
    modelId,
    frozenTokenModelBinding(run.configuration, modelId) ?? null,
    frozenTokenModel(run.configuration, modelId) ?? null,
    inputLimit,
  ]);
}

type TokenSnapshot = {
  configuration?: { models?: Record<string, Json>[] };
  contextTokenModelBindingDigest?: unknown;
  modelBindingDigest?: unknown;
};

/** A child role wraps the service snapshot once. Never search arbitrary nested settings. */
function tokenSnapshot(configuration: unknown) {
  const manifest = configuration as {
    modelId?: string;
    snapshot?: TokenSnapshot & { roleId?: unknown; roleVersion?: unknown };
  } | null;
  const snapshot = manifest?.snapshot;
  if (typeof snapshot?.roleId === 'string' && typeof snapshot.roleVersion === 'string')
    return snapshot.configuration as TokenSnapshot | undefined;
  return snapshot ?? (configuration as TokenSnapshot | null);
}

export function frozenTokenModel(configuration: unknown, modelId?: string) {
  const models = tokenSnapshot(configuration)?.configuration?.models;
  const id = modelId ?? (configuration as { modelId?: string } | null)?.modelId;
  if (typeof id !== 'string' || !Array.isArray(models)) return;
  const matches = models.filter((model) => model?.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

export function frozenTokenModelBinding(configuration: unknown, modelId: string) {
  if ((configuration as { modelId?: string } | null)?.modelId !== modelId) return;
  const snapshot = tokenSnapshot(configuration);
  const digest = snapshot?.contextTokenModelBindingDigest ?? snapshot?.modelBindingDigest;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? digest : undefined;
}

/** The provider output belongs to the effective execution preset. The model
 * picker digest may describe a different preset before the Run override. */
export function continuationBinding(configuration: Json, modelId: string): string | undefined {
  const model = frozenTokenModel(configuration, modelId);
  const digest = tokenSnapshot(configuration)?.modelBindingDigest;
  if (
    model &&
    (configuration as { modelId?: string } | null)?.modelId === modelId &&
    typeof digest === 'string' &&
    /^[a-f0-9]{64}$/.test(digest)
  )
    return canonicalJson(['effective', digest, model]);
  return undefined;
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
/** Approximate vision patches, never tokenize encoded image bytes. Provider
 * downsampling and exact accounting vary by route; measured usage is preferred. */
export function imageContextTokens(image: NonNullable<ModelMessage['images']>[number]): number {
  // Header-only read, independent of image payload size or encoded text.
  const bytes = Buffer.from(image.data.slice(0, 128 * 1024), 'base64');
  let width = 0,
    height = 0;
  if (image.mediaType === 'image/png' && bytes.length >= 24) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (image.mediaType === 'image/gif' && bytes.length >= 10) {
    width = bytes.readUInt16LE(6);
    height = bytes.readUInt16LE(8);
  } else if (
    image.mediaType === 'image/webp' &&
    bytes.length >= 30 &&
    bytes.toString('ascii', 12, 16) === 'VP8X'
  ) {
    width = 1 + bytes.readUIntLE(24, 3);
    height = 1 + bytes.readUIntLE(27, 3);
  } else if (image.mediaType === 'image/jpeg') {
    let at = 2;
    while (at + 8 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const length = bytes.readUInt16BE(at + 2);
      if (length < 2 || at + 2 + length > bytes.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        ) &&
        length >= 7
      ) {
        height = bytes.readUInt16BE(at + 5);
        width = bytes.readUInt16BE(at + 7);
        break;
      }
      at += 2 + length;
    }
  }
  return width && height
    ? Math.max(2048, Math.ceil(width / 32) * Math.ceil(height / 32) * 2)
    : 4096;
}

/** Only recognized ordinary Responses content has a known correspondence to
 * originating output usage. Provider-native/unknown parts retain local accounting. */
function simpleOpaqueResponses(message: ModelMessage, modelId?: string): boolean {
  const value = message.continuation;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.protocol !== 'responses' ||
    value.version !== 1 ||
    typeof value.binding !== 'string' ||
    typeof value.modelId !== 'string' ||
    (modelId && value.modelId !== modelId) ||
    !Array.isArray(value.content)
  )
    return false;
  let opaque = false;
  for (const part of value.content) {
    if (
      !part ||
      typeof part !== 'object' ||
      Array.isArray(part) ||
      !['reasoning', 'text', 'tool-call'].includes(String(part.type)) ||
      part.providerExecuted === true
    )
      return false;
    const options = part.providerOptions;
    if (
      options !== undefined &&
      (!options ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        Object.keys(options).some((key) => key !== 'openai'))
    )
      return false;
    const openai =
      options && typeof options === 'object' && !Array.isArray(options)
        ? options.openai
        : undefined;
    if (part.type !== 'reasoning' && openai !== undefined) {
      if (
        !openai ||
        typeof openai !== 'object' ||
        Array.isArray(openai) ||
        Object.keys(openai).some(
          (key) => key !== 'itemId' && !(part.type === 'text' && key === 'phase'),
        ) ||
        (openai.itemId !== undefined && typeof openai.itemId !== 'string') ||
        (openai.phase !== undefined && openai.phase !== null && typeof openai.phase !== 'string')
      )
        return false;
    }
    if (part.type === 'reasoning') {
      if (
        !openai ||
        typeof openai !== 'object' ||
        Array.isArray(openai) ||
        Object.keys(openai).some(
          (key) => key !== 'itemId' && key !== 'reasoningEncryptedContent',
        ) ||
        (openai.itemId !== undefined && typeof openai.itemId !== 'string') ||
        (part.text !== undefined && typeof part.text !== 'string')
      )
        return false;
      // A Responses stream can split one reasoning item into summary fragments
      // and a final encrypted part. Only the whole verified output is measured.
      if (typeof openai.reasoningEncryptedContent === 'string') opaque = true;
      else if (openai.reasoningEncryptedContent !== undefined || !openai.itemId) return false;
    }
  }
  return opaque;
}

/** Adapter continuation is replayed privately, not sent as a JSON text message.
 * The opaque Responses reasoning payload has no known tokenizer. Use a cautious
 * size-based allowance when an exact measured output is unavailable; the adapter
 * independently enforces transport byte limits and authenticates binding.
 * Unrecognized envelopes are deliberately not discounted. */
function continuationContextTokens(
  message: ModelMessage,
  modelId: string | undefined,
  count: CountTokenChunk,
): number {
  const value = message.continuation;
  if (value === undefined) return 0;
  const object = (v: Json | undefined): v is Record<string, Json> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  if (message.role !== 'assistant' || !object(value)) return count(JSON.stringify(value));
  if (
    value.format === 'deepseek-chat-reasoning-v1' &&
    typeof value.binding === 'string' &&
    typeof value.route === 'string' &&
    (!modelId || modelId === value.route) &&
    typeof value.reasoning === 'string' &&
    typeof value.mac === 'string'
  )
    return count(value.reasoning) + 4;
  if (
    value.protocol !== 'responses' ||
    (value.version !== 1 && value.version !== 2) ||
    typeof value.binding !== 'string' ||
    typeof value.modelId !== 'string' ||
    (modelId && modelId !== value.modelId) ||
    !Array.isArray(value.content)
  )
    return count(JSON.stringify(value));
  const visibleText = value.content
    .filter((part) => object(part) && part.type === 'text')
    .map((part) => (object(part) && typeof part.text === 'string' ? part.text : ''))
    .join('');
  return value.content.reduce<number>((sum, part) => {
    if (!object(part)) return sum + count(JSON.stringify(part));
    if (part.type === 'reasoning') {
      const options =
        object(part.providerOptions) && object(part.providerOptions.openai)
          ? part.providerOptions.openai
          : undefined;
      const encrypted = options?.reasoningEncryptedContent;
      if (typeof encrypted === 'string') {
        // No BPE on ciphertext. The allowance is intentionally not zero; actual
        // semantic reasoning size may differ and requires provider usage evidence.
        const visible = typeof part.text === 'string' ? count(part.text) : 0;
        const { reasoningEncryptedContent: _cipher, ...metadata } = options!;
        const { providerOptions: _options, text: _text, ...other } = part;
        const { openai: _openai, ...additionalOptions } = part.providerOptions as Record<
          string,
          Json
        >;
        return (
          sum +
          visible +
          Math.ceil(encrypted.length / 4) +
          count(JSON.stringify({ ...other, metadata, additionalOptions })) +
          4
        );
      }
      return sum + count(JSON.stringify(part));
    }
    if (part.type === 'text' && visibleText === message.content) {
      const { text: _text, type: _type, ...extra } = part;
      return sum + count(JSON.stringify(extra)) + 4;
    }
    if (
      part.type === 'tool-call' &&
      part.providerExecuted !== true &&
      message.toolCalls?.some((call) => {
        if (call.id !== part.toolCallId) return false;
        try {
          return (
            part.input !== undefined &&
            canonicalJson(JSON.parse(call.arguments)) === canonicalJson(part.input)
          );
        } catch {
          return call.arguments === part.input;
        }
      })
    ) {
      // Ordinary SDK calls re-encode the tool name and retain other provider fields.
      const { type: _type, input: _input, toolName: _name, toolCallId: _id, ...extra } = part;
      return sum + count(JSON.stringify(extra)) + 4;
    }
    // Provider-executed native items and unknown parts may carry actual output.
    return sum + count(JSON.stringify(part));
  }, 0);
}

export function estimateModelContext(
  request: Pick<ModelRequest, 'messages' | 'tools'> & Partial<Pick<ModelRequest, 'modelId'>>,
  capabilities: { contextWindowTokens?: unknown; maxOutputTokens?: unknown } = {},
  requestMaxOutputTokens?: number,
  countChunk = countTokenChunk,
  measuredOutputs?: ReadonlyMap<string, number>,
): ModelContextEstimate {
  // Keep a bounded chunk size for feature extraction and caching. Display accounting
  // includes every character, but bounds each counting operation. Counts at long
  // chunk seams are approximate; short strings retain the original tokenization.
  const chunkCharacters = 1024;
  // External counters own their cache: a feature accumulator needs every occurrence.
  const counts = countChunk === countTokenChunk ? new Map<string, number>() : undefined;
  const countText = (text: string) => {
    let total = 0;
    for (let start = 0; start < text.length; ) {
      let end = Math.min(start + chunkCharacters, text.length);
      // Never turn one Unicode scalar into two replacement characters.
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      const chunk = text.slice(start, end);
      if (!counts) {
        total += countChunk(chunk);
        start = end;
        continue;
      }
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
    const visible =
      countText(message.content) +
      (message.toolCalls?.length ? countText(JSON.stringify(message.toolCalls)) : 0) +
      (message.toolCallId ? countText(message.toolCallId) : 0) +
      (message.images ?? []).reduce((sum, image) => sum + imageContextTokens(image), 0);
    const simpleOpaque = simpleOpaqueResponses(message, request.modelId);
    const id =
      message.role === 'assistant' && message.sourceIds?.length === 1
        ? message.sourceIds[0]
        : undefined;
    const measured = id && simpleOpaque ? measuredOutputs?.get(id) : undefined;
    const tokens =
      typeof measured === 'number' && Number.isSafeInteger(measured) && measured >= 0
        ? Math.max(visible, measured)
        : visible + continuationContextTokens(message, request.modelId, countText);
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

/** Limit transient tool text, never user instructions, tool calls, image bodies
 * or durable receipts. Whole messages and original source/call IDs survive.
 * Full original tool evidence remains in its existing execution/artifact. */
export function boundToolResultHistory(
  messages: readonly ModelMessage[],
  inputLimit?: number,
): ModelMessage[] {
  if (
    inputLimit === undefined ||
    !Number.isFinite(inputLimit) ||
    estimateModelContext({ messages, tools: [] }).estimate.totalInputTokens <= inputLimit
  )
    return [...messages];
  const candidates = messages.flatMap((m, index) =>
    m.role === 'tool' && m.sourceIds?.length === 1 && m.toolCallId
      ? [
          {
            index,
            size: estimateModelContext({ messages: [m], tools: [] }).estimate.totalInputTokens,
          },
        ]
      : [],
  );
  const budget = Math.floor(inputLimit / 2);
  const maxItem = Math.floor(inputLimit / 4);
  // Keep smaller results intact; share only the remaining allowance.
  // Older history normally compacts. Bound individual massive results and
  // the newest complete exchange only when the unprojected input is already
  // over budget. Do not shave otherwise reasonable historical receipts.
  const latestToolCalls = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.toolCalls?.length)?.toolCalls;
  const latest = new Set(latestToolCalls?.map((c) => c.id));
  const selected = candidates.filter(
    (item) => item.size > maxItem || latest.has(messages[item.index]!.toolCallId!),
  );
  const ordered = selected.sort((a, b) => a.size - b.size);
  let remaining = budget;
  const limits = new Map<number, number>();
  for (const [index, item] of ordered.entries()) {
    const allowance = Math.max(
      0,
      Math.min(maxItem, Math.floor(remaining / (ordered.length - index))),
    );
    limits.set(item.index, allowance);
    remaining -= Math.min(allowance, item.size);
  }
  const sizes = new Map(candidates.map((c) => [c.index, c.size]));
  return messages.map((m, index) => {
    const limit = limits.get(index);
    const size = sizes.get(index);
    if (limit === undefined || size === undefined || size <= limit) return m;
    let references: Json | undefined;
    try {
      const parsed: Json = JSON.parse(m.content);
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Array.isArray(parsed.content_refs) &&
        estimateModelContext({
          messages: [{ role: 'tool', content: JSON.stringify(parsed.content_refs) }],
          tools: [],
        }).estimate.totalInputTokens <
          limit / 2
      )
        references = parsed.content_refs;
    } catch {
      /* Plain original result. No read handle is invented. */
    }
    const make = (length: number) => {
      const head = Math.floor((length * 2) / 3);
      return canonicalJson({
        incompleteToolText: true,
        note: 'Context excerpt only. Full original result retained by the host, but omitted text is not available from this excerpt. Use an existing authorized read-only result reference if one is supplied; otherwise report missing information. Never repeat an operation only to recover its result.',
        ...(references ? { content_refs: references } : {}),
        sourceIds: [...(m.sourceIds ?? [])],
        originalToolCall: m.toolCallId!,
        originalCharacters: m.content.length,
        originalBytes: Buffer.byteLength(m.content),
        omittedCharacters: m.content.length - length,
        beginning: m.content.slice(0, head),
        ending: length > head ? m.content.slice(-(length - head)) : '',
      });
    };
    // Bound actual token estimate, not base64 or byte size. A tiny window
    // may not even fit the minimal excerpt; final admission refuses it.
    let lo = 0,
      hi = m.content.length;
    let content = make(0);
    while (lo < hi) {
      const middle = Math.ceil((lo + hi) / 2);
      const next = make(middle);
      const count = estimateModelContext({ messages: [{ ...m, content: next }], tools: [] })
        .estimate.totalInputTokens;
      if (count <= limit) {
        lo = middle;
        content = next;
      } else hi = middle - 1;
    }
    return markBudgetedToolPresentation({ ...m, content });
  });
}

// A local presentation budget belongs to the selected history array, never a
// durable authority or model-selected field. Prefix reuse must apply the same
// projection to old sealed presentations before dispatch.
const selectedHistoryBudgets = new WeakMap<readonly ModelMessage[], number>();
export function boundSelectedToolHistory(messages: ModelMessage[], limit?: number) {
  const projected = boundToolResultHistory(messages, limit);
  if (limit !== undefined) selectedHistoryBudgets.set(projected, limit);
  return projected;
}
export function projectAssembledToolHistory(
  messages: ModelMessage[],
  history: readonly ModelMessage[],
) {
  const limit = selectedHistoryBudgets.get(history);
  return limit === undefined ? messages : boundToolResultHistory(messages, limit);
}

// A trusted local projection marker, not serialized model input. Earlier
// cached content cannot undo an intentional safety normalization.
const budgetedToolPresentations = new WeakSet<ModelMessage>();
export function markBudgetedToolPresentation<T extends ModelMessage>(message: T): T {
  budgetedToolPresentations.add(message);
  return message;
}
export function isBudgetedToolPresentation(message: ModelMessage) {
  return budgetedToolPresentations.has(message);
}
