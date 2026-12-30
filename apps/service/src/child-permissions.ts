import type { AgentRuntime } from '@kite-ai/agent';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import {
  type CapabilityDescription,
  credential,
  type PermissionPolicySnapshot,
  protectedReadPath,
  sensitive,
} from '@kite-ai/agent/permissions';

function startsShell(request: AuthorizationRequest) {
  return (
    request.definitionVersion === '1' &&
    ((request.kind === 'job' && request.definitionId === 'shell.command') ||
      (request.kind === 'tool' &&
        (request.definitionId === 'shell.execute' || request.definitionId === 'shell.launch')))
  );
}

/** Narrow only the child leaf. Root settings and their live revision are unchanged. */
export function childExecutionPolicy(
  request: AuthorizationRequest,
  policy: PermissionPolicySnapshot,
  readOnly: boolean,
): PermissionPolicySnapshot {
  if (policy.mode !== 'full') return policy;
  if (
    startsShell(request) ||
    (readOnly &&
      request.kind === 'tool' &&
      (request.definitionId === 'files.read' ||
        request.definitionId === 'files.view_images' ||
        request.definitionId === 'web_fetch'))
  )
    return { ...policy, mode: 'accept_edits' };
  return policy;
}

export function childTaskCapability(
  request: AuthorizationRequest,
  capability: CapabilityDescription | null,
  readOnly: boolean,
): CapabilityDescription | null {
  if (!capability?.hardAllowed || request.kind === 'model') return capability;
  const deny = (denialReason: string) => ({ ...capability, hardAllowed: false, denialReason });
  if (startsShell(request) && !capability.executionScope)
    return deny('child_shell_confinement_unavailable');
  if (capability.guiSession === 'computer.execute' && !capability.guiTarget)
    return deny('child_computer_target_required');
  if (!readOnly) return capability;
  if (/^(?:mcp\.|builtin\.mcp[./])/.test(request.definitionId)) {
    // A scoped search is purely local. For remote calls only an exact host
    // registration and a validated bounded read can cross the role boundary.
    if (
      request.kind !== 'tool' ||
      capability.kind !== 'tool' ||
      capability.definitionId !== request.definitionId ||
      capability.definitionVersion !== request.definitionVersion
    )
      return deny('read_only_task_denied');
    if (
      request.definitionId === 'mcp.tools.search' &&
      request.definitionVersion === '1' &&
      capability.revision === 'builtin.mcp.discovery:1:1' &&
      capability.safeRead &&
      capability.effects.length === 1 &&
      capability.effects[0] === 'read' &&
      !capability.mcpRegistration &&
      !capability.untrustedMcpTool
    )
      return capability;
    if (
      !/^[a-f0-9]{64}$/.test(capability.mcpReadScope ?? '') ||
      !capability.untrustedMcpTool ||
      !/^[a-f0-9]{64}$/.test(capability.mcpRegistration ?? '') ||
      capability.effects.length !== 1 ||
      !['read', 'unknown'].includes(capability.effects[0]!) ||
      !capability.revision.startsWith(
        `builtin.mcp.remote.${request.definitionId.split('.')[1]}:`,
      ) ||
      !/^mcp\.[A-Za-z0-9_-]+\.[a-f0-9]{32}$/.test(request.definitionId)
    )
      return deny('read_only_task_denied');
    return capability;
  }
  if (request.kind === 'tool' && request.definitionId === 'web_fetch') {
    // Parent selection alone cannot establish a delegated research scope.
    // Keep full on an explicit site decision and let Auto verify the assignment.
    const { autoReview: _exemption, ...scoped } = capability;
    return scoped;
  }
  const input = request.input;
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (startsShell(request)) {
    // Only the host read planner binds a verified read to a command digest and
    // a confined launch. The Job independently replans and checks this digest.
    // A bare safeRead hint (e.g. a host without an OS backend) is insufficient.
    if (
      !capability.safeRead ||
      !capability.commandDigest ||
      capability.executionScope?.filesystem !== 'workspace_write' ||
      capability.executionScope.network !== 'none' ||
      capability.windowsNativeUserProcess ||
      capability.macosGuiShell ||
      capability.worktreeAuthorization ||
      capability.shellWorktreeTarget ||
      capability.effects.some((effect) => effect !== 'read') ||
      args.workdir === '$KITE_SCRATCH_DIR' ||
      args.access !== undefined
    )
      return deny('readonly_scope_unavailable');
  } else if (
    request.kind === 'tool' &&
    (request.definitionId === 'files.read' || request.definitionId === 'files.view_images')
  ) {
    const paths = Array.isArray(args.paths) ? args.paths : [args.path];
    if (
      capability.protectedReadTarget ||
      paths.some((path) => typeof path === 'string' && protectedReadPath.test(path))
    )
      return deny('read_only_task_protected_file');
  } else if (
    capability.untrustedMcpTool ||
    capability.mcpRegistration ||
    capability.guiSession ||
    capability.desktopApplication ||
    capability.browserSiteConsent ||
    capability.effects.includes('workspace_write')
  )
    return deny('read_only_task_denied');
  return capability;
}

// This bypasses only the second request to delegate material already given to
// an exact child in the same work. Executing the instruction still requires
// the ordinary role, tool, planning, and live parent policy decisions.
export async function sameWorkFollowUp(
  runtime: AgentRuntime | undefined,
  request: AuthorizationRequest,
  subjectId: string,
): Promise<Partial<CapabilityDescription> | undefined> {
  const value = request.input;
  if (
    !runtime ||
    !request.runId ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'agentId,content' ||
    typeof value.agentId !== 'string' ||
    !/^a[1-9]\d{0,18}$/.test(value.agentId) ||
    typeof value.content !== 'string' ||
    !value.content.trim() ||
    sensitive(value.content) ||
    credential.test(value.content)
  )
    return;
  const source = await runtime.getExecution(request.executionId);
  if (
    !source ||
    source.runId !== request.runId ||
    source.sessionId !== request.sessionId ||
    source.definitionId !== 'task.follow_up' ||
    source.cancelRequestedAt !== null
  )
    return;
  // Use public state only to locate candidates. Verify the original dispatch,
  // command and stable target against the Store before using a candidate.
  const state = await runtime.getSessionState(request.sessionId);
  for (const row of state.executions) {
    if (
      !row.childSessionId ||
      row.rootWorkCommandId !== source.rootWorkCommandId ||
      row.rootWorkSeq !== source.rootWorkSeq
    )
      continue;
    request.signal.throwIfAborted();
    const carrier = await runtime.getExecution(row.id);
    if (
      !carrier?.parentExecutionId ||
      carrier.sessionId !== request.sessionId ||
      carrier.originStoreId !== source.originStoreId ||
      carrier.childSessionId !== row.childSessionId ||
      carrier.rootWorkCommandId !== source.rootWorkCommandId ||
      carrier.rootWorkSeq !== source.rootWorkSeq ||
      carrier.cancelRequestedAt !== null ||
      (carrier.status !== 'running' && carrier.status !== 'succeeded') ||
      carrier.definitionVersion !== '1' ||
      (carrier.definitionId !== 'agent/explore' && carrier.definitionId !== 'agent/general')
    )
      continue;
    const created = await runtime.getCommand(carrier.originCommandId);
    if (
      created?.kind !== 'operation.agent' ||
      created.originStoreId !== source.originStoreId ||
      created.sessionId !== source.sessionId ||
      created.subjectId !== subjectId ||
      created.rootWorkCommandId !== source.rootWorkCommandId ||
      created.rootWorkSeq !== source.rootWorkSeq ||
      created.cancelRequestedAt !== null ||
      `a${created.seq}` !== value.agentId
    )
      continue;
    const original = await runtime.getExecution(carrier.parentExecutionId);
    if (
      original?.kind !== 'tool' ||
      original.definitionId !== 'task.spawn' ||
      original.definitionVersion !== '1' ||
      original.runId !== request.runId ||
      original.sessionId !== source.sessionId ||
      original.originStoreId !== source.originStoreId ||
      original.status !== 'succeeded' ||
      !original.authorization?.dispatched ||
      !original.input ||
      typeof original.input !== 'object' ||
      Array.isArray(original.input) ||
      typeof original.input.prompt !== 'string' ||
      original.input.prompt !== value.content
    )
      continue;
    return {
      effects: ['record_write'],
      internalRecordOnly: true,
      safeRead: false,
      revision: `builtin.task.same-work:${carrier.id}`,
    };
  }
  return undefined;
}
