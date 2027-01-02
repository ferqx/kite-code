import { type AgentRuntime, readExecutionToolOwner } from '@kite-ai/agent';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import type { CapabilityDescription, PermissionPolicySnapshot } from '@kite-ai/agent/permissions';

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
  if (
    capability.revision.startsWith('builtin.browser:') ||
    capability.guiSession ||
    capability.macosGuiShell ||
    capability.desktopApplication ||
    capability.actionRisk?.domain === 'computer' ||
    (request.kind === 'tool' &&
      request.definitionId === 'computer.execute' &&
      capability.revision.startsWith('builtin.shell:'))
  )
    return deny('child_interaction_tool_root_only');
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
      'windowsNativeUserProcess' in capability ||
      capability.macosGuiShell ||
      capability.worktreeAuthorization ||
      capability.shellWorktreeTarget ||
      capability.effects.some((effect) => effect !== 'read') ||
      args.workdir === '$KITE_SCRATCH_DIR' ||
      args.access !== undefined
    )
      return deny('readonly_scope_unavailable');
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

/** A registered role can also be started by a custom operation. Only extend
 * the coordination exemption to work actually dispatched by builtin Task. */
export async function isTaskCarrier(
  runtime: AgentRuntime | undefined,
  request: AuthorizationRequest,
  subjectId: string,
) {
  if (!runtime || request.kind !== 'job') return false;
  const job = await runtime.getExecution(request.executionId);
  if (
    job?.kind !== 'job' ||
    job.definitionId !== request.definitionId ||
    job.definitionVersion !== request.definitionVersion ||
    job.sessionId !== request.sessionId ||
    !job.childSessionId ||
    !job.childConfiguration ||
    job.definitionId !== `agent/${job.childConfiguration.id}` ||
    job.definitionVersion !== job.childConfiguration.version ||
    !job.parentExecutionId
  )
    return false;
  const command = await runtime.getCommand(job.originCommandId);
  const operation = command?.request;
  if (
    command?.kind !== 'operation.agent' ||
    command.status !== 'applied' ||
    command.subjectId !== subjectId ||
    command.sessionId !== job.sessionId ||
    command.originStoreId !== job.originStoreId ||
    command.rootWorkCommandId !== job.rootWorkCommandId ||
    command.rootWorkSeq !== job.rootWorkSeq ||
    !operation ||
    typeof operation !== 'object' ||
    Array.isArray(operation) ||
    operation.kind !== 'operation.agent' ||
    operation.extensionId !== 'builtin.task' ||
    operation.definitionId !== job.definitionId ||
    operation.definitionVersion !== job.definitionVersion ||
    operation.configurationId !== job.childConfiguration.id ||
    operation.parentExecutionId !== job.parentExecutionId
  )
    return false;
  const source = await runtime.getExecution(job.parentExecutionId);
  return (
    source?.kind === 'tool' &&
    source.sessionId === job.sessionId &&
    source.originStoreId === job.originStoreId &&
    source.rootWorkCommandId === job.rootWorkCommandId &&
    source.rootWorkSeq === job.rootWorkSeq &&
    source.definitionVersion === '1' &&
    // A confirmed message addressed to a running child can need a successor
    // if the child finished before the send committed. The Store seals that wake.
    (source.definitionId === 'task.spawn' ||
      source.definitionId === 'task.follow_up' ||
      (source.definitionId === 'task.message' && source.status === 'succeeded')) &&
    source.authorization?.dispatched === true &&
    (await readExecutionToolOwner(runtime, source)) === 'builtin.task'
  );
}
