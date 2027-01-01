import { matchesSessionTool } from './child-task-read-grant';
import type { Interaction, PermissionGrantPage } from './generated/api';

/** Display and select frozen server options; this reader never creates an authorization scope. */
export interface ApprovalOptionView {
  readonly optionId: string;
  readonly kind: 'once' | 'scope';
  readonly future?: true;
  readonly access?: 'site' | 'app' | 'connection';
  readonly target?: string;
  readonly shellCommand?: string;
  readonly legacyComputer?: true;
  readonly presentation: { readonly label: string; readonly details: readonly string[] };
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A workspace rule retains its originating Session in the shared directory. */
export function isWorkspaceShellPrefixGrant(grant: PermissionGrantPage['items'][number]['grant']) {
  const { scope, bindings, definitionId, kind } = grant;
  return (
    grant.ruleId === 'builtin.shell.command' &&
    (grant.contractId === 'builtin.shell.persistent-prefix' ||
      grant.contractId === 'builtin.shell.workspace-command') &&
    grant.definitionVersion === '1' &&
    (kind === 'job'
      ? definitionId === 'shell.command'
      : definitionId === 'shell.execute' || definitionId === 'shell.launch') &&
    bindings.length === 1 &&
    bindings[0]?.kind === kind &&
    bindings[0].definitionId === definitionId &&
    bindings[0].definitionVersion === grant.definitionVersion &&
    record(scope) &&
    Object.keys(scope).length === 2 &&
    typeof scope.environmentDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(scope.environmentDigest) &&
    Array.isArray(scope.prefix) &&
    scope.prefix.length === 2 &&
    (grant.contractId !== 'builtin.shell.workspace-command' ||
      (scope.prefix[0] === 'git' && scope.prefix[1] === 'ls-remote')) &&
    scope.prefix.every((arg) => typeof arg === 'string' && arg.length > 0)
  );
}

type ApprovalCard = Pick<
  Interaction,
  'definitionId' | 'definitionVersion' | 'sessionId' | 'presentationSessionId' | 'executionId'
>;
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

// Validate the frozen target before displaying a reusable choice. The Store
// separately verifies the full option digest and current authority at dispatch.
function matchesMcpScope(
  option: Record<string, unknown>,
  request: Record<string, unknown>,
  card: ApprovalCard,
) {
  const session = option.contractId === 'builtin.mcp.session-connection';
  const owner = session || option.contractId === 'builtin.mcp.task-connection';
  const query = option.contractId === 'builtin.mcp.session-tool';
  const family = typeof option.optionId === 'string' && option.optionId.startsWith('family-');
  if (!owner && !query)
    return (
      (!family || matchesSessionTool(option, card.definitionId, card.definitionVersion)) &&
      card.definitionId !== 'mcp.connect' &&
      !/^mcp\.[^.]+\.[a-f0-9]{32}$/.test(card.definitionId)
    );
  const scope = object(option.scope);
  const binding =
    Array.isArray(option.bindings) && option.bindings.length === 1
      ? object(option.bindings[0])
      : undefined;
  if (
    !scope ||
    binding?.kind !== 'tool' ||
    binding.definitionId !== card.definitionId ||
    binding.definitionVersion !== card.definitionVersion
  )
    return false;
  if (owner) {
    const task = object(scope.task);
    return (
      option.ruleId === 'builtin.mcp.connection' &&
      card.definitionId === 'mcp.connect' &&
      card.definitionVersion === '1' &&
      typeof scope.serverId === 'string' &&
      scope.serverId === object(request.input)?.serverId &&
      digest(scope.identity) &&
      (session
        ? Object.keys(scope).sort().join(',') === 'identity,serverId' &&
          digest(option.scopeDigest) &&
          (family || option.optionId === 'scope-' + option.scopeDigest)
        : !family &&
          task?.rootSessionId === card.sessionId &&
          card.sessionId === card.presentationSessionId &&
          (scope.liveOwnerExecutionId === undefined ||
            scope.liveOwnerExecutionId === card.executionId))
    );
  }
  return (
    option.ruleId === 'builtin.mcp.tool' &&
    /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(card.definitionId) &&
    digest(card.definitionVersion) &&
    digest(scope.registration) &&
    digest(scope.boundary) &&
    (!family || (!scope.task && digest(scope.mcpReadProof)))
  );
}

function accessTarget(
  request: Record<string, unknown>,
  card: ApprovalCard,
  option: Record<string, unknown>,
  scope: Record<string, unknown>,
) {
  if (
    card.definitionVersion !== '1' ||
    request.definitionId !== card.definitionId ||
    request.definitionVersion !== card.definitionVersion ||
    !matchesSessionTool(option, card.definitionId, card.definitionVersion)
  )
    return;
  const input = object(request.input);
  if (!Array.isArray(option.bindings)) return;
  if (option.contractId === 'builtin.browser.session') {
    const bindings = option.bindings;
    if (
      bindings.length !== 2 ||
      !['browser.open', 'browser.navigate'].every((id) => matchesSessionTool(option, id, '1'))
    )
      return;
    if (typeof input?.url !== 'string' || !URL.canParse(input.url)) return;
    const url = new URL(input.url);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.origin !== scope.origin ||
      Object.keys(scope).length !== 1
    )
      return;
    return { access: 'site' as const, target: url.origin };
  }
  if (option.bindings.length !== 1) return;
  if (
    card.definitionId === 'computer.execute' &&
    scope.tool === 'computer.execute' &&
    Object.keys(scope).length === 1 &&
    !input?.app
  )
    return { legacyComputer: true as const };
  if (
    scope.tool === 'browser.execute' &&
    card.definitionId === scope.tool &&
    Object.keys(scope).length === 1
  )
    return { access: 'app' as const, target: '内置浏览器' };
  const job = card.definitionId === 'shell.command';
  if (job && scope.tool === 'shell.command') {
    if (
      typeof scope.gui !== 'string' ||
      !scope.gui.trim() ||
      scope.gui !== input?.gui ||
      !digest(scope.commandDigest) ||
      typeof input.command !== 'string' ||
      !input.command
    )
      return;
    return { access: 'app' as const, target: scope.gui, shellCommand: input.command };
  }
  const target = object(object(request.policy)?.guiTarget);
  if (
    scope.tool !== 'computer.execute' ||
    Object.keys(scope).length !== 3 ||
    (!job && card.definitionId !== scope.tool) ||
    typeof scope.app !== 'string' ||
    !scope.app.trim() ||
    scope.app === '*' ||
    /[\p{Cc}\p{Cf}]/u.test(scope.app) ||
    !digest(scope.identity) ||
    (target
      ? job ||
        typeof input?.app !== 'string' ||
        target.requestedApp !== input.app ||
        target.app !== scope.app ||
        target.identity !== scope.identity
      : scope.app !== (job ? input?.gui : input?.app))
  )
    return;
  return { access: 'app' as const, target: scope.app };
}

export function readApprovalOptions(
  request: unknown,
  card?: ApprovalCard,
): readonly ApprovalOptionView[] {
  if (!record(request) || !Array.isArray(request.options) || !request.options.length) return [];
  if (
    card &&
    (card.definitionId?.startsWith('mcp.') ||
      (typeof request.definitionId === 'string' && request.definitionId.startsWith('mcp.')))
  ) {
    if (
      request.definitionId !== card.definitionId ||
      request.definitionVersion !== card.definitionVersion
    )
      return [];
    const identity = mcpApprovalIdentity(request.policy);
    if (/^mcp\.[^.]+\.[a-f0-9]{32}$/.test(card.definitionId) && !identity?.toolName) return [];
    if (
      card.definitionId === 'mcp.connect' &&
      request.options.some(
        (o) =>
          record(o) &&
          (o.contractId === 'builtin.mcp.task-connection' ||
            o.contractId === 'builtin.mcp.session-connection'),
      ) &&
      (!identity?.serverId ||
        identity.serverId !== object(request.input)?.serverId ||
        !['user', 'workspace'].includes(identity.sourceKind))
    )
      return [];
  }
  const options: ApprovalOptionView[] = [];
  const ids = new Set<string>();
  let legacyComputer = false;
  for (const option of request.options) {
    if (
      !record(option) ||
      typeof option.optionId !== 'string' ||
      !option.optionId ||
      ids.has(option.optionId) ||
      (option.kind !== 'once' && option.kind !== 'scope') ||
      !record(option.presentation) ||
      typeof option.presentation.label !== 'string' ||
      !option.presentation.label ||
      !Array.isArray(option.presentation.details) ||
      !option.presentation.details.every((detail): detail is string => typeof detail === 'string')
    )
      return [];
    ids.add(option.optionId);
    if (card && option.kind === 'scope' && !matchesMcpScope(option, request, card)) continue;
    if (option.contractId === 'builtin.mcp.session-connection') {
      const target = mcpApprovalIdentity(request.policy)?.serverName;
      if (
        !card ||
        card.definitionId !== 'mcp.connect' ||
        option.kind !== 'scope' ||
        !target ||
        request.options.length !== 1
      )
        return [];
      options.push({
        optionId: option.optionId,
        kind: 'scope',
        access: 'connection',
        target,
        future: true,
        presentation: { label: '允许连接', details: [] },
      });
      continue;
    }
    const scope = object(option.scope);
    const isAccess =
      option.contractId === 'builtin.browser.session' ||
      option.contractId === 'builtin.gui.session';
    const access =
      isAccess && option.kind === 'scope' && card && scope && !scope.task
        ? accessTarget(request, card, option, scope)
        : undefined;
    if (access?.legacyComputer) {
      legacyComputer = true;
      continue;
    }
    if (isAccess && !access) continue;
    const future =
      access ||
      (option.kind === 'scope' &&
        request.options.length === 2 &&
        (option.optionId.startsWith('family-') ||
          (option.contractId === 'builtin.mcp.task-connection' &&
            typeof scope?.liveOwnerExecutionId === 'string') ||
          (/^scope-[a-f0-9]{64}$/.test(option.optionId) &&
            !scope?.task &&
            (option.contractId === 'builtin.mcp.session-tool' ||
              (card && matchesSessionTool(option, card.definitionId, card.definitionVersion))))));
    options.push({
      optionId: option.optionId,
      kind: option.kind,
      ...(future ? { future: true as const } : {}),
      ...access,
      // Preserve the full resource description in the grant directory, not in the menu.
      presentation: {
        label: access
          ? access.access === 'site'
            ? '允许访问此网站'
            : '允许操作此应用'
          : option.presentation.label,
        details:
          future && option.contractId !== 'builtin.worktree.action-scope'
            ? []
            : [...option.presentation.details],
      },
    });
  }
  const direct = options.filter((o) => o.access);
  if (direct.length) return direct.length === 1 ? direct : [];
  const once = options.filter((option) => option.kind === 'once');
  if (once.length !== 1) return [];
  if (legacyComputer) return [{ ...once[0]!, legacyComputer: true }];
  return options;
}

// Only collapse the visible queue. Every execution retains its original card.
// Distinct writes must remain inspectable even when their future scope is shared.
function pendingScope(card: Interaction) {
  if (card.kind !== 'approval' || card.state !== 'pending' || !record(card.request)) return;
  const request = card.request;
  const future = readApprovalOptions(request, card).find(
    (o) => o.future && o.optionId.startsWith('family-'),
  );
  if (!future || !Array.isArray(request.options)) return;
  const option = object(request.options.find((o) => record(o) && o.optionId === future.optionId));
  if (!option || !digest(option.scopeDigest)) return;
  const scope = object(option.scope);
  // Only the target varies the access grant. Paths, tabs and individual
  // app actions differ per execution, including between open and navigate.
  if (future.access)
    return JSON.stringify([
      card.originStoreId,
      card.presentationSessionId,
      option.contractId,
      option.scopeDigest,
      future.target,
    ]);
  const resource =
    option.contractId === 'builtin.mcp.session-tool'
      ? [scope?.boundary, scope?.mcpReadProof, card.inputDigest]
      : [
          option.scopeDigest,
          option.contractId === 'builtin.files.read-slot' ? null : card.inputDigest,
        ];
  return JSON.stringify([
    card.originStoreId,
    card.presentationSessionId,
    card.definitionId,
    card.definitionVersion,
    resource,
  ]);
}

export function visibleApprovalCards<T extends Interaction>(
  cards: readonly T[],
  preferred?: (card: T) => boolean,
): T[] {
  const result: T[] = [];
  const groups = new Map<string, number>();
  for (const card of cards) {
    const key = pendingScope(card);
    const position = key === undefined ? undefined : groups.get(key);
    if (position !== undefined) {
      if (preferred?.(card)) result[position] = card;
      continue;
    }
    if (key !== undefined) groups.set(key, result.length);
    result.push(card);
  }
  return result;
}

const object = (value: unknown) => (record(value) ? value : undefined);
function intersectionRequests(entry: Record<string, unknown>) {
  const items = Array.isArray(entry.policies) ? entry.policies.map(object) : [];
  if (
    Object.keys(entry).length === 2 &&
    items.length > 0 &&
    items.length <= 2 &&
    items.every(
      (item, i) =>
        item?.scope === (i === 0 ? 'parent' : 'child') &&
        Object.keys(item).length === 3 &&
        typeof item.revision === 'string' &&
        item.revision.length &&
        (item.request === null || object(item.request) !== undefined),
    )
  )
    return items.map((item) => item!.request);
  return undefined;
}

const label = (v: unknown, n = 200) => {
  if (typeof v !== 'string') return '';
  const text = v
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const points = Array.from(text.slice(0, 2 * n + 2));
  return points.length > n ? points.slice(0, n).join('') + '…' : text;
};

/** Traverse only verified host wrappers. Never project server-supplied arguments or
 * select a more convenient name when parent and child disagree. */
export function mcpApprovalIdentity(policy: unknown) {
  const stack = [policy];
  let visited = 0;
  let original: string | undefined;
  let identity:
    | {
        serverName: string;
        toolName: string;
        actionTarget: string;
        serverId: string;
        sourceKind: string;
      }
    | undefined;
  while (stack.length) {
    if (++visited > 128) return;
    const entry = object(stack.pop());
    if (!entry) continue;
    if (entry.kind === 'parent_child_permission_intersection') {
      const requests = intersectionRequests(entry);
      if (!requests) return;
      stack.push(...requests);
      continue;
    }
    if (entry.kind === 'approval_after_check_timeout') {
      stack.push(entry.originalRequest);
      continue;
    }
    if (Array.isArray(entry.policies)) {
      if (entry.policies.length > 128 - visited) return;
      stack.push(...entry.policies);
      continue;
    }
    const names = object(entry.mcpApprovalNames),
      connection = object(entry.mcpConnectionApproval);
    if (!names && !connection) continue;
    if (names && connection) return;
    // Never use display truncation or whitespace normalization to decide equality.
    const key = JSON.stringify([
      names?.serverName ?? connection?.serverName,
      names?.toolName,
      entry.actionTarget,
      connection?.serverId,
      connection?.sourceKind,
    ]);
    if (original !== undefined && key !== original) return;
    original = key;
    const next = {
      serverName: label(names?.serverName ?? connection?.serverName),
      toolName: label(names?.toolName),
      actionTarget: label(entry.actionTarget, 512),
      serverId: typeof connection?.serverId === 'string' ? connection.serverId : '',
      sourceKind: typeof connection?.sourceKind === 'string' ? connection.sourceKind : '',
    };
    if (
      !next.serverName ||
      (names && !next.toolName) ||
      (connection && (!next.serverId || !next.sourceKind))
    )
      return;
    identity = next;
  }
  return identity;
}

// These are the frozen host policy wrappers, not fields in the model's tool arguments.
export function approvalPolicy(policy: unknown, followIntersections: boolean) {
  const pending = [policy];
  let scope: { outside: boolean; online: boolean } | undefined;
  let access:
    | {
        network?: 'public' | 'localhost' | 'internet' | 'preview';
        paths: string[];
        reads?: string[];
      }
    | undefined;
  let ambiguous = false;
  let worktreeTarget: { action: 'create' | 'write'; path: string } | undefined;
  let nativeWindows = false;
  let macosGui = false;
  let external = false;
  let network = false;
  while (pending.length) {
    const entry = object(pending.pop());
    if (!entry) continue;
    if (followIntersections && entry.kind === 'parent_child_permission_intersection') {
      // The intersection carries each frozen policy inside its contribution's request.
      const requests = intersectionRequests(entry);
      if (requests) pending.push(...requests);
      continue;
    }
    if (Array.isArray(entry.policies)) pending.push(...entry.policies);
    if (entry.kind === 'approval_after_check_timeout') pending.push(entry.originalRequest);
    if (entry.windowsNativeUserProcess === true) nativeWindows = true;
    if (entry.macosGuiShell === true) macosGui = true;
    if (Array.isArray(entry.effects)) {
      if (entry.effects.includes('external')) external = true;
      if (entry.effects.includes('network')) network = true;
    }
    if (entry.executionScope === undefined) continue;
    const { filesystem, network: networkScope } = object(entry.executionScope) ?? {};
    if (
      (filesystem !== 'workspace_write' && filesystem !== 'full_access') ||
      (networkScope !== 'none' && networkScope !== 'internet')
    ) {
      ambiguous = true;
      continue;
    }
    const next = { outside: filesystem === 'full_access', online: networkScope === 'internet' };
    if (scope && (scope.outside !== next.outside || scope.online !== next.online)) ambiguous = true;
    if (entry.shellWorktreeTarget !== undefined) {
      const { action, path: target } = object(entry.shellWorktreeTarget) ?? {};
      if (
        (action !== 'create' && action !== 'write') ||
        typeof target !== 'string' ||
        target.length > 4096 ||
        !target.startsWith('/') ||
        target
          .slice(1)
          .split('/')
          .some((part) => !part || part === '.' || part === '..') ||
        /[\p{Cc}\p{Cf}]/u.test(target) ||
        next.outside ||
        next.online ||
        (worktreeTarget !== undefined &&
          (worktreeTarget.path !== target || worktreeTarget.action !== action))
      )
        ambiguous = true;
      else worktreeTarget = { action, path: target };
    }
    const declared = object(entry.shellAccess);
    if (declared) {
      const net =
        declared.service === 'preview' || declared.service === 'dev' ? 'preview' : declared.network;
      if (declared.service !== undefined && (declared.network !== undefined || net !== 'preview'))
        ambiguous = true;
      const paths = declared.write_paths ?? [];
      const reads = declared.read_paths ?? [];
      const absolute = (p: string) => /^(?:\/|[A-Za-z]:[\\/])/u.test(p);
      const valid = (p: unknown): p is string =>
        typeof p === 'string' &&
        !!p &&
        p.length <= 4096 &&
        !/[\p{Cc}\p{Cf}]/u.test(p) &&
        (absolute(p) || /^[\p{L}\p{N}_-]+\.(?:txt|md|csv|json)$/u.test(p));
      if (
        (net !== undefined &&
          net !== 'preview' &&
          net !== 'localhost' &&
          net !== 'public' &&
          net !== 'internet') ||
        !!net !== next.online ||
        !Array.isArray(paths) ||
        !Array.isArray(reads) ||
        reads.length > 8 ||
        !reads.every(valid) ||
        !paths.every(valid) ||
        paths.some(absolute) !== next.outside ||
        paths.length > 8
      )
        ambiguous = true;
      else {
        const current = { network: net, paths, ...(reads.length ? { reads } : {}) } as const;
        if (access && JSON.stringify(access) !== JSON.stringify(current)) ambiguous = true;
        access = current;
      }
    }
    scope = next;
  }
  if (worktreeTarget && (access || nativeWindows || macosGui)) ambiguous = true;
  return {
    scope,
    ambiguous,
    nativeWindows,
    macosGui,
    external,
    network,
    ...(!ambiguous && !nativeWindows && access ? { access } : {}),
    ...(!ambiguous && worktreeTarget ? { worktreeTarget } : {}),
  };
}
