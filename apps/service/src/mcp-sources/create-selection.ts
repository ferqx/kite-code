import { AgentError } from '@kite-ai/agent';
import {
  type McpSourceApproval,
  type McpSourceCredentialBinding,
  type McpSourceDecisionProof,
  type McpSourceScope,
  mcpCanonical,
  type readMcpSources,
  selectedSources,
} from '@kite-ai/agent/config';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import { McpAdapterError, mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import type { ContextSources } from '@kite-ai/agent/sources';
import type {
  CommandRecord,
  ExecutionRecord,
  RunRecord,
  SessionRecord,
  WorkspaceRecord,
} from '@kite-ai/agent/storage';
import { readHostState } from '../host-read';
import type { createSourceContext } from './create-source-context';
import {
  closedKeys,
  type Derivation,
  type Host,
  hash,
  type McpChildSourceInput,
  type McpSelectedSourceSnapshot,
  type McpSourceCapture,
  type McpSourceSelectionInput,
  mcpSourceRegistrationToolId,
  mcpSourcesDirectoryToolId,
  mcpSourcesExtensionId,
  object,
  type Replacement,
  seal,
  selectedSourceSnapshot,
} from './shared';

export function createSelection(sourceContext: ReturnType<typeof createSourceContext>) {
  const {
    workspaceScope,
    replacementAdmission,
    scope,
    observe,
    selection,
    options,
    profile,
    programmatic,
  } = sourceContext;

  // Each lookup is local to the selected capture. Never put endpoint URLs, argument
  // allowlists or account material into a public source snapshot.
  function anonymousHttp(entry: ReturnType<typeof readMcpSources>['entries'][number]) {
    const transport = entry.transport;
    if (
      !transport ||
      transport.type !== 'http' ||
      entry.managedPlugin ||
      entry.credentialBinding ||
      entry.userCredentialBinding ||
      object(transport.auth).type !== 'none' ||
      transport.headers !== undefined ||
      transport.headersFromEnv !== undefined ||
      transport.bearerTokenEnv !== undefined ||
      typeof transport.url !== 'string'
    )
      return;
    try {
      const url = new URL(transport.url);
      if (url.username || url.password || url.search || url.hash) return;
      return url.href;
    } catch {
      return;
    }
  }

  function isolatedHttp(entry: ReturnType<typeof readMcpSources>['entries'][number]) {
    const url = anonymousHttp(entry);
    return url && options.http?.isIsolatedEndpoint?.(url, entry.server.id) === true
      ? url
      : undefined;
  }

  async function acceptsRegistrationApproval(
    source: ReturnType<typeof workspaceScope>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    proof: McpSourceDecisionProof,
    actual: Awaited<ReturnType<Host['getInteraction']>>,
  ) {
    const { host } = source;
    const question = object(actual?.request);
    const owner = object(question.owner);
    const raw = object(entry.raw);
    const marker = object(raw._kiteSourceCreation);
    if (
      !actual ||
      actual.kind !== 'question' ||
      actual.state !== 'answered' ||
      actual.originStoreId !== source.sourceScope.storeId ||
      proof.storeId !== actual.originStoreId ||
      actual.sessionId !== proof.sessionId ||
      actual.subjectId !== proof.subjectId ||
      actual.acceptedDecisionRevision !== proof.acceptedRevision ||
      proof.decisionId !== `${actual.id}@${proof.acceptedRevision}` ||
      proof.requestDigest !== hash(actual.request) ||
      actual.definitionId !== mcpSourceRegistrationToolId ||
      actual.definitionVersion !== '1' ||
      actual.answer?.kind !== 'question' ||
      object(actual.answer.answers).decision !== 'approved' ||
      question.kind !== 'mcp_source_registration' ||
      question.scope !== 'workspace' ||
      question.allowConnection !== true ||
      owner.storeId !== actual.originStoreId ||
      owner.sessionId !== actual.sessionId ||
      owner.subjectId !== actual.subjectId ||
      owner.executionId !== actual.executionId ||
      owner.runId !== actual.runId ||
      owner.workspaceId !== source.workspace.id ||
      entry.server.source.kind !== 'workspace' ||
      question.name !== entry.server.name ||
      typeof question.url !== 'string' ||
      typeof marker.operationId !== 'string' ||
      hash(raw) !==
        hash({
          type: 'http',
          url: question.url,
          _kiteSourceCreation: { version: 1, operationId: marker.operationId },
        })
    )
      return false;
    const commandId = 'mcp-register-' + hash([owner, actual.id, proof.acceptedRevision]);
    const [command, child] = await Promise.all([
      host.getCommand(commandId),
      host.getExecution(marker.operationId),
    ]);
    const request = object(command?.request);
    const input = object(request.input);
    const receipt = object(object(object(child?.result).details).receipt);
    return (
      !!command &&
      command.originStoreId === actual.originStoreId &&
      command.sessionId === actual.sessionId &&
      command.subjectId === actual.subjectId &&
      command.status === 'applied' &&
      object(command.receipt).executionId === marker.operationId &&
      request.kind === 'extension.invoke' &&
      request.extensionId === mcpSourcesExtensionId &&
      request.actionId === 'mcp.source.add' &&
      request.definitionVersion === '1' &&
      input.scope === 'workspace' &&
      input.name === question.name &&
      hash(input.entry) === hash({ type: 'http', url: question.url }) &&
      input.expectedReadSet !== undefined &&
      hash(input.expectedReadSet) === question.readSetDigest &&
      !!child &&
      child.parentExecutionId === actual.executionId &&
      child.originCommandId === command.id &&
      child.originStoreId === actual.originStoreId &&
      child.sessionId === actual.sessionId &&
      child.definitionId === mcpSourcesExtensionId + '/mcp.source.add' &&
      child.definitionVersion === '1' &&
      child.status === 'succeeded' &&
      receipt.operationId === marker.operationId &&
      receipt.kind === 'add' &&
      object(receipt.target).rawEntryDigest === entry.server.rawEntryDigest &&
      hash(object(receipt.target).source) === hash(entry.server.source)
    );
  }
  async function acceptedMetadata(
    source: ReturnType<typeof workspaceScope>,
    state: ReturnType<typeof readMcpSources>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
  ) {
    const verify = async (
      saved: McpSourceApproval | McpSourceCredentialBinding,
      kind: 'approval' | 'credential',
    ) => {
      const proof = saved.proof;
      const actual = await source.host.getInteraction({
        expectedStoreId: source.sourceScope.storeId,
        sessionId: proof.sessionId,
        interactionId: proof.interactionId,
      });
      if (kind === 'approval' && actual?.definitionId === mcpSourceRegistrationToolId) {
        if (
          (saved as McpSourceApproval).decision !== 'approved' ||
          !(await acceptsRegistrationApproval(source, entry, proof, actual))
        )
          throw new McpAdapterError('mcp_source_decision_invalid');
        return;
      }
      const request = object(actual?.request),
        server = object(request.server),
        answer = object(actual?.answer);
      if (
        !actual ||
        actual.originStoreId !== source.sourceScope.storeId ||
        actual.sessionId !== proof.sessionId ||
        actual.kind !== 'question' ||
        actual.state !== 'answered' ||
        actual.acceptedDecisionRevision !== proof.acceptedRevision ||
        actual.subjectId !== proof.subjectId ||
        actual.definitionVersion !== '1' ||
        actual.definitionId !==
          `${mcpSourcesExtensionId}/${kind === 'approval' ? 'mcp.source.approve' : 'mcp.credential.bind'}` ||
        proof.decisionId !== `${actual.id}@${proof.acceptedRevision}` ||
        hash(actual.request) !== proof.requestDigest ||
        request.executionId !== actual.executionId ||
        request.originalStoreId !== actual.originStoreId ||
        request.sessionId !== actual.sessionId ||
        server.id !== entry.server.id ||
        server.rawEntryDigest !== entry.server.rawEntryDigest ||
        server.transportDigest !== entry.server.transportDigest ||
        hash(server.source) !== saved.sourceDigest ||
        mcpCanonical(request.managedPlugin ?? null) !==
          mcpCanonical(kind === 'approval' ? (entry.managedPlugin ?? null) : null) ||
        answer.kind !== 'question' ||
        object(answer.answers).decision !==
          (kind === 'approval'
            ? (saved as McpSourceApproval).decision
            : (saved as McpSourceCredentialBinding).revoked
              ? 'revoke'
              : 'bind')
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
      if (
        kind === 'credential' &&
        (request.authProfileDigest !== hash((saved as McpSourceCredentialBinding).authProfile) ||
          request.credentialReferenceDigest !==
            hash((saved as McpSourceCredentialBinding).vaultRef) ||
          request.expiresAt !== (saved as McpSourceCredentialBinding).expiresAt)
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
    };
    if (entry.server.source.kind === 'workspace') {
      const approvals = object(state.approvals.value?.records);
      const saved = approvals[hash(entry.binding)] as unknown as McpSourceApproval | undefined;
      if (saved) await verify(saved, 'approval');
      else if (!entry.managedPlugin) throw new McpAdapterError('mcp_source_decision_invalid');
    }
    if (entry.credentialBinding) await verify(entry.credentialBinding, 'credential');
    if (entry.userCredentialBinding) {
      const saved = entry.userCredentialBinding,
        proof = saved.proof;
      const actual = await source.host.getHostMutation({
        expectedStoreId: source.sourceScope.storeId,
        subjectId: proof.subjectId,
        commandId: proof.commandId,
      });
      const marker = object(object(actual?.safeRequest).mcpSettings),
        operation = object(marker.operation);
      if (
        entry.server.source.kind !== 'user' ||
        proof.storeId !== source.sourceScope.storeId ||
        !actual ||
        actual.originStoreId !== proof.storeId ||
        actual.subjectId !== proof.subjectId ||
        actual.requestDigest !== proof.requestDigest ||
        actual.kind !== 'config.user.write' ||
        actual.scope !== 'user' ||
        actual.state !== 'applied' ||
        operation.kind !== 'bind' ||
        operation.serverId !== entry.server.id ||
        operation.expiresAt !== saved.expiresAt ||
        object(actual.receipt).credentialBindingDigest !== hash(saved)
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
    }
  }
  function choose(capture: McpSourceCapture, input: McpSourceSelectionInput, target?: string) {
    const available = new Map(capture.servers.map((server) => [server.id, server]));
    const chosen = new Map<string, McpSourceCapture['servers'][number]>();
    const allowed = selectedSources(capture.servers, input.userSelection, input.workspaceSelection);
    if (!input.present) {
      const disabled = new Set(input.disabledUserServerIds ?? []);
      for (const server of capture.servers)
        if (
          allowed.has(server) &&
          server.enabled &&
          server.admitted &&
          !(server.source.kind === 'user' && disabled.has(server.id))
        )
          chosen.set(server.id, server);
    } else
      for (const item of input.configurations) {
        if (target && item.id !== target) continue;
        if (!available.has(item.id)) continue; // programmatic registrations are selected by their original owner
        if (
          Object.keys(item).some(
            (key) => !['id', 'enabled', 'configDigest', 'definitionVersion'].includes(key),
          )
        )
          throw new AgentError('mcp_configuration_not_host_selected');
        if (item.enabled === false) continue;
        const server = available.get(item.id)!;
        if (!allowed.has(server) || !server.admitted || !server.enabled) continue; // a named selector cannot grant source admission
        if (
          (item.configDigest !== undefined && item.configDigest !== server.configDigest) ||
          (item.definitionVersion !== undefined && item.definitionVersion !== server.configDigest)
        )
          throw new AgentError('mcp_definition_version_unavailable');
        chosen.set(server.id, server);
      }
    return { available, chosen };
  }
  function select(capture: McpSourceCapture, input: McpSourceSelectionInput) {
    const { available, chosen } = choose(capture, input);
    const servers = [...chosen.values()].sort((a, b) => a.id.localeCompare(b.id));
    const snapshot: McpSelectedSourceSnapshot = seal({
      version: 1,
      scope: structuredClone(capture.scope),
      scopeDigest: capture.scopeDigest,
      selection: {
        present: input.present || !!input.userSelection || !!input.workspaceSelection,
        serverIds: servers.map((server) => server.id),
      },
      servers,
      ...(servers.length && capture.decisionDigests
        ? {
            decisionDigests: Object.fromEntries(
              servers.flatMap(({ id }) =>
                capture.decisionDigests![id] ? [[id, capture.decisionDigests![id]]] : [],
              ),
            ),
          }
        : {}),
      readSet: servers.length ? capture.readSet : null,
    });
    const sources: ContextSources = {
      async capture() {
        // Ordinary conversation never preloads a directory. Child capture still validates scope.
        return [];
      },
    };
    return {
      snapshot,
      servers,
      async readBindings(serverId: string) {
        const selected = chosen.get(serverId);
        if (!selected || !options.http?.readBindings) return [];
        const current = await scope(capture.scope.sessionId);
        const observed = assertSnapshot(current, snapshot, serverId, new AbortController().signal);
        const entry = observed.state.entries.find((e) => e.server.id === serverId);
        if (!entry || entry.server.rawEntryDigest !== selected.rawEntryDigest) return [];
        const url = isolatedHttp(entry);
        return url ? options.http.readBindings(serverId, url) : [];
      },
      directoryToolId: mcpSourcesDirectoryToolId,
      sources,
      admissionError(request: AuthorizationRequest, resolvedInput: Json = request.input) {
        const raw = object(resolvedInput),
          binding = object(raw.binding);
        const id =
          typeof raw.serverId === 'string'
            ? raw.serverId
            : typeof binding.serverId === 'string'
              ? binding.serverId
              : null;
        const configured = id && available.get(id);
        if (!id || !configured) return null;
        const server = chosen.get(id);
        if (!server)
          return configured.reason === 'mcp_registry_package_config_required'
            ? configured.reason
            : 'mcp_server_not_selected';
        const supplied = raw.configDigest ?? binding.configDigest;
        if (
          supplied !== undefined &&
          supplied !== server.configDigest &&
          !replacementAdmission(request)
        )
          return 'mcp_definition_version_unavailable';
        return null;
      },
    };
  }
  async function capture(input: {
    command: CommandRecord;
    session: SessionRecord;
    workspace: WorkspaceRecord;
  }) {
    const source = await scope(input.session.id);
    if (
      input.command.originStoreId !== source.sourceScope.storeId ||
      input.command.sessionId !== source.session.id ||
      input.workspace.id !== source.workspace.id ||
      input.session.workspaceId !== source.workspace.id
    )
      throw new AgentError('mcp_source_scope_invalid');
    const observed = await readHostState(() => observe(source));
    const servers = await Promise.all(
      observed.capture.servers.map(async (server) => {
        if (!server.admitted) return server;
        try {
          await acceptedMetadata(
            source,
            observed.state,
            observed.state.entries.find((entry) => entry.server.id === server.id)!,
          );
          return server;
        } catch {
          return { ...server, admitted: false, reason: 'mcp_source_decision_invalid' };
        }
      }),
    );
    return seal({
      ...observed.capture,
      servers,
      registryRevision:
        mcpCanonical(servers) === mcpCanonical(observed.capture.servers)
          ? observed.capture.registryRevision
          : hash({ revision: observed.capture.registryRevision, servers }),
    });
  }
  async function deriveChildSelection(
    input: McpChildSourceInput,
    narrowing: McpSourceSelectionInput,
  ) {
    if (!input.parentRun) {
      const empty = unboundSelection({
        command: input.command,
        session: input.parentSession,
        workspace: input.workspace,
      });
      const parent = await scope(input.parentSession.id);
      const [execution, command] = await Promise.all([
        parent.host.getExecution(input.parentExecution.id),
        parent.host.getCommand(input.command.id),
      ]);
      if (
        !execution ||
        !command ||
        execution.originCommandId !== command.id ||
        execution.sessionId !== parent.session.id ||
        execution.originStoreId !== parent.sourceScope.storeId ||
        command.sessionId !== parent.session.id ||
        command.originStoreId !== parent.sourceScope.storeId ||
        command.subjectId !== input.command.subjectId ||
        command.requestDigest !== input.command.requestDigest ||
        hash(command.request) !== hash(input.command.request) ||
        hash(execution.input) !== hash(input.parentExecution.input) ||
        execution.rootWorkCommandId !== command.rootWorkCommandId ||
        execution.rootWorkSeq !== command.rootWorkSeq ||
        input.workspace.id !== parent.workspace.id
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      // Omitting a real parent Run still yields no MCP authority, but cannot
      // manufacture the runless lineage needed by another generation.
      if (!(await runlessAncestry(parent.host, execution, command)))
        return { ...empty, async assertExecutionScope(_request: AuthorizationRequest) {} };
      const snapshot: McpSelectedSourceSnapshot = seal({
        ...empty.snapshot,
        inheritance: {
          version: 1,
          parentExecutionId: execution.id,
          parentExecutionDigest: hash(execution.input),
          parentRunId: null,
          parentSessionId: parent.session.id,
          rootSessionId: parent.session.rootSessionId,
          rootWorkCommandId: execution.rootWorkCommandId,
          rootWorkSeq: execution.rootWorkSeq,
          parentSnapshotDigest: hash(empty.snapshot),
          parentSnapshot: empty.snapshot,
        },
      });
      const validate = async (sessionId: string, runId?: string, capture = false) => {
        const child = await scope(sessionId);
        const run = runId
          ? await parent.host.getRun(runId)
          : (await parent.host.getView(sessionId)).runs.find((value) => value.isActive);
        if (capture && !run?.isActive) throw new McpAdapterError('mcp_source_scope_invalid');
        const candidate = run && selectedSourceSnapshot(run.configuration);
        let ancestor = candidate;
        for (let depth = 0; ancestor && depth < 32; depth++) {
          if (hash(ancestor) === hash(snapshot)) {
            await inherited(child, run!, candidate!);
            return;
          }
          ancestor = ancestor.inheritance?.parentSnapshot;
        }
        throw new McpAdapterError('mcp_source_scope_invalid');
      };
      return {
        ...empty,
        snapshot,
        async assertExecutionScope(request: AuthorizationRequest) {
          const own = await parent.host.getExecution(request.executionId);
          if (
            !own ||
            own.sessionId !== request.sessionId ||
            own.runId !== request.runId ||
            own.originStoreId !== parent.sourceScope.storeId
          )
            throw new McpAdapterError('mcp_source_scope_invalid');
          await validate(request.sessionId, request.runId ?? undefined);
        },
        sources: {
          async capture(request: Parameters<ContextSources['capture']>[0]) {
            if (request.workspaceId !== parent.workspace.id)
              throw new McpAdapterError('mcp_source_scope_invalid');
            await validate(request.sessionId, request.runId, true);
            return [];
          },
        },
      };
    }
    const parent = await scope(input.parentSession.id);
    const actualRun = await parent.host.getRun(input.parentRun.id);
    const actualExecution = await parent.host.getExecution(input.parentExecution.id);
    const originalCommand = await parent.host.getCommand(input.command.id);
    if (
      !originalCommand ||
      originalCommand.subjectId !== input.command.subjectId ||
      originalCommand.requestDigest !== input.command.requestDigest ||
      hash(originalCommand.request) !== hash(input.command.request) ||
      !actualRun ||
      !actualExecution ||
      !(await belongsToRun(parent.host, actualExecution, actualRun)) ||
      actualExecution.sessionId !== parent.session.id ||
      actualRun.sessionId !== parent.session.id ||
      actualExecution.originStoreId !== parent.sourceScope.storeId ||
      actualRun.originStoreId !== parent.sourceScope.storeId ||
      input.command.sessionId !== parent.session.id ||
      input.command.originStoreId !== parent.sourceScope.storeId ||
      actualExecution.originCommandId !== input.command.id ||
      input.workspace.id !== parent.workspace.id ||
      hash(actualRun.configuration) !== hash(input.parentRun.configuration) ||
      hash(actualExecution.input) !== hash(input.parentExecution.input) ||
      actualExecution.rootWorkCommandId !== input.command.rootWorkCommandId ||
      actualExecution.rootWorkSeq !== input.command.rootWorkSeq
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    const saved = selectedSourceSnapshot(actualRun.configuration);
    if (!saved)
      return {
        ...unboundSelection({
          command: input.command,
          session: input.parentSession,
          workspace: input.workspace,
        }),
        async assertExecutionScope(_request: AuthorizationRequest) {},
      };
    if (
      saved.version !== 1 ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    if (saved.servers.some((server) => !server?.source || typeof server.name !== 'string'))
      throw new McpAdapterError('mcp_source_scope_invalid');
    // New work can inherit at most the surviving subset of the parent's
    // original selection. An unrelated changed entry cannot veto the child
    // or silently become the replacement for an admitted source.
    const state = await original(parent, actualExecution, actualRun);
    const available = currentSources(parent, state.snapshot, state.capture);
    const picked = select({ ...state.capture, servers: available }, narrowing);
    // Empty selections still carry their exact parent derivation. A later nested
    // child must not interpret the parent's scope digest as its own capture.
    const snapshot: McpSelectedSourceSnapshot = seal({
      ...picked.snapshot,
      scope: saved.scope,
      scopeDigest: saved.scopeDigest,
      readSet: picked.snapshot.readSet,
      inheritance: {
        version: 1,
        parentExecutionId: actualExecution.id,
        parentExecutionDigest: hash(actualExecution.input),
        parentRunId: actualRun.id,
        parentSessionId: parent.session.id,
        rootSessionId: parent.session.rootSessionId,
        rootWorkCommandId: actualExecution.rootWorkCommandId,
        rootWorkSeq: actualExecution.rootWorkSeq,
        parentSnapshotDigest: hash(saved),
        parentSnapshot: structuredClone(saved),
      },
    });
    const validate = async (
      sessionId: string,
      runId?: string,
      descendant = false,
      lineageOnly = false,
    ) => {
      if (!snapshot.servers.length) return null;
      const [child, knownRun] = await Promise.all([
        scope(sessionId),
        runId ? parent.host.getRun(runId) : null,
      ]);
      const view = runId ? null : await child.host.getView(sessionId);
      const active = runId ?? view!.runs.find((run) => run.isActive)?.id;
      const run = runId ? knownRun : active ? await child.host.getRun(active) : null;
      if (!descendant && !run?.isActive) throw new McpAdapterError('mcp_source_scope_invalid');
      const candidate = run ? selectedSourceSnapshot(run.configuration) : undefined;
      let exact = !!candidate && hash(candidate) === hash(snapshot);
      let ancestor = candidate;
      if (descendant)
        for (let depth = 0; !exact && ancestor?.inheritance && depth < 32; depth++) {
          ancestor = ancestor.inheritance.parentSnapshot;
          exact = hash(ancestor) === hash(snapshot);
        }
      if (
        !run ||
        !candidate ||
        !exact ||
        candidate.selection.serverIds.some((id) => !snapshot.selection.serverIds.includes(id))
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      return inherited(child, run, candidate, 0, lineageOnly);
    };
    return {
      ...picked,
      snapshot,
      async assertExecutionScope(request: AuthorizationRequest) {
        const [own] = await Promise.all([
          parent.host.getExecution(request.executionId),
          validate(
            request.sessionId,
            request.runId ?? undefined,
            true,
            // Only a live MCP operation needs current source files. All
            // operations still verify the original child, carrier and owner.
            request.definitionId === 'mcp.result.read' ||
              !(
                request.definitionId.startsWith('mcp.') ||
                request.definitionId.startsWith('builtin.mcp/')
              ),
          ),
        ]);
        if (
          !own ||
          own.sessionId !== request.sessionId ||
          own.runId !== request.runId ||
          own.originStoreId !== parent.sourceScope.storeId
        )
          throw new McpAdapterError('mcp_source_scope_invalid');
      },
      sources: {
        async capture(request: Parameters<ContextSources['capture']>[0]) {
          if (!snapshot.servers.length) return [];
          // This context source returns no tools or grants. Check the carrier
          // chain here; actual MCP dispatch still verifies the full read set.
          const state = await validate(request.sessionId, request.runId, false, true);
          if (!state || request.workspaceId !== state.capture.scope.workspaceId)
            throw new McpAdapterError('mcp_source_scope_invalid');
          return [];
        },
      },
    };
  }
  async function original(
    source: Awaited<ReturnType<typeof scope>>,
    own: Awaited<ReturnType<Host['getExecution']>>,
    nearestRun?: RunRecord,
  ) {
    if (!own?.runId && !nearestRun) {
      const current = await readHostState(() => observe(source));
      return {
        ...current,
        snapshot: select(current.capture, selection(source.sourceScope, source.root)).snapshot,
      };
    }
    const run = nearestRun ?? (own?.runId ? await source.host.getRun(own.runId) : null);
    if (
      !run ||
      run.originStoreId !== source.sourceScope.storeId ||
      run.sessionId !== source.session.id
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    const saved = selectedSourceSnapshot(run.configuration);
    if (saved?.inheritance) return inherited(source, run, saved);
    const current = await readHostState(() => observe(source));
    if (
      saved?.version !== 1 ||
      saved.scopeDigest !== current.capture.scopeDigest ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    return { ...current, snapshot: seal(structuredClone(saved)) };
  }
  async function belongsToRun(host: Host, execution: ExecutionRecord, run: RunRecord) {
    let ancestor: ExecutionRecord | null = execution;
    const seen = new Set<string>();
    while (ancestor && seen.size < 64) {
      if (
        seen.has(ancestor.id) ||
        ancestor.sessionId !== run.sessionId ||
        ancestor.originStoreId !== run.originStoreId ||
        ancestor.rootWorkCommandId !== run.rootWorkCommandId ||
        ancestor.rootWorkSeq !== run.rootWorkSeq
      )
        return false;
      seen.add(ancestor.id);
      if (ancestor.runId) return ancestor.runId === run.id;
      ancestor = ancestor.parentExecutionId
        ? await host.getExecution(ancestor.parentExecutionId)
        : null;
    }
    return false;
  }
  async function runlessAncestry(host: Host, execution: ExecutionRecord, command: CommandRecord) {
    let ancestor: ExecutionRecord | null = execution;
    const seen = new Set<string>();
    while (ancestor && seen.size < 64) {
      if (
        seen.has(ancestor.id) ||
        ancestor.runId !== null ||
        ancestor.sessionId !== execution.sessionId ||
        ancestor.originStoreId !== execution.originStoreId ||
        ancestor.rootWorkCommandId !== execution.rootWorkCommandId ||
        ancestor.rootWorkSeq !== execution.rootWorkSeq
      )
        return false;
      seen.add(ancestor.id);
      const origin = await host.getCommand(ancestor.originCommandId);
      if (
        !origin ||
        origin.originStoreId !== execution.originStoreId ||
        origin.sessionId !== execution.sessionId ||
        origin.subjectId !== command.subjectId ||
        origin.rootWorkCommandId !== execution.rootWorkCommandId ||
        origin.rootWorkSeq !== execution.rootWorkSeq ||
        hash(origin.request) !== origin.requestDigest
      )
        return false;
      const request = object(origin.request);
      if (origin.kind === 'extension.invoke') {
        const decision = object(ancestor.decisionSource);
        if (
          request.kind !== 'extension.invoke' ||
          ancestor.kind !== 'job' ||
          ancestor.definitionId !== `${request.extensionId}/${request.actionId}` ||
          ancestor.definitionVersion !== request.definitionVersion ||
          object(origin.receipt).executionId !== ancestor.id ||
          decision.kind !== 'action_decision' ||
          decision.commandId !== origin.id ||
          decision.extensionId !== request.extensionId ||
          decision.actionId !== request.actionId ||
          decision.definitionVersion !== request.definitionVersion ||
          decision.preparedDigest !== hash(ancestor.input)
        )
          return false;
        if (!ancestor.parentExecutionId) return true;
      } else if (
        !ancestor.parentExecutionId ||
        request.kind !== `operation.${ancestor.kind}` ||
        request.parentExecutionId !== ancestor.parentExecutionId ||
        request.definitionId !== ancestor.definitionId ||
        request.definitionVersion !== ancestor.definitionVersion ||
        hash(request.input) !== hash(ancestor.input) ||
        object(origin.receipt).executionId !== ancestor.id
      )
        return false;
      ancestor = await host.getExecution(ancestor.parentExecutionId);
    }
    return false;
  }
  function observeLineage(source: Awaited<ReturnType<typeof scope>>) {
    return observe({
      ...source,
      sourceOptions: { ...source.sourceOptions, managedPluginSources: undefined },
    });
  }
  async function inherited(
    source: Awaited<ReturnType<typeof scope>>,
    run: RunRecord,
    saved: McpSelectedSourceSnapshot,
    depth = 0,
    lineageOnly = false,
  ): Promise<
    ReturnType<typeof observe> & { snapshot: McpSelectedSourceSnapshot; derivations: Derivation[] }
  > {
    const proof = saved.inheritance;
    if (
      !proof ||
      depth >= 32 ||
      proof.version !== 1 ||
      saved.version !== 1 ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds) ||
      !proof.parentSnapshot ||
      proof.parentSnapshot.version !== 1 ||
      !Array.isArray(proof.parentSnapshot.selection?.serverIds) ||
      hash(proof.parentSnapshot) !== proof.parentSnapshotDigest
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    const [parent, origin, parentRun, parentExecution] = await Promise.all([
      scope(proof.parentSessionId),
      source.host.getCommand(run.originCommandId),
      proof.parentRunId === null ? null : source.host.getRun(proof.parentRunId),
      source.host.getExecution(proof.parentExecutionId),
    ]);
    // Initial starts name the carrier directly. Follow-ups use the Store's verified
    // carrier/predecessor projection instead of assuming every child Run is child.start.
    const originRequest = object(origin?.request);
    const followUp = origin?.kind === 'input.follow_up' && originRequest.kind === 'input.follow_up';
    const carrierId =
      origin?.kind === 'child.start' &&
      originRequest.kind === 'child.start' &&
      typeof originRequest.parentExecutionId === 'string'
        ? originRequest.parentExecutionId
        : followUp
          ? (run.carrierExecutionId ?? null)
          : null;
    const [parentCommand, carrier] = await Promise.all([
      parentExecution ? source.host.getCommand(parentExecution.originCommandId) : null,
      carrierId ? parent.host.getExecution(carrierId) : null,
    ]);
    const role = object(object(run.configuration).snapshot);
    const runless = proof.parentRunId === null;
    const { inheritance: _inheritance, ...ownSnapshot } = saved;
    const parentSnapshot =
      runless && parentCommand
        ? unboundSelection({
            command: parentCommand,
            session: parent.session,
            workspace: parent.workspace,
          }).snapshot
        : parentRun
          ? selectedSourceSnapshot(parentRun.configuration)
          : undefined;
    if (
      !origin ||
      (!runless && !parentRun) ||
      !parentExecution ||
      !parentCommand ||
      !carrier ||
      run.originCommandId !== `child-start-${carrier.id}` ||
      source.session.parentSessionId !== parent.session.id ||
      source.session.rootSessionId !== proof.rootSessionId ||
      parent.session.rootSessionId !== proof.rootSessionId ||
      source.workspace.id !== parent.workspace.id ||
      source.identity !== parent.identity ||
      run.sessionId !== source.session.id ||
      run.originStoreId !== source.sourceScope.storeId ||
      origin.sessionId !== source.session.id ||
      origin.originStoreId !== run.originStoreId ||
      (runless && hash(origin.request) !== origin.requestDigest) ||
      origin.subjectId !== parentCommand.subjectId ||
      parentCommand.originStoreId !== run.originStoreId ||
      parentCommand.sessionId !== parent.session.id ||
      (parentRun &&
        (parentRun.sessionId !== parent.session.id ||
          parentRun.originStoreId !== run.originStoreId)) ||
      parentExecution.sessionId !== parent.session.id ||
      parentExecution.originStoreId !== run.originStoreId ||
      (runless
        ? !(await runlessAncestry(parent.host, parentExecution, parentCommand))
        : !(await belongsToRun(parent.host, parentExecution, parentRun!))) ||
      hash(parentExecution.input) !== proof.parentExecutionDigest ||
      carrier.kind !== 'job' ||
      carrier.sessionId !== parent.session.id ||
      carrier.originStoreId !== run.originStoreId ||
      carrier.childSessionId !== source.session.id ||
      carrier.parentExecutionId !== parentExecution.id ||
      !carrier.childConfiguration ||
      (!followUp &&
        (originRequest.configurationId !== carrier.childConfiguration.id ||
          originRequest.configurationVersion !== carrier.childConfiguration.version)) ||
      (followUp &&
        (run.carrierExecutionId !== carrier.id ||
          carrier.definitionId !== `agent/${carrier.childConfiguration.id}` ||
          carrier.definitionVersion !== carrier.childConfiguration.version)) ||
      (role.roleId !== undefined &&
        (carrier.childConfiguration.id !== role.roleId ||
          carrier.childConfiguration.version !== role.roleVersion)) ||
      hash(carrier.childConfiguration.snapshot) !== hash(run.configuration) ||
      [
        run,
        origin,
        ...(parentRun ? [parentRun] : []),
        parentExecution,
        carrier,
        parentCommand,
      ].some(
        (fact) =>
          fact.rootWorkCommandId !== proof.rootWorkCommandId ||
          fact.rootWorkSeq !== proof.rootWorkSeq,
      ) ||
      hash(parentSnapshot) !== proof.parentSnapshotDigest ||
      (runless &&
        (hash(ownSnapshot) !== hash(parentSnapshot) ||
          saved.servers.length !== 0 ||
          saved.selection.serverIds.length !== 0 ||
          saved.readSet !== null))
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    if (runless) {
      const carrierCommand = await source.host.getCommand(carrier.originCommandId);
      const request = object(carrierCommand?.request);
      if (
        carrierCommand?.kind !== 'operation.agent' ||
        carrierCommand.subjectId !== parentCommand.subjectId ||
        carrierCommand.sessionId !== parent.session.id ||
        carrierCommand.originStoreId !== run.originStoreId ||
        carrierCommand.rootWorkCommandId !== proof.rootWorkCommandId ||
        carrierCommand.rootWorkSeq !== proof.rootWorkSeq ||
        hash(carrierCommand.request) !== carrierCommand.requestDigest ||
        request.parentExecutionId !== parentExecution.id ||
        hash(request.childConfiguration) !== hash(carrier.childConfiguration)
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      const now = observeLineage(source);
      return {
        ...now,
        snapshot: seal({
          ...proof.parentSnapshot,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
        }),
        derivations: [],
      };
    }
    if (
      lineageOnly ||
      (saved.servers.length === 0 &&
        saved.selection.serverIds.length === 0 &&
        saved.readSet === null)
    ) {
      // An empty descendant needs the sealed ancestry, never its ancestors' raw
      // source bytes or read-set authority. Validate every persisted link first.
      if (proof.parentSnapshot.inheritance)
        await inherited(parent, parentRun!, proof.parentSnapshot, depth + 1, true);
      else if (proof.parentSnapshot.scopeDigest !== observeLineage(parent).capture.scopeDigest)
        throw new McpAdapterError('mcp_source_capture_unavailable');
      const now = observeLineage(source);
      return {
        ...now,
        snapshot: seal({
          version: 1,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
          selection: { present: saved.selection.present, serverIds: [] },
          servers: [],
          readSet: null,
        }),
        derivations: [],
      };
    }
    const boundParent = proof.parentSnapshot.inheritance
      ? await inherited(parent, parentRun!, proof.parentSnapshot, depth + 1)
      : { ...observe(parent), snapshot: proof.parentSnapshot, derivations: [] as Derivation[] };
    if (
      boundParent.snapshot.scopeDigest !== boundParent.capture.scopeDigest ||
      (!boundParent.snapshot.readSet && saved.servers.length)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    if (!boundParent.snapshot.readSet) {
      // There is no raw-source capability to inherit. Retain the verified lineage,
      // but bind the empty observation to this actual child scope without inventing a read-set.
      const now = observe(source);
      return {
        ...now,
        snapshot: seal({
          version: 1,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
          selection: saved.selection,
          servers: [],
          readSet: null,
        }),
        derivations: boundParent.derivations,
      };
    }
    // The scope, physical workspace, parent Run and carrier were verified
    // above. Recheck just the inherited server against each ancestor's policy.
    const derivation: Derivation = (serverId, signal) => {
      assertSnapshot(parent, boundParent.snapshot, serverId, signal);
    };
    const now = observe(source);
    const permitted = new Map(
      currentSources(parent, boundParent.snapshot, boundParent.capture).map((server) => [
        server.id,
        server,
      ]),
    );
    const servers = saved.servers.filter((server) => {
      if (!proof.parentSnapshot.selection.serverIds.includes(server.id))
        throw new McpAdapterError('mcp_source_scope_invalid');
      const parentEntry = permitted.get(server.id);
      const decision = boundParent.snapshot.decisionDigests?.[server.id];
      return (
        parentEntry &&
        (!decision || decision === saved.decisionDigests?.[server.id]) &&
        mcpCanonical(parentEntry) === mcpCanonical(server)
      );
    });
    return {
      ...now,
      snapshot: seal({
        version: 1,
        scope: now.capture.scope,
        scopeDigest: now.capture.scopeDigest,
        selection: { present: saved.selection.present, serverIds: servers.map((s) => s.id) },
        servers,
        ...(saved.decisionDigests ? { decisionDigests: saved.decisionDigests } : {}),
        readSet: now.capture.readSet,
      }),
      derivations: [...boundParent.derivations, derivation],
    };
  }

  // A declaration file is a collection, not the identity of any one server.
  // A legacy snapshot without an exact decision digest needs the full read set.
  // Configuration writes and explicit replacement still use their own full CAS.
  function currentSources(
    source: Awaited<ReturnType<typeof scope>>,
    expected: McpSelectedSourceSnapshot,
    current: McpSourceCapture,
    target?: string,
  ) {
    if (
      !expected.readSet ||
      expected.scopeDigest !== current.scopeDigest ||
      expected.readSet.scopeDigest !== current.scopeDigest
    )
      return [];
    const unchanged = mcpCanonical(expected.readSet) === mcpCanonical(current.readSet);
    const { chosen: live } = choose(current, selection(source.sourceScope, source.root), target);
    const ids = new Set(expected.selection.serverIds);
    return expected.servers.filter((server) => {
      if (target && server.id !== target) return false;
      const candidate = live.get(server.id);
      if (
        !server.admitted ||
        !ids.has(server.id) ||
        !candidate ||
        mcpCanonical(candidate) !== mcpCanonical(server)
      )
        return false;
      const decision = expected.decisionDigests?.[server.id];
      return decision ? current.decisionDigests?.[server.id] === decision : unchanged;
    });
  }

  function assertSnapshot(
    source: Awaited<ReturnType<typeof scope>>,
    expected: McpSelectedSourceSnapshot,
    serverId: string,
    signal: AbortSignal,
    derivations: readonly Derivation[] = [],
  ) {
    signal.throwIfAborted();
    for (const verify of derivations) verify(serverId, signal);
    const now = observe(source);
    if (!currentSources(source, expected, now.capture, serverId).length)
      throw new McpAdapterError('mcp_source_stale');
    return now;
  }
  async function verifyReplacementParent(
    source: Awaited<ReturnType<typeof scope>>,
    own: ExecutionRecord,
    input: { serverId: string; sessionId: string; executionId: string },
    replacement: Replacement,
  ) {
    const value = object(own.input),
      next = object(value.replacement),
      target = object(value.target),
      ref = object(target.operationRef);
    const validId = (v: unknown, max = 128) =>
      typeof v === 'string' && new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(v);
    const validDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
    const refKey = typeof ref.key === 'string' ? ref.key : '';
    const refSuffix = refKey.slice(`connection/${input.serverId}/`.length);
    const command = own.originCommandId ? await source.host.getCommand(own.originCommandId) : null;
    const request = object(command?.request);
    if (
      !options.observerSubjectId ||
      !command ||
      command.id !== own.originCommandId ||
      command.kind !== 'extension.invoke' ||
      command.originStoreId !== source.sourceScope.storeId ||
      command.sessionId !== source.session.id ||
      command.subjectId !== options.observerSubjectId ||
      command.cancelRequestedAt !== null ||
      own.cancelRequestedAt !== null ||
      !['dispatching', 'running'].includes(own.status) ||
      command.rootWorkCommandId !== own.rootWorkCommandId ||
      command.rootWorkSeq !== own.rootWorkSeq ||
      !closedKeys(request, ['kind', 'extensionId', 'actionId', 'definitionVersion', 'input']) ||
      request.kind !== 'extension.invoke' ||
      request.extensionId !== 'builtin.mcp' ||
      request.actionId !== 'mcp.reconnect' ||
      request.definitionVersion !== '1' ||
      hash(command.request) !== command.requestDigest ||
      hash(request.input) !== hash(own.input) ||
      mcpCanonical(request.input) !== mcpCanonical(own.input) ||
      own.id !== input.executionId ||
      own.kind !== 'job' ||
      own.definitionId !== 'builtin.mcp/mcp.reconnect' ||
      own.definitionVersion !== '1' ||
      own.originStoreId !== source.sourceScope.storeId ||
      own.sessionId !== input.sessionId ||
      input.sessionId !== source.session.id ||
      !closedKeys(value, ['serverId', 'key', 'target', 'replacement']) ||
      value.serverId !== input.serverId ||
      !validId(value.serverId) ||
      !validId(value.key, 64) ||
      !validId(target.carrierExecutionId) ||
      !validId(target.carrierKey, 64) ||
      !validId(target.connectionExecutionId) ||
      !validDigest(target.configDigest) ||
      !Number.isSafeInteger(target.currentGeneration) ||
      Number(target.currentGeneration) < 1 ||
      !validId(ref.commandId) ||
      !validId(ref.executionId) ||
      ref.extensionId !== 'builtin.mcp' ||
      ref.originStoreId !== source.sourceScope.storeId ||
      ref.sessionId !== source.session.id ||
      ref.executionId !== target.connectionExecutionId ||
      !refKey.startsWith(`connection/${input.serverId}/`) ||
      !validId(refSuffix, 64) ||
      value.key === target.carrierKey ||
      value.key === refSuffix ||
      ref.commandId === command.id ||
      !validDigest(next.expectedConfigDigest) ||
      !closedKeys(target, [
        'carrierExecutionId',
        'carrierKey',
        'operationRef',
        'connectionExecutionId',
        'configDigest',
        'currentGeneration',
      ]) ||
      !closedKeys(target.operationRef, [
        'commandId',
        'sessionId',
        'originStoreId',
        'extensionId',
        'key',
        'executionId',
      ]) ||
      !closedKeys(next, ['kind', 'expectedConfigDigest', 'expectedReadSet']) ||
      next.kind !== 'source' ||
      next.expectedConfigDigest !== replacement.expectedConfigDigest ||
      mcpCanonical(next.expectedReadSet) !== mcpCanonical(replacement.expectedReadSet)
    )
      throw new McpAdapterError('operation_unverifiable');
  }
  function unboundSelection(
    input: {
      command: Pick<CommandRecord, 'originStoreId' | 'sessionId'>;
      session: Pick<SessionRecord, 'id' | 'workspaceId'>;
      workspace: Pick<WorkspaceRecord, 'id'>;
    },
    choice: McpSourceSelectionInput = { present: false, configurations: [] },
  ) {
    if (
      input.command.sessionId !== input.session.id ||
      input.session.workspaceId !== input.workspace.id
    )
      throw new AgentError('mcp_source_scope_invalid');
    const scope: McpSourceScope = {
      profileId: profile.profileAccessKey,
      storeId: input.command.originStoreId,
      sessionId: input.session.id,
      workspaceId: input.workspace.id,
    };
    const snapshot: McpSelectedSourceSnapshot = seal({
      version: 1,
      scope,
      scopeDigest: hash({ scope, host: 'unbound' }),
      selection: { present: choice.present, serverIds: [] },
      servers: [],
      readSet: null,
    });
    return {
      snapshot,
      servers: snapshot.servers,
      async readBindings(_serverId: string) {
        return [];
      },
      directoryToolId: mcpSourcesDirectoryToolId,
      sources: {
        async capture() {
          return [];
        },
      } satisfies ContextSources,
      admissionError(request: AuthorizationRequest, resolvedInput: Json = request.input) {
        const value = object(resolvedInput),
          binding = object(value.binding);
        const serverId = value.serverId ?? binding.serverId;
        return request.definitionId === mcpSourceConnectionJobId ||
          (typeof serverId === 'string' &&
            /^mcp-[a-f0-9]{64}$/.test(serverId) &&
            !programmatic.has(serverId))
          ? 'mcp_source_host_unbound'
          : null;
      },
    };
  }
  return {
    select,
    isolatedHttp,
    anonymousHttp,
    original,
    verifyReplacementParent,
    assertSnapshot,
    currentSources,
    acceptedMetadata,
    acceptsRegistrationApproval,
    deriveChildSelection,
    capture,
    unboundSelection,
  };
}
