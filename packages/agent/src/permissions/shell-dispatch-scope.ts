import type { JobContext } from '../extensions';
import { desktopProof, hasDesktopGrant } from '../jobs/desktop-application';
import { AgentError } from '../storage/types';
import { dispatchScopeLeaves } from './dispatch-scope';
/** Interpret only the original accepted default-policy tree, including delegated AND policies. */
export function acceptedScopeLeaves(context: JobContext, definitionId: string) {
  const authorization = context.dispatchAuthorization;
  const leaves: {
    mode: string;
    executionScope: unknown;
    nativeUserProcess: boolean;
    macosGui: boolean;
    guiCommandGrant: boolean;
  }[] = [];
  if (!authorization?.revision) throw new AgentError('shell_dispatch_scope_unavailable');
  for (const { namespace, data } of dispatchScopeLeaves(
    authorization.snapshot,
    'shell_dispatch_scope_unavailable',
  )) {
    const capability = data.capability;
    if (
      namespace !== 'builtin.permissions' ||
      data.workspaceTrust !== true ||
      typeof data.mode !== 'string' ||
      !['accept_edits', 'auto', 'full'].includes(data.mode) ||
      !capability ||
      typeof capability !== 'object' ||
      Array.isArray(capability) ||
      capability.kind !== 'job' ||
      capability.definitionId !== definitionId ||
      capability.definitionVersion !== '1' ||
      capability.hardAllowed !== true
    )
      throw new AgentError('shell_dispatch_scope_unavailable');
    const grant = authorization.acceptedGrant;
    const scope = grant?.scope;
    const guiCommandGrant = !!(
      capability.guiSession === 'shell.command' &&
      grant?.contractId === 'builtin.gui.session' &&
      scope &&
      typeof scope === 'object' &&
      !Array.isArray(scope) &&
      scope.tool === 'shell.command' &&
      typeof scope.gui === 'string' &&
      !!scope.gui.trim() &&
      capability.desktopApplication === undefined &&
      typeof capability.commandDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(capability.commandDigest) &&
      scope.commandDigest === capability.commandDigest
    );
    leaves.push({
      guiCommandGrant,
      mode: data.mode,
      executionScope: capability.executionScope,
      nativeUserProcess: capability.windowsNativeUserProcess === true,
      macosGui: capability.macosGuiShell === true,
    });
  }
  return leaves;
}
/** The adapter has already rebound the command to the accepted digest. A
 * session grant must independently match every authority at host launch. */
export function hasGuiCommandGrant(context: JobContext): boolean {
  if (context.dispatchAuthorization?.acceptedGrant?.contractId !== 'builtin.gui.session')
    return false;
  const leaves = acceptedScopeLeaves(context, 'shell.command');
  return (
    leaves.length > 0 &&
    leaves.every(
      ({ macosGui, guiCommandGrant, executionScope }) =>
        macosGui &&
        guiCommandGrant &&
        !!executionScope &&
        typeof executionScope === 'object' &&
        'filesystem' in executionScope &&
        executionScope.filesystem === 'full_access' &&
        'network' in executionScope &&
        executionScope.network === 'internet',
    )
  );
}

export function hostFilesystemScope(
  context: JobContext,
  definitionId = 'shell.command',
): 'workspace_write' | 'full_access' {
  return acceptedScopeLeaves(context, definitionId).every((leaf) => leaf.mode === 'full')
    ? 'full_access'
    : 'workspace_write';
}
/** Read only the final accepted proof, intersecting independent filesystem and network grants. */
export function hostExecutionScope(
  context: JobContext,
  definitionId = 'shell.command',
  requireNativeUserProcess = false,
) {
  let filesystem: 'workspace_write' | 'full_access' = 'full_access';
  let network: 'none' | 'internet' = 'internet';
  const leaves = acceptedScopeLeaves(context, definitionId);
  for (const leaf of leaves) {
    if (
      requireNativeUserProcess &&
      (!leaf.nativeUserProcess ||
        !leaf.executionScope ||
        typeof leaf.executionScope !== 'object' ||
        Array.isArray(leaf.executionScope) ||
        !('filesystem' in leaf.executionScope) ||
        leaf.executionScope.filesystem !== 'full_access' ||
        !('network' in leaf.executionScope) ||
        leaf.executionScope.network !== 'internet')
    )
      throw new AgentError('windows_native_shell_authority_missing');
    // Older trusted adapter proofs never contained a per-call escalation. Keep
    // their mode ceiling; a missing field cannot widen an approved call.
    const scope =
      leaf.executionScope ??
      (leaf.macosGui
        ? undefined
        : {
            filesystem: leaf.mode === 'full' ? 'full_access' : 'workspace_write',
            network: leaf.mode === 'full' ? 'internet' : 'none',
          });
    if (
      !scope ||
      typeof scope !== 'object' ||
      Array.isArray(scope) ||
      Object.keys(scope).some((key) => !['filesystem', 'network'].includes(key)) ||
      !('filesystem' in scope) ||
      (scope.filesystem !== 'workspace_write' && scope.filesystem !== 'full_access') ||
      !('network' in scope) ||
      (scope.network !== 'none' && scope.network !== 'internet')
    )
      throw new AgentError('shell_dispatch_scope_unavailable');
    if (scope.filesystem === 'workspace_write') filesystem = 'workspace_write';
    if (scope.network === 'none') network = 'none';
  }
  const desktop = leaves.some((leaf) => leaf.macosGui) ? desktopProof(context) : undefined;
  const gui = leaves.some((leaf) => leaf.macosGui);
  if (
    gui &&
    (!leaves.every(
      (leaf) =>
        leaf.macosGui &&
        (leaf.guiCommandGrant ||
          (desktop && (leaf.mode === 'full' || hasDesktopGrant(context, desktop))) ||
          (leaf.mode === 'auto'
            ? context.dispatchAuthorization?.directApproval === 'model' ||
              (context.dispatchAuthorization?.directApproval === 'human' &&
                context.dispatchAuthorization.materialReviewed === true)
            : context.dispatchAuthorization?.directApproval === 'human')),
    ) ||
      filesystem !== 'full_access' ||
      network !== 'internet')
  )
    throw new AgentError('macos_gui_shell_approval_required');
  return { filesystem, network, ...(gui ? { gui: true as const } : {}) };
}
