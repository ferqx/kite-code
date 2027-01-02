import { createHash } from 'node:crypto';
import { toolBehaviorBinding } from '../authorization-check-output';
import type { AuthorizationRequest, PermissionDecision, Permissions } from '../extensions';
import { canonicalJson } from '../json';
import {
  approvalOptions,
  capabilityKey,
  type GrantCandidate,
  type GrantOffer,
  grantDigest,
  grantScopeDigest,
  grantTask,
  isShellHandoffContract,
  parseGrantCandidate,
  sameCapability,
  taskCandidate,
} from '../permission-grants';
import { parseAccess } from '../shell-access';
import type { Json } from '../storage';
import type { ToolBehaviorBinding } from '../tool-behavior';
import { supportsAction } from './action-risk';
import { isBuiltinBrowserApprovalExempt, validTaskExemption } from './capabilities';
import { type NativeFileObservation, nativeFileObservations } from './dispatch-scope';
import { mcpQueryOffer, mcpSessionOffer } from './mcp-session';
import { type UntrustedMcpTool, validUntrustedMcpTool } from './mcp-tool-context';
import { sealWorktreeDecision } from './worktree-authorization';

export { toolReviewContract } from '../execution/action-assessment';
export { shellRiskReviewContractDigest } from '../shell-risk-review';
export { type ActionRisk, actionRisk } from './action-risk';
export { filePathHazards } from './file-path-hazards';
export { createUntrustedMcpTool, type UntrustedMcpTool } from './mcp-tool-context';
export { credential, privateClasses, sensitive } from './review-material';

export type PermissionMode = 'accept_edits' | 'auto' | 'full';
export type CapabilityEffect =
  | 'read'
  | 'workspace_write'
  | 'record_write'
  | 'process'
  | 'network'
  | 'external'
  | 'unknown';
export interface CapabilityIdentity {
  readonly kind: AuthorizationRequest['kind'];
  readonly definitionId: string;
  readonly definitionVersion: string;
}
export interface PermissionPolicySnapshot {
  readonly manualApproval?: true;
  readonly mode: PermissionMode;
  readonly workspaceTrust: boolean;
  readonly revision: string;
  readonly allowed: readonly CapabilityIdentity[];
  readonly controlReads?: readonly {
    kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
    scope: string;
    revision: string;
  }[];
}
/** Supplied by actual trusted host registration, never by a Tool description or remote text. */
export interface CapabilityDescription extends CapabilityIdentity {
  /** Scheduling identity only. Does not change policy revision, approval or grant scope. */
  readonly nativeFileTarget?: NativeFileObservation;
  readonly mutationEvidence?: {
    bytes: number | null;
    stamp: string;
    file?: { device: string; inode: string };
    workspacePath?: string;
    /** The native external target has an existing exact immediate parent. */
    nativeImmediateParent?: true;
    /** Existing native prepare observed this first missing directory slot. */
    nativeCreationProbe?: { path: string; parent: { device: string; inode: string } };
    backup?: import('./action-risk').ActionRisk['fileBackup'];
  };
  /** Private identity of already frozen native read; never itself a grant. */
  readonly fileReadTarget?: import('./action-risk').ActionRisk['fileReadTarget'];
  readonly actionRisk?: import('./action-risk').ActionRisk;
  readonly shellRisk?: import('./shell-risk-types').ShellRisk;
  /** Selected remote semantics only; untrusted text cannot change host authority. */
  readonly mcpRegistration?: string;
  /** Trusted common read ceiling and local denial key. Neither is a grant. */
  readonly mcpReadScope?: string;
  readonly mcpEffectProof?: string;
  /** Exact current same-session connection; never authorizes opening a transport. */
  readonly mcpLiveConnectionId?: string;
  readonly mcpBorrowProof?: {
    readonly grantId: string;
    readonly sessionId: string;
    readonly connectionExecutionId: string;
    readonly identity: string;
    readonly serverId: string;
  };
  readonly actionTarget?: string;
  readonly searchProvider?: { adapter: string; binding: string };
  readonly untrustedMcpTool?: UntrustedMcpTool;
  /** Trusted fixed worktree implementation, after canonical command and asset verification. */
  readonly worktreeAuthorization?: { readonly configurationIdentity: string };
  /** Trusted default-host review contract; absent preserves custom and historical policies. */
  readonly autoReview?: 'check' | 'none';
  /** Trusted classification requires an exact human decision for this call. */
  readonly requiresApproval?: true;
  /** Host-verified one-shot macOS Shell checkout. No reusable command or directory grant. */
  readonly shellWorktreeTarget?: { action: 'create' | 'write'; path: string };
  /** Trusted confined Windows Shell Tool whose attached Job owns the process approval. */
  readonly schedulesWindowsShellJob?: 'powershell' | 'git-bash';
  /** Only the registered Windows native Git Bash contract; parents schedule, Jobs execute. */
  readonly windowsNativeUserProcess?: true;
  /** Trusted macOS graphical Shell contract. Only the exact Job can receive approval. */
  readonly macosGuiShell?: true;
  readonly guiRequestedApp?: string;
  readonly guiTarget?: { readonly app: string; readonly identity: string };
  readonly browserSiteConsent?: true;
  readonly guiSession?: 'computer.execute' | 'browser.execute';
  /** Digest of the app bundle, verified desktop program location and fixed adapter. */
  readonly desktopApplication?: string;
  readonly reviewBehavior?: ToolBehaviorBinding;
  readonly reviewEquivalenceBinding?: ToolBehaviorBinding;
  readonly grantOffers?: readonly GrantCandidate[];
  readonly grantBehavior?: { readonly contractRef: string; readonly configurationDigest: string };
  readonly grantSatisfiesDefaultCheck?: true;
  /** Trusted exact execution semantics, never a remote/Model supplied grant key. */
  readonly commandDigest?: string;
  readonly autoReviewKey?: string;
  readonly autoTimeoutScope?:
    | 'stop'
    | 'governed'
    | {
        readonly filesystem: 'workspace_write' | 'full_access';
        readonly network: 'none' | 'internet';
      };
  /** Trusted Shell sandbox request, not an authorization supplied by a caller. */
  readonly executionScope?: {
    readonly filesystem: 'workspace_write' | 'full_access';
    readonly network: 'none' | 'internet';
  };
  readonly denialReason?: string;
  readonly revision: string;
  readonly effects: readonly CapabilityEffect[];
  readonly hardAllowed: boolean;
  readonly safeRead: boolean;
  /** Scheduling only. The Windows Job still needs its own authorization. */
  readonly readOnlyShellHandoff?: true;
  /** Trusted builtin record-only operation; never applies to arbitrary/custom Task effects. */
  readonly internalRecordOnly?: true;
  /** Default exemption for trusted builtins, applied after site and action constraints. */
  readonly approvalExempt?:
    | 'builtin.browser'
    | 'builtin.image-generation'
    | 'builtin.task'
    | 'builtin.files.temporary';
}
export interface AuthorizationCheckContext {
  /** Host contract: Core may project verified task inputs instead of the business Model window. */
  readonly reviewInput?: 'task_authorization' | 'task_authorization_markdown';
  /** Trusted host native identity observation; evidence only, never an execution grant. */
  readonly currentFileTarget?: Json;
  readonly task: Json;
  readonly plan: Json | null;
  readonly approvedPlan?: Json;
  readonly rejectionReasons: readonly string[];
}
export interface PermissionPolicyOptions {
  readPolicy(
    request: AuthorizationRequest,
  ): PermissionPolicySnapshot | Promise<PermissionPolicySnapshot>;
  describeCapability(
    request: AuthorizationRequest,
    /** Isolated copy of this authorization's validated policy; never a second host read. */
    policy?: Readonly<PermissionPolicySnapshot>,
  ): CapabilityDescription | null | Promise<CapabilityDescription | null>;
}
const effects = new Set<CapabilityEffect>([
  'read',
  'workspace_write',
  'record_write',
  'process',
  'network',
  'external',
  'unknown',
]);
const modes = new Set<PermissionMode>(['accept_edits', 'auto', 'full']);
const kinds = new Set(['model', 'tool', 'job']);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512;
function identity(value: CapabilityIdentity) {
  return (
    value && kinds.has(value.kind) && text(value.definitionId) && text(value.definitionVersion)
  );
}
function matches(left: CapabilityIdentity, right: CapabilityIdentity) {
  return (
    left.kind === right.kind &&
    left.definitionId === right.definitionId &&
    left.definitionVersion === right.definitionVersion
  );
}
function validPolicy(policy: PermissionPolicySnapshot) {
  return (
    policy &&
    modes.has(policy.mode) &&
    typeof policy.workspaceTrust === 'boolean' &&
    text(policy.revision) &&
    Array.isArray(policy.allowed) &&
    policy.allowed.length <= 512 &&
    policy.allowed.every(identity) &&
    (policy.controlReads === undefined ||
      (Array.isArray(policy.controlReads) &&
        policy.controlReads.length <= 4 &&
        policy.controlReads.every(
          (read) =>
            read !== null &&
            typeof read === 'object' &&
            Object.keys(read).every((key) => ['kind', 'scope', 'revision'].includes(key)) &&
            ['permission.mode', 'workspace.trust', 'session.execution_root'].includes(read.kind) &&
            text(read.scope) &&
            typeof read.revision === 'string' &&
            /^(0|[1-9]\d{0,18})$/.test(read.revision) &&
            BigInt(read.revision) <= 9223372036854775807n,
        )))
  );
}
function validMcpBorrow(proof: NonNullable<CapabilityDescription['mcpBorrowProof']>): boolean {
  return (
    !!proof &&
    typeof proof === 'object' &&
    Object.keys(proof).sort().join(',') ===
      'connectionExecutionId,grantId,identity,serverId,sessionId' &&
    [proof.grantId, proof.sessionId, proof.connectionExecutionId, proof.serverId].every(text) &&
    typeof proof.identity === 'string' &&
    /^[a-f0-9]{64}$/.test(proof.identity)
  );
}

function validDescription(description: CapabilityDescription) {
  return (
    identity(description) &&
    text(description.revision) &&
    (description.mcpReadScope === undefined ||
      (!!description.mcpRegistration &&
        !!description.untrustedMcpTool &&
        /^[a-f0-9]{64}$/.test(description.mcpReadScope))) &&
    (description.mcpEffectProof === undefined ||
      (description.kind === 'tool' &&
        (description.definitionId.startsWith('mcp.') ||
          ((description.approvalExempt === 'builtin.browser' ||
            description.requiresApproval === true) &&
            ['browser.click', 'browser.control'].includes(description.definitionId))) &&
        /^[a-f0-9]{64}$/.test(description.mcpEffectProof))) &&
    (description.mcpLiveConnectionId === undefined ||
      (description.kind === 'tool' &&
        description.definitionId === 'mcp.connect' &&
        description.definitionVersion === '1' &&
        description.safeRead &&
        description.effects.length === 1 &&
        description.effects[0] === 'read' &&
        text(description.mcpLiveConnectionId))) &&
    (description.mcpBorrowProof === undefined ||
      (((!!description.mcpRegistration && !!description.untrustedMcpTool) ||
        (!description.mcpRegistration &&
          !description.untrustedMcpTool &&
          description.definitionId === 'mcp.connect' &&
          description.definitionVersion === '1' &&
          description.safeRead &&
          description.effects.length === 1 &&
          description.effects[0] === 'read')) &&
        description.kind === 'tool' &&
        validMcpBorrow(description.mcpBorrowProof))) &&
    (description.untrustedMcpTool === undefined ||
      (description.kind === 'tool' && validUntrustedMcpTool(description.untrustedMcpTool))) &&
    typeof description.hardAllowed === 'boolean' &&
    typeof description.safeRead === 'boolean' &&
    (description.worktreeAuthorization === undefined ||
      (description.worktreeAuthorization !== null &&
        Object.keys(description.worktreeAuthorization).join() === 'configurationIdentity' &&
        /^[a-f0-9]{64}$/.test(description.worktreeAuthorization.configurationIdentity) &&
        description.definitionVersion === '1' &&
        ((description.kind === 'tool' && description.definitionId === 'git.worktree') ||
          (description.kind === 'job' && description.definitionId === 'shell.command')))) &&
    (description.autoReview === undefined ||
      description.autoReview === 'check' ||
      description.autoReview === 'none') &&
    (description.schedulesWindowsShellJob === undefined ||
      ((description.schedulesWindowsShellJob === 'powershell' ||
        description.schedulesWindowsShellJob === 'git-bash') &&
        description.kind === 'tool' &&
        description.definitionVersion === '1' &&
        ['shell.execute', 'shell.launch'].includes(description.definitionId) &&
        !!description.executionScope &&
        !description.windowsNativeUserProcess &&
        !description.worktreeAuthorization &&
        !description.approvalExempt)) &&
    (description.windowsNativeUserProcess === undefined ||
      (description.windowsNativeUserProcess === true &&
        description.definitionVersion === '1' &&
        ((description.kind === 'job' && description.definitionId === 'shell.command') ||
          (description.kind === 'tool' &&
            ['shell.execute', 'shell.launch'].includes(description.definitionId))) &&
        description.executionScope?.filesystem === 'full_access' &&
        description.executionScope.network === 'internet' &&
        description.safeRead === false &&
        !description.worktreeAuthorization &&
        !description.approvalExempt)) &&
    (description.actionTarget === undefined ||
      (description.requiresApproval === true && text(description.actionTarget))) &&
    (description.requiresApproval === undefined || description.requiresApproval === true) &&
    (description.shellWorktreeTarget === undefined ||
      (description.requiresApproval === true &&
        !description.safeRead &&
        description.definitionVersion === '1' &&
        !!description.commandDigest &&
        ((description.kind === 'tool' &&
          ['shell.execute', 'shell.launch'].includes(description.definitionId)) ||
          (description.kind === 'job' && description.definitionId === 'shell.command')) &&
        ['create', 'write'].includes(description.shellWorktreeTarget?.action) &&
        typeof description.shellWorktreeTarget.path === 'string' &&
        description.shellWorktreeTarget.path.startsWith('/') &&
        description.executionScope?.filesystem === 'workspace_write' &&
        description.executionScope.network === 'none' &&
        !description.worktreeAuthorization &&
        !description.approvalExempt &&
        !description.shellRisk)) &&
    !('requiresTaskAuthorization' in description) &&
    (description.browserSiteConsent === undefined ||
      (description.browserSiteConsent === true &&
        description.approvalExempt === 'builtin.browser' &&
        description.kind === 'tool' &&
        description.definitionVersion === '1' &&
        ['browser.open', 'browser.navigate'].includes(description.definitionId))) &&
    (description.guiRequestedApp === undefined ||
      (description.kind === 'tool' &&
        description.definitionId === 'computer.execute' &&
        !!description.guiTarget &&
        text(description.guiRequestedApp))) &&
    (description.guiTarget === undefined ||
      (description.guiSession === 'computer.execute' &&
        text(description.guiTarget.app) &&
        /^[a-f0-9]{64}$/.test(description.guiTarget.identity))) &&
    (description.guiSession === undefined ||
      (description.definitionVersion === '1' &&
        ((description.guiSession === 'browser.execute' &&
          description.kind === 'tool' &&
          description.definitionId === 'browser.execute' &&
          description.approvalExempt === 'builtin.browser') ||
          (description.guiSession === 'computer.execute' &&
            ((description.kind === 'tool' &&
              description.definitionId === 'computer.execute' &&
              !description.macosGuiShell) ||
              (description.kind === 'job' &&
                description.definitionId === 'shell.command' &&
                !!description.desktopApplication)))))) &&
    (description.desktopApplication === undefined ||
      (description.macosGuiShell === true &&
        description.kind === 'job' &&
        /^[a-f0-9]{64}$/.test(description.desktopApplication))) &&
    (description.macosGuiShell === undefined ||
      (description.macosGuiShell === true &&
        description.definitionVersion === '1' &&
        ((description.kind === 'tool' &&
          description.definitionId === 'computer.execute' &&
          !description.requiresApproval) ||
          (description.kind === 'job' &&
            description.definitionId === 'shell.command' &&
            description.guiSession === 'computer.execute' &&
            description.requiresApproval === true)) &&
        description.executionScope?.filesystem === 'full_access' &&
        description.executionScope.network === 'internet' &&
        !description.safeRead &&
        !description.windowsNativeUserProcess &&
        !description.schedulesWindowsShellJob &&
        !description.worktreeAuthorization &&
        !description.approvalExempt)) &&
    (description.reviewBehavior === undefined ||
      (!!toolBehaviorBinding(description.reviewBehavior) &&
        matches(description.reviewBehavior.capability, description))) &&
    (description.grantBehavior === undefined ||
      (description.grantBehavior !== null &&
        text(description.grantBehavior.contractRef) &&
        /^[a-f0-9]{64}$/.test(description.grantBehavior.configurationDigest))) &&
    (description.denialReason === undefined || text(description.denialReason)) &&
    (description.approvalExempt === undefined ||
      (description.approvalExempt === 'builtin.task' && validTaskExemption(description)) ||
      (description.approvalExempt === 'builtin.files.temporary' &&
        supportsAction(
          'files',
          description.kind,
          description.definitionId,
          description.definitionVersion,
        ) &&
        !description.requiresApproval &&
        !description.actionRisk &&
        !description.shellRisk &&
        description.effects.every((effect) =>
          ['read', 'workspace_write', 'external'].includes(effect),
        )) ||
      (description.approvalExempt === 'builtin.image-generation' &&
        description.kind === 'tool' &&
        description.definitionId === 'image.generate' &&
        description.definitionVersion === '1' &&
        !description.requiresApproval &&
        !description.safeRead &&
        description.effects.includes('external') &&
        description.effects.includes('network')) ||
      (description.approvalExempt === 'builtin.browser' &&
        isBuiltinBrowserApprovalExempt(
          description.definitionId,
          description.kind,
          description.definitionVersion,
        ))) &&
    (description.executionScope === undefined ||
      (description.executionScope !== null &&
        typeof description.executionScope === 'object' &&
        Object.keys(description.executionScope).every((key) =>
          ['filesystem', 'network'].includes(key),
        ) &&
        ['workspace_write', 'full_access'].includes(description.executionScope.filesystem) &&
        ['none', 'internet'].includes(description.executionScope.network))) &&
    (description.commandDigest === undefined ||
      (typeof description.commandDigest === 'string' &&
        /^[a-f0-9]{64}$/.test(description.commandDigest))) &&
    Array.isArray(description.effects) &&
    description.effects.length <= effects.size &&
    description.effects.every((effect) => effects.has(effect)) &&
    new Set(description.effects).size === description.effects.length &&
    (description.internalRecordOnly === undefined ||
      (description.internalRecordOnly === true &&
        description.effects.length > 0 &&
        description.effects.every((effect) => effect === 'read' || effect === 'record_write')))
  );
}
function autoShell(policy: PermissionPolicySnapshot, description: CapabilityDescription | null) {
  return (
    policy.mode === 'auto' &&
    (description?.macosGuiShell === true ||
      description?.windowsNativeUserProcess === true ||
      description?.grantBehavior?.contractRef === 'builtin.shell.risk-and-command' ||
      description?.reviewBehavior?.contractRef === 'builtin.shell.risk-and-command')
  );
}

function revision(policy: PermissionPolicySnapshot, description: CapabilityDescription | null) {
  // Bind the actual capability and any additional members the proposed grant can
  // cover. Unrelated catalogue churn must not revoke an independent decision.
  const allowed = policy.allowed
    .filter(
      (entry) =>
        !description ||
        description.worktreeAuthorization ||
        matches(entry, description) ||
        description.grantOffers?.some((offer) =>
          offer.bindings.some((binding) => matches(binding, entry)),
        ) ||
        (description.kind === 'tool' &&
          description.definitionId.startsWith('shell.') &&
          entry.kind === 'job' &&
          entry.definitionId === 'shell.command' &&
          entry.definitionVersion === '1'),
    )
    .map((entry) => [entry.kind, entry.definitionId, entry.definitionVersion])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash('sha256')
    .update(
      JSON.stringify({
        policy: [
          ...(policy.manualApproval ? ['manual-approval'] : []),
          policy.revision,
          policy.mode,
          policy.workspaceTrust,
          allowed,
          policy.controlReads ?? [],
        ],
        capability: description && [
          description.kind,
          description.definitionId,
          description.definitionVersion,
          description.revision,
          [...description.effects].sort(),
          description.hardAllowed,
          description.safeRead,
          description.commandDigest ?? null,
          ...(description.shellWorktreeTarget ? [description.shellWorktreeTarget] : []),
          ...(description.actionRisk ? ['action-risk', description.actionRisk.fingerprint] : []),
          ...(description.shellRisk
            ? ['shell-assessment', description.shellRisk.fingerprint, description.shellRisk.reasons]
            : []),
          ...(description.desktopApplication ? [description.desktopApplication] : []),
          ...(description.browserSiteConsent ? ['builtin.browser.session'] : []),
          ...(description.guiSession
            ? ['builtin.gui.session', description.guiSession, description.guiTarget ?? null]
            : []),
          description.autoReviewKey ?? null,
          description.autoTimeoutScope ?? null,
          description.executionScope ?? null,
          description.denialReason ?? null,
          description.grantBehavior ?? null,
          description.reviewBehavior ?? null,
          description.internalRecordOnly ?? null,
          ...(description.mcpRegistration ? [description.mcpRegistration] : []),
          ...(description.mcpReadScope ? ['mcp-read', description.mcpReadScope] : []),
          ...(description.mcpLiveConnectionId ? ['mcp-live', description.mcpLiveConnectionId] : []),
          ...(description.mcpBorrowProof
            ? ['mcp-borrow', canonicalJson(description.mcpBorrowProof)]
            : []),
          ...(description.untrustedMcpTool
            ? [canonicalJson(description.untrustedMcpTool as unknown as Json)]
            : []),
          ...(description.approvalExempt ? [description.approvalExempt] : []),
          ...(description.autoReview ? [description.autoReview] : []),
          ...(policy.mode === 'auto' ? ['deterministic-authorization'] : []),
          ...(description.autoReview === 'check' && description.reviewBehavior
            ? ['stop_on_timeout']
            : []),
          ...(description.requiresApproval ? ['requires_approval'] : []),
          ...(description.schedulesWindowsShellJob
            ? [`schedules-${description.schedulesWindowsShellJob}-job`]
            : []),
          ...(description.windowsNativeUserProcess
            ? [
                policy.mode === 'auto'
                  ? 'windows-native-user-auto-classified'
                  : 'windows-native-user-process',
              ]
            : []),
          ...(description.macosGuiShell ? ['macos-gui-shell'] : []),
          ...(autoShell(policy, description)
            ? ['shell-review-with-session-and-prefix-consent']
            : []),
          ...(description.worktreeAuthorization ? [description.worktreeAuthorization] : []),
        ],
      }),
    )
    .digest('hex');
}

/** Pure classification over freshly read host facts; import/factory creation performs no I/O. */
export function createPermissionPolicy(options: PermissionPolicyOptions): Permissions {
  const snapshots = new WeakMap<
    object,
    { policy: PermissionPolicySnapshot; description: CapabilityDescription | null }
  >();
  const reuse: NonNullable<Permissions['reuseRevision']> = async (
    request,
    capability,
    candidate,
    decision,
  ) => {
    const facts = decision.snapshot && snapshots.get(decision.snapshot);
    const handoff = isShellHandoffContract(candidate.contractId);
    const siteGrant =
      !!facts?.description?.browserSiteConsent &&
      candidate.contractId === 'builtin.browser.session' &&
      facts.description.grantOffers?.some((o) => o.scopeDigest === candidate.scopeDigest);
    const guiGrant =
      !!facts?.description?.guiSession &&
      candidate.contractId === 'builtin.gui.session' &&
      sameCapability(request, capability) &&
      facts.description.grantOffers?.some((offer) => offer.scopeDigest === candidate.scopeDigest);
    const connectionGrant =
      (candidate.contractId === 'builtin.mcp.task-connection' ||
        candidate.contractId === 'builtin.mcp.session-connection') &&
      request.kind === 'tool' &&
      request.definitionId === 'mcp.connect' &&
      request.definitionVersion === '1' &&
      sameCapability(request, capability) &&
      !!request.rootWorkCommandId &&
      !!request.rootWorkSeq &&
      !!request.input &&
      typeof request.input === 'object' &&
      !Array.isArray(request.input) &&
      !!candidate.scope &&
      typeof candidate.scope === 'object' &&
      !Array.isArray(candidate.scope) &&
      request.input.serverId === candidate.scope.serverId &&
      (candidate.contractId === 'builtin.mcp.session-connection' ||
        ((candidate.scope.liveOwnerExecutionId === undefined ||
          candidate.scope.liveOwnerExecutionId === request.executionId) &&
          grantTask(candidate)?.rootSessionId === request.sessionId &&
          grantTask(candidate)?.rootWorkCommandId === request.rootWorkCommandId &&
          grantTask(candidate)?.rootWorkSeq === request.rootWorkSeq)) &&
      !!facts?.description?.grantOffers?.some((o) => o.scopeDigest === candidate.scopeDigest);
    if (
      (candidate.contractId === 'builtin.mcp.task-connection' ||
        candidate.contractId === 'builtin.mcp.session-connection') &&
      !connectionGrant
    )
      return null;
    const appGrant =
      guiGrant ||
      (facts?.description?.desktopApplication &&
        candidate.contractId === 'builtin.shell.desktop-application' &&
        candidate.ruleId === 'builtin.shell.application' &&
        candidate.bindings.length === 1 &&
        sameCapability(request, capability) &&
        facts.description.grantOffers?.some(
          (offer) => offer.scopeDigest === candidate.scopeDigest,
        ));
    const persistent = candidate.contractId === 'builtin.shell.workspace-command';
    if (
      persistent &&
      (facts?.policy.mode !== 'accept_edits' ||
        facts.description?.executionScope?.filesystem !== 'workspace_write' ||
        facts.description.executionScope.network !== 'internet' ||
        facts.description.grantBehavior?.contractRef !== 'builtin.shell.risk-and-command' ||
        facts.policy.controlReads?.some(
          (read) =>
            read.kind === 'permission.mode' &&
            read.scope.startsWith('session:') &&
            read.scope !== 'session:' + request.sessionId,
        ) ||
        !facts.description.grantOffers?.some(
          (offer) => offer.scopeDigest === candidate.scopeDigest,
        ))
    )
      return null;
    if (
      !facts?.policy.workspaceTrust ||
      !facts.description?.hardAllowed ||
      (facts.description.requiresApproval && !appGrant && !connectionGrant) ||
      (facts.description.macosGuiShell && !appGrant) ||
      (facts.description.windowsNativeUserProcess && !handoff) ||
      (!appGrant && autoShell(facts.policy, facts.description) !== handoff) ||
      (handoff &&
        (facts.description.reviewBehavior?.contractRef !== 'builtin.shell.risk-and-command' ||
          facts.description.autoReview !== 'check' ||
          candidate.ruleId !== 'builtin.shell.command' ||
          candidate.bindings.length !== 1 ||
          !sameCapability(request, capability))) ||
      !facts.policy.allowed.some((entry) => sameCapability(entry, capability))
    )
      return null;
    const satisfiesCheck =
      (candidate.contractId === 'builtin.mcp.auto-query' &&
        facts.policy.mode === 'auto' &&
        sameCapability(request, capability) &&
        facts.description.grantOffers?.some((o) => o.scopeDigest === candidate.scopeDigest) ===
          true) ||
      guiGrant ||
      (!handoff &&
        facts.description.grantSatisfiesDefaultCheck === true &&
        facts.description.autoReview === 'check');
    return {
      reuseRevision: grantDigest({
        policy: {
          ...(facts.policy.mode === 'auto' &&
          (candidate.contractId === 'builtin.mcp.auto-query' ||
            candidate.contractId === 'builtin.shell.desktop-application')
            ? { authority: 'human' }
            : {}),
          identity: persistent ? 'workspace-prefix' : facts.policy.revision,
          mode: facts.policy.mode,
          workspaceTrust: facts.policy.workspaceTrust,
          allowed: facts.policy.allowed
            .filter((entry) => candidate.bindings.some((binding) => sameCapability(entry, binding)))
            .sort((a, b) => capabilityKey(a).localeCompare(capabilityKey(b))) as unknown as Json,
          controlReads: (facts.policy.controlReads ?? []).filter(
            (read) => !persistent || read.kind === 'workspace.trust',
          ) as unknown as Json,
        },
        sessionId: persistent ? null : request.sessionId,
        capability: capability as unknown as Json,
        ruleId: candidate.ruleId,
        contractId: candidate.contractId,
        scopeDigest: candidate.scopeDigest,
        effects: siteGrant
          ? capability.definitionId === 'browser.open'
            ? ['network', 'process', 'record_write', 'unknown']
            : ['network', 'unknown']
          : [...facts.description.effects].sort(),
        executionScope: facts.description.executionScope ?? null,
        satisfiesCheck,
        behavior: facts.description.grantBehavior ?? null,
      }),
      ...(satisfiesCheck ? { satisfiesCheck: true as const } : {}),
      requireApproval: decision.check?.requireApproval === true,
    };
  };
  const policy: Permissions = {
    reuseRevision: reuse,
    toolDispatchOrder: 'model',
    async authorize(request): Promise<PermissionDecision> {
      request.signal.throwIfAborted();
      const policy = structuredClone(await options.readPolicy(request));
      request.signal.throwIfAborted();
      if (!validPolicy(policy))
        return { allowed: false, revision: 'invalid-policy', reason: 'permission_policy_invalid' };
      let description = structuredClone(
        await options.describeCapability(request, structuredClone(policy)),
      );
      request.signal.throwIfAborted();
      if (description !== null && !validDescription(description))
        return {
          allowed: false,
          revision: 'invalid-capability',
          reason: 'capability_metadata_invalid',
        };
      if (description?.executionScope && policy.mode === 'full')
        description = {
          ...description,
          executionScope: { filesystem: 'full_access', network: 'internet' },
        };
      if (description?.windowsNativeUserProcess && request.kind === 'job' && policy.mode !== 'full')
        description = { ...description, requiresApproval: true };
      if (description?.mcpRegistration && policy.mode !== 'full') {
        const offer =
          policy.mode === 'auto'
            ? mcpQueryOffer(description, request.input)
            : mcpSessionOffer(description, request.input);
        // A direct read must retain the host's denial key for this exact effect.
        const risk = description.actionRisk;
        if (
          policy.mode === 'auto' &&
          offer &&
          risk?.domain === 'mcp' &&
          risk.floor === 'low' &&
          !risk.explicit &&
          !risk.incomplete &&
          description.mcpEffectProof === risk.effect &&
          description.autoReview !== 'check' &&
          !description.mcpReadScope
        )
          description = {
            ...description,
            actionRisk: undefined,
            autoReview: 'none',
            grantOffers: [],
          };
        else description = { ...description, grantOffers: offer ? [offer] : [] };
      }
      if (
        description?.searchProvider &&
        description.kind === 'tool' &&
        description.definitionId === 'web.search' &&
        description.definitionVersion === '1' &&
        policy.mode === 'accept_edits' &&
        !description.requiresApproval &&
        description.hardAllowed &&
        /^[a-f0-9]{64}$/.test(description.searchProvider.binding)
      ) {
        const { adapter, binding } = description.searchProvider;
        const offer = {
          ruleId: 'builtin.web.search',
          contractId: 'builtin.web.search-provider',
          bindings: [
            {
              kind: description.kind,
              definitionId: description.definitionId,
              definitionVersion: description.definitionVersion,
            },
          ],
          scope: { adapter, binding },
          presentation: {
            label: '本会话内允许此搜索服务',
            details: [adapter, '仅限当前账号的普通公开搜索'],
          },
        };
        description = {
          ...description,
          grantOffers: [{ ...offer, scopeDigest: grantScopeDigest(offer) }],
        };
      }
      if (description?.browserSiteConsent && description.hardAllowed) {
        const input = request.input;
        let origin: string;
        try {
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            typeof input.url !== 'string'
          )
            throw Error();
          const url = new URL(input.url);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
            throw Error();
          origin = url.origin;
        } catch {
          return {
            allowed: false,
            revision: 'invalid-browser-origin',
            reason: 'browser_url_invalid',
          };
        }
        const bindings = ['browser.open', 'browser.navigate'].map((definitionId) => ({
          kind: 'tool' as const,
          definitionId,
          definitionVersion: '1',
        }));
        const offer = {
          ruleId: 'builtin.browser.session',
          contractId: 'builtin.browser.session',
          bindings,
          scope: { origin },
          presentation: { label: '允许此网站', details: [origin] },
        };
        description = {
          ...description,
          grantOffers: [{ ...offer, scopeDigest: grantScopeDigest(offer) }],
        };
      }
      if (description?.guiSession) {
        const tool = description.guiSession;
        const target = description.guiTarget;
        if (
          target &&
          (!request.input ||
            typeof request.input !== 'object' ||
            Array.isArray(request.input) ||
            request.input[request.kind === 'job' ? 'gui' : 'app'] !==
              (description.guiRequestedApp ?? target.app))
        )
          return {
            allowed: false,
            revision: 'invalid-gui-target',
            reason: 'computer_target_unavailable',
          };
        const { kind, definitionId, definitionVersion } = description;
        const candidate: Omit<GrantCandidate, 'scopeDigest'> = {
          ruleId: 'builtin.gui.session',
          contractId: 'builtin.gui.session',
          scope: { tool, ...target },
          bindings: [{ kind, definitionId, definitionVersion }],
          presentation:
            tool === 'browser.execute'
              ? {
                  label: '本会话内允许操作内置浏览器',
                  details: ['允许访问网页、读取页面和执行网页操作，不包括电脑上的其他应用。'],
                }
              : {
                  label: '本会话内允许操作' + (target?.app ?? '电脑'),
                  details: [
                    '允许读取窗口和输入内容。视觉操作的截图可能包含敏感信息，会保存在会话中并发送给模型。',
                  ],
                },
        };
        description = {
          ...description,
          grantOffers: [{ ...candidate, scopeDigest: grantScopeDigest(candidate) }],
        };
      }
      const managedCreate =
        policy.mode === 'accept_edits' &&
        !policy.manualApproval &&
        description?.worktreeAuthorization &&
        request.kind === 'tool' &&
        description.executionScope?.filesystem === 'workspace_write' &&
        description.executionScope.network === 'none' &&
        request.input &&
        typeof request.input === 'object' &&
        !Array.isArray(request.input) &&
        request.input.action === 'create' &&
        request.input.path === undefined;
      if (
        description?.grantOffers?.length &&
        !description.actionRisk &&
        !description.shellRisk &&
        !description.windowsNativeUserProcess &&
        !description.shellWorktreeTarget
      ) {
        const parentSession = policy.controlReads
          ?.find((read) => read.kind === 'permission.mode' && read.scope.startsWith('session:'))
          ?.scope.slice(8);
        const taskOffers = description.grantOffers.flatMap(
          (candidate) => taskCandidate(request, candidate, parentSession) ?? [],
        );
        if (taskOffers.length)
          description = {
            ...description,
            grantOffers: [...description.grantOffers, ...taskOffers],
          };
      }
      const workspaceCommandDigest = description?.grantOffers?.find(
        (o) => o.contractId === 'builtin.shell.workspace-command',
      )?.scopeDigest;
      const boundRevision = revision(policy, description);
      const controlProof = {
        ...(policy.controlReads ? { controlReads: policy.controlReads } : {}),
        snapshot: {
          namespace: 'builtin.permissions',
          version: '1',
          data: {
            mode: policy.mode,
            workspaceTrust: policy.workspaceTrust,
            policyRevision: policy.revision,
            ...(description?.worktreeAuthorization
              ? {
                  ...(managedCreate ? { managedCreate: true } : {}),
                  worktreeAllowedDigest: createHash('sha256')
                    .update(
                      JSON.stringify(
                        policy.allowed
                          .map((entry) => [entry.kind, entry.definitionId, entry.definitionVersion])
                          .sort(),
                      ),
                    )
                    .digest('hex'),
                }
              : {}),
            capability: description
              ? {
                  kind: description.kind,
                  definitionId: description.definitionId,
                  definitionVersion: description.definitionVersion,
                  revision: description.revision,
                  effects: [...description.effects],
                  hardAllowed: description.hardAllowed,
                  ...(description.windowsNativeUserProcess
                    ? { windowsNativeUserProcess: true }
                    : {}),
                  ...(description.macosGuiShell ? { macosGuiShell: true } : {}),
                  ...(description.guiTarget ? { guiTarget: { ...description.guiTarget } } : {}),
                  ...(description.desktopApplication
                    ? { desktopApplication: description.desktopApplication }
                    : {}),
                  safeRead: description.safeRead,
                  ...(description.mutationEvidence?.nativeImmediateParent
                    ? { nativeImmediateParent: true }
                    : {}),
                  ...(description.mutationEvidence?.nativeCreationProbe
                    ? { nativeCreationProbe: description.mutationEvidence.nativeCreationProbe }
                    : {}),
                  ...(description.mcpRegistration
                    ? { mcpRegistration: description.mcpRegistration }
                    : {}),
                  ...(description.mcpReadScope ? { mcpReadScope: description.mcpReadScope } : {}),
                  ...(description.mcpEffectProof
                    ? { mcpEffectProof: description.mcpEffectProof }
                    : {}),
                  ...(description.mcpLiveConnectionId
                    ? { mcpLiveConnectionId: description.mcpLiveConnectionId }
                    : {}),
                  ...(description.mcpBorrowProof
                    ? { mcpBorrowProof: { ...description.mcpBorrowProof } }
                    : {}),
                  ...(description.actionRisk
                    ? {
                        actionRiskFingerprint: description.actionRisk.fingerprint,
                        actionDomain: description.actionRisk.domain,
                        ...(description.actionRisk.domain === 'worktree'
                          ? {
                              worktreeReviewScope:
                                description.grantOffers?.find(
                                  (candidate) =>
                                    candidate.contractId === 'builtin.worktree.action-scope',
                                )?.scope ?? null,
                            }
                          : {}),
                        ...(description.mutationEvidence
                          ? { actionTargetStamp: description.mutationEvidence.stamp }
                          : {}),
                      }
                    : {}),
                  ...(description.shellRisk
                    ? {
                        shellRiskFingerprint: description.shellRisk.fingerprint,
                        ...(description.requiresApproval ? { shellHumanOnly: true } : {}),
                      }
                    : {}),
                  ...(description.readOnlyShellHandoff ? { readOnlyShellHandoff: true } : {}),
                  ...(description.autoReviewKey
                    ? { autoReviewKey: description.autoReviewKey }
                    : {}),
                  ...(workspaceCommandDigest ? { workspaceCommandDigest } : {}),
                  ...(description.commandDigest
                    ? { commandDigest: description.commandDigest }
                    : {}),
                  ...(description.worktreeAuthorization
                    ? { worktreeAuthorization: description.worktreeAuthorization }
                    : {}),
                  ...(description.autoReview ? { autoReview: description.autoReview } : {}),
                  ...(description.internalRecordOnly ? { internalRecordOnly: true } : {}),
                  ...(description.approvalExempt
                    ? { approvalExempt: description.approvalExempt }
                    : {}),
                  ...(description.executionScope
                    ? { executionScope: description.executionScope }
                    : {}),
                }
              : null,
          },
        },
      };
      snapshots.set(controlProof.snapshot, { policy, description });
      if (description?.nativeFileTarget && controlProof.snapshot.data.capability)
        nativeFileObservations.set(
          controlProof.snapshot.data.capability,
          structuredClone(description.nativeFileTarget),
        );
      const grantOffers: GrantOffer[] = [];
      if (
        policy.workspaceTrust &&
        description?.hardAllowed &&
        policy.allowed.some((entry) => matches(entry, request))
      ) {
        for (const raw of description.grantOffers ?? []) {
          const candidate = parseGrantCandidate(raw);
          const policyBindings = [];
          for (const capability of candidate.bindings) {
            const binding = await reuse(request, capability, candidate, {
              ...controlProof,
              allowed: false,
              revision: boundRevision,
            });
            if (!binding) break;
            policyBindings.push({ capability, ...binding });
          }
          if (policyBindings.length === candidate.bindings.length)
            grantOffers.push({ ...candidate, policyBindings });
        }
      }
      if (
        description?.desktopApplication &&
        !description.guiSession &&
        policy.mode === 'auto' &&
        grantOffers.length === 1 &&
        grantOffers[0]?.policyBindings[0]?.satisfiesCheck
      ) {
        Object.assign(controlProof.snapshot.data, { desktopReview: grantOffers[0] });
      }
      if (policy.mode === 'auto' && grantOffers[0]?.contractId === 'builtin.mcp.auto-query')
        Object.assign(controlProof.snapshot.data, { mcpQueryReview: grantOffers[0] });
      const offerProof = { ...controlProof, ...(grantOffers.length ? { grantOffers } : {}) };
      const deny = (reason: string): PermissionDecision => ({
        ...controlProof,
        allowed: false,
        revision: boundRevision,
        reason,
      });
      if (
        !description ||
        !matches(description, request) ||
        !policy.allowed.some((entry) => matches(entry, request))
      )
        return deny('capability_not_allowed');
      if (!description.hardAllowed)
        return deny(description.denialReason ?? 'capability_unavailable');
      // Model authority is kind-specific and does not grant a namesake Tool access to a Workspace.
      if (request.kind === 'model')
        return { ...offerProof, allowed: true, revision: boundRevision };
      if (!policy.workspaceTrust) return deny('workspace_untrusted');
      if (description.browserSiteConsent) {
        return {
          ...deny('approval_required'),
          ...offerProof,
          approval: {
            request: { mode: policy.mode, reason: 'approval_required', browserSiteConsent: true },
            options: approvalOptions(grantOffers),
          },
        };
      }
      if (description.guiSession) {
        if (grantOffers.filter((offer) => !grantTask(offer)).length !== 1)
          return deny('gui_session_scope_unavailable');
        return {
          ...deny('approval_required'),
          ...offerProof,
          approval: {
            request: {
              mode: policy.mode,
              reason: 'approval_required',
              guiSession: description.guiSession,
              ...(description.guiRequestedApp && description.guiTarget
                ? {
                    guiTarget: {
                      requestedApp: description.guiRequestedApp,
                      ...description.guiTarget,
                    },
                  }
                : {}),
              ...(description.macosGuiShell
                ? { macosGuiShell: true, executionScope: description.executionScope! }
                : {}),
              effects: [...description.effects],
            },
            options: approvalOptions(grantOffers),
          },
        };
      }
      if (policy.mode === 'auto' && description.actionRisk && !description.requiresApproval) {
        if (
          !supportsAction(
            description.actionRisk.domain,
            request.kind,
            request.definitionId,
            request.definitionVersion,
          ) ||
          description.shellRisk
        )
          return deny('action_review_invalid');
        return {
          ...deny('approval_required'),
          actionRisk: description.actionRisk,
          approval: {
            request: {
              mode: policy.mode,
              reason: 'approval_required',
              effects: [...description.effects],
            },
            options: approvalOptions(),
          },
        };
      }
      if (
        description.approvalExempt === 'builtin.browser' ||
        description.approvalExempt === 'builtin.task' ||
        description.approvalExempt === 'builtin.files.temporary' ||
        description.approvalExempt === 'builtin.image-generation'
      )
        return { ...offerProof, allowed: true, revision: boundRevision };
      // The Tool can schedule only its typed Job. The Job owns the one-time
      // checkout approval and can never use a parent or command-prefix grant.
      if (description.shellWorktreeTarget && request.kind === 'tool') {
        return policy.allowed.some(
          ({ kind, definitionId, definitionVersion }) =>
            kind === 'job' && definitionId === 'shell.command' && definitionVersion === '1',
        )
          ? { ...controlProof, allowed: true, revision: boundRevision }
          : deny('capability_not_allowed');
      }
      if (description.macosGuiShell && request.kind === 'tool') {
        const job = {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
        } as const;
        return policy.allowed.some((entry) => sameCapability(entry, job))
          ? { ...controlProof, allowed: true, revision: boundRevision }
          : deny('capability_not_allowed');
      }
      if (!description.requiresApproval && policy.mode === 'full')
        return { ...offerProof, allowed: true, revision: boundRevision };
      // This Tool can only submit the typed shell.command Job. The dispatching Job
      // owns approval of the actual user process.
      if (description.windowsNativeUserProcess && request.kind === 'tool')
        return { ...controlProof, allowed: true, revision: boundRevision };
      if (
        policy.mode === 'accept_edits' &&
        (description.schedulesWindowsShellJob ||
          (description.shellRisk &&
            request.kind === 'tool' &&
            request.definitionVersion === '1' &&
            ['shell.execute', 'shell.launch'].includes(request.definitionId))) &&
        policy.allowed.some(
          ({ kind, definitionId, definitionVersion }) =>
            kind === 'job' && definitionId === 'shell.command' && definitionVersion === '1',
        )
      )
        return { ...controlProof, allowed: true, revision: boundRevision };
      const nativeUserProcessJob =
        description.windowsNativeUserProcess === true && request.kind === 'job';
      const hazardous =
        description.shellRisk &&
        request.definitionVersion === '1' &&
        ((request.kind === 'job' && request.definitionId === 'shell.command') ||
          (request.kind === 'tool' &&
            ['shell.execute', 'shell.launch'].includes(request.definitionId)));
      if (
        hazardous &&
        policy.mode !== 'full' &&
        !(policy.mode === 'auto' && request.kind === 'tool')
      ) {
        const review = policy.mode === 'auto' && !description.requiresApproval;
        return {
          ...deny('approval_required'),
          ...(review ? { shellRisk: description.shellRisk } : {}),
          approval: {
            request: {
              mode: policy.mode,
              reason: 'approval_required',
              ...(description.mcpEffectProof ? { mcpEffectProof: description.mcpEffectProof } : {}),
              ...(description.actionTarget ? { actionTarget: description.actionTarget } : {}),
              ...(nativeUserProcessJob ? { windowsNativeUserProcess: true } : {}),
              effects: [...description.effects],
              ...(description.executionScope ? { executionScope: description.executionScope } : {}),
              ...(!nativeUserProcessJob &&
              request.input &&
              typeof request.input === 'object' &&
              !Array.isArray(request.input) &&
              request.input.access
                ? { shellAccess: parseAccess(request.input.access) }
                : {}),
            },
            options: approvalOptions(),
          },
        };
      }
      const safeRead =
        description.safeRead && description.effects.every((effect) => effect === 'read');
      const workspaceEdit = description.effects.every(
        (effect) => effect === 'read' || effect === 'workspace_write',
      );
      // Only the sealed parent can select a default target. Its Jobs still need Store proof.
      const scopedWorkspace =
        !description.worktreeAuthorization &&
        description.executionScope?.filesystem === 'workspace_write' &&
        description.executionScope.network === 'none';
      if (
        !description.requiresApproval &&
        !nativeUserProcessJob &&
        (safeRead ||
          description.internalRecordOnly === true ||
          (policy.mode === 'accept_edits' &&
            !policy.manualApproval &&
            (workspaceEdit || scopedWorkspace || managedCreate)))
      )
        return { ...offerProof, allowed: true, revision: boundRevision };
      // Only the registered adapter can mark an ordinary operation for Auto.
      // The hazard, trust and independent approval checks take precedence.
      if (
        policy.mode === 'auto' &&
        !description.requiresApproval &&
        description.autoReview === 'none'
      )
        return { ...offerProof, allowed: true, revision: boundRevision };
      const shellAccess =
        description.commandDigest &&
        description.executionScope &&
        !description.windowsNativeUserProcess &&
        description.definitionVersion === '1' &&
        ['shell.execute', 'shell.launch', 'shell.command'].includes(description.definitionId) &&
        request.input &&
        typeof request.input === 'object' &&
        !Array.isArray(request.input) &&
        request.input.access
          ? parseAccess(request.input.access)
          : undefined;
      const reason = 'approval_required';
      return {
        ...offerProof,
        allowed: false,
        revision: boundRevision,
        reason,
        approval: {
          request: {
            mode: policy.mode,
            reason,
            ...(description.mcpEffectProof ? { mcpEffectProof: description.mcpEffectProof } : {}),
            ...(description.actionTarget ? { actionTarget: description.actionTarget } : {}),
            ...(nativeUserProcessJob ? { windowsNativeUserProcess: true } : {}),
            ...(shellAccess ? { shellAccess } : {}),
            ...(description.shellWorktreeTarget
              ? { shellWorktreeTarget: description.shellWorktreeTarget }
              : {}),
            effects: [...description.effects],
            ...(description.executionScope ? { executionScope: description.executionScope } : {}),
          },
          options: approvalOptions(grantOffers),
        },
      };
    },
  };
  return {
    toolDispatchOrder: policy.toolDispatchOrder,
    reuseRevision: reuse,
    async consumesExecutionConfirmation(request, decision) {
      const facts = decision.snapshot && snapshots.get(decision.snapshot);
      return !!(
        facts?.policy.workspaceTrust &&
        facts.description?.hardAllowed &&
        !facts.description.browserSiteConsent &&
        !facts.description.guiSession &&
        !facts.description.macosGuiShell &&
        matches(facts.description, request) &&
        facts.policy.allowed.some((entry) => matches(entry, request))
      );
    },
    async authorize(request) {
      return sealWorktreeDecision(await policy.authorize(request));
    },
  };
}

export {
  createDefaultAfterTurnPolicy,
  type DefaultAfterTurnCurrent,
  type DefaultAfterTurnInput,
} from './after-turn';
export {
  builtinCapability,
  builtinTaskToolIds,
  builtinToolEffect,
  createMcpSourceCapabilityDescription,
  hostReadOnlyTool,
  isBuiltinTaskTool,
  planningEffect,
  taskToolCapability,
} from './capabilities';
export { createPermissionCheckContextReader } from './check-context';
export { createBusinessPermissionPolicy } from './constraints';
export { dispatchScopeLeaves } from './dispatch-scope';
export { intersectPermissionPolicies } from './inheritance';
export { restrictedReviewText } from './review-material';
