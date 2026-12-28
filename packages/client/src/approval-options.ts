import type { PermissionGrantPage } from './generated/api';

/** Display and select frozen server options; this reader never creates an authorization scope. */
export interface ApprovalOptionView {
  readonly optionId: string;
  readonly kind: 'once' | 'scope';
  readonly presentation: { readonly label: string; readonly details: readonly string[] };
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Only this exact workspace-wide grant may have another originating Session. */
export function isWorkspaceShellPrefixGrant(grant: PermissionGrantPage['items'][number]['grant']) {
  const { scope, bindings, definitionId, kind } = grant;
  return (
    grant.ruleId === 'builtin.shell.command' &&
    grant.contractId === 'builtin.shell.persistent-prefix' &&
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
    scope.prefix.every((arg) => typeof arg === 'string' && arg.length > 0)
  );
}

export function readApprovalOptions(request: unknown): readonly ApprovalOptionView[] {
  if (!record(request) || !Array.isArray(request.options) || !request.options.length) return [];
  const options: ApprovalOptionView[] = [];
  const ids = new Set<string>();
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
    options.push({
      optionId: option.optionId,
      kind: option.kind,
      presentation: { label: option.presentation.label, details: [...option.presentation.details] },
    });
  }
  return options.filter((option) => option.kind === 'once').length === 1 ? options : [];
}

const object = (value: unknown) => (record(value) ? value : undefined);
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
      const contributions = Array.isArray(entry.policies) ? entry.policies.map(object) : [];
      if (
        Object.keys(entry).length === 2 &&
        contributions.length > 0 &&
        contributions.length <= 2 &&
        contributions.every(
          (contribution, index) =>
            contribution?.scope === (index === 0 ? 'parent' : 'child') &&
            Object.keys(contribution).length === 3 &&
            typeof contribution.revision === 'string' &&
            contribution.revision.length > 0 &&
            (contribution.request === null || object(contribution.request) !== undefined),
        )
      )
        pending.push(...contributions.map((contribution) => contribution!.request));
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
        !reads.every(
          (p) =>
            valid(p) ||
            (typeof p === 'string' &&
              p.length <= 4096 &&
              /^\.kite-inputs\/[a-f0-9]{64}\/input-[\p{L}\p{N}_ .-]+\.(?:txt|md|csv|json)$/u.test(
                p,
              )),
        ) ||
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
