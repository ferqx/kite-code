import { createHash } from 'node:crypto';
import type { AuthorizationRequest, PermissionDecision, Permissions } from './extensions';
import { canonicalJson } from './json';
import { AgentError, type Json } from './storage/types';

export interface CapabilityBinding {
  readonly kind: 'model' | 'tool' | 'job';
  readonly definitionId: string;
  readonly definitionVersion: string;
}
export interface GrantCandidate {
  readonly ruleId: string;
  readonly contractId: string;
  readonly scope: Json;
  readonly scopeDigest: string;
  readonly bindings: readonly CapabilityBinding[];
  readonly presentation: { readonly label: string; readonly details: readonly string[] };
}
export interface GrantPolicyBinding {
  readonly capability: CapabilityBinding;
  readonly reuseRevision: string;
  /** Explicit trusted permission to satisfy this policy's default check. */
  readonly satisfiesCheck?: true;
  readonly requireApproval?: boolean;
}
export interface GrantOffer extends GrantCandidate {
  readonly policyBindings: readonly GrantPolicyBinding[];
}
export type ApprovalOption =
  | {
      readonly optionId: string;
      readonly kind: 'once';
      readonly presentation: GrantCandidate['presentation'];
    }
  | (GrantOffer & { readonly optionId: string; readonly kind: 'scope' });
export interface GrantUse {
  readonly grantId: string;
  readonly revision: string;
  readonly acceptedRevision: string;
  readonly offer: GrantOffer;
  readonly binding: CapabilityBinding;
  readonly reuseRevision: string;
}
export const grantDigest = (value: Json): string =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
export const sameCapability = (a: CapabilityBinding, b: CapabilityBinding): boolean =>
  a.kind === b.kind &&
  a.definitionId === b.definitionId &&
  a.definitionVersion === b.definitionVersion;
export const capabilityKey = (binding: CapabilityBinding): string =>
  canonicalJson(binding as unknown as Json);
export function grantScopeDigest(
  candidate: Pick<GrantCandidate, 'ruleId' | 'contractId' | 'scope' | 'bindings'>,
): string {
  return grantDigest({
    ruleId: candidate.ruleId,
    contractId: candidate.contractId,
    scope: candidate.scope,
    bindings: [...candidate.bindings].sort((a, b) =>
      capabilityKey(a).localeCompare(capabilityKey(b)),
    ) as unknown as Json,
  });
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 8192;
const capability = (value: unknown): value is CapabilityBinding =>
  object(value) &&
  Object.keys(value).sort().join(',') === 'definitionId,definitionVersion,kind' &&
  ['model', 'tool', 'job'].includes(String(value.kind)) &&
  text(value.definitionId) &&
  text(value.definitionVersion);
export function parseGrantCandidate(value: unknown): GrantCandidate {
  if (
    !object(value) ||
    !text(value.ruleId) ||
    !text(value.contractId) ||
    !Object.hasOwn(value, 'scope') ||
    !Array.isArray(value.bindings) ||
    !value.bindings.length ||
    value.bindings.length > 32 ||
    !value.bindings.every(capability) ||
    new Set(value.bindings.map(capabilityKey)).size !== value.bindings.length ||
    !object(value.presentation) ||
    !text(value.presentation.label) ||
    !Array.isArray(value.presentation.details) ||
    !value.presentation.details.every(text)
  )
    throw new AgentError('invalid_grant_offer');
  const candidate = value as unknown as GrantCandidate;
  if (
    candidate.contractId === 'builtin.mcp.task-connection' ||
    candidate.contractId === 'builtin.mcp.session-connection'
  ) {
    const { scope, bindings } = candidate;
    if (
      candidate.ruleId !== 'builtin.mcp.connection' ||
      bindings.length !== 1 ||
      bindings[0]?.kind !== 'tool' ||
      bindings[0].definitionId !== 'mcp.connect' ||
      bindings[0].definitionVersion !== '1' ||
      !object(scope) ||
      (candidate.contractId === 'builtin.mcp.session-connection'
        ? Object.keys(scope).sort().join(',') !== 'identity,serverId'
        : !grantTask(candidate)?.rootSessionId ||
          (Object.hasOwn(scope, 'liveOwnerExecutionId')
            ? !text(scope.liveOwnerExecutionId) ||
              Object.keys(scope).sort().join(',') !== 'identity,liveOwnerExecutionId,serverId,task'
            : Object.keys(scope).sort().join(',') !== 'identity,serverId,task')) ||
      !text(scope.serverId) ||
      !text(scope.identity) ||
      !/^[a-f0-9]{64}$/.test(scope.identity)
    )
      throw new AgentError('invalid_grant_offer');
  }
  if (candidate.scopeDigest !== grantScopeDigest(candidate))
    throw new AgentError('invalid_grant_offer');
  return structuredClone({
    ruleId: candidate.ruleId,
    contractId: candidate.contractId,
    scope: candidate.scope,
    scopeDigest: candidate.scopeDigest,
    bindings: candidate.bindings,
    presentation: candidate.presentation,
  });
}
const taskLabels: Readonly<Record<string, string>> = {
  'builtin.files.export-new': '本任务内允许在此目录新建文本文件',
  'builtin.files.read-slot': '本任务内允许读取此文件',
  'builtin.images.exact-batch': '本任务内允许读取这组图片',
  'builtin.files.exact-location': '本任务内允许编辑此文件',
  'builtin.web.exact-origin': '本任务内允许读取此来源',
  'builtin.web.search-provider': '本任务内允许此搜索服务',
  'builtin.shell.exact-command': '本任务内允许运行此命令',
  'builtin.worktree.action-scope': '本任务内允许在此父目录创建工作树',
  'builtin.mcp.task-connection': '本任务及其直接子任务可使用此连接',
  'builtin.mcp.session-tool': '本任务内允许此查询',
  'builtin.browser.session': '本任务内允许此网站',
  'builtin.gui.session': '本任务内允许此应用',
};

/** Task identity is part of the frozen scope, never an independently supplied client field. */
export function grantTask(offer: GrantCandidate) {
  if (
    !Object.hasOwn(taskLabels, offer.contractId) ||
    !object(offer.scope) ||
    !('task' in offer.scope)
  )
    return;
  const { task } = offer.scope;
  if (
    !object(task) ||
    Object.keys(task).some(
      (key) => !['rootWorkCommandId', 'rootWorkSeq', 'rootSessionId'].includes(key),
    ) ||
    (task.rootSessionId !== undefined && !text(task.rootSessionId)) ||
    !text(task.rootWorkCommandId) ||
    typeof task.rootWorkSeq !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(task.rootWorkSeq)
  )
    throw new AgentError('invalid_grant_offer');
  return {
    rootWorkCommandId: task.rootWorkCommandId,
    rootWorkSeq: task.rootWorkSeq,
    rootSessionId: task.rootSessionId,
  };
}

/** The adapter validates the original domain schema after transactional lifetime verification. */
export function adapterGrantScope(offer: GrantCandidate): Json {
  if (!grantTask(offer) || !object(offer.scope)) return structuredClone(offer.scope);
  const { task: _task, ...scope } = offer.scope;
  return structuredClone(scope);
}

export function taskCandidate(
  request: AuthorizationRequest,
  candidate: GrantCandidate,
  rootSessionId?: string,
): GrantCandidate | undefined {
  const { rootWorkCommandId, rootWorkSeq } = request;
  const { scope, contractId } = candidate;
  if (
    !rootWorkCommandId ||
    !rootWorkSeq ||
    grantTask(candidate) ||
    contractId === 'builtin.mcp.session-tool' ||
    !Object.hasOwn(taskLabels, contractId) ||
    !object(scope) ||
    (contractId === 'builtin.worktree.action-scope' && scope.action !== 'create') ||
    (contractId === 'builtin.browser.session' && scope.origin === '*') ||
    (contractId === 'builtin.gui.session' && !scope.app)
  )
    return;
  const value = {
    ...candidate,
    scope: {
      ...scope,
      task: {
        rootWorkCommandId,
        rootWorkSeq,
        ...(rootSessionId && request.sessionId !== rootSessionId ? { rootSessionId } : {}),
      },
    },
    presentation: {
      label: taskLabels[contractId]!,
      details: candidate.presentation.details.map((line) =>
        line.replaceAll('本会话', '本任务').replaceAll('当前会话', '当前任务'),
      ),
    },
  };
  return { ...value, scopeDigest: grantScopeDigest(value) };
}

export function parseGrantOffer(value: unknown): GrantOffer {
  const candidate = parseGrantCandidate(value);
  if (
    !object(value) ||
    !Array.isArray(value.policyBindings) ||
    value.policyBindings.length !== candidate.bindings.length ||
    !value.policyBindings.every(
      (binding) =>
        object(binding) &&
        capability(binding.capability) &&
        typeof binding.reuseRevision === 'string' &&
        /^[a-f0-9]{64}$/.test(binding.reuseRevision) &&
        (binding.satisfiesCheck === undefined || binding.satisfiesCheck === true) &&
        (binding.requireApproval === undefined || typeof binding.requireApproval === 'boolean') &&
        Object.keys(binding).every((key) =>
          ['capability', 'reuseRevision', 'satisfiesCheck', 'requireApproval'].includes(key),
        ),
    ) ||
    candidate.bindings.some(
      (binding) =>
        (value.policyBindings as { capability: CapabilityBinding }[]).filter(
          (entry: { capability: CapabilityBinding }) => sameCapability(entry.capability, binding),
        ).length !== 1,
    )
  )
    throw new AgentError('invalid_grant_offer');
  return { ...candidate, policyBindings: structuredClone(value.policyBindings) } as GrantOffer;
}
// Keep all candidates for matching existing grants, but issue only one session scope.
export function sessionScope(offer: GrantOffer) {
  const { scope, contractId } = offer;
  if (!object(scope) || scope.task !== undefined) return false;
  switch (contractId) {
    case 'builtin.mcp.session-connection':
    case 'builtin.files.read-slot':
    case 'builtin.images.exact-batch':
    case 'builtin.files.exact-location':
    case 'builtin.web.exact-origin':
    case 'builtin.web.search-provider':
    case 'builtin.shell.exact-command':
      return true;
    case 'builtin.worktree.action-scope':
      return scope.action === 'create' && object(scope.parent) && text(scope.parent.path);
    case 'builtin.browser.session':
      return text(scope.origin) && scope.origin !== '*';
    case 'builtin.gui.session':
      return (
        (scope.tool === 'browser.execute' && Object.keys(scope).length === 1) ||
        (text(scope.app) && scope.app !== '*' && text(scope.identity)) ||
        (scope.tool === 'shell.command' && text(scope.gui) && text(scope.commandDigest))
      );
    default:
      return false;
  }
}
export function retiredBrowserGrant({ contractId, scope }: GrantOffer) {
  return contractId === 'builtin.browser.session' && object(scope) && scope.origin === '*';
}
export function approvalOptions(offers: readonly GrantOffer[] = []): ApprovalOption[] {
  const session = offers.find(sessionScope);
  const choices = session
    ? [session]
    : offers.filter(
        (o) =>
          o.contractId.startsWith('builtin.mcp.') ||
          (!Object.hasOwn(taskLabels, o.contractId) &&
            o.contractId !== 'builtin.shell.workspace-command'),
      );
  const direct =
    session?.contractId === 'builtin.mcp.session-connection'
      ? '允许连接'
      : session?.contractId === 'builtin.browser.session'
        ? '允许访问此网站'
        : session?.contractId === 'builtin.gui.session'
          ? '允许操作此应用'
          : undefined;
  const once: ApprovalOption = {
    optionId: 'once',
    kind: 'once',
    presentation: { label: '允许一次', details: [] },
  };
  return [
    ...(direct ? [] : [once]),
    ...choices.map((offer) => ({
      ...parseGrantOffer(offer),
      ...(session
        ? {
            presentation: {
              label: direct ?? '允许后续执行',
              details:
                offer.contractId === 'builtin.worktree.action-scope'
                  ? [String((offer.scope as { parent: { path: string } }).parent.path)]
                  : offer.presentation.details,
            },
          }
        : {}),
      kind: 'scope' as const,
      optionId: `scope-${offer.scopeDigest}`,
    })),
  ];
}
export function selectedApprovalOption(request: unknown, optionId: unknown): ApprovalOption {
  if (!object(request) || !Array.isArray(request.options) || !text(optionId))
    throw new AgentError('interaction_answer_invalid');
  const selected = request.options.filter(
    (option) => object(option) && option.optionId === optionId,
  );
  if (selected.length !== 1) throw new AgentError('interaction_answer_invalid');
  const option = selected[0];
  if (!object(option) || (option.kind !== 'once' && option.kind !== 'scope'))
    throw new AgentError('interaction_answer_invalid');
  if (option.kind === 'scope') parseGrantOffer(option);
  return structuredClone(option) as unknown as ApprovalOption;
}
// Only an explicitly bounded child read may project an equivalent operation
// onto another live registration. The consuming policy is last in the AND tree.
function childRead(request: AuthorizationRequest, offer: GrantOffer) {
  if (
    offer.contractId !== 'builtin.mcp.session-tool' ||
    offer.ruleId !== 'builtin.mcp.tool' ||
    request.kind !== 'tool' ||
    !/^mcp\.[A-Za-z0-9_-]+\.[a-f0-9]{32}$/.test(request.definitionId) ||
    offer.bindings.length !== 1 ||
    !sameCapability(offer.bindings[0]!, request) ||
    !object(offer.scope)
  )
    return;
  const task = grantTask(offer);
  if (
    task &&
    (!task.rootSessionId ||
      task.rootSessionId === request.sessionId ||
      task.rootWorkCommandId !== request.rootWorkCommandId ||
      task.rootWorkSeq !== request.rootWorkSeq)
  )
    return;
  const { registration, boundary, mcpReadProof } = offer.scope;
  if (
    ![registration, boundary, mcpReadProof].every(
      (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
    )
  )
    return;
  return canonicalJson({ ...offer.scope, registration: null });
}

export const reuseOfferedGrantRevision: NonNullable<Permissions['reuseRevision']> = async (
  _request,
  capability,
  candidate,
  decision,
) => {
  const binding = decision.grantOffers
    ?.find((offer) => offer.scopeDigest === candidate.scopeDigest)
    ?.policyBindings.find((binding) => sameCapability(binding.capability, capability));
  return binding
    ? {
        reuseRevision: binding.reuseRevision,
        ...(binding.satisfiesCheck ? { satisfiesCheck: true as const } : {}),
        ...(binding.requireApproval === undefined
          ? {}
          : { requireApproval: binding.requireApproval }),
      }
    : null;
};

/** Every participant supplies a binding, including a participant that already allows this call. */
export async function intersectGrantOffers(
  request: AuthorizationRequest,
  participants: readonly { permissions: Permissions; decision: PermissionDecision }[],
): Promise<GrantOffer[]> {
  const candidates = participants.flatMap(({ decision }) => decision.grantOffers ?? []);
  const result: GrantOffer[] = [];
  for (const candidate of candidates) {
    if (result.some((offer) => offer.scopeDigest === candidate.scopeDigest)) continue;
    const common = childRead(request, candidate);
    if (
      common &&
      !participants
        .at(-1)
        ?.decision.grantOffers?.some((offer) => offer.scopeDigest === candidate.scopeDigest)
    )
      continue;
    const policyBindings: GrantPolicyBinding[] = [];
    let supported = true;
    for (const binding of candidate.bindings) {
      const revisions: GrantPolicyBinding[] = [];
      for (const participant of participants) {
        const decision = participant.decision;
        if (
          (!decision.allowed && !decision.approval && !decision.check) ||
          !participant.permissions.reuseRevision
        ) {
          supported = false;
          break;
        }
        const local = decision.grantOffers?.find(
          (offer) =>
            (offer.scopeDigest === candidate.scopeDigest ||
              (common !== undefined && childRead(request, offer) === common)) &&
            canonicalJson([...offer.bindings].map(capabilityKey).sort()) ===
              canonicalJson([...candidate.bindings].map(capabilityKey).sort()),
        );
        if ((decision.approval || common) && !local) {
          supported = false;
          break;
        }
        const revision = await participant.permissions.reuseRevision(
          request,
          binding,
          common && local ? local : candidate,
          decision,
        );
        if (!revision) {
          supported = false;
          break;
        }
        revisions.push({
          capability: binding,
          ...revision,
          requireApproval: revision.requireApproval ?? decision.check?.requireApproval === true,
        });
      }
      if (!supported) break;
      policyBindings.push({
        capability: binding,
        reuseRevision: grantDigest(revisions as unknown as Json),
        requireApproval: revisions.some((revision) => revision.requireApproval === true),
        ...(participants.every(
          ({ decision }, index) => !decision.check || revisions[index]?.satisfiesCheck,
        )
          ? { satisfiesCheck: true as const }
          : {}),
      });
    }
    if (supported) result.push({ ...candidate, policyBindings });
  }
  return result;
}

/** Human approval scopes that can be applied only after a current Shell review. */
export function isShellHandoffContract(id: unknown) {
  return id === 'builtin.shell.session-command' || id === 'builtin.shell.persistent-prefix';
}
