import { createHash } from 'node:crypto';
import { unescape as decodeQuery } from 'node:querystring';
import {
  type AfterTurnPolicy,
  AgentError,
  type AgentRuntime,
  createToolBehaviorRegistry,
  type RunConfiguration,
  type RuntimeOptions,
  type TrustedToolBehavior,
} from '@kite-ai/agent';
import { type ModelConfiguration, mcpCanonical } from '@kite-ai/agent/config';
import type { AuthorizationRequest, Extension, Json, Permissions } from '@kite-ai/agent/extensions';
import { imageGenerationExtensionId, imageGenerationToolId } from '@kite-ai/agent/files';
import { mcpModelInputHint, mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import {
  builtinCapability,
  type CapabilityDescription,
  type CapabilityIdentity,
  createBusinessPermissionPolicy,
  createDefaultAfterTurnPolicy,
  createPermissionPolicy,
  credential,
  intersectPermissionPolicies,
  isBuiltinTaskTool,
  type PermissionPolicyOptions,
  type PermissionPolicySnapshot,
  toolReviewContract,
} from '@kite-ai/agent/permissions';
import {
  type createShellConfiguration,
  parseWorktreeRootRequest,
} from '@kite-ai/agent/permissions/shell';
import type { createPlanningValidation } from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { createSessionTitleExtension } from '@kite-ai/agent/session-title';
import { createShellToolBehaviors } from '@kite-ai/agent/shell';
import { createDefaultTaskRequestClassifier } from '@kite-ai/agent/task';
import { webSearchExtensionId, webSearchToolId } from '@kite-ai/agent/tools/web-search';
import type { createBrowserConfiguration } from './browser-configuration';
import type { ChildRole } from './child-configuration';
import { childExecutionPolicy, childTaskCapability, isTaskCarrier } from './child-permissions';
import type { createDefaultFileCheckpointConfiguration } from './file-checkpoint-configuration';
import type { createMcpConfiguration } from './mcp-configuration';
import type { createMcpManagement } from './mcp-management';
import type { createMcpSourceConfiguration } from './mcp-source-configuration';
import { mcpToolPermissionDescription } from './mcp-tool-permissions';
import { isSupportedModelProvider } from './model-providers';
import { createPermissionManagement, type PermissionManagementPort } from './permission-management';
import { decisionSession, withDecisionRoot } from './permission-observation';
import { readBoundPlanningSuccessor, readPlanningPermissionState } from './planning-configuration';
import { resolveDecisionRoot, resolveSessionExecutionRoot } from './session-execution-root';
import type { createTaskConfiguration } from './task-configuration';
import { routeToolAction } from './tool-action-risk';
import type { createWebFetchConfiguration } from './web-fetch-configuration';
import { webSearchTestActionId, webSearchTestExtensionId } from './web-search-test';

type McpSources = ReturnType<typeof createMcpSourceConfiguration>;
type SelectedSources =
  | ReturnType<McpSources['select']>
  | ReturnType<McpSources['unboundSelection']>
  | Awaited<ReturnType<McpSources['deriveChildSelection']>>;
function connectionOffer(
  serverId: string,
  identity: string,
  legacy?: {
    liveOwnerExecutionId: string;
    task: { rootSessionId: string; rootWorkCommandId: string; rootWorkSeq: string };
  },
) {
  const grant = {
    ruleId: 'builtin.mcp.connection',
    contractId: legacy ? 'builtin.mcp.task-connection' : 'builtin.mcp.session-connection',
    scope: { serverId, identity, ...legacy },
    bindings: [{ kind: 'tool' as const, definitionId: 'mcp.connect', definitionVersion: '1' }],
  };
  return {
    ...grant,
    scopeDigest: createHash('sha256').update(mcpCanonical(grant)).digest('hex'),
    presentation: {
      label: legacy ? '允许后续执行' : '允许连接',
      details: [],
    },
  };
}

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
    if (credential.test(text))
      return { hardAllowed: false, denialReason: 'action_review_private_target' };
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

function isWorktreeExit(request: AuthorizationRequest) {
  return (
    request.kind === 'tool' &&
    request.definitionId === 'git.worktree' &&
    request.definitionVersion === '1' &&
    parseWorktreeRootRequest(request.input)?.action === 'exit'
  );
}

export function directoryIndependentTool(id: string) {
  return [
    'ask_user',
    'visualize',
    'files.read',
    'files.view_images',
    'mcp.result.read',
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
      host.management.readTrust({ ...input, workspaceOnly: true }),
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
  snapshot: Record<string, Json>,
): 'dangerous_shell' | undefined {
  const { defaultAutoReview: value, defaultAutoReviewDigest: digest } = snapshot;
  if (digest === undefined && value === 'dangerous_shell') {
    if (snapshot.toolReview !== toolReviewContract)
      throw new AgentError('recovery_configuration_changed');
    return value;
  }
  if (digest === undefined && value === null && snapshot.toolReview === undefined) return undefined;
  throw new AgentError('recovery_configuration_unavailable');
}
/** Only the original Runtime parent binding selects the child's review contract. */
export function parentAutoReviewContract(
  configuration: Json | undefined,
): 'dangerous_shell' | null {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))
    throw new AgentError('child_configuration_unavailable');
  let snapshot = configuration.snapshot;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new AgentError('child_configuration_unavailable');
  // A child carrier wraps the same Service snapshot in its frozen role envelope.
  if (typeof snapshot.roleId === 'string' && typeof snapshot.roleVersion === 'string') {
    snapshot = snapshot.configuration;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
      throw new AgentError('child_configuration_unavailable');
  }
  return defaultAutoReviewContract(snapshot) ?? null;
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
  webSearchTestExtension?: Extension;
  childRoles: readonly ChildRole[];
  defaultTaskRoles: boolean;
  /** Only the default host selects trusted direct operations. */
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
      clearSiteGrants: browser.clearSiteGrants,
    });
    if (!options.externalPermissionAuthority)
      mcpSources.pluginAuthorization.connections.bindWorkspaceTrust(managed);
    return managed;
  };
  const isShellCapability = (entry: CapabilityIdentity) =>
    ['computer.execute', 'shell.execute', 'shell.launch', 'shell.command'].includes(
      entry.definitionId,
    );
  async function persistedPolicy(
    request: Parameters<NonNullable<RuntimeOptions['permissions']>['authorize']>[0],
    allowed: readonly CapabilityIdentity[],
    original?: { sessionId: string; expectedStoreId: string; subjectId: string },
    unavailableWorkspace?: 'model-only' | 'independent-tools',
  ): Promise<PermissionPolicySnapshot> {
    const policyRuntime = options.readRuntime();
    const inlineScope = original && request.kind === 'model' && request.runId === null;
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
    const selected = await decisionSession(policyRuntime, original.sessionId);
    if (!selected) throw new AgentError('session_not_found');
    // Every decision observes the same mode, trust and session version.
    // Directory-independent effects require no filesystem authority.
    const scope = `workspace:${selected.workspaceId}`;
    const physical = unavailableWorkspace === undefined;
    // Independent reads within this decision only. Drain every reader before
    // releasing the binding and keep the previous error precedence.
    const [modeRead, bindingRead, projectRead] = await Promise.allSettled([
      managed.readMode(original),
      physical
        ? inlineScope
          ? resolveSessionExecutionRoot(policyRuntime, { sessionId: request.sessionId })
          : resolveDecisionRoot(policyRuntime, request)
        : undefined,
      physical || isWorktreeExit(request)
        ? managed.readTrust({
            workspaceOnly: true,
            expectedStoreId: original.expectedStoreId,
            subjectId: original.subjectId,
            workspaceId: selected.workspaceId,
          })
        : undefined,
    ]);
    if (modeRead.status === 'rejected') throw modeRead.reason;
    if (bindingRead.status === 'rejected') throw bindingRead.reason;
    const mode = modeRead.value;
    const binding = bindingRead.value;
    const root =
      binding?.binding ??
      (await policyRuntime.getSessionExecutionRoot({ sessionId: request.sessionId }));
    if (projectRead.status === 'rejected') throw projectRead.reason;
    const project = projectRead.value;
    const saved =
      !project && unavailableWorkspace === 'independent-tools'
        ? await policyRuntime.readHostControl({
            expectedStoreId: original.expectedStoreId,
            subjectId: original.subjectId,
            kind: 'workspace.trust',
            scope,
          })
        : undefined;
    const value = saved?.record?.safeRequest;
    const trusted =
      project?.trusted ??
      (!!value && typeof value === 'object' && !Array.isArray(value) && value.trusted === true);
    const trustRevision = project?.revision ?? saved?.revision;
    const controlReads = [
      {
        kind: 'session.execution_root',
        scope: `session:${request.sessionId}`,
        revision: root.epoch,
      },
      { kind: 'permission.mode', scope: `session:${mode.scopeSessionId}`, revision: mode.revision },
      // A session selection shadows the user default. The local revision also
      // protects the transition back to inheritance at the dispatch transaction.
      ...(mode.revision === '0'
        ? [{ kind: 'permission.mode' as const, scope: 'user', revision: mode.defaultRevision }]
        : []),
      ...(trustRevision !== undefined
        ? [{ kind: 'workspace.trust' as const, scope, revision: trustRevision }]
        : []),
    ] as const;
    return {
      mode: mode.mode,
      workspaceTrust: trusted,
      controlReads,
      allowed,
      revision: createHash('sha256')
        .update(
          JSON.stringify({
            mode: mode.mode,
            controlReads,
            trusted,
            canonicalIdentity: project?.canonicalIdentity,
            executionRoot: binding?.revision,
          }),
        )
        .digest('hex'),
    };
  }

  // Injected policy may narrow capabilities/trust, but mode belongs to the live root.
  async function currentPolicy(
    request: Parameters<Permissions['authorize']>[0],
    allowed: readonly CapabilityIdentity[],
    original?: { sessionId: string; expectedStoreId: string; subjectId: string },
    unavailableWorkspace?: 'model-only' | 'independent-tools',
  ): Promise<PermissionPolicySnapshot> {
    const current = await persistedPolicy(request, allowed, original, unavailableWorkspace);
    if (!authority.permissionPolicy || authority.permissions) return current;
    const injected = await authority.permissionPolicy.readPolicy(request);
    return {
      ...injected,
      allowed: injected.allowed.filter(
        (entry) =>
          !isShellCapability(entry) ||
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
        // This action only registers a host collector after verifying the pending
        // collection and original command. Its child still needs the Store proof.
        ...(extension === files.extension &&
        action.id === 'collect-outputs' &&
        action.version === '1'
          ? { effects: ['record_write'] as const, internalRecordOnly: true as const }
          : {}),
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
      // Browser jobs can also reach the global policy without a current Run binding.
      // The persisted session, not a model-provided role or target, defines root ownership.
      if (description?.revision.startsWith('builtin.browser:')) {
        const session = await options.readRuntime()?.getSession(request.sessionId);
        if (session?.parentSessionId) return childTaskCapability(request, description, false);
      }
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
    mcpConnectionReviewHandoff?: boolean;
    mcpHumanConnectionReviewHandoff?: boolean;
    mcpHttpHandoff?: boolean;
    mcpSessionConnection?: boolean;
    shellReviewEquivalence?: boolean;
    shellReviewer?: Permissions['shellReviewer'];
    reviewDestinations?: Readonly<Record<string, { adapter: string; binding: string }>>;
    defaultAutoReview?: 'dangerous_shell';
    /** Actual host-owned objects, never extension names or model-provided metadata. */
    trustedExtensions?: readonly Extension[];
    /** Host-supplied role boundary, including cold recovery and checkout changes. */
    childTask?: boolean;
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
    const toolReview = defaultAutoReview === 'dangerous_shell';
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
    const mcpConnectionJob =
      input.mcpConnectionReviewHandoff && mcp.extension && toolIds.includes('mcp.connect')
        ? mcp.extension.jobs?.find(
            (job) => job.id === mcpSourceConnectionJobId && job.version === '1',
          )
        : undefined;
    function sameConnectionApproval(facts: Record<string, Json>) {
      const transport = facts.transport;
      if (!transport || typeof transport !== 'object' || Array.isArray(transport)) return false;
      // Origin determines source admission. Once admitted, an exact custom
      // opening has the same effects regardless of where it was declared.
      if (facts.selectionOrigin !== 'user' && facts.selectionOrigin !== 'workspace') return false;
      return transport.kind === 'stdio'
        ? input.mcpHumanConnectionReviewHandoff === true
        : transport.kind === 'http' &&
            input.mcpHttpHandoff === true &&
            (facts.directHttp === true || input.mcpSessionConnection === true);
    }
    async function mcpConnectionReview(request: AuthorizationRequest) {
      if (!mcpConnectionJob || !selectedMcp.connectionIdentity(request)) return;
      if (
        request.kind === 'job' &&
        !mcp.verifyConnectionReviewJob?.(
          request.input,
          request.executionId,
          request.sessionId,
          request.signal,
        )
      )
        return;
      const facts = await mcpSources.connectionReviewContext(request);
      return facts?.facts.transport &&
        typeof facts.facts.transport === 'object' &&
        !Array.isArray(facts.facts.transport) &&
        (facts.facts.transport.kind === 'stdio' || sameConnectionApproval(facts.facts))
        ? facts
        : undefined;
    }
    const mcpConnectTool =
      (input.mcpHumanConnectionReviewHandoff || input.mcpHttpHandoff) &&
      mcpConnectionJob &&
      mcp.extension?.tools?.find((tool) => tool.id === 'mcp.connect' && tool.version === '1');
    const mcpHumanBehavior: TrustedToolBehavior[] = mcpConnectTool
      ? [
          {
            capability: { kind: 'tool', definitionId: mcpConnectTool.id, definitionVersion: '1' },
            definition: mcpConnectTool,
            contractRef: 'builtin.mcp.connection-human-parent.v1',
            configurationDigest: createHash('sha256')
              .update('builtin.mcp.connection-human-parent.v1')
              .digest('hex'),
            async authorizeChild(request, decision, context, bridge) {
              if (
                !decision.approval ||
                decision.allowed ||
                decision.check ||
                (decision.reason !== 'approval_required' &&
                  decision.snapshot?.namespace !== 'agent.permission-intersection')
              )
                return null;
              const parent = context.parent;
              const evidence = await mcpConnectionReview(request);
              if (
                !parent ||
                !evidence ||
                !sameConnectionApproval(evidence.facts) ||
                evidence.parentExecutionId !== parent.executionId ||
                evidence.parentInputDigest !== parent.inputDigest
              )
                return null;
              return bridge.mcpConnection({
                parentExecutionId: evidence.parentExecutionId,
                parentInputDigest: evidence.parentInputDigest,
                childInputDigest: createHash('sha256')
                  .update(mcpCanonical(request.input))
                  .digest('hex'),
                operationDigest: evidence.operationDigest,
                parentBindings: [
                  { kind: 'tool', definitionId: 'mcp.connect', definitionVersion: '1' },
                ],
                cancelWithParent: false,
                configDigest: evidence.facts.configDigest!,
                captureDigest: evidence.facts.captureDigest!,
              });
            },
          },
        ]
      : [];
    const mcpParentBehavior: TrustedToolBehavior[] = mcpConnectionJob
      ? [
          {
            capability: {
              kind: 'job',
              definitionId: mcpConnectionJob.id,
              definitionVersion: mcpConnectionJob.version,
            },
            definition: mcpConnectionJob,
            contractRef: 'builtin.mcp.connection-parent-review.v1',
            configurationDigest: createHash('sha256')
              .update('builtin.mcp.connection-parent-review.v1')
              .digest('hex'),
            async prepareParentProof(request, context) {
              const evidence = await mcpConnectionReview(request);
              const parent = context?.parent;
              if (
                !evidence ||
                context?.reviewOperationKey !== evidence.operationDigest ||
                !parent ||
                parent.executionId !== evidence.parentExecutionId ||
                parent.inputDigest !== evidence.parentInputDigest ||
                parent.kind !== 'tool' ||
                parent.definitionId !== 'mcp.connect' ||
                parent.definitionVersion !== '1'
              )
                return null;
              return {
                parentExecutionId: evidence.parentExecutionId,
                parentInputDigest: evidence.parentInputDigest,
                operationDigest: evidence.operationDigest,
                parentBindings: [
                  {
                    kind: 'tool',
                    definitionId: parent.definitionId,
                    definitionVersion: parent.definitionVersion,
                  },
                ],
                cancelWithParent: false,
              };
            },
          },
        ]
      : [];
    const toolBehaviorRegistry = createToolBehaviorRegistry({
      extensions:
        mcpConnectionJob && mcp.extension && !runExtensions.includes(mcp.extension)
          ? [...runExtensions, mcp.extension]
          : runExtensions,
      behaviors: [
        ...mcpParentBehavior,
        ...mcpHumanBehavior,
        ...createShellToolBehaviors({
          ...shell,
          commandDigest: async (request) =>
            ((await input.shellForRequest?.(request)) ?? shell).commandDigest(request),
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
    // The general registry resolves the execution root for independent calls.
    // Here we already selected it, including for a delegated child.
    const shellBehavior = (selected: typeof shell, request: AuthorizationRequest) => {
      let registry = shellRegistries.get(selected);
      if (!registry) {
        registry = createToolBehaviorRegistry({
          extensions: selected.extensions,
          behaviors: createShellToolBehaviors({
            ...selected,
          }),
        });
        shellRegistries.set(selected, registry);
      }
      return registry.get(request);
    };
    type DescriptionView = 'ordinary' | 'planning';
    type RefineCapability =
      | 'shell'
      | ((
          request: AuthorizationRequest,
          view: DescriptionView,
          policy?: Readonly<PermissionPolicySnapshot>,
        ) =>
          | Partial<CapabilityDescription>
          | null
          | undefined
          | Promise<Partial<CapabilityDescription> | null | undefined>);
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
    const refineTask: RefineCapability = (request, view) => {
      if (view !== 'ordinary' || !isBuiltinTaskTool(request)) return;
      return { ...describeDefaultTask(request), approvalExempt: 'builtin.task' };
    };
    async function withMcpConnectionReview(
      description: CapabilityDescription,
      request: AuthorizationRequest,
      policy?: Readonly<PermissionPolicySnapshot>,
    ) {
      if (
        !policy ||
        (policy.mode !== 'auto' && !mcpConnectTool) ||
        !mcpConnectionJob ||
        !(
          (request.kind === 'tool' &&
            request.definitionId === 'mcp.connect' &&
            request.definitionVersion === '1') ||
          (request.kind === 'job' &&
            request.definitionId === mcpSourceConnectionJobId &&
            request.definitionVersion === '1')
        )
      )
        return description;
      const evidence = await mcpConnectionReview(request);
      if (!evidence) {
        const source = selectedMcp.connectionIdentity(request)?.sourceKind;
        // An obsolete source cannot be repaired by another approval.
        if (
          input.mcpSessionConnection &&
          request.kind === 'tool' &&
          (source === 'workspace' || source === 'user')
        )
          return { ...description, hardAllowed: false, denialReason: 'mcp_source_stale' };
        return description;
      }
      if (!sameConnectionApproval(evidence.facts) && policy.mode !== 'auto') return description;
      // All callers of the same service see one refusal for this work. This
      // effect digest cannot authorize a connection or a business operation.
      const session = input.mcpSessionConnection && sameConnectionApproval(evidence.facts);
      const bound =
        request.kind === 'tool' && (session || evidence.facts.directHttp === true)
          ? {
              ...description,
              mcpEffectProof: createHash('sha256')
                .update(
                  mcpCanonical(
                    session
                      ? ['mcp-session-open', evidence.sessionIdentity]
                      : [
                          'anonymous-mcp-connection',
                          evidence.serverId,
                          evidence.facts.selectionOrigin,
                          evidence.facts.configDigest,
                        ],
                  ),
                )
                .digest('hex'),
            }
          : description;
      if (
        policy.mode === 'auto' &&
        policy.workspaceTrust &&
        request.kind === 'tool' &&
        description.hardAllowed &&
        !description.requiresApproval &&
        Object.keys(request.input as object).length === 1
      ) {
        const facts = evidence.facts;
        if (typeof facts.configDigest === 'string' && typeof facts.captureDigest === 'string') {
          const live = await mcp.readLiveConnection?.(
            {
              storeId: command.originStoreId,
              sessionId: request.sessionId,
              serverId: evidence.serverId,
              configDigest: facts.configDigest,
              captureDigest: facts.captureDigest,
            },
            request.signal,
          );
          if (live)
            return {
              ...bound,
              effects: ['read'] as const,
              safeRead: true,
              mcpLiveConnectionId: live,
            };
        }
      }
      if (evidence.openingTimeout)
        return { ...bound, hardAllowed: false, denialReason: 'mcp_connection_unavailable' };
      if (
        evidence.discovery &&
        policy.workspaceTrust &&
        request.kind === 'tool' &&
        description.hardAllowed
      ) {
        const proof = await mcp.borrowSearch?.(evidence.discovery, request.signal);
        if (proof)
          return { ...bound, effects: ['read'] as const, safeRead: true, mcpBorrowProof: proof };
      }
      if (policy.mode === 'full' && (!evidence.shareIdentity || request.kind !== 'tool'))
        return bound;
      const offer =
        request.kind === 'tool' && request.rootWorkCommandId && request.rootWorkSeq
          ? session
            ? connectionOffer(evidence.serverId, evidence.sessionIdentity)
            : evidence.shareIdentity
              ? connectionOffer(evidence.serverId, evidence.shareIdentity, {
                  liveOwnerExecutionId: request.executionId,
                  task: {
                    rootSessionId: request.sessionId,
                    rootWorkCommandId: request.rootWorkCommandId,
                    rootWorkSeq: request.rootWorkSeq,
                  },
                })
              : undefined
          : undefined;
      return {
        ...bound,
        ...(policy.mode === 'full' ? { requiresApproval: true as const } : {}),
        ...(offer ? { grantOffers: [offer] } : {}),
        // Bind both checkpoints to the union of their effects. The parent consent
        // must cover the same unknown stdio opening risk as the worker.
        effects: (policy.mode === 'auto'
          ? ['external', 'unknown']
          : [
              ...new Set([...description.effects, 'external', 'unknown'] as const),
            ].sort()) as CapabilityDescription['effects'],
        autoReviewKey: evidence.operationDigest,
      };
    }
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
            (directoryIndependentTool(request.definitionId) || isWorktreeExit(request)))
      )
        return null;
      const entry = actual.get(key(request.kind, request.definitionId, request.definitionVersion));
      if (request.kind === 'model') return entry?.description ?? null;
      if (!entry) {
        if (input.workspaceUnavailable?.() && request.definitionId !== 'mcp.result.read')
          return null;
        const mcpDescription = mcpSources.describe(request) ?? selectedMcp.describe(request);
        return mcpDescription
          ? withMcpConnectionReview(mcpToolPermissionDescription(mcpDescription), request, policy)
          : null;
      }
      // Resolve the original execution root once for both parts of this description.
      // Final authorization and the dispatch read set remain independent.
      const selectedShell =
        entry.refine === 'shell' ? ((await input.shellForRequest?.(request)) ?? shell) : undefined;
      const refinement =
        typeof entry.refine === 'function'
          ? await entry.refine(request, view, policy)
          : await selectedShell?.describeRequest(request, policy);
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
      const description = await withMcpConnectionReview(
        mcpOwned ? mcpToolPermissionDescription(registeredDescription) : registeredDescription,
        request,
        policy,
      );
      const behavior = selectedShell
        ? shellBehavior(selectedShell, request)
        : toolBehaviorRegistry.get(request);
      // A native read-only handoff only schedules the Job. That Job owns
      // the executable grant, so the Tool has no prefix candidate to resolve.
      // Reuse the registered worktree adapter's checks for the real parent,
      // repository and base commit. No reusable grant is offered during review.
      const worktreeEvidence =
        toolReview &&
        request.definitionId === 'git.worktree' &&
        request.input &&
        typeof request.input === 'object' &&
        !Array.isArray(request.input) &&
        request.input.action === 'create' &&
        typeof request.input.path === 'string';
      if (worktreeEvidence && policy?.mode === 'auto' && description.hardAllowed) {
        if (!policy.workspaceTrust) return description;
        const gate = await planningGate(request);
        if (!gate.allowed) return { ...description, hardAllowed: false, denialReason: gate.reason };
      }
      const grantOffers =
        policy !== undefined &&
        behavior?.grantOffers &&
        description.hardAllowed &&
        !description.requiresApproval &&
        !description.safeRead &&
        !description.approvalExempt &&
        !(behavior.autoReview === 'none' && policy?.mode === 'auto' && !worktreeEvidence)
          ? await behavior.grantOffers(
              request,
              policy.mode,
              selectedShell &&
                (request.definitionId === 'shell.execute' ||
                  request.definitionId === 'shell.command')
                ? refinement?.commandDigest
                : undefined,
            )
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
              ...(behavior.reviewEquivalenceBinding
                ? { reviewEquivalenceBinding: behavior.reviewEquivalenceBinding }
                : {}),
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
        async (request, view) => {
          if (view !== 'ordinary') return;
          const original = describeDefaultTask(request);
          if (original) return original;
          return (await isTaskCarrier(options.readRuntime(), request, command.subjectId))
            ? { effects: ['record_write'], internalRecordOnly: true }
            : undefined;
        },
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
        // Only the Files descriptor can exempt a verified workspace mutation.
        if (
          extension === files.extension &&
          kind === 'tool' &&
          ['files.read', 'files.write', 'files.edit'].includes(definitionId)
        )
          return { autoTimeoutScope: 'stop' };
        // Searches without a direct proof require human approval.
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
        // Shell Tools only submit the typed Job. The Job performs the
        // effective permission check before any user process starts.
        if (
          shellOwned &&
          kind === 'tool' &&
          definitionVersion === '1' &&
          (definitionId === 'shell.execute' || definitionId === 'shell.launch')
        )
          return { autoReview: 'none' };
        if (behavior?.autoReview) return { autoReview: behavior.autoReview };
        return !shellOwned ? { autoReview: 'none' } : {};
      };
      const refine: RefineCapability | undefined = shellOwned
        ? 'shell'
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
              const scoped = await files.describeRequest(
                request,
                policy,
                toolReview && policy?.mode === 'auto',
              );
              if (scoped || !trusted || !defaultAutoReview || !policy?.workspaceTrust)
                return scoped;
              return files.workspaceMutationPolicy(
                request,
                policy.mode,
                policy.mode === 'auto' && !input.childTask && !input.readOnlyTask
                  ? command.request
                  : undefined,
              );
            }
          : extension === task.extension &&
              extension.id === 'builtin.task' &&
              extension.version === '1'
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
                policy?.mode === 'auto'
                  ? webAutoDecision(request)
                  : policy?.mode === 'accept_edits' && tool.id === webSearchToolId
                    ? { searchProvider: input.reviewDestinations?.[webSearchToolId] }
                    : null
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
        readPolicy: async (request) => {
          const unavailable = input.workspaceUnavailable?.();
          const webTool = ownsWebTool(request);
          // The shared policy binds the requested capability and all grant
          // members. Admission must still see the complete selected catalogue.
          const allowed = [
            ...[...actual.values()].map((entry) => entry.description),
            ...selectedMcp.listCapabilities(request),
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
          const current = await currentPolicy(
            request,
            allowed,
            original,
            unavailable || webTool ? 'independent-tools' : undefined,
          );
          return input.childTask || input.readOnlyTask
            ? childExecutionPolicy(request, current, !!input.readOnlyTask)
            : current;
        },
        async describeCapability(request, policy) {
          const registered = await describeRegistered(request, 'ordinary', policy);
          const description =
            input.childTask || input.readOnlyTask
              ? childTaskCapability(request, registered, !!input.readOnlyTask)
              : registered;
          if (
            !policy?.workspaceTrust ||
            !description?.hardAllowed ||
            (request.kind !== 'tool' &&
              !(
                request.kind === 'job' &&
                description.actionRisk?.domain === 'computer' &&
                input.shellReviewer?.evidenceDomains?.includes('computer')
              )) ||
            description.requiresApproval ||
            description.browserSiteConsent ||
            description.guiSession ||
            !policy.allowed.some(
              (c) =>
                c.kind === request.kind &&
                c.definitionId === request.definitionId &&
                c.definitionVersion === request.definitionVersion,
            )
          )
            return description;
          return routeToolAction(request, description, policy.mode, toolReview, {
            evidenceDomains: input.shellReviewer?.evidenceDomains,
            browserTarget: browser.reviewTarget,
            destination: input.reviewDestinations?.[request.definitionId],
            names: selectedMcp.approvalNames(request, planningRun),
            ...selectedMcp.reviewScope(request),
            catalogueTarget: await selectedMcp.reviewCatalogueTarget(
              request,
              command.originStoreId,
              options.readRuntime(),
            ),
            catalogueResource: await selectedMcp.reviewResource(
              request,
              command.originStoreId,
              options.readRuntime(),
            ),
            command: command.request,
            readOnly: input.readOnlyTask,
          });
        },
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
    async function planningGate(request: AuthorizationRequest) {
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
      // These branches of permissionGate depend only on the planning state.
      // The ordinary policy has already classified the exact command.
      if (state.status === 'disabled' || state.status === 'approved' || request.kind === 'model')
        return planning.permissionGate({
          request,
          state,
          identity,
          planFileEdit: false,
          capability: null,
        });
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
    }
    const planningPermissions = createBusinessPermissionPolicy({
      current: classifiedPermissions,
      gate: planningGate,
    });
    const permissions: RuntimeOptions['permissions'] = {
      ...(!authority.permissions &&
      !authority.permissionPolicy &&
      !options.externalPermissionAuthority &&
      !requirePlan &&
      !input.interactivePlan &&
      !input.revisionOnly
        ? { immediateShellReads: true as const }
        : {}),
      ...(input.shellReviewer && toolReview ? { shellReviewer: input.shellReviewer } : {}),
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
          admissionInput =
            selectedMcp.profileReadHint(request) ??
            (await mcpModelInputHint(request, {
              readExecution: async (id) => {
                const runtime = options.readRuntime();
                if (!runtime) throw new AgentError('execution_scope_unavailable');
                return runtime.getExecution(id);
              },
            }));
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
        // Both policies inspect the executing actor's registration. Each still
        // enforces its own selection and the original Store-bound task lineage.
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
        const decision = await withDecisionRoot(options.readRuntime(), request, () =>
          planningPermissions.authorize(request),
        );
        if (!decision.approval) return decision;
        const serverIdentity = selectedMcp.connectionIdentity(request);
        // Approval labels describe the selected source. Re-reading live
        // connection evidence here would run discovery waits a second time.
        const sourceKind = serverIdentity?.sourceKind;
        const connection =
          serverIdentity &&
          (sourceKind === 'user' ||
            sourceKind === 'workspace' ||
            sourceKind === 'managed_plugin' ||
            sourceKind === 'programmatic')
            ? {
                serverId: serverIdentity.serverId,
                serverName: serverIdentity.serverName,
                sourceKind,
              }
            : undefined;
        if (!names && !connection) return decision;
        const policyRequest = decision.approval.request;
        if (!policyRequest || typeof policyRequest !== 'object' || Array.isArray(policyRequest))
          return decision;
        return {
          ...decision,
          approval: {
            ...decision.approval,
            request: {
              ...policyRequest,
              ...(names ? { mcpApprovalNames: names } : {}),
              ...(connection ? { mcpConnectionApproval: connection } : {}),
            },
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
        if (input.command.kind === 'job.report') {
          if (!policyRuntime || !planningRun)
            throw new AgentError('planning_run_scope_unavailable');
          await readBoundPlanningSuccessor(
            policyRuntime,
            command.originStoreId,
            planningRun,
            input.run,
            input.command,
          );
          // Store inherited the exact references when the report started.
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
    async deliveryWorkspace(
      input: Parameters<PermissionManagementPort['readMode']>[0] & { workspaceId: string },
    ) {
      if (!managed || authority.permissions || options.externalPermissionAuthority) return false;
      const mode = await managed.readMode(input);
      if (
        mode.storeId !== input.expectedStoreId ||
        mode.sessionId !== input.sessionId ||
        !['auto', 'full', 'accept_edits'].includes(mode.mode)
      )
        return false;
      const trust = await managed.readTrust({ ...input, workspaceOnly: true });
      return mode.revision &&
        trust.status === 'trusted' &&
        trust.workspaceId === input.workspaceId &&
        trust.storeId === input.expectedStoreId
        ? {
            mode: mode.mode,
            revision: mode.revision,
            defaultRevision: mode.defaultRevision,
            trust: trust.revision,
          }
        : undefined;
    },
    async readEnvironmentMode(input: Parameters<PermissionManagementPort['readMode']>[0]) {
      if (!managed || authority.permissions || options.externalPermissionAuthority) return;
      return (await managed.readMode(input)).mode;
    },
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
    forModelOnly(
      modelId: string,
      workspaceUnavailable = false,
      scope?: { sessionId: string; expectedStoreId: string; subjectId: string },
    ): Permissions {
      return withInjectedCeiling(
        createPermissionPolicy({
          readPolicy: (request) =>
            currentPolicy(
              request,
              [{ kind: 'model', definitionId: modelId, definitionVersion: '1' }],
              scope,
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
