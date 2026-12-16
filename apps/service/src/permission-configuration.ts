import { createHash } from 'node:crypto';
import { unescape as decodeQuery } from 'node:querystring';
import { isDeepStrictEqual } from 'node:util';
import {
  type AfterTurnPolicy,
  AgentError,
  type AgentRuntime,
  createToolBehaviorRegistry,
  type RunConfiguration,
  type RuntimeOptions,
} from '@kite-ai/agent';
import type { ModelConfiguration } from '@kite-ai/agent/config';
import type { AuthorizationRequest, Extension, Json, Permissions } from '@kite-ai/agent/extensions';
import { imageGenerationExtensionId, imageGenerationToolId } from '@kite-ai/agent/files';
import { mcpModelInputHint } from '@kite-ai/agent/mcp';
import {
  builtinCapability,
  type CapabilityDescription,
  type CapabilityIdentity,
  createBusinessPermissionPolicy,
  createDefaultAfterTurnPolicy,
  createPermissionCheckContextReader,
  createPermissionPolicy,
  intersectPermissionPolicies,
  type PermissionPolicyOptions,
  type PermissionPolicySnapshot,
  shellRiskReviewContractDigest,
} from '@kite-ai/agent/permissions';
import type { createShellConfiguration } from '@kite-ai/agent/permissions/shell';
import type { createPlanningValidation } from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { createSessionTitleExtension } from '@kite-ai/agent/session-title';
import { createShellToolBehaviors } from '@kite-ai/agent/shell';
import { createDefaultTaskRequestClassifier } from '@kite-ai/agent/task';
import { webSearchExtensionId, webSearchToolId } from '@kite-ai/agent/tools/web-search';
import type { createBrowserConfiguration } from './browser-configuration';
import type { ChildRole } from './child-configuration';
import type { createDefaultFileCheckpointConfiguration } from './file-checkpoint-configuration';
import type { createMcpConfiguration } from './mcp-configuration';
import type { createMcpManagement } from './mcp-management';
import type { createMcpSourceConfiguration } from './mcp-source-configuration';
import { mcpToolPermissionDescription } from './mcp-tool-permissions';
import { isSupportedModelProvider } from './model-providers';
import { createPermissionManagement, type PermissionManagementPort } from './permission-management';
import {
  readBoundPlanningSuccessor,
  readLatestApprovedPlan,
  readPlanningPermissionState,
} from './planning-configuration';
import {
  executionRootUnavailable,
  isUnavailableExecutionRoot,
  resolveSessionExecutionRoot,
} from './session-execution-root';
import type { createTaskConfiguration } from './task-configuration';
import type { createWebFetchConfiguration } from './web-fetch-configuration';
import { webSearchTestActionId, webSearchTestExtensionId } from './web-search-test';

type McpSources = ReturnType<typeof createMcpSourceConfiguration>;
type SelectedSources =
  | ReturnType<McpSources['select']>
  | ReturnType<McpSources['unboundSelection']>
  | Awaited<ReturnType<McpSources['deriveChildSelection']>>;
type ResolveInput = Parameters<NonNullable<RuntimeOptions['resolveRunConfiguration']>>[0];

// Keep recognizable credentials out of both the search provider and the review model.
// This is a local heuristic, not a general classifier for private data.
function webAutoDecision(request: AuthorizationRequest): Partial<CapabilityDescription> {
  const input = request.input;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { requiresApproval: true };
  const search = request.definitionId === webSearchToolId;
  const values = search ? [input.query] : Array.isArray(input.urls) ? input.urls : [input.url];
  for (const value of values) {
    if (typeof value !== 'string') return { requiresApproval: true };
    // Decode valid escapes even when a query also contains a literal percent sign.
    const text = decodeQuery(value);
    if (
      /(?:api[_-]?key|password|passwd|secret|token|signature|authorization|cookie)["']?\s*[:=]\s*\S/i.test(
        text,
      ) ||
      /\bbearer\s+[\w.-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----/i.test(text) ||
      /\b(?:sk-|ghp_|github_pat_)[\w-]{16,}|https?:\/\/[^/\s?#]+@/i.test(text)
    )
      return { requiresApproval: true };
    if (
      search &&
      /\x60\x60\x60|(?:^|\n)\s*(?:import |export |def |class |function |const |private )[^\n]+\n|公司机密|仅限内部|confidential\s*:/i.test(
        text,
      )
    )
      return {};
  }
  return { autoReview: 'none' };
}

export function directoryIndependentTool(id: string) {
  return [
    'ask_user',
    'visualize',
    'files.read',
    'files.view_images',
    'web_fetch',
    webSearchToolId,
    imageGenerationToolId,
  ].includes(id);
}

type NativeSearchScope = {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
  workspaceId: string;
};

/** A provider's internal search cannot stop for a per-query approval or invoke a host checker. */
export async function readNativeSearchPermission(
  input: NativeSearchScope,
  host: {
    runtime?: Pick<AgentRuntime, 'getSession'>;
    management?: Pick<PermissionManagementPort, 'readMode' | 'readTrust'>;
    externalAuthority: boolean;
  },
): Promise<boolean> {
  if (!host.runtime || !host.management || host.externalAuthority) return false;
  try {
    const session = await host.runtime.getSession(input.sessionId);
    if (!session || session.deletedAt !== null || session.workspaceId !== input.workspaceId)
      return false;
    const [mode, trust] = await Promise.all([
      host.management.readMode(input),
      host.management.readTrust(input),
    ]);
    return (
      mode.mode === 'full' &&
      mode.scopeSessionId === session.rootSessionId &&
      mode.sessionId === input.sessionId &&
      mode.storeId === input.expectedStoreId &&
      trust.storeId === input.expectedStoreId &&
      trust.workspaceId === input.workspaceId &&
      trust.status === 'trusted' &&
      trust.trusted
    );
  } catch {
    return false;
  }
}

export function defaultAutoReviewContract(
  value: Json | undefined,
  digest: Json | undefined,
): 'shell_risk' | undefined {
  if (value === null && digest === undefined) return undefined;
  if (value === undefined && digest === undefined) return undefined;
  if (value !== 'shell_risk' || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new AgentError('recovery_configuration_unavailable');
  if (digest !== shellRiskReviewContractDigest)
    throw new AgentError('recovery_configuration_changed');
  return value;
}
/** Only the original Runtime parent binding selects the child's review contract. */
export function parentAutoReviewContract(configuration: Json | undefined): 'shell_risk' | null {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))
    return null;
  let snapshot = configuration.snapshot;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  // A child carrier wraps the same Service snapshot in its frozen role envelope.
  if (typeof snapshot.roleId === 'string' && typeof snapshot.roleVersion === 'string') {
    snapshot = snapshot.configuration;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
      throw new AgentError('child_configuration_unavailable');
  }
  return (
    defaultAutoReviewContract(snapshot.defaultAutoReview, snapshot.defaultAutoReviewDigest) ?? null
  );
}
/** Service composition of existing Agent policies; Runtime and current controls keep their original owners. */
export function createDefaultPermissionConfiguration(options: {
  profile: ProfileSelection;
  authority: {
    permissions?: RuntimeOptions['permissions'];
    permissionPolicy?: Pick<PermissionPolicyOptions, 'readPolicy'>;
  };
  externalPermissionAuthority: boolean;
  afterTurn?: AfterTurnPolicy;
  nativeShellRead: boolean;
  webSearchTestExtension?: Extension;
  childRoles: readonly ChildRole[];
  defaultTaskRoles: boolean;
  /** Only the default host reviewer selects the new builtin risk contract. */
  defaultAutoReview?: boolean;
  readRuntime(): AgentRuntime | undefined;
  bindRuntime(runtime: AgentRuntime | undefined): void;
  planning: ReturnType<typeof createPlanningValidation>;
  files: ReturnType<typeof createDefaultFileCheckpointConfiguration>;
  task: Pick<ReturnType<typeof createTaskConfiguration>, 'extension'>;
  browser: ReturnType<typeof createBrowserConfiguration>;
  browserEnabled?: () => boolean;
  mcp: ReturnType<typeof createMcpConfiguration>;
  mcpManagement: ReturnType<typeof createMcpManagement>;
  mcpSources: McpSources;
  authorizeTitle: ReturnType<typeof createSessionTitleExtension>['authorize'];
  readGlobalMcpAdmissionError(request: AuthorizationRequest): Promise<string | null | undefined>;
}) {
  const { authority, childRoles, planning, files, task, browser, mcp, mcpManagement, mcpSources } =
    options;
  const describeDefaultTask = createDefaultTaskRequestClassifier(
    options.defaultTaskRoles ? childRoles : [],
  );
  let managed: PermissionManagementPort | undefined;
  const permissionManagement = (runtime?: AgentRuntime) => {
    const policyRuntime = options.readRuntime();
    if (policyRuntime && runtime !== policyRuntime)
      throw new AgentError('permission_host_already_bound');
    options.bindRuntime(runtime);
    managed = createPermissionManagement({
      runtime,
      profile: options.profile,
      writable: !options.externalPermissionAuthority,
      allowModeChanges: true,
      nativeShellRead: options.nativeShellRead,
    });
    return managed;
  };
  const requiresNativeRead = (entry: CapabilityIdentity) =>
    ['shell.execute', 'shell.launch', 'shell.command'].includes(entry.definitionId);
  async function persistedPolicy(
    request: Parameters<NonNullable<RuntimeOptions['permissions']>['authorize']>[0],
    allowed: readonly CapabilityIdentity[],
    original?: { sessionId: string; expectedStoreId: string; subjectId: string },
    unavailableWorkspace?: 'model-only' | 'independent-tools',
    originalWebPolicy?: PermissionPolicySnapshot,
  ): Promise<PermissionPolicySnapshot> {
    const policyRuntime = options.readRuntime();
    if (!policyRuntime || !managed)
      return { mode: 'auto', workspaceTrust: false, revision: 'unbound-auto-untrusted-1', allowed };
    if (!original) {
      const execution = await policyRuntime.getExecution(request.executionId);
      if (!execution || execution.sessionId !== request.sessionId)
        throw new AgentError('execution_scope_unavailable');
      const command = await policyRuntime.getCommand(execution.originCommandId);
      if (!command || command.originStoreId !== execution.originStoreId)
        throw new AgentError('execution_scope_unavailable');
      original = {
        sessionId: execution.sessionId,
        expectedStoreId: execution.originStoreId,
        subjectId: command.subjectId,
      };
    }
    const selected = await policyRuntime.getSession(original.sessionId);
    if (!selected) throw new AgentError('session_not_found');
    if (unavailableWorkspace) {
      const scope = `workspace:${selected.workspaceId}`;
      const [mode, trust] = await Promise.all([
        managed.readMode(original),
        unavailableWorkspace === 'independent-tools'
          ? policyRuntime.readHostControl({
              expectedStoreId: original.expectedStoreId,
              subjectId: original.subjectId,
              kind: 'workspace.trust',
              scope,
            })
          : undefined,
      ]);
      const saved = trust?.record?.safeRequest;
      // An existing user trust decision can constrain these directory-independent
      // tools. This branch supplies no physical directory proof or file capability.
      const trusted =
        !!saved && typeof saved === 'object' && !Array.isArray(saved) && saved.trusted === true;
      if (originalWebPolicy) {
        const originalReads = originalWebPolicy.controlReads ?? [];
        const root = originalReads.find((entry) => entry.kind === 'session.execution_root');
        const selectedRoot = await policyRuntime.getSessionExecutionRoot({
          sessionId: request.sessionId,
        });
        if (
          root?.scope !== `session:${request.sessionId}` ||
          root.revision !== selectedRoot.epoch ||
          !trusted ||
          !originalWebPolicy.workspaceTrust ||
          !originalReads.some(
            (entry) =>
              entry.kind === 'workspace.trust' &&
              entry.scope === scope &&
              entry.revision === trust?.revision,
          )
        )
          throw new AgentError('permission_control_changed');
        const controlReads = originalReads.map((entry) =>
          entry.kind !== 'permission.mode'
            ? entry
            : {
                ...entry,
                revision: entry.scope === 'user' ? mode.defaultRevision : mode.revision,
              },
        );
        const unchanged =
          originalWebPolicy.mode === mode.mode && isDeepStrictEqual(controlReads, originalReads);
        return {
          ...originalWebPolicy,
          mode: mode.mode,
          controlReads,
          revision: unchanged
            ? originalWebPolicy.revision
            : createHash('sha256')
                .update(JSON.stringify([originalWebPolicy.revision, mode.mode, controlReads]))
                .digest('hex'),
          allowed,
        };
      }
      return {
        mode: mode.mode,
        workspaceTrust: trusted,
        controlReads: [
          {
            kind: 'permission.mode',
            scope: `session:${mode.scopeSessionId}`,
            revision: mode.revision,
          },
          { kind: 'permission.mode', scope: 'user', revision: mode.defaultRevision },
          ...(trust ? [{ kind: 'workspace.trust' as const, scope, revision: trust.revision }] : []),
        ],
        revision: trust
          ? `tools-without-workspace:${mode.scopeSessionId}:${mode.revision}:${mode.defaultRevision}:${trust.revision}`
          : `model-without-workspace:${mode.scopeSessionId}:${mode.revision}:${mode.defaultRevision}`,
        allowed,
      };
    }
    const [mode, trust] = await Promise.all([
      managed.readMode(original),
      managed.readTrust({
        expectedStoreId: original.expectedStoreId,
        subjectId: original.subjectId,
        workspaceId: selected.workspaceId,
      }),
    ]);
    const executionRoot = await resolveSessionExecutionRoot(policyRuntime, {
      sessionId: request.sessionId,
      executionId: request.executionId,
    });
    return {
      mode: mode.mode,
      workspaceTrust: trust.trusted,
      controlReads: [
        {
          kind: 'session.execution_root',
          scope: `session:${request.sessionId}`,
          revision: executionRoot.binding.epoch,
        },
        {
          kind: 'permission.mode',
          scope: `session:${mode.scopeSessionId}`,
          revision: mode.revision,
        },
        { kind: 'permission.mode', scope: 'user', revision: mode.defaultRevision },
        {
          kind: 'workspace.trust',
          scope: `workspace:${selected.workspaceId}`,
          revision: trust.revision,
        },
      ],
      revision: createHash('sha256')
        .update(
          JSON.stringify({
            scope: mode.scopeSessionId,
            modeRevision: mode.revision,
            defaultRevision: mode.defaultRevision,
            trustRevision: trust.revision,
            canonicalIdentity: trust.canonicalIdentity,
            trust: trust.status,
            executionRoot: executionRoot.revision,
          }),
        )
        .digest('hex'),
      allowed: trust.readScopes.some((scope) => scope.kind === 'native_shell_read_pending')
        ? allowed.filter((entry) => !requiresNativeRead(entry))
        : allowed,
    };
  }

  // Injected policy may narrow capabilities/trust, but mode belongs to the live root.
  async function currentPolicy(
    request: Parameters<Permissions['authorize']>[0],
    allowed: readonly CapabilityIdentity[],
    original?: { sessionId: string; expectedStoreId: string; subjectId: string },
    unavailableWorkspace?: 'model-only' | 'independent-tools',
    originalWebPolicy?: PermissionPolicySnapshot,
    rememberWebPolicy?: (policy: PermissionPolicySnapshot) => void,
  ): Promise<PermissionPolicySnapshot> {
    const current = await persistedPolicy(
      request,
      allowed,
      original,
      unavailableWorkspace,
      originalWebPolicy,
    );
    rememberWebPolicy?.(current);
    if (!authority.permissionPolicy || authority.permissions) return current;
    const injected = await authority.permissionPolicy.readPolicy(request);
    return {
      ...injected,
      allowed: injected.allowed.filter(
        (entry) =>
          !requiresNativeRead(entry) ||
          current.allowed.some(
            (candidate) =>
              candidate.kind === entry.kind &&
              candidate.definitionId === entry.definitionId &&
              candidate.definitionVersion === entry.definitionVersion,
          ),
      ),
      mode: current.mode,
      workspaceTrust: current.workspaceTrust && injected.workspaceTrust,
      revision: createHash('sha256')
        .update(JSON.stringify([current.revision, injected.revision]))
        .digest('hex'),
      controlReads: current.controlReads,
    };
  }

  const withInjectedCeiling = (current: Permissions): Permissions =>
    intersectPermissionPolicies(current, authority.permissions);
  const childCapability = (role: ChildRole): CapabilityDescription => ({
    kind: 'job',
    definitionId: `agent/${role.id}`,
    definitionVersion: role.version,
    revision: `trusted-child:${role.id}:${role.version}`,
    effects: ['unknown'],
    hardAllowed: true,
    safeRead: false,
  });
  const modelCapability = (modelId: string): CapabilityDescription => ({
    kind: 'model',
    definitionId: modelId,
    definitionVersion: '1',
    revision: 'compatible-model-1',
    effects: ['network'],
    hardAllowed: true,
    safeRead: false,
  });
  const globalCapabilities = new Map<string, CapabilityDescription>();
  const testExtension = options.webSearchTestExtension;
  const searchTestId = `${webSearchTestExtensionId}/${webSearchTestActionId}`;
  if (
    testExtension?.id === webSearchTestExtensionId &&
    testExtension.version === '1' &&
    testExtension.actions?.some(
      (action) => action.id === webSearchTestActionId && action.version === '1',
    )
  ) {
    globalCapabilities.set(JSON.stringify(['job', searchTestId, '1']), {
      kind: 'job',
      definitionId: searchTestId,
      definitionVersion: '1',
      revision: 'web-search-test-1',
      hardAllowed: true,
      ...builtinCapability(
        testExtension.id,
        webSearchTestActionId,
        'action',
        planning.extension.id,
        '1',
      ),
    });
  }
  for (const role of childRoles) {
    globalCapabilities.set(
      JSON.stringify(['job', `agent/${role.id}`, role.version]),
      childCapability(role),
    );
    // A runless parent has no Run model to inherit. The child resolver must still
    // establish this exact trusted role binding before any child Model can run.
    if (role.modelId)
      globalCapabilities.set(
        JSON.stringify(['model', role.modelId, '1']),
        modelCapability(role.modelId),
      );
  }
  for (const extension of [planning.extension, files.extension])
    for (const action of extension.actions ?? []) {
      const definitionId = `${extension.id}/${action.id}`;
      const capability = builtinCapability(
        extension.id,
        action.id,
        'action',
        planning.extension.id,
        action.version,
      );
      globalCapabilities.set(JSON.stringify(['job', definitionId, action.version]), {
        kind: 'job',
        definitionId,
        definitionVersion: action.version,
        revision: `${extension.id}:${extension.version}:${action.version}`,
        ...capability,
        hardAllowed: true,
      });
    }
  for (const capability of browser.capabilities)
    if (capability.kind === 'job')
      globalCapabilities.set(
        JSON.stringify([capability.kind, capability.definitionId, capability.definitionVersion]),
        capability,
      );
  // Only this actual host-created Files Job participates in global policy. It is
  // absent from model Runs, and its dynamic descriptor requires the Store proof.
  const outputCollector = files.extension.jobs?.find(
    (job) => job.id === 'builtin.files/collect' && job.version === '1',
  );
  const outputCollectorKey = outputCollector
    ? JSON.stringify(['job', outputCollector.id, outputCollector.version])
    : null;
  if (outputCollector && outputCollectorKey)
    globalCapabilities.set(outputCollectorKey, {
      kind: 'job',
      definitionId: outputCollector.id,
      definitionVersion: outputCollector.version,
      revision: `${files.extension.id}:${files.extension.version}:${outputCollector.version}`,
      effects: ['read', 'record_write'],
      hardAllowed: true,
      safeRead: false,
    });
  const globalDefaultPolicy = createPermissionPolicy({
    readPolicy: (request) =>
      currentPolicy(
        request,
        [
          ...globalCapabilities.values(),
          ...mcp.listCapabilities(),
          ...mcpManagement.listCapabilities(),
          ...mcpSources.listCapabilities(),
        ].map(({ kind, definitionId, definitionVersion }) => ({
          kind,
          definitionId,
          definitionVersion,
        })),
      ),
    describeCapability: async (request) => {
      if (
        outputCollectorKey &&
        JSON.stringify([request.kind, request.definitionId, request.definitionVersion]) ===
          outputCollectorKey
      ) {
        const proof = await options.readRuntime()?.getOutputCollectorAuthorization(request);
        if (!proof) return null;
        // Private Artifact persistence and cleanup of this exact owned staging
        // directory are host record maintenance, never arbitrary file writes.
        return {
          ...globalCapabilities.get(outputCollectorKey)!,
          revision: proof.revision,
          internalRecordOnly: true,
        };
      }
      const description = globalCapabilities.get(
        JSON.stringify([request.kind, request.definitionId, request.definitionVersion]),
      );
      return (
        (description &&
        options.defaultAutoReview &&
        request.runId === null &&
        description.definitionId !== searchTestId
          ? { ...description, autoReview: 'none' as const }
          : description) ??
        mcp.describe(request) ??
        mcpSources.describe(request) ??
        mcpManagement.describe(request)
      );
    },
  });
  const globalPermissions = withInjectedCeiling(globalDefaultPolicy);
  const afterTurn =
    options.afterTurn ??
    createDefaultAfterTurnPolicy({
      roles: childRoles,
      async readCurrent(input) {
        input.signal.throwIfAborted();
        // Opaque permissions take precedence over permissionPolicy in currentPolicy.
        // An ignored reader cannot establish the current authority for an idle wake.
        if (authority.permissions)
          return { workspaceTrust: false, revision: 'after-turn-current-policy-unavailable-1' };
        const current = await currentPolicy(
          {
            kind: 'tool',
            sessionId: input.session.id,
            runId: input.run.id,
            executionId: input.execution.id,
            definitionId: input.execution.definitionId,
            definitionVersion: input.execution.definitionVersion,
            input: input.execution.input,
            signal: input.signal,
          },
          [],
          {
            sessionId: input.session.id,
            expectedStoreId: input.run.originStoreId,
            subjectId: input.command.subjectId,
          },
        );
        return {
          workspaceTrust: current.workspaceTrust,
          revision: createHash('sha256')
            .update(
              JSON.stringify({
                mode: current.mode,
                trust: current.workspaceTrust,
                revision: current.revision,
                allowed: current.allowed,
                controlReads: current.controlReads ?? null,
              }),
            )
            .digest('hex'),
          controlReads: current.controlReads,
        };
      },
    });
  function forRun(input: {
    command: ResolveInput['command'];
    modelId: string;
    models?: readonly ModelConfiguration[];
    extensions: readonly Extension[];
    toolIds: readonly string[];
    shell: Awaited<ReturnType<typeof createShellConfiguration>>;
    shellForRequest?: (
      request: AuthorizationRequest,
    ) => Promise<Awaited<ReturnType<typeof createShellConfiguration>>>;
    web: ReturnType<typeof createWebFetchConfiguration>;
    selectedMcp: ReturnType<ReturnType<typeof createMcpConfiguration>['select']>;
    selectedSources: SelectedSources;
    requirePlan: boolean;
    interactivePlan: boolean;
    revisionOnly: boolean;
    readOnlyDefinitions: readonly (CapabilityIdentity & { kind: 'tool' })[];
    recoveryRunIdentity?: { runId: string; sessionId: string };
    /** Frozen per-Run default; absence preserves legacy/custom review semantics. */
    defaultAutoReview?: 'shell_risk';
    /** Actual host-owned objects, never extension names or model-provided metadata. */
    trustedExtensions?: readonly Extension[];
    /** Narrow action guard for the mixed read/write Git Worktree tool. */
    readOnlyTask?: boolean;
    workspaceUnavailable?: () => boolean;
  }): Pick<RunConfiguration, 'permissions' | 'initializeRequirements' | 'toolBehaviors'> {
    const {
      command,
      modelId,
      models,
      extensions: runExtensions,
      toolIds,
      shell,
      web,
      selectedMcp,
      selectedSources,
      requirePlan,
      readOnlyDefinitions,
      recoveryRunIdentity,
      defaultAutoReview,
      trustedExtensions,
    } = input;
    const verifiedWebPolicy = new Map<string, PermissionPolicySnapshot>();
    const ownsWebTool = (request: AuthorizationRequest) =>
      request.kind === 'tool' &&
      request.definitionVersion === '1' &&
      runExtensions.some(
        (extension) =>
          extension.version === '1' &&
          ((extension.id === web.extension.id && request.definitionId === 'web_fetch') ||
            (extension.id === webSearchExtensionId && request.definitionId === webSearchToolId)) &&
          extension.tools?.some((tool) => tool.id === request.definitionId && tool.version === '1'),
      );
    const toolBehaviorRegistry = createToolBehaviorRegistry({
      extensions: runExtensions,
      behaviors: [
        ...createShellToolBehaviors({
          ...shell,
          enableReview: defaultAutoReview !== undefined,
          commandPrefix: async (request) =>
            ((await input.shellForRequest?.(request)) ?? shell).commandPrefix(request),
          commandDigest: async (request) =>
            ((await input.shellForRequest?.(request)) ?? shell).commandDigest(request),
          prepareRiskReview: async (request) =>
            ((await input.shellForRequest?.(request)) ?? shell).prepareRiskReview(request),
        }),
        ...runExtensions
          .filter((extension) => extension.id === web.extension.id)
          .flatMap(web.toolBehaviorsFor),
        ...files.toolBehaviors.flatMap((behavior) => {
          if (behavior.capability.kind !== 'tool') return [];
          if (
            behavior.capability.definitionId === 'files.read' ||
            (toolIds.includes('files.write') && toolIds.includes('files.edit'))
          )
            return [behavior];
          if (behavior.capability.definitionId === 'files.edit' && behavior.fileEditBatchTarget) {
            // Batch preparation is independent of the optional edit+write reusable scope.
            const { grantOffers: _scopeNotSelected, ...batchOnly } = behavior;
            return [batchOnly];
          }
          return [];
        }),
      ].filter(
        (behavior) =>
          behavior.capability.kind !== 'tool' || toolIds.includes(behavior.capability.definitionId),
      ),
    });
    const shellRegistries = new WeakMap<typeof shell, typeof toolBehaviorRegistry>();
    shellRegistries.set(shell, toolBehaviorRegistry);
    const shellBehavior = async (request: AuthorizationRequest) => {
      const selected = (await input.shellForRequest?.(request)) ?? shell;
      let registry = shellRegistries.get(selected);
      if (!registry) {
        registry = createToolBehaviorRegistry({
          extensions: selected.extensions,
          behaviors: createShellToolBehaviors({
            ...selected,
            enableReview: defaultAutoReview !== undefined,
          }),
        });
        shellRegistries.set(selected, registry);
      }
      return registry.get(request);
    };
    type DescriptionView = 'ordinary' | 'planning';
    type RefineCapability = (
      request: AuthorizationRequest,
      view: DescriptionView,
      policy?: Readonly<PermissionPolicySnapshot>,
    ) =>
      | Partial<CapabilityDescription>
      | null
      | undefined
      | Promise<Partial<CapabilityDescription> | null | undefined>;
    const actual = new Map<
      string,
      { description: CapabilityDescription; refine?: RefineCapability }
    >();
    const key = (kind: string, id: string, version: string) => JSON.stringify([kind, id, version]);
    const register = (description: CapabilityDescription, refine?: RefineCapability) =>
      actual.set(key(description.kind, description.definitionId, description.definitionVersion), {
        description,
        refine,
      });
    const refineShell: RefineCapability = async (request, _view, policy) =>
      ((await input.shellForRequest?.(request)) ?? shell).describeRequest(request, policy);
    const refineTask: RefineCapability = (request, view) =>
      view === 'ordinary' ? describeDefaultTask(request) : undefined;
    const describeRegistered = async (
      request: AuthorizationRequest,
      view: DescriptionView,
      policy?: Readonly<PermissionPolicySnapshot>,
    ): Promise<CapabilityDescription | null> => {
      if (
        input.workspaceUnavailable?.() &&
        !(request.kind === 'model'
          ? request.definitionId === modelId
          : request.kind === 'tool' &&
            toolIds.includes(request.definitionId) &&
            directoryIndependentTool(request.definitionId))
      )
        return null;
      const entry = actual.get(key(request.kind, request.definitionId, request.definitionVersion));
      if (request.kind === 'model') return entry?.description ?? null;
      if (!entry) {
        if (input.workspaceUnavailable?.()) return null;
        const mcpDescription = mcpSources.describe(request) ?? selectedMcp.describe(request);
        return mcpDescription ? mcpToolPermissionDescription(mcpDescription) : null;
      }
      const refinement = await entry.refine?.(request, view, policy);
      const { kind, definitionId, definitionVersion, ...facts } = refinement ?? {};
      if (
        (kind !== undefined && kind !== entry.description.kind) ||
        (definitionId !== undefined && definitionId !== entry.description.definitionId) ||
        (definitionVersion !== undefined &&
          definitionVersion !== entry.description.definitionVersion)
      )
        throw new AgentError('capability_metadata_invalid');
      const registeredDescription = { ...entry.description, ...facts };
      const mcpOwned = runExtensions.some(
        (extension) =>
          (extension === mcp.extension || extension === mcpSources.extension) &&
          extension.tools?.some(
            (tool) =>
              tool.id === request.definitionId && tool.version === request.definitionVersion,
          ),
      );
      const description = mcpOwned
        ? mcpToolPermissionDescription(registeredDescription)
        : registeredDescription;
      const behavior =
        entry.refine === refineShell
          ? await shellBehavior(request)
          : toolBehaviorRegistry.get(request);
      // Planning's metadata-only read has no candidate consumer. Real policy reads
      // retain candidates even when that policy already allows the operation.
      const grantOffers =
        policy !== undefined &&
        behavior?.grantOffers &&
        description.hardAllowed &&
        !description.requiresApproval &&
        !description.safeRead &&
        !(behavior.autoReview === 'none' && policy?.mode === 'auto')
          ? await behavior.grantOffers(request, policy.mode)
          : undefined;
      return {
        ...description,
        ...(behavior
          ? {
              grantBehavior: {
                contractRef: behavior.contractRef,
                configurationDigest: behavior.configurationDigest,
              },
            }
          : {}),
        ...(behavior?.prepareReview
          ? {
              reviewBehavior: {
                capability: { ...behavior.capability },
                contractRef: behavior.contractRef,
                configurationDigest: behavior.configurationDigest,
              },
            }
          : {}),
        ...(behavior?.grantSatisfiesDefaultCheck
          ? { grantSatisfiesDefaultCheck: true as const }
          : {}),
        ...(grantOffers?.length ? { grantOffers } : {}),
      };
    };
    const modelDescription = modelCapability(modelId);
    register(modelDescription);
    // Only the exact trusted carrier and its valid Model binding join this Run's policy.
    for (const role of childRoles) {
      register(
        {
          ...childCapability(role),
          ...(defaultAutoReview ? { autoReview: 'none' as const } : {}),
        },
        refineTask,
      );
      const candidate = models?.find((entry) => entry.id === role.modelId);
      if (
        candidate &&
        candidate.enabled !== false &&
        isSupportedModelProvider(candidate.provider) &&
        candidate.baseURL &&
        candidate.model
      )
        register({
          ...modelDescription,
          definitionId: candidate.id,
        });
    }
    for (const extension of runExtensions) {
      // Ownership is captured from the actual registration, never a request name.
      const shellOwned = shell.extensions.includes(extension);
      const trusted = trustedExtensions?.includes(extension) === true;
      const autoReview = (
        kind: CapabilityIdentity['kind'],
        definitionId: string,
        definitionVersion: string,
      ): Pick<CapabilityDescription, 'autoReview' | 'autoTimeoutScope'> => {
        if (!trusted) return {};
        // The Files descriptor can exempt a verified workspace mutation. Calls
        // still requiring the default reviewer stop on technical failure.
        if (
          extension === files.extension &&
          kind === 'tool' &&
          ['files.read', 'files.write', 'files.edit'].includes(definitionId)
        )
          return { autoTimeoutScope: 'stop' };
        // Searches that still need review use the original fail-closed timeout policy.
        if (
          ((extension.id === webSearchExtensionId && definitionId === webSearchToolId) ||
            (extension.id === imageGenerationExtensionId &&
              definitionId === imageGenerationToolId)) &&
          extension.version === '1' &&
          kind === 'tool' &&
          definitionVersion === '1'
        )
          return { autoTimeoutScope: 'stop' };
        if (!defaultAutoReview) return {};
        const behavior = toolBehaviorRegistry.get({ kind, definitionId, definitionVersion });
        if (behavior?.autoReview) return { autoReview: behavior.autoReview };
        return !shellOwned ? { autoReview: 'none' } : {};
      };
      const refine: RefineCapability | undefined = shellOwned
        ? refineShell
        : extension === files.extension
          ? async (request, _view, policy) => {
              if (input.workspaceUnavailable?.()) {
                const attachment = await files.describeSavedAttachment(request);
                return attachment &&
                  request.definitionId === 'files.read' &&
                  policy?.mode === 'auto'
                  ? { ...attachment, safeRead: false }
                  : attachment;
              }
              const scoped = await files.describeRequest(request, policy);
              if (scoped) return scoped;
              if (
                trusted &&
                defaultAutoReview &&
                policy?.mode === 'auto' &&
                policy.workspaceTrust &&
                (await files.isOrdinaryWorkspaceMutation(request))
              )
                return { autoReview: 'none' };
              return null;
            }
          : extension === task.extension
            ? refineTask
            : undefined;
      for (const tool of extension.tools ?? []) {
        if (!toolIds.includes(tool.id)) continue;
        const defaultWebTool =
          trusted &&
          defaultAutoReview &&
          extension.version === '1' &&
          tool.version === '1' &&
          ((extension.id === webSearchExtensionId && tool.id === webSearchToolId) ||
            (extension.id === web.extension.id && tool.id === 'web_fetch'));
        const hostCapability =
          extension.id === web.extension.id
            ? web.capabilities.find(
                (capability) =>
                  capability.kind === 'tool' &&
                  capability.definitionId === tool.id &&
                  capability.definitionVersion === tool.version,
              )
            : extension.id === browser.extension.id
              ? browser.capabilities.find(
                  (capability) =>
                    capability.kind === 'tool' &&
                    capability.definitionId === tool.id &&
                    capability.definitionVersion === tool.version,
                )
              : undefined;
        register(
          {
            ...(hostCapability ?? {
              kind: 'tool',
              definitionId: tool.id,
              definitionVersion: tool.version,
              revision: `${extension.id}:${extension.version}:${tool.version}`,
              hardAllowed: true,
              ...builtinCapability(
                extension.id,
                tool.id,
                'tool',
                planning.extension.id,
                tool.version,
              ),
            }),
            ...autoReview('tool', tool.id, tool.version),
          },
          defaultWebTool
            ? (request, _view, policy) =>
                policy?.mode === 'auto' ? webAutoDecision(request) : null
            : refine,
        );
      }
      for (const job of extension.jobs ?? []) {
        if (extension === files.extension && job === outputCollector) continue;
        const capability = builtinCapability(
          extension.id,
          job.id,
          'job',
          planning.extension.id,
          job.version,
        );
        const hostCapability =
          extension.id === browser.extension.id
            ? browser.capabilities.find(
                (description) =>
                  description.kind === 'job' &&
                  description.definitionId === job.id &&
                  description.definitionVersion === job.version,
              )
            : undefined;
        register(
          {
            ...(hostCapability ?? {
              kind: 'job',
              definitionId: job.id,
              definitionVersion: job.version,
              revision: `${extension.id}:${extension.version}:${job.version}`,
              effects: capability.effects,
              hardAllowed: true,
              safeRead: capability.safeRead,
            }),
            ...autoReview('job', job.id, job.version),
          },
          refine,
        );
      }
    }
    // The exact file adapter may invoke the selected Planning owner's existing Action.
    // A Run without write_plan retains no new action capability.
    if (!input.revisionOnly && actual.has(key('tool', 'planning.write', '1'))) {
      const action = globalCapabilities.get(key('job', 'builtin.planning/planning.write', '1'));
      if (action)
        register({ ...action, ...(defaultAutoReview ? { autoReview: 'none' as const } : {}) });
    }
    const classifiedPermissions = withInjectedCeiling(
      createPermissionPolicy({
        readCheckContext: createPermissionCheckContextReader({
          readRuntime: () => options.readRuntime() ?? null,
          subjectId: command.subjectId,
          originStoreId: command.originStoreId,
          inspectFileTarget: files.inspectReviewTarget,
          markdown: !!defaultAutoReview,
          async readApprovedPlan(sessionId, signal) {
            const runtime = options.readRuntime();
            if (!runtime) throw new AgentError('planning_run_scope_unavailable');
            return readLatestApprovedPlan(
              runtime,
              planning,
              sessionId,
              command.originStoreId,
              command.subjectId,
              signal,
            );
          },
        }),
        readPolicy: async (request) => {
          const unavailable = input.workspaceUnavailable?.();
          const webTool = ownsWebTool(request);
          const previous = webTool ? verifiedWebPolicy.get(request.executionId) : undefined;
          const allowed = [
            ...[...actual.values()].map((entry) => entry.description),
            ...selectedMcp.listCapabilities(),
            ...mcpSources.listCapabilities(),
          ].map(({ kind, definitionId, definitionVersion }) => ({
            kind,
            definitionId,
            definitionVersion,
          }));
          const original = {
            sessionId: command.sessionId,
            expectedStoreId: command.originStoreId,
            subjectId: command.subjectId,
          };
          if (unavailable)
            return currentPolicy(request, allowed, original, 'independent-tools', previous);
          try {
            return await currentPolicy(
              request,
              allowed,
              original,
              undefined,
              undefined,
              webTool ? (policy) => verifiedWebPolicy.set(request.executionId, policy) : undefined,
            );
          } catch (error) {
            // An answer can arrive before the next Step observation. Confirm the
            // physical absence before reusing the original Web policy read set.
            const runtime = options.readRuntime();
            if (
              !previous ||
              !runtime ||
              (!(error instanceof AgentError && error.code === 'workspace_identity_unavailable') &&
                !isUnavailableExecutionRoot(error))
            )
              throw error;
            const session = await runtime.getSession(request.sessionId);
            const workspace = session && (await runtime.getWorkspace(session.workspaceId));
            if (!workspace) throw error;
            if (
              await executionRootUnavailable(runtime, request.sessionId, workspace.rootUri).catch(
                () => false,
              )
            )
              return currentPolicy(request, allowed, original, 'independent-tools', previous);
            throw error;
          }
        },
        describeCapability: (request, policy) => describeRegistered(request, 'ordinary', policy),
      }),
    );
    let planningRun: { runId: string; sessionId: string } | undefined = recoveryRunIdentity;
    const initializeBusinessRequirements: NonNullable<
      RunConfiguration['initializeRequirements']
    > = (scope) =>
      planning.initializeRequirements(scope, {
        requirePlan,
        readOnlyDefinitions,
        interactivePlan: input.interactivePlan,
        revisionOnly: input.revisionOnly,
      });
    const planningOriginStoreId = command.originStoreId;
    const planningPermissions = createBusinessPermissionPolicy({
      current: classifiedPermissions,
      async gate(request) {
        const runtime = options.readRuntime();
        const identity = planningRun;
        if (!runtime || !identity) throw new AgentError('planning_run_scope_unavailable');
        const state = await readPlanningPermissionState(
          runtime,
          planning,
          request,
          planningOriginStoreId,
          identity,
          input.revisionOnly,
        );
        if (requirePlan && state.status === 'disabled')
          throw new AgentError('planning_run_obligation_unavailable');
        const description = await describeRegistered(request, 'planning');
        return planning.permissionGate({
          request,
          state,
          identity,
          planFileEdit: await files.isPlanFileEdit(request),
          interactiveVisual:
            input.interactivePlan === true &&
            description?.internalRecordOnly === true &&
            description.revision === 'builtin.visualize:1:1',
          capability: description,
        });
      },
    });
    const permissions: RuntimeOptions['permissions'] = {
      toolDispatchOrder: planningPermissions.toolDispatchOrder,
      consumesExecutionConfirmation:
        planningPermissions.consumesExecutionConfirmation?.bind(planningPermissions),
      ...(planningPermissions.reuseRevision
        ? { reuseRevision: planningPermissions.reuseRevision.bind(planningPermissions) }
        : {}),
      async authorize(request) {
        if (
          request.kind === 'tool' &&
          browser.toolIds.includes(request.definitionId) &&
          options.browserEnabled &&
          !options.browserEnabled()
        )
          return {
            allowed: false,
            revision: 'browser-control-disabled',
            reason: 'browser_control_disabled',
          };
        if (input.readOnlyTask) {
          const worktree = shell.worktreeRequest(request);
          if (worktree && worktree.action !== 'list')
            return {
              allowed: false,
              revision: 'builtin.shell:git.worktree:read-only-task:1',
              reason: 'worktree_read_only_task',
            };
        }
        if (
          'assertExecutionScope' in selectedSources &&
          typeof selectedSources.assertExecutionScope === 'function'
        ) {
          try {
            await selectedSources.assertExecutionScope(request);
          } catch {
            return {
              allowed: false,
              revision: 'mcp-child-source-scope-1',
              reason: 'mcp_source_scope_invalid',
            };
          }
        }
        let admissionInput = request.input;
        try {
          admissionInput = await mcpModelInputHint(request, {
            readExecution: async (id) => {
              const runtime = options.readRuntime();
              if (!runtime) throw new AgentError('execution_scope_unavailable');
              return runtime.getExecution(id);
            },
          });
        } catch (error) {
          request.signal.throwIfAborted();
          return {
            allowed: false,
            revision: 'mcp-original-reference-1',
            reason: error instanceof AgentError ? error.code : 'tool_reference_unavailable',
          };
        }
        const error =
          selectedSources.admissionError(request, admissionInput) ??
          selectedMcp.admissionError(request, admissionInput);
        if (error) return { allowed: false, revision: 'mcp-selected-server-1', reason: error };
        // Each policy checks its own catalogue. A delegated execution is still
        // checked against both policies and the original Store-bound task lineage.
        const names = selectedMcp.approvalNames(request, planningRun);
        // Prefix form can identify what to reject, not what to classify or permit.
        // A remote-shaped Tool must still have the original scoped registry fact.
        if (
          request.kind === 'tool' &&
          /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(request.definitionId) &&
          !names
        )
          return {
            allowed: false,
            revision: 'mcp-registered-tool-1',
            reason: 'tool_not_available',
          };
        const decision = await planningPermissions.authorize(request);
        if (!names || !decision.approval) return decision;
        const policyRequest = decision.approval.request;
        if (!policyRequest || typeof policyRequest !== 'object' || Array.isArray(policyRequest))
          return decision;
        return {
          ...decision,
          approval: {
            ...decision.approval,
            request: { ...policyRequest, mcpApprovalNames: names },
          },
        };
      },
    };
    return {
      permissions,
      toolBehaviors: toolBehaviorRegistry.behaviors,
      initializeRequirements: async (
        input: Parameters<NonNullable<RunConfiguration['initializeRequirements']>>[0],
      ) => {
        const policyRuntime = options.readRuntime();
        if (
          ['job.report', 'job.report.continue'].includes(input.command.kind) ||
          (planningRun &&
            planningRun.runId !== input.run.id &&
            typeof (input.command.receipt as { continuationRunId?: unknown }).continuationRunId ===
              'string')
        ) {
          if (!policyRuntime || !planningRun)
            throw new AgentError('planning_run_scope_unavailable');
          await readBoundPlanningSuccessor(
            policyRuntime,
            command.originStoreId,
            planningRun,
            input.run,
            input.command,
          );
          // Store inherited the exact refs at report or same-work human activation.
          return [];
        }
        if (
          planningRun &&
          (planningRun.runId !== input.run.id || planningRun.sessionId !== input.run.sessionId)
        )
          throw new AgentError('planning_run_scope_unavailable');
        planningRun = { runId: input.run.id, sessionId: input.run.sessionId };
        return initializeBusinessRequirements(input);
      },
    };
  }

  return {
    permissionManagement,
    async profileSkillsAllowed(input: Parameters<PermissionManagementPort['readTrust']>[0]) {
      const trust = await managed?.readTrust(input);
      return (
        trust?.trusted === true && trust.readScopes.some((scope) => scope.kind === 'profile_skills')
      );
    },
    nativeSearchAllowed: (scope: NativeSearchScope) =>
      readNativeSearchPermission(scope, {
        runtime: options.readRuntime(),
        management: managed,
        externalAuthority:
          options.externalPermissionAuthority ||
          authority.permissions !== undefined ||
          authority.permissionPolicy !== undefined,
      }),
    afterTurn,
    forRun,
    forModelOnly(modelId: string, workspaceUnavailable = false): Permissions {
      return withInjectedCeiling(
        createPermissionPolicy({
          readPolicy: (request) =>
            currentPolicy(
              request,
              [{ kind: 'model', definitionId: modelId, definitionVersion: '1' }],
              undefined,
              workspaceUnavailable ? 'model-only' : undefined,
            ),
          describeCapability: (request) =>
            request.kind === 'model' &&
            request.definitionId === modelId &&
            request.definitionVersion === '1'
              ? {
                  kind: 'model',
                  definitionId: modelId,
                  definitionVersion: '1',
                  revision: 'selected-model-only-1',
                  effects: ['read'],
                  hardAllowed: true,
                  safeRead: true,
                }
              : null,
        }),
      );
    },
    permissions: {
      toolDispatchOrder: globalPermissions.toolDispatchOrder,
      consumesExecutionConfirmation:
        globalPermissions.consumesExecutionConfirmation?.bind(globalPermissions),
      async authorize(request: AuthorizationRequest) {
        const titleDecision = await options.authorizeTitle(request);
        if (titleDecision) {
          const current = await persistedPolicy(request, []);
          return withInjectedCeiling({
            async authorize() {
              return {
                ...titleDecision,
                controlReads: current.controlReads,
                revision: createHash('sha256')
                  .update(JSON.stringify([titleDecision.revision, current.revision]))
                  .digest('hex'),
              };
            },
          }).authorize(request);
        }
        if (
          request.kind === 'job' &&
          (request.definitionId.startsWith('builtin.mcp/mcp.resources.') ||
            request.definitionId.startsWith('builtin.mcp/mcp.prompts.') ||
            request.definitionId === 'builtin.mcp/mcp.catalogue.refresh' ||
            request.definitionId === 'builtin.mcp/mcp.connect' ||
            request.definitionId === 'mcp.source.connection')
        ) {
          const error = await options.readGlobalMcpAdmissionError(request);
          if (error) return { allowed: false, revision: 'mcp-selected-server-1', reason: error };
        }
        const decision = await globalPermissions.authorize(request);
        return decision;
      },
    },
  };
}
