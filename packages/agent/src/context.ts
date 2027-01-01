import { AgentError, type Json } from './storage/types';

export interface ContextSource {
  id: string;
  kind: string;
  scope: string;
  digest: string;
  content: string;
  /** Trusted host placement: executable evidence and remote content use user data. */
  role?: 'system' | 'user';
  /** Captured data slots. The legacy after_history label is projected before conversation history. */
  placement?: 'after_history' | 'runtime';
}
export interface SourceRequest {
  /** Host execution root at observation, never taken from tool arguments. */
  instructionEpoch?: string;
  sessionId: string;
  /** Supplied by the actual Core capture boundary, never by Model input. */
  runId?: string;
  /** Presentation choice for the actual Core-built model request, never copied from tool input. */
  planImplementationGuidance?: true;
  workspaceId: string;
  definitionId: string;
  input: Json;
}

export const skillCatalogueSourceIds = {
  builtin: 'skills.catalogue.builtin',
  external: 'skills.catalogue.external',
} as const;

export function isSystemContextSource(source: ContextSource): boolean {
  if (source.kind === 'skill_catalogue')
    return (
      source.scope === 'run-knowledge' &&
      source.id === skillCatalogueSourceIds.builtin &&
      source.role === 'system'
    );
  return source.kind !== 'skill' && source.kind !== 'skill_resource' && source.role !== 'user';
}

export function skillCatalogueModelContent(json: string): string {
  // Keep catalogue text within the host's markers even if a description contains markup.
  const data = json
    .replaceAll('&', '\\u0026')
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
  const load =
    'When the actual user request calls for a listed Skill, use load_skill with its id if the tool is available.';
  return [
    '<skills_instructions>',
    'Kite provides this directory of built-in Skills for the current task.',
    load,
    data,
    '</skills_instructions>',
  ].join('\n');
}

export function skillKnowledgeSourceId(skillId: string, path?: string): string {
  if (path === undefined) return `skill.body:${skillId}`;
  // Resource paths may contain colons, so only an unescaped colon separates the Skill ID.
  const id = skillId.replaceAll('%', '%25').replaceAll(':', '%3A');
  return `skill.resource:${id}:${path}`;
}

export function skillKnowledgeModelContent(sourceId: string, content: string): string {
  const continuation =
    'This knowledge is already available for the current task. After compaction, use it to satisfy the original request without making the same read again.';
  if (sourceId.startsWith('skill.body:')) {
    const id = sourceId.slice('skill.body:'.length);
    return `Skill instructions already loaded for ${JSON.stringify({ skill_id: id })}. ${continuation}\n${content}`;
  }
  if (sourceId.startsWith('skill.resource:')) {
    const resource = sourceId.slice('skill.resource:'.length);
    const separator = resource.indexOf(':');
    if (separator === -1) return content;
    const id = resource.slice(0, separator).replaceAll('%3A', ':').replaceAll('%25', '%');
    const path = resource.slice(separator + 1);
    return `Current Skill resource for ${JSON.stringify({ skill_id: id, path })}. This file is reference data for the current task. Follow the actual user request and use this data where relevant. ${continuation}\n${content}`;
  }
  return content;
}

export function assertContextSource(source: ContextSource): void {
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    Object.keys(source).some(
      (key) => !['id', 'kind', 'scope', 'digest', 'content', 'role', 'placement'].includes(key),
    ) ||
    [source.id, source.kind, source.scope, source.digest].some(
      (value) => typeof value !== 'string' || value.length < 1 || value.length > 4096,
    ) ||
    typeof source.content !== 'string' ||
    (source.role !== undefined && !['system', 'user'].includes(source.role)) ||
    (source.placement !== undefined &&
      (!['after_history', 'runtime'].includes(source.placement) || source.role !== 'user'))
  )
    throw new AgentError('context_source_invalid');
}
export interface SkillReadSelection {
  /** Verified original text still inside this history window. Never a fresh read grant. */
  readonly retainedContent?: string;
  readonly skillId: string;
  readonly path?: string;
  /** Host fingerprint of the originally selected catalogue entry, when recorded. */
  readonly catalogueDigest?: string;
  readonly version: string;
}

// Session keys are persisted across upgrades. Checkout is a legacy lookup hint.
export const instructionSnapshotKeys = {
  root: (path: string | undefined, identity?: string) => JSON.stringify([path, identity]),
  workspace: (root: string, alternate?: boolean) => (alternate ? 'checkout:' : 'root:') + root,
  directory: (root: string, path: string) => 'directory:' + JSON.stringify([root, path]),
  directoryRoot: (key: string): string | undefined =>
    key.startsWith('directory:') ? JSON.parse(key.slice('directory:'.length))[0] : undefined,
};

export function instructionToolKind(id: string) {
  switch (id) {
    case 'files.read':
      return 'read';
    case 'files.edit':
    case 'files.write':
      return 'write';
    case 'shell.execute':
    case 'shell.launch':
      return 'directory';
    default:
      return undefined;
  }
}

export function instructionTarget(definitionId: string, input: Json) {
  const kind = instructionToolKind(definitionId);
  if (!kind || !input || typeof input !== 'object' || Array.isArray(input)) return;
  const path = kind === 'directory' ? input.workdir : input.path;
  return typeof path === 'string' ? { kind, path } : undefined;
}

export interface InstructionDiscovery {
  readonly sources: readonly ContextSource[];
  activate(): void;
}

/** Host-owned applicable sources. Extensions and HTTP callers cannot assert freshness. */
export interface ContextSources {
  /** Host-only reader. Never serialized into model context or exposed as a tool. */
  finalFile?: (
    href: string,
    signal: AbortSignal,
    seen: ReadonlySet<string>,
    aliasesOnly: boolean,
    changedDuring: import('./output-files').FileChangeWindow,
    maxBytes: number,
  ) => Promise<
    | {
        path: string;
        absolute: string;
        objectKey: string;
        linkPath: string;
        /** Omitted for an alias of a snapshot already read in this batch. */
        bytes?: Uint8Array;
        external?: boolean;
        guard: import('./output-files').FinalFileGuard;
      }
    | undefined
  >;
  /** Kite business sessions keep the system projection of their first model request. */
  readonly freezeSessionSystem?: true;
  /** Discovery alone never changes the active set. */
  discoverInstructions?(
    request: SourceRequest,
    signal: AbortSignal,
  ): Promise<InstructionDiscovery | undefined>;
  /** Host observation only. No execution or permission binding. */
  verifyWorktreeActivity?(
    directory: string,
    created: boolean,
  ): { directory: string; checkoutIdentity: string } | undefined;
  modelEnvironment?(
    activity?: string,
    taskWorktrees?: readonly import('./working-environment').WorktreeActivity[],
    activityCheckoutIdentity?: string,
  ): Promise<import('./working-environment').ModelEnvironment>;
  capture(request: SourceRequest, selection?: ContextSourceSelection): Promise<ContextSource[]>;
  /** Complete requests at one checkpoint. No cross-checkpoint cache or discarded inputs. */
  captureBatch?(
    requests: readonly SourceRequest[],
    selection?: ContextSourceSelection,
  ): Promise<ContextSource[]>;
}

export interface InstructionResume {
  epoch: string;
  files: readonly { id: string; scope: string; digest: string }[];
  targets: readonly { path: string; directory: boolean }[];
}
export interface InstructionSnapshotInput {
  sessionId: string;
  workspaceId: string;
  snapshotKey?: string;
  instructionRun?: {
    id: string;
    epoch: string;
    rootKey: string;
    restore?: InstructionResume['files'];
    directories?: readonly string[];
  };
  initialize?: readonly ContextSource[];
}

export interface ContextSourceSelection {
  instructionResume?: InstructionResume;
  /** The committed receipts selected at the same upper bound as Model history. */
  readonly skillReads: readonly SkillReadSelection[];
  /** A recovered decision may only capture its original set of Skill bodies. */
  readonly skillBodyIds?: ReadonlySet<string>;
  /** Current Run resources whose confirmed reads are still in the business window. */
  readonly skillResourceIds: ReadonlySet<string>;
  /** Trusted dispatch-time observation. Capture only this target's project instructions. */
  readonly workspaceRead?: SourceRequest;
  /** Keep sibling observations out of the sealed decision being checked. */
  readonly instructionIds?: ReadonlySet<string>;
  /** Most recent covered reads first. Their optional full text shares the recent history budget. */
  readonly coveredSkillResources?: Readonly<{ ids: readonly string[]; tokens: number }>;
}

/** A single trusted pure algorithm slot. It describes a recorded Model call; never calls a Provider. */
export interface ContextCompressor {
  readonly id: string;
  readonly version: string;
  readonly windowBudget?: Readonly<{
    /** Opt in to batched reuse of identical historical tool text before summarization. */
    optimizationThresholdTokens?: number;
    usableInputTokens?: number;
    recentHistoryTokens: number;
    summaryReserveTokens?: number;
  }>;
  prepare(input: CompressionInput): Promise<{
    instructions: string;
    snapshot: Json;
    /** Trusted measurement of this frozen input, distinct from Provider usage. */
    measurement?: Omit<
      import('@kite-ai/trajectory').CompressionPresentation,
      'adopted' | 'accounting'
    >;
  } | null>;
  /** Trusted actual-output reduction/window check; no Provider call. */
  validateSummary?(input: CompressionInput & { readonly summary: string }): Promise<boolean>;
  /** Optional additive report. It cannot override a rejecting legacy validator. */
  validateSummaryReport?(input: CompressionInput & { readonly summary: string }): Promise<{
    accepted: boolean;
    accounting?: import('@kite-ai/trajectory').CompressionAccounting;
  }>;
  /** Explicit opt-in automatic trigger. Absence means manual only. */
  shouldCompress?(input: CompressionInput): Promise<boolean>;
  /** Trusted model-window preflight for restoring complete selected history; no Provider call. */
  validateExpanded?(input: CompressionInput): Promise<boolean>;
}
export interface CompressionInput {
  readonly command: Readonly<import('./storage/types').CommandRecord>;
  readonly run: Readonly<import('./storage/types').RunRecord>;
  readonly session: Readonly<import('./storage/types').SessionRecord>;
  readonly messages: readonly import('@kite-ai/ai').ModelMessage[];
  /** Includes exact retained user/parent task inputs and current Run's brief Skill receipts.
   * Account for these in the replacement context. Retention is context, not new work or authorization. */
  readonly retainedMessages?: readonly import('@kite-ai/ai').ModelMessage[];
  /** Frozen replacement without the summary, when using a bounded history window. */
  readonly replacementMessages?: readonly import('@kite-ai/ai').ModelMessage[];
  /** The provider rejected the original decision before producing a response. */
  readonly recoveringOverflow?: true;
  /** During actual-output validation: exact neutral summary text later projected into context. */
  readonly renderedSummary?: string;
  readonly modelId?: string;
  readonly tools?: readonly import('@kite-ai/ai').ModelTool[];
  /** Shared by fixed, summary and replacement estimates. Never included in the published snapshot. */
  readonly calibration?: import('./context-calibration/estimate').Calibration;
  /** Only for the automatic threshold. Never counted in measured usage or displayed occupancy. */
  readonly automaticSafetyTokens?: number;
  readonly tokenProjection?: import('./context-estimate').ContextTokenProjection;
  readonly tokenBaseline?: import('./context-estimate').ContextTokenBaseline;
  readonly measuredOutputs?: ReadonlyMap<string, number>;
  readonly sources: readonly ContextSource[];
  readonly trigger: 'manual' | 'automatic';
  readonly focus: string | null;
  readonly signal: AbortSignal;
}
export function sealCompressor(
  value: ContextCompressor | undefined,
): ContextCompressor | undefined {
  if (!value) return undefined;
  if (
    !value.id ||
    value.id.length > 128 ||
    !value.version ||
    value.version.length > 128 ||
    typeof value.prepare !== 'function'
  )
    throw new AgentError('compression_configuration_invalid');
  return Object.freeze({
    id: value.id,
    version: value.version,
    ...(value.windowBudget ? { windowBudget: Object.freeze({ ...value.windowBudget }) } : {}),
    prepare: value.prepare.bind(value),
    ...(value.validateSummary ? { validateSummary: value.validateSummary.bind(value) } : {}),
    ...(value.validateSummaryReport
      ? { validateSummaryReport: value.validateSummaryReport.bind(value) }
      : {}),
    ...(value.validateExpanded ? { validateExpanded: value.validateExpanded.bind(value) } : {}),
    ...(value.shouldCompress ? { shouldCompress: value.shouldCompress.bind(value) } : {}),
  });
}
