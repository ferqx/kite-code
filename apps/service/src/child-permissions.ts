import { type AgentRuntime, readExecutionToolOwner } from '@kite-ai/agent';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import {
  type CapabilityDescription,
  credential,
  type PermissionPolicySnapshot,
  protectedReadPath,
  restrictedReviewText,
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

// The native directory is an observation, not consent. Only expose the
// selected, exact original list receipt for the parent issuing this action.
export async function reviewAgentDirectory(
  runtime: AgentRuntime | undefined,
  request: AuthorizationRequest,
  subjectId: string,
): Promise<Record<string, Json> | undefined> {
  const object = (value: Json): Record<string, Json> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const input = object(request.input);
  if (
    !runtime ||
    !request.runId ||
    request.kind !== 'tool' ||
    request.definitionVersion !== '1' ||
    !['task.follow_up', 'task.message'].includes(request.definitionId) ||
    typeof input.agentId !== 'string' ||
    !/^a[1-9]\d{0,18}$/.test(input.agentId)
  )
    return;
  try {
    const target = await runtime.getExecution(request.executionId);
    if (
      !target ||
      target.kind !== 'tool' ||
      target.definitionId !== request.definitionId ||
      target.definitionVersion !== '1' ||
      target.sessionId !== request.sessionId ||
      target.runId !== request.runId ||
      object(target.input).agentId !== input.agentId
    )
      return;
    const modelId = object(target.decisionSource).modelExecutionId;
    const owner = await runtime.getCommand(target.originCommandId);
    if (
      typeof modelId !== 'string' ||
      owner?.subjectId !== subjectId ||
      owner.originStoreId !== target.originStoreId ||
      owner.sessionId !== target.sessionId
    )
      return;
    const model = await runtime.getExecution(modelId);
    if (
      !model ||
      model.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.runId !== target.runId ||
      model.sessionId !== target.sessionId ||
      model.originStoreId !== target.originStoreId ||
      model.originCommandId !== target.originCommandId ||
      model.stepId !== target.stepId ||
      model.rootWorkCommandId !== target.rootWorkCommandId ||
      model.rootWorkSeq !== target.rootWorkSeq
    )
      return;
    const sources = object(model.decisionSource).sourceIds;
    if (!Array.isArray(sources)) return;
    const state = await runtime.getSessionState(request.sessionId);
    const candidates = new Set(
      state.executions
        .filter(
          (row) =>
            row.kind === 'tool' && row.definitionId === 'task.list' && row.runId === target.runId,
        )
        .map((row) => row.id),
    );
    const selected = [...sources]
      .reverse()
      .find((id) => typeof id === 'string' && candidates.has(id));
    if (typeof selected !== 'string') return;
    const list = await runtime.getExecution(selected);
    if (
      !list ||
      list.kind !== 'tool' ||
      list.definitionId !== 'task.list' ||
      list.definitionVersion !== '1' ||
      list.status !== 'succeeded' ||
      !list.authorization?.dispatched ||
      list.resultRevision !== '1' ||
      list.cancelRequestedAt !== null ||
      list.runId !== target.runId ||
      list.sessionId !== target.sessionId ||
      list.originStoreId !== target.originStoreId ||
      list.rootWorkCommandId !== target.rootWorkCommandId ||
      list.rootWorkSeq !== target.rootWorkSeq ||
      list.originCommandId !== target.originCommandId ||
      (await readExecutionToolOwner(runtime, list)) !== 'builtin.task'
    )
      return;
    const result = object(list.result);
    const details = object(result.details ?? null);
    if (result.outcome !== 'succeeded' || !Array.isArray(details.items)) return;
    const rows = details.items.map(object);
    const matching = rows.filter((row) => row.target === input.agentId);
    if (matching.length !== 1) return;
    // Bounded metadata only; prioritize the exact requested stable target.
    const chosen = [matching[0]!, ...rows.filter((row) => row.target !== input.agentId)].slice(
      0,
      20,
    );
    const items: Json[] = [];
    for (const row of chosen) {
      request.signal.throwIfAborted();
      if (
        typeof row.agent_id !== 'string' ||
        typeof row.target !== 'string' ||
        !/^a[1-9]\d{0,18}$/.test(row.target) ||
        typeof row.state !== 'string' ||
        !['queued', 'running', 'waiting', 'idle'].includes(row.state)
      )
        return;
      const child = await runtime.getSession(row.agent_id);
      if (!child || child.parentSessionId !== target.sessionId || child.deletedAt !== null) return;
      const name = row.task_name;
      items.push({
        target: row.target,
        state: row.state,
        ...(typeof name === 'string' &&
        name.length <= 128 &&
        ![...name].some((character) => character.charCodeAt(0) < 32) &&
        !restrictedReviewText(name)
          ? { taskName: name }
          : {}),
        ...(['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
          String(row.last_outcome),
        )
          ? { lastOutcome: row.last_outcome! }
          : {}),
      });
    }
    return {
      sourceExecutionId: list.id,
      target: input.agentId,
      items,
      complete: details.next_cursor === null && chosen.length === rows.length,
      trustedAsAuthority: false,
    };
  } catch {
    request.signal.throwIfAborted();
    return;
  }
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
