import { createHash } from 'node:crypto';
import { AgentError, type ContextSource, type RuntimeOptions } from '@kite-ai/agent';
import {
  ConfigurationError,
  createConfigurationSnapshot,
  type createCredentialVault,
  type JsonObject,
  type NamedConfiguration,
} from '@kite-ai/agent/config';
import type { Json, Permissions } from '@kite-ai/agent/extensions';
import type { McpLifecycleOptions } from '@kite-ai/agent/mcp';
import { actionReviewContract, evidenceReviewContract } from '@kite-ai/agent/permissions';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { webFetchBatchLimits } from '@kite-ai/agent/web-fetch';
import type { createWorkspaceAssembly } from '../assembly';
import { defaultAutoReviewContract } from '../permission-configuration';
import { planningSnapshotDigest } from '../planning-configuration';
import { type SearchRoute, savedSearchRoute } from '../web-search-route';

// Bind the two domain policies together. A saved legacy Run and its children
// must never acquire a different review policy on recovery or refresh.
const scopedDomains = ['mcp', 'delegation'] as const;
export const scopedReviewContract = createHash('sha256')
  .update(JSON.stringify([actionReviewContract, scopedDomains, evidenceReviewContract]))
  .digest('hex');
export type ToolReview = boolean | 'scoped';

// Only the public adapter goes to the reviewer. Bind the actual account
// and endpoint locally to the original Run, including on permission refresh.
export function reviewBindings(
  shellReviewer: NonNullable<Permissions['shellReviewer']>,
  toolReview: ToolReview,
  search: SearchRoute,
  imageProvider?: string,
) {
  const reviewDestinations: Record<string, { adapter: string; binding: string }> = {};
  if (search.kind === 'provider')
    reviewDestinations['web.search'] = { adapter: search.adapter, binding: search.bindingDigest };
  if (imageProvider)
    reviewDestinations['image.generate'] = {
      adapter: imageProvider,
      binding: shellReviewer.binding,
    };
  return {
    shellReviewer:
      toolReview === 'scoped'
        ? { ...shellReviewer, evidenceDomains: scopedDomains }
        : shellReviewer,
    toolReview: !!toolReview,
    reviewDestinations,
  };
}

export function savedToolReview(digest: Json | undefined): ToolReview {
  if (digest === scopedReviewContract) return 'scoped';
  if (digest === undefined) return false;
  if (digest !== actionReviewContract) throw new AgentError('recovery_configuration_changed');
  return true;
}

// Existing Runs and their descendants retain the authorization contract at admission.
export function reviewCapabilities(
  enabled: boolean,
  original: boolean,
  snapshot: Record<string, Json> | null,
  recovery:
    | {
        toolReview: ToolReview;
        mcpConnectionReviewHandoff: boolean;
        mcpHumanConnectionReviewHandoff: boolean;
        shellReviewEquivalence: boolean;
        shellReviewWorktree: boolean;
      }
    | undefined,
  inherited?: ToolReview,
) {
  return {
    toolReview:
      enabled &&
      (recovery
        ? recovery.toolReview
        : original
          ? savedToolReview(snapshot?.toolReview)
          : // New runs keep the admitted policy until both error gates pass.
            (inherited ?? true)),
    mcpConnectionReviewHandoff: recovery
      ? recovery.mcpConnectionReviewHandoff
      : !original || snapshot?.mcpConnectionReviewHandoff === true,
    mcpHumanConnectionReviewHandoff: selectMcpHumanConnectionHandoff(
      original,
      snapshot?.mcpHumanConnectionReviewHandoff,
      recovery?.mcpHumanConnectionReviewHandoff,
    ),
    shellReviewEquivalence: recovery
      ? recovery.shellReviewEquivalence
      : !original || snapshot?.shellReviewEquivalence === 1,
    shellReviewWorktree: recovery
      ? recovery.shellReviewWorktree
      : !original || snapshot?.shellReviewWorktree === 1,
  };
}

export function savedBatchFetch(web: Json | undefined) {
  if (!web || typeof web !== 'object' || Array.isArray(web) || !Object.hasOwn(web, 'batch'))
    return false;
  if (planningSnapshotDigest(web.batch!) !== planningSnapshotDigest(webFetchBatchLimits))
    throw new AgentError('recovery_configuration_changed');
  return true;
}

/** New admissions retain the two checks until the installed-client stdio and drift matrix qualifies. */
export function selectMcpHumanConnectionHandoff(
  continuing: boolean,
  saved: Json | undefined,
  recovered?: boolean,
) {
  if (recovered !== undefined) return recovered;
  return continuing && saved === 1;
}

/** Decode the same saved Service binding after each caller verifies its own outer identity. */
export function readServiceRecoverySnapshot(snapshot: Json | undefined) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.version !== 1 ||
    typeof snapshot.digest !== 'string' ||
    !snapshot.configuration ||
    typeof snapshot.configuration !== 'object' ||
    Array.isArray(snapshot.configuration) ||
    createConfigurationSnapshot(snapshot.configuration).digest !== snapshot.digest ||
    !snapshot.authorizationCheckPreset ||
    typeof snapshot.authorizationCheckPreset !== 'object' ||
    Array.isArray(snapshot.authorizationCheckPreset)
  )
    throw new AgentError('recovery_configuration_unavailable');
  const defaultAutoReview = defaultAutoReviewContract(
    snapshot.defaultAutoReview,
    snapshot.defaultAutoReviewDigest,
  );
  if (
    (defaultAutoReview === 'deterministic' || defaultAutoReview === 'dangerous_shell') &&
    (snapshot.authorizationCheckPreset.kind !== 'disabled' ||
      Object.keys(snapshot.authorizationCheckPreset).length !== 1)
  )
    throw new AgentError('recovery_configuration_changed');
  return {
    snapshot,
    recovery: {
      digest: snapshot.digest,
      mcpConnectionReviewHandoff: snapshot.mcpConnectionReviewHandoff === true,
      mcpHumanConnectionReviewHandoff: snapshot.mcpHumanConnectionReviewHandoff === 1,
      shellReviewEquivalence: snapshot.shellReviewEquivalence === 1,
      shellReviewWorktree: snapshot.shellReviewWorktree === 1,
      toolReview: savedToolReview(snapshot.toolReview),
      // Keep configured shape separate from actually exposed capability. An old
      // read-only child may have retained the default row without exposing it.
      legacyReinspectionConfigured:
        Array.isArray(snapshot.configuration.tools) &&
        snapshot.configuration.tools.some(
          (tool) =>
            tool &&
            typeof tool === 'object' &&
            !Array.isArray(tool) &&
            tool.id === 'files.reinspect_images',
        ),
      workspaceUnavailable: snapshot.workspaceUnavailable === true,
      contextTokenModelBindingDigest: snapshot.contextTokenModelBindingDigest,
      authorizationCheckPreset: snapshot.authorizationCheckPreset,
      legacyModelRoles: snapshot.configuration.modelRoles,
      planningSnapshot: snapshot.planning ?? null,
      mcpSourceSnapshot:
        snapshot.mcp && typeof snapshot.mcp === 'object' && !Array.isArray(snapshot.mcp)
          ? (snapshot.mcp.sources ?? null)
          : null,
      searchRoute: savedSearchRoute(snapshot.webSearch) ?? null,
      searchPresent: Object.hasOwn(snapshot, 'webSearch'),
      webSnapshot: snapshot.web ?? null,
      browserSnapshot: snapshot.browser ?? null,
      browserSnapshotPresent: Object.hasOwn(snapshot, 'browser'),
      browserCodeVisible:
        snapshot.modelHiddenToolIds === undefined ||
        (Array.isArray(snapshot.modelHiddenToolIds) &&
          !snapshot.modelHiddenToolIds.includes('browser.execute')),
      agentWaitHidden:
        Array.isArray(snapshot.modelHiddenToolIds) &&
        snapshot.modelHiddenToolIds.includes('task.events'),
      agentCompletionWake:
        snapshot.agentCompletionWake === 'after_parent_turn' ||
        snapshot.agentCompletionWake === 'per_result'
          ? snapshot.agentCompletionWake
          : undefined,
      agentCompletionBatchStatus:
        snapshot.agentCompletionWake === 'after_parent_turn' &&
        snapshot.agentCompletionBatchStatus === true,
      shellSnapshot: snapshot.shell,
      executionRoot: snapshot.executionRoot,
      actualCapabilities: snapshot.actualCapabilities,
      projectSkillBindings: snapshot.projectSkillBindings,
      modelTransportSnapshot: snapshot.modelTransport ?? null,
      ...(Object.hasOwn(snapshot, 'readOnlyTaskSource')
        ? { readOnlyTaskSource: snapshot.readOnlyTaskSource }
        : {}),
      ...(defaultAutoReview
        ? { defaultAutoReview, defaultAutoReviewDigest: snapshot.defaultAutoReviewDigest as string }
        : {}),
    },
  };
}

export function recoverProjectSkillCapabilityFacts(
  assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>>,
  saved: Json | undefined,
  matchesSealedSkill?: (id: string, version: string) => boolean,
) {
  const { snapshotFacts, projectSkillBindings } = assembly;
  if (
    !saved ||
    typeof saved !== 'object' ||
    Array.isArray(saved) ||
    !Array.isArray(saved.skills) ||
    saved.skills.length !== snapshotFacts.skills.length
  )
    return snapshotFacts;
  const mutable = new Set(projectSkillBindings.map(({ id }) => id));
  const { digest: _currentDigest, ...facts } = snapshotFacts;
  const skills = facts.skills.map((entry, index) => {
    const original = (saved.skills as Json[])[index];
    if (
      !mutable.has(entry.id) ||
      !original ||
      typeof original !== 'object' ||
      Array.isArray(original) ||
      original.id !== entry.id ||
      typeof original.version !== 'string' ||
      !/^[a-f0-9]{64}$/.test(original.version) ||
      (matchesSealedSkill && !matchesSealedSkill(entry.id, entry.version))
    )
      return entry;
    return { ...entry, version: original.version };
  });
  const original = { ...facts, skills };
  const exact = {
    ...original,
    digest: createHash('sha256').update(JSON.stringify(original)).digest('hex'),
  };
  return planningSnapshotDigest(exact as unknown as Json) === planningSnapshotDigest(saved)
    ? exact
    : snapshotFacts;
}

const assemblyKeys = ['modelId', 'models', 'tools', 'skills', 'mcp'];
export function readOnlyTaskGuidanceSource(root: string, description?: string): ContextSource {
  const content = [
    'This is a read-only task assignment: do not create, modify, or delete business files, make unauthorized network connections, or disclose task data outside its authorized scope.',
    'Necessary exploration may create temporary scripts and temporary artifacts within the inherited tool permissions, preferably in the private temporary directory. Keep business source, configuration and data unchanged; a temporary-looking name does not establish safety or permission.',
    'Read-only is a task constraint, not a separate approval mode or execution sandbox. You inherit the current parent permission mode and ordinary Shell sandbox; the actual permission checks and host restrictions still apply.',
    'Complete read-only Shell commands, including cat, command chains such as &&, and pipelines may be used when they fit the authorized task and current permissions. Command names or the number of commands do not establish their actual effects. Inspect the complete command, including scripts, substitutions, redirects, hooks, targets, and outgoing data.',
    'Use the actual Tool feedback to distinguish a task restriction, an approval refusal, a sandbox limit, and a technical failure. Do not replay unknown effects or bypass a real refusal. Correct a known unexecuted request only within the original authorized task and the applicable restriction.',
    ...(description ? [`Role assignment: ${description}`] : []),
  ].join('\n');
  return {
    id: 'builtin.task:read-only-assignment',
    kind: 'task_role',
    scope: root,
    role: 'system',
    content,
    digest: createHash('sha256').update(content).digest('hex'),
  };
}
export function frozenReadOnlyTaskSource(root: string, value: Json): ContextSource {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['id', 'kind', 'scope', 'role', 'content', 'digest'].includes(key),
    ) ||
    value.id !== 'builtin.task:read-only-assignment' ||
    value.kind !== 'task_role' ||
    value.scope !== root ||
    value.role !== 'system' ||
    typeof value.content !== 'string' ||
    value.digest !== createHash('sha256').update(value.content).digest('hex')
  )
    throw new AgentError('recovery_configuration_unavailable');
  return structuredClone(value) as unknown as ContextSource;
}
export function assertSelectedToolVersions(
  toolIds: readonly string[],
  configurations: readonly NamedConfiguration[] | undefined,
  registrations: readonly Iterable<{ readonly id: string; readonly version: string }>[],
) {
  const tools = registrations.flatMap((definitions) => [...definitions]);
  for (const selected of configurations ?? []) {
    if (!toolIds.includes(selected.id)) continue;
    const actual = tools.find((tool) => tool.id === selected.id);
    if (
      actual &&
      selected.definitionVersion !== undefined &&
      selected.definitionVersion !== actual.version
    )
      throw new AgentError('tool_definition_version_unavailable');
  }
}
export function explicitConfiguration(value: Json | undefined): JsonObject {
  if (value === undefined) return {};
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'configuration')
  )
    throw new ConfigurationError('invalid_host_configuration');
  const configuration = value.configuration ?? {};
  if (
    !configuration ||
    typeof configuration !== 'object' ||
    Array.isArray(configuration) ||
    Object.keys(configuration).some((key) => !assemblyKeys.includes(key))
  )
    throw new ConfigurationError('invalid_host_configuration');
  const explicit = structuredClone(configuration);
  // Process-wide model IDs cannot supply a selection for an unrelated session.
  delete explicit.modelId;
  return explicit;
}
export function commandSkills(value: Json): readonly string[] | undefined {
  const selection =
    value && typeof value === 'object' && !Array.isArray(value) ? value.selectedSkills : undefined;
  if (selection === undefined) return undefined;
  if (
    !Array.isArray(selection) ||
    selection.length > 256 ||
    selection.some((item) => typeof item !== 'string' || !item.length || item.length > 128)
  )
    throw new AgentError('invalid_skill_selection');
  return Object.freeze([...(selection as string[])]);
}
export type McpHostFactory = (host: {
  readonly profile: ProfileSelection;
  readonly credentialVault: ReturnType<typeof createCredentialVault>;
}) => McpLifecycleOptions;

export type ResolveInput = Parameters<NonNullable<RuntimeOptions['resolveRunConfiguration']>>[0];
