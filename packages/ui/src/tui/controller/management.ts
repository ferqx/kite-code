import type { TuiManagementIntent, TuiManagementOutcome, TuiSessionDeletion } from '../management';
import type { TuiMcpOutcome } from '../mcp';
import type { TuiMcpToolsState } from '../mcp-tools';
import { freezeIntent } from './contracts';
import type { TuiController } from './core';

export async function readContext(this: TuiController, panel: 'context' | 'rewind' = 'context') {
  const snapshot = this.value.snapshot,
    port = this.port.management;
  if (!snapshot || !port || this.value.snapshotStale || this.disposed) {
    this.publish({ error: 'management_unavailable' });
    return;
  }
  this.contextRead?.abort();
  const generation = this.generation,
    read = this.reading(),
    session = snapshot.view.session;
  this.contextRead = read;
  this.publish({ panel, context: undefined, error: undefined });
  try {
    const page = await port.readContext(session.id, session.contextSelectionId, read.signal);
    if (read.signal.aborted || generation !== this.generation) return;
    if (page.selection.sessionId !== session.id || page.selection.id !== session.contextSelectionId)
      throw new Error('context_identity_mismatch');
    this.publish({ context: page });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ error: error instanceof Error ? error.message : 'context_read_failed' });
  } finally {
    this.reads.delete(read);
  }
}

export async function manage(this: TuiController, intent: TuiManagementIntent) {
  if (this.disposed || !this.port.management) return;
  const saved = freezeIntent(structuredClone(intent)),
    prior = this.managementIntents.get(saved.request.commandId);
  if (prior) {
    if (JSON.stringify(prior.intent) !== JSON.stringify(saved)) {
      this.publish({ error: 'command_conflict' });
      return;
    }
    await this.lookupManagement(saved.request.commandId);
    return;
  }
  const snapshot = this.value.snapshot;
  if (
    !snapshot ||
    this.value.stale ||
    snapshot.view.session.id !== saved.sessionId ||
    saved.request.expectedStoreId !== this.port.storeId ||
    snapshot.view.session.parentSessionId !== null ||
    snapshot.view.session.rootSessionId !== saved.sessionId
  ) {
    this.publish({ error: 'management_scope_unavailable' });
    return;
  }
  await this.performManagement(saved, this.generation);
}

/** A Command/maintenance Run terminal cannot regress to a lost reply of the same original. */
export function saveManagement(this: TuiController, result: TuiManagementOutcome) {
  const id = result.intent.request.commandId,
    prior = this.managementIntents.get(id),
    saved =
      prior && ['applied', 'failed', 'delete_requested'].includes(prior.status)
        ? prior
        : freezeIntent(structuredClone(result));
  this.managementIntents.set(id, saved);
  return saved;
}

export function publishManagement(this: TuiController, result: TuiManagementOutcome) {
  const saved = this.saveManagement(result),
    requests = this.value.managementRequests;
  this.publish({
    management: saved,
    ...(requests
      ? { managementRequests: { ...requests, saved: [...this.managementIntents.values()] } }
      : {}),
  });
}

export function openManagementRequests(this: TuiController, commandId?: string) {
  if (!this.port.management || this.disposed) return;
  this.contextRead?.abort();
  this.managementRead?.abort();
  const saved = [...this.managementIntents.values()],
    selected =
      saved.find((row) => row.intent.request.commandId === commandId) ??
      saved.find((row) => ['outcome_unknown', 'accepted', 'queued'].includes(row.status)) ??
      saved[0];
  this.publish({
    panel: 'management_requests',
    managementRequests: {
      saved,
      selectedId: selected?.intent.request.commandId,
      phase: 'ready',
    },
  });
}

export function selectManagementRequest(this: TuiController, commandId: string) {
  const requests = this.value.managementRequests;
  if (
    this.disposed ||
    this.value.panel !== 'management_requests' ||
    !requests ||
    !this.managementIntents.has(commandId) ||
    requests.selectedId === commandId
  )
    return;
  this.managementRead?.abort();
  this.publish({
    managementRequests: { ...requests, selectedId: commandId, phase: 'ready', error: undefined },
  });
}

export function cancelManagementRead(this: TuiController) {
  this.managementRead?.abort();
  const requests = this.value.managementRequests;
  if (this.value.panel === 'management_requests' && requests?.phase === 'reading')
    this.publish({ managementRequests: { ...requests, phase: 'cancelled', error: undefined } });
}

export async function lookupManagementRequest(this: TuiController) {
  const requests = this.value.managementRequests,
    port = this.port.management,
    saved = requests?.selectedId && this.managementIntents.get(requests.selectedId);
  if (!saved || !port || this.disposed || this.value.panel !== 'management_requests') return;
  this.managementRead?.abort();
  const read = this.reading(),
    generation = this.generation,
    commandId = saved.intent.request.commandId;
  this.managementRead = read;
  const current = () =>
    !this.disposed &&
    !read.signal.aborted &&
    this.managementRead === read &&
    generation === this.generation &&
    this.value.panel === 'management_requests' &&
    this.value.managementRequests?.selectedId === commandId;
  this.publish({ managementRequests: { ...requests!, phase: 'reading', error: undefined } });
  try {
    const outcome = await port.lookup(structuredClone(saved.intent), read.signal);
    if (!current()) return;
    if (JSON.stringify(outcome.intent) !== JSON.stringify(saved.intent))
      throw new Error('management_identity_mismatch');
    const result = this.saveManagement(outcome);
    this.publish({
      management: result,
      managementRequests: {
        saved: [...this.managementIntents.values()],
        selectedId: commandId,
        phase: outcome.status === 'outcome_unknown' ? 'unknown' : 'ready',
      },
    });
  } catch (error) {
    if (current())
      this.publish({
        managementRequests: {
          ...this.value.managementRequests!,
          phase: 'ready',
          error: error instanceof Error ? error.message : 'management_query_failed',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function performManagement(
  this: TuiController,
  saved: TuiManagementIntent,
  generation: number,
) {
  if (this.managementIntents.size >= 128) {
    this.publish({ error: 'management_intent_limit' });
    return;
  }
  const pending: TuiManagementOutcome = { intent: saved, status: 'outcome_unknown' };
  this.publishManagement(pending);
  let result: TuiManagementOutcome;
  try {
    result = await this.port.management!.manage(saved);
  } catch {
    result = pending;
  }
  if (JSON.stringify(result.intent) !== JSON.stringify(saved)) result = pending;
  this.publishManagement(result);
  await this.finishSessionDeletion(result, generation);
  if (
    !this.disposed &&
    generation === this.generation &&
    this.value.sessionId === saved.sessionId &&
    result.status === 'applied'
  ) {
    if (saved.kind === 'session.fork') {
      await this.list();
      if (generation === this.generation && this.value.sessionId === saved.sessionId)
        await this.select(saved.request.newSessionId);
    } else await this.select(saved.sessionId);
  }
}

export async function finishSessionDeletion(
  this: TuiController,
  result: TuiManagementOutcome,
  generation: number,
) {
  const saved = result.intent;
  if (
    this.disposed ||
    saved.kind !== 'session.delete' ||
    result.status !== 'delete_requested' ||
    this.handledDeletions.has(saved.request.commandId)
  )
    return;
  this.handledDeletions.add(saved.request.commandId);
  if (generation === this.generation && this.value.sessionId === saved.sessionId) {
    try {
      const id = await this.port.management!.newSession();
      if (
        !this.disposed &&
        generation === this.generation &&
        this.value.sessionId === saved.sessionId
      )
        await this.select(id);
    } catch {
      this.publish({ error: 'session_creation_unknown' });
    }
  }
  await this.list();
}

export async function lookupManagement(this: TuiController, commandId?: string, automatic = false) {
  const saved = commandId ? this.managementIntents.get(commandId) : this.value.management;
  if (!saved || !this.port.management || this.disposed) return;
  const generation = this.generation;
  const read = automatic ? this.reading() : undefined;
  if (read) this.managementRead = read;
  let result: TuiManagementOutcome;
  try {
    result = await this.port.management.lookup(structuredClone(saved.intent), read?.signal);
  } catch {
    return;
  } finally {
    if (read) this.reads.delete(read);
  }
  if (
    read?.signal.aborted ||
    this.disposed ||
    (automatic &&
      (generation !== this.generation ||
        this.value.sessionId !== saved.intent.sessionId ||
        this.value.panel))
  )
    return;
  if (JSON.stringify(result.intent) !== JSON.stringify(saved.intent)) return;
  this.publishManagement(result);
  if (!automatic) await this.finishSessionDeletion(result, generation);
  if (
    !automatic &&
    generation === this.generation &&
    this.value.sessionId === saved.intent.sessionId &&
    result.status === 'applied'
  )
    await this.select(saved.intent.sessionId);
}

export function closeSessionDeletion(this: TuiController) {
  this.sessionDeletionRead?.abort();
  this.publish({ sessionDeletion: undefined });
}

export async function requestSessionDeletion(this: TuiController, sessionId: string) {
  this.closeSessionDeletion();
  const source = this.value.snapshot?.view.session,
    selected = this.value.sessions.find((item) => item.id === sessionId),
    reader = this.port.management?.readSessionControl;
  if (
    this.disposed ||
    !reader ||
    !source ||
    !selected ||
    this.value.stale ||
    source.parentSessionId !== null ||
    source.rootSessionId !== source.id
  ) {
    this.publish({ error: 'management_scope_unavailable' });
    return;
  }
  const prior = [...this.managementIntents.values()].find(
    (entry) =>
      entry.intent.kind === 'session.delete' &&
      entry.intent.sessionId === sessionId &&
      ['outcome_unknown', 'accepted', 'queued'].includes(entry.status),
  );
  const target: TuiSessionDeletion = {
    sessionId,
    title: selected.title,
    sourceSessionId: source.id,
    workspaceId: source.workspaceId,
    phase: prior ? 'outcome_unknown' : 'reading',
    ...(prior
      ? { intent: prior.intent as Extract<TuiManagementIntent, { kind: 'session.delete' }> }
      : {}),
  };
  this.publish({ sessionDeletion: target, error: undefined });
  if (prior) return;
  const read = this.reading(),
    generation = this.generation;
  this.sessionDeletionRead = read;
  try {
    const control = await reader(sessionId, read.signal);
    if (read.signal.aborted || generation !== this.generation) return;
    const session = control.session;
    if (
      control.storeId !== this.port.storeId ||
      session.id !== sessionId ||
      session.workspaceId !== target.workspaceId ||
      session.rootSessionId !== sessionId ||
      session.parentSessionId !== null ||
      session.deletedAt !== null
    )
      throw Error('management_scope_unavailable');
    this.publish({
      sessionDeletion: freezeIntent({ ...target, title: session.title, session, phase: 'ready' }),
    });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        sessionDeletion: {
          ...target,
          phase: 'failed',
          error: error instanceof Error ? error.message : 'session_control_unavailable',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function confirmSessionDeletion(this: TuiController) {
  const target = this.value.sessionDeletion,
    source = this.value.snapshot?.view.session;
  if (
    this.disposed ||
    target?.phase !== 'ready' ||
    !target.session ||
    !this.port.management ||
    this.value.stale ||
    source?.id !== target.sourceSessionId ||
    source.workspaceId !== target.workspaceId
  )
    return;
  if (this.managementIntents.size >= 128) {
    this.publish({
      sessionDeletion: { ...target, phase: 'failed', error: 'management_intent_limit' },
    });
    return;
  }
  const intent = freezeIntent({
    kind: 'session.delete' as const,
    sessionId: target.sessionId,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      ifRevision: target.session.controlRevision,
    },
  });
  this.publish({ sessionDeletion: { ...target, phase: 'submitting', intent } });
  await this.performManagement(intent, this.generation);
  this.updateSessionDeletion(intent);
}

export function updateSessionDeletion(
  this: TuiController,
  intent: Extract<TuiManagementIntent, { kind: 'session.delete' }>,
) {
  const target = this.value.sessionDeletion,
    result = this.managementIntents.get(intent.request.commandId);
  if (target?.intent?.request.commandId !== intent.request.commandId || !result) return;
  this.publish({
    sessionDeletion: {
      ...target,
      phase:
        result.status === 'delete_requested'
          ? 'delete_requested'
          : result.status === 'failed'
            ? 'failed'
            : 'outcome_unknown',
    },
  });
}

export async function lookupSessionDeletion(this: TuiController) {
  const intent = this.value.sessionDeletion?.intent;
  if (!intent || this.value.sessionDeletion?.phase !== 'outcome_unknown') return;
  await this.lookupManagement(intent.request.commandId);
  this.updateSessionDeletion(intent);
}

export async function rewindBoundary(
  this: TuiController,
  boundary: { messageId: string; seq: string } | null,
) {
  const snapshot = this.value.snapshot,
    context = this.value.context;
  if (
    !snapshot ||
    !context ||
    snapshot.view.runs.some((r) => r.isActive) ||
    context.selection.id !== snapshot.view.session.contextSelectionId
  ) {
    this.publish({ error: 'rewind_requires_idle_current_selection' });
    return;
  }
  if (
    boundary &&
    !context.messages.some((m) => m.id === boundary.messageId && m.seq === boundary.seq)
  ) {
    this.publish({ error: 'boundary_unavailable' });
    return;
  }
  await this.manage({
    kind: 'session.fork',
    sessionId: snapshot.view.session.id,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      expectedContextSelectionId: context.selection.id,
      boundary,
      newSessionId: this.port.nextCommandId(),
      title: 'Restored conversation',
    },
  });
}

export async function includeExecution(this: TuiController, executionId: string) {
  const snapshot = this.value.snapshot;
  if (!snapshot || this.value.stale) return;
  const execution = snapshot.view.executions.find((e) => e.id === executionId),
    run = snapshot.view.runs.find((r) => r.isActive);
  if (
    !execution ||
    snapshot.storeId !== this.port.storeId ||
    snapshot.view.storeId !== this.port.storeId ||
    snapshot.view.session.id !== this.value.sessionId ||
    // Current admission and the restored result's original Store are separate identities.
    !execution.originStoreId ||
    execution.sessionId !== snapshot.view.session.id ||
    !execution.resultRevision ||
    !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status) ||
    (run && !['running', 'waiting_execution', 'waiting_interaction'].includes(run.status))
  ) {
    this.publish({ error: 'result_identity_unavailable' });
    return;
  }
  await this.manage({
    kind: 'result.include',
    sessionId: snapshot.view.session.id,
    executionId,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      expectedContextSelectionId: snapshot.view.session.contextSelectionId,
      resultRevision: execution.resultRevision,
      ...(run ? { targetRunId: run.id } : {}),
    },
  });
}

export async function restoreMcp(this: TuiController): Promise<boolean> {
  if (!this.port.mcp?.list) return true;
  try {
    const rows = await this.port.mcp.list();
    if (rows.length > 128) throw Error('mcp_intent_limit');
    const restored = new Map<string, TuiMcpOutcome>();
    for (const row of rows) {
      const key = row.intent.request.commandId;
      if (restored.has(key)) throw Error('mcp_restore_conflict');
      const known = this.mcpIntents.get(key);
      if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
        throw Error('mcp_restore_conflict');
      restored.set(key, known ?? freezeIntent(structuredClone(row)));
    }
    if (this.disposed) return false;
    this.mcpIntents = restored;
    this.publish({ mcpSaved: [...restored.values()], mcpUnavailable: undefined });
    return true;
  } catch (error) {
    if (!this.disposed)
      this.publish({
        mcpUnavailable:
          error instanceof Error ? error.message : 'mcp_selection_journal_unavailable',
      });
    return false;
  }
}

export function selectMcpOriginal(this: TuiController, commandId: string) {
  const outcome = this.mcpIntents.get(commandId);
  if (outcome && outcome.intent.sessionId === this.value.sessionId && this.value.panel === 'mcp')
    this.publish({ mcpOutcome: outcome });
}

export async function readMcpTools(
  this: TuiController,
  pending: TuiMcpToolsState,
  work: (signal: AbortSignal) => Promise<TuiMcpToolsState>,
) {
  const session = this.value.snapshot?.view.session;
  if (!session || this.value.panel !== 'mcp' || this.disposed) return;
  this.mcpToolsRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpToolsRead = read;
  const current = () =>
    !read.signal.aborted &&
    !this.disposed &&
    this.mcpToolsRead === read &&
    this.generation === generation &&
    this.value.panel === 'mcp' &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId;
  this.publish({ mcpTools: { ...pending, phase: 'reading', error: undefined } });
  try {
    const result = await work(read.signal);
    if (current()) this.publish({ mcpTools: freezeIntent(structuredClone(result)) });
  } catch (error) {
    if (current())
      this.publish({
        mcpTools: {
          ...pending,
          phase: 'failed',
          error: error instanceof Error ? error.message : 'mcp_tools_unavailable',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function restoreMcpConnections(this: TuiController): Promise<boolean> {
  const port = this.port.mcp?.connection;
  if (!port) return false;
  try {
    const rows = await port.list();
    if (rows.length > 128) throw Error('mcp_connection_intent_limit');
    const restored = new Map(this.mcpConnectionIntents);
    const seen = new Set<string>();
    for (const row of rows) {
      const id = row.intent.request.commandId;
      if (seen.has(id)) throw Error('mcp_connection_restore_conflict');
      seen.add(id);
      const known = restored.get(id);
      if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
        throw Error('mcp_connection_restore_conflict');
      restored.set(
        id,
        known ??
          freezeIntent(
            this.port.mcp?.reconnection
              ? { intent: structuredClone(row.intent), phase: 'outcome_unknown' as const }
              : structuredClone(row),
          ),
      );
    }
    if (restored.size > 128) throw Error('mcp_connection_intent_limit');
    if (this.disposed) return false;
    this.mcpConnectionIntents = restored;
    this.publish({ mcpConnections: [...restored.values()], mcpConnectionUnavailable: undefined });
    return true;
  } catch (error) {
    if (!this.disposed)
      this.publish({
        mcpConnectionUnavailable:
          error instanceof Error ? error.message : 'mcp_connection_journal_unavailable',
      });
    return false;
  }
}

export function selectMcpConnection(this: TuiController, commandId: string) {
  const outcome = this.mcpConnectionIntents.get(commandId);
  if (outcome && outcome.intent.sessionId === this.value.sessionId && this.value.panel === 'mcp') {
    this.mcpConnectionRead?.abort();
    this.publish({ mcpConnection: outcome, mcpConnectionReading: false });
  }
}
