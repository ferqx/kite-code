import type { TuiMcpConnectionIntent, TuiMcpConnectionOutcome } from '../mcp-connection';
import type { TuiMcpReconnectionObservation, TuiMcpReconnectionOutcome } from '../mcp-reconnection';
import {
  parseReconnectionIntent,
  reconnectionCarrier,
  sameReconnectionValue,
} from '../mcp-reconnection-state';
import type { TuiMcpSourceSnapshot as MutationSnapshot } from '../mcp-source';
import type {
  TuiMcpSourceEntryPreview,
  TuiMcpSourceMutationInput,
  TuiMcpSourceMutationIntent,
  TuiMcpSourceMutationOutcome,
} from '../mcp-source-mutation';
import { freezeIntent } from './contracts';
import type { TuiController } from './core';

export async function requestMcpConnection(
  this: TuiController,
  serverId: string,
  observed = this.value.mcp?.facts,
) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp?.connection;
  if (
    !session ||
    !port ||
    this.disposed ||
    this.mcpConnectionBusy ||
    this.mcpReconnectionBusy ||
    this.value.stale ||
    this.value.panel !== 'mcp' ||
    this.value.mcp?.read !== 'ready' ||
    !observed ||
    observed !== this.value.mcp.facts ||
    observed.storeId !== this.port.storeId ||
    observed.sessionId !== session.id ||
    observed.workspaceId !== session.workspaceId
  )
    return;
  if (
    !(await this.restoreMcpConnections()) ||
    (this.port.mcp?.reconnection && !(await this.restoreMcpReconnections())) ||
    this.disposed ||
    this.mcpConnectionBusy ||
    this.mcpReconnectionBusy ||
    this.value.snapshot?.view.session.id !== session.id ||
    this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
    this.value.panel !== 'mcp' ||
    observed !== this.value.mcp?.facts ||
    this.value.mcp.read !== 'ready'
  )
    return;
  const server = observed.items.find((row) => row.id === serverId);
  if (!server?.admitted || !server.selected || !server.available) {
    this.publish({ error: 'mcp_connection_unavailable' });
    return;
  }
  if (
    [...this.mcpConnectionIntents.values(), ...this.mcpReconnectionIntents.values()].some(
      (row) =>
        row.intent.request.expectedStoreId === this.port.storeId &&
        row.intent.sessionId === session.id &&
        row.intent.request.input.serverId === serverId &&
        ['pending', 'outcome_unknown'].includes(row.phase),
    )
  ) {
    this.publish({ error: 'mcp_original_connection_required' });
    return;
  }
  if (this.mcpConnectionIntents.size >= 128) {
    this.publish({ error: 'mcp_connection_intent_limit' });
    return;
  }
  const generation = this.generation;
  const intent: TuiMcpConnectionIntent = freezeIntent({
    sessionId: session.id,
    workspaceId: session.workspaceId,
    workspaceIdentity: observed.workspaceIdentity,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp',
      actionId: 'mcp.connect',
      definitionVersion: '1',
      input: { serverId, key: globalThis.crypto.randomUUID() },
    },
  });
  let outcome: TuiMcpConnectionOutcome = { intent, phase: 'outcome_unknown' };
  this.mcpConnectionBusy = true;
  this.mcpConnectionRead?.abort();
  this.mcpConnectionIntents.set(intent.request.commandId, outcome);
  this.publish({
    mcpConnection: outcome,
    mcpConnections: [...this.mcpConnectionIntents.values()],
    error: undefined,
  });
  try {
    const reply = await port.submit(intent, observed);
    if (JSON.stringify(reply.intent) === JSON.stringify(intent))
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.mcpConnectionBusy = false;
  }
  this.mcpConnectionIntents.set(intent.request.commandId, outcome);
  this.publish({ mcpConnections: [...this.mcpConnectionIntents.values()] });
  if (
    this.disposed ||
    generation !== this.generation ||
    this.value.panel !== 'mcp' ||
    this.value.sessionId !== session.id ||
    this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
    this.value.mcpConnection?.intent.request.commandId !== intent.request.commandId
  )
    return;
  this.publish({
    mcpConnection: outcome,
    error: outcome.phase === 'failed' ? 'mcp_connection_failed' : undefined,
  });
}

export async function lookupMcpConnection(this: TuiController) {
  const original = this.value.mcpConnection,
    port = this.port.mcp?.connection;
  if (
    !original ||
    !port ||
    this.disposed ||
    this.value.panel !== 'mcp' ||
    this.value.sessionId !== original.intent.sessionId
  )
    return;
  this.mcpConnectionRead?.abort();
  const read = this.reading(),
    generation = this.generation,
    workspaceId = this.value.snapshot?.view.session.workspaceId;
  this.mcpConnectionRead = read;
  this.publish({ mcpConnectionReading: true });
  let outcome: TuiMcpConnectionOutcome = {
    ...original,
    phase: 'outcome_unknown',
    fact: undefined,
  };
  try {
    const reply = await port.lookup(original.intent, read.signal);
    if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.reads.delete(read);
  }
  if (read.signal.aborted) return;
  this.mcpConnectionIntents.set(original.intent.request.commandId, outcome);
  this.publish({ mcpConnections: [...this.mcpConnectionIntents.values()] });
  if (
    this.disposed ||
    this.mcpConnectionRead !== read ||
    generation !== this.generation ||
    this.value.panel !== 'mcp' ||
    this.value.sessionId !== original.intent.sessionId ||
    this.value.snapshot?.view.session.workspaceId !== workspaceId ||
    this.value.mcpConnection?.intent.request.commandId !== original.intent.request.commandId
  )
    return;
  this.publish({ mcpConnection: outcome, mcpConnectionReading: false });
}

export async function restoreMcpReconnections(this: TuiController): Promise<boolean> {
  const port = this.port.mcp?.reconnection;
  if (!port) return false;
  try {
    const rows = await port.list();
    if (!Array.isArray(rows) || rows.length > 128) throw Error('mcp_reconnection_intent_limit');
    const restored = new Map(this.mcpReconnectionIntents),
      seen = new Set<string>();
    for (const row of rows) {
      if (
        !row ||
        typeof row !== 'object' ||
        Object.keys(row).some((k) => !['intent', 'phase', 'command', 'fact'].includes(k)) ||
        !['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(row.phase)
      )
        throw Error('mcp_reconnection_journal_invalid');
      const intent = freezeIntent(parseReconnectionIntent(row.intent)),
        id = intent.request.commandId;
      if (seen.has(id)) throw Error('mcp_reconnection_restore_conflict');
      seen.add(id);
      const known = restored.get(id);
      if (known && !sameReconnectionValue(known.intent, intent))
        throw Error('mcp_reconnection_restore_conflict');
      // Cold phases and cached facts never admit a new force operation before explicit Check.
      restored.set(id, known ?? freezeIntent({ intent, phase: 'outcome_unknown' as const }));
    }
    if (restored.size > 128) throw Error('mcp_reconnection_intent_limit');
    if (this.disposed) return false;
    this.mcpReconnectionIntents = restored;
    this.publish({
      mcpReconnections: [...restored.values()],
      mcpReconnectionUnavailable: undefined,
    });
    return true;
  } catch (error) {
    if (!this.disposed)
      this.publish({
        mcpReconnectionUnavailable:
          error instanceof Error ? error.message : 'mcp_reconnection_journal_unavailable',
      });
    return false;
  }
}

export async function openMcpReconnections(this: TuiController) {
  if (!this.port.mcp?.reconnection || !this.value.snapshot?.view.session || this.disposed) return;
  this.closeMcpSources();
  this.mcpToolsRead?.abort();
  this.mcpReconnectionRead?.abort();
  this.publish({
    panel: 'mcp',
    mcpTools: undefined,
    mcpReconnectionOpen: true,
    mcpReconnectionObservation: undefined,
    mcpReconnectionReading: false,
    mcpReconnectionObserving: false,
  });
  await this.restoreMcpReconnections();
}

export function closeMcpReconnections(this: TuiController) {
  this.mcpReconnectionRead?.abort();
  this.publish({
    mcpReconnectionOpen: false,
    mcpReconnectionObservation: undefined,
    mcpReconnectionReading: false,
    mcpReconnectionObserving: false,
  });
}

export function selectMcpReconnection(this: TuiController, commandId: string) {
  const row = this.mcpReconnectionIntents.get(commandId);
  if (
    !row ||
    row.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpReconnectionOpen
  )
    return;
  this.mcpReconnectionRead?.abort();
  this.publish({
    mcpReconnection: row,
    mcpReconnectionObservation: undefined,
    mcpReconnectionReading: false,
    mcpReconnectionObserving: false,
  });
}

export function canReviewMcpReconnection(this: TuiController, kind: 'connection' | 'reconnection') {
  const session = this.value.snapshot?.view.session;
  return (
    !!session &&
    !!this.port.mcp?.reconnection &&
    !this.value.stale &&
    !this.value.snapshotStale &&
    !!reconnectionCarrier(
      kind === 'connection' ? this.value.mcpConnection : this.value.mcpReconnection,
      this.port.storeId,
      session.id,
      session.workspaceId,
    )
  );
}

export async function reviewMcpReconnection(
  this: TuiController,
  kind: 'connection' | 'reconnection',
) {
  const port = this.port.mcp?.reconnection,
    session = this.value.snapshot?.view.session;
  if (
    !port ||
    !session ||
    this.disposed ||
    this.value.panel !== 'mcp' ||
    !this.canReviewMcpReconnection(kind)
  )
    return;
  const outcome = kind === 'connection' ? this.value.mcpConnection : this.value.mcpReconnection;
  const carrier = reconnectionCarrier(outcome, this.port.storeId, session.id, session.workspaceId);
  if (!carrier || !outcome?.fact) return;
  const fact = outcome.fact;
  this.closeMcpSources();
  this.mcpToolsRead?.abort();
  this.mcpReconnectionRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpReconnectionRead = read;
  const current = () =>
    !this.disposed &&
    !read.signal.aborted &&
    this.mcpReconnectionRead === read &&
    generation === this.generation &&
    this.value.panel === 'mcp' &&
    this.value.mcpReconnectionOpen &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId;
  this.publish({
    mcpTools: undefined,
    mcpReconnectionOpen: true,
    mcpReconnectionObservation: undefined,
    mcpReconnectionObserving: true,
    error: undefined,
  });
  try {
    const observed = await port.observe(freezeIntent(carrier), read.signal);
    if (!current()) return;
    const ref = 'newOperationRef' in fact ? fact.newOperationRef : fact.operationRef;
    const connection = 'newConnection' in fact ? fact.newConnection : fact.connection;
    if (
      !sameReconnectionValue(observed.carrier, carrier) ||
      !ref ||
      !connection ||
      observed.target.carrierExecutionId !== fact.execution.id ||
      observed.target.carrierKey !== carrier.request.input.key ||
      !sameReconnectionValue(observed.target.operationRef, ref) ||
      observed.target.connectionExecutionId !== connection.id ||
      observed.target.configDigest !== fact.ready?.configDigest ||
      observed.target.currentGeneration !== fact.currentGeneration ||
      observed.management.storeId !== this.port.storeId ||
      observed.management.sessionId !== session.id ||
      observed.management.workspaceId !== session.workspaceId ||
      observed.management.workspaceIdentity !== carrier.workspaceIdentity
    )
      throw Error('mcp_reconnection_observation_mismatch');
    if (
      observed.replacement.kind === 'source' &&
      (!observed.source ||
        observed.source.storeId !== this.port.storeId ||
        observed.source.sessionId !== session.id ||
        observed.source.workspaceId !== session.workspaceId ||
        observed.source.workspaceIdentity !== carrier.workspaceIdentity ||
        !sameReconnectionValue(observed.replacement.expectedReadSet, observed.source.readSet))
    )
      throw Error('mcp_reconnection_source_mismatch');
    const validation = [
      'ui_review_validation_0',
      'ui_review_validation_1',
      'ui_review_validation_2',
      'ui_review_validation_3',
      'ui_review_validation_4',
    ].find(
      (value) =>
        value !== carrier.request.commandId &&
        value !== observed.target.operationRef.commandId &&
        value !== observed.target.carrierKey &&
        value !== observed.target.operationRef.key.split('/')[2],
    )!;
    // Validate both full requests before showing Confirm, without consuming a Command ID.
    parseReconnectionIntent({
      ...carrier,
      targetRequest: carrier.request,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: validation,
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp',
        actionId: 'mcp.reconnect',
        definitionVersion: '1',
        input: {
          serverId: carrier.request.input.serverId,
          key: validation,
          target: observed.target,
          replacement: observed.replacement,
        },
      },
    });
    this.publish({
      mcpReconnectionObservation: freezeIntent(structuredClone(observed)),
      mcpReconnectionObserving: false,
    });
  } catch (error) {
    if (current())
      this.publish({
        mcpReconnectionObserving: false,
        error: error instanceof Error ? error.message : 'mcp_reconnection_observation_failed',
      });
  } finally {
    this.reads.delete(read);
  }
}

export function currentReconnectionObservation(
  this: TuiController,
  observed: TuiMcpReconnectionObservation,
) {
  const session = this.value.snapshot?.view.session;
  if (!session) return false;
  const carrier = reconnectionCarrier(
    observed.carrier.request.actionId === 'mcp.connect'
      ? this.value.mcpConnection
      : this.value.mcpReconnection,
    this.port.storeId,
    session.id,
    session.workspaceId,
  );
  return !!carrier && sameReconnectionValue(carrier, observed.carrier);
}

export async function confirmMcpReconnection(
  this: TuiController,
  observed = this.value.mcpReconnectionObservation,
) {
  const port = this.port.mcp?.reconnection,
    session = this.value.snapshot?.view.session;
  if (
    !port ||
    !session ||
    !observed ||
    observed !== this.value.mcpReconnectionObservation ||
    !this.currentReconnectionObservation(observed) ||
    this.disposed ||
    this.value.stale ||
    this.value.snapshotStale ||
    this.mcpConnectionBusy ||
    this.mcpReconnectionBusy ||
    !this.value.mcpReconnectionOpen ||
    this.value.panel !== 'mcp'
  )
    return;
  if (
    !(await this.restoreMcpReconnections()) ||
    (this.port.mcp?.connection && !(await this.restoreMcpConnections())) ||
    observed !== this.value.mcpReconnectionObservation ||
    !this.currentReconnectionObservation(observed) ||
    this.disposed ||
    this.value.stale ||
    this.value.snapshotStale ||
    this.mcpReconnectionBusy ||
    this.mcpConnectionBusy ||
    this.value.sessionId !== session.id ||
    this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
    !this.value.mcpReconnectionOpen ||
    this.value.panel !== 'mcp'
  )
    return;
  if (
    [...this.mcpConnectionIntents.values(), ...this.mcpReconnectionIntents.values()].some(
      (row) =>
        row.intent.request.expectedStoreId === this.port.storeId &&
        row.intent.sessionId === session.id &&
        row.intent.request.input.serverId === observed.carrier.request.input.serverId &&
        ['pending', 'outcome_unknown'].includes(row.phase),
    )
  ) {
    this.publish({ error: 'mcp_original_connection_required' });
    return;
  }
  if (this.mcpReconnectionIntents.size >= 128) {
    this.publish({ error: 'mcp_reconnection_intent_limit' });
    return;
  }
  const intent = freezeIntent(
    parseReconnectionIntent({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceIdentity: observed.carrier.workspaceIdentity,
      targetRequest: observed.carrier.request,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp',
        actionId: 'mcp.reconnect',
        definitionVersion: '1',
        input: {
          serverId: observed.carrier.request.input.serverId,
          key: globalThis.crypto.randomUUID(),
          target: observed.target,
          replacement: observed.replacement,
        },
      },
    }),
  );
  const generation = this.generation;
  let outcome: TuiMcpReconnectionOutcome = { intent, phase: 'outcome_unknown' };
  this.mcpReconnectionBusy = true;
  this.mcpReconnectionRead?.abort();
  this.mcpReconnectionIntents.set(intent.request.commandId, outcome);
  this.publish({
    mcpReconnection: outcome,
    mcpReconnections: [...this.mcpReconnectionIntents.values()],
    mcpReconnectionObservation: undefined,
    error: undefined,
  });
  try {
    const reply = await port.submit(intent, observed);
    if (
      sameReconnectionValue(reply.intent, intent) &&
      ['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(reply.phase)
    )
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.mcpReconnectionBusy = false;
  }
  this.mcpReconnectionIntents.set(intent.request.commandId, outcome);
  this.publish({ mcpReconnections: [...this.mcpReconnectionIntents.values()] });
  if (
    !this.disposed &&
    generation === this.generation &&
    this.value.panel === 'mcp' &&
    this.value.mcpReconnectionOpen &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
    this.value.mcpReconnection?.intent.request.commandId === intent.request.commandId
  )
    this.publish({ mcpReconnection: outcome });
}

export async function lookupMcpReconnection(this: TuiController) {
  const original = this.value.mcpReconnection,
    port = this.port.mcp?.reconnection,
    session = this.value.snapshot?.view.session;
  if (
    !original ||
    !port ||
    !session ||
    this.disposed ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpReconnectionOpen ||
    original.intent.request.expectedStoreId !== this.port.storeId ||
    original.intent.workspaceId !== session.workspaceId
  )
    return;
  this.mcpReconnectionRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpReconnectionRead = read;
  this.publish({ mcpReconnectionReading: true, mcpReconnectionObservation: undefined });
  let outcome: TuiMcpReconnectionOutcome = { intent: original.intent, phase: 'outcome_unknown' };
  try {
    const reply = await port.lookup(original.intent, read.signal);
    if (
      !read.signal.aborted &&
      sameReconnectionValue(reply.intent, original.intent) &&
      ['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(reply.phase)
    )
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.reads.delete(read);
  }
  if (read.signal.aborted) return;
  this.mcpReconnectionIntents.set(original.intent.request.commandId, outcome);
  this.publish({ mcpReconnections: [...this.mcpReconnectionIntents.values()] });
  if (
    !this.disposed &&
    this.mcpReconnectionRead === read &&
    generation === this.generation &&
    this.value.panel === 'mcp' &&
    this.value.mcpReconnectionOpen &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
    this.value.mcpReconnection?.intent.request.commandId === original.intent.request.commandId
  )
    this.publish({ mcpReconnection: outcome, mcpReconnectionReading: false });
}

export async function openMcpSourceMutations(this: TuiController) {
  const port = this.port.mcp?.sourceMutation,
    sessionId = this.value.sessionId;
  if (!port || !sessionId || this.value.panel !== 'mcp') return;
  this.closeMcpSources();
  this.closeMcpReconnections();
  this.mcpMutationFactsRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpMutationFactsRead = read;
  this.publish({
    mcpMutationOpen: true,
    mcpMutationFacts: undefined,
    mcpMutationError: undefined,
    mcpMutationFactsReading: true,
  });
  try {
    const rows = await port.list();
    if (rows.length > 128) throw Error('mcp_source_mutation_intent_limit');
    const seen = new Set<string>();
    for (const row of rows) {
      const id = row.intent.request.commandId;
      if (seen.has(id)) throw Error('mcp_source_mutation_restore_conflict');
      seen.add(id);
      const prior = this.mcpMutationIntents.get(id);
      if (prior && JSON.stringify(prior.intent) !== JSON.stringify(row.intent))
        throw Error('mcp_source_mutation_restore_conflict');
      this.mcpMutationIntents.set(id, prior ?? freezeIntent(structuredClone(row)));
    }
    if (this.mcpMutationIntents.size > 128) throw Error('mcp_source_mutation_intent_limit');
    if (!read.signal.aborted && generation === this.generation && this.value.mcpMutationOpen)
      this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
    const facts = await port.read(sessionId, read.signal);
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      sessionId === this.value.sessionId &&
      this.value.mcpMutationOpen
    )
      this.publish({
        mcpMutationFacts: freezeIntent(structuredClone(facts)),
        mcpMutationFactsReading: false,
      });
  } catch {
    if (!read.signal.aborted && generation === this.generation && this.value.mcpMutationOpen)
      this.publish({
        mcpMutationError: 'Source directory unavailable',
        mcpMutationFactsReading: false,
      });
  } finally {
    this.reads.delete(read);
  }
}

export function closeMcpSourceMutations(this: TuiController) {
  this.mcpMutationRead?.abort();
  this.mcpMutationFactsRead?.abort();
  this.publish({
    mcpMutationOpen: false,
    mcpMutationFactsReading: false,
    mcpMutationReading: false,
  });
}

export function selectMcpSourceMutation(this: TuiController, id: string) {
  const row = this.mcpMutationIntents.get(id);
  if (row && this.value.panel === 'mcp' && this.value.mcpMutationOpen) {
    this.mcpMutationRead?.abort();
    this.publish({ mcpMutationOutcome: row, mcpMutationReading: false });
  }
}

export async function previewMcpSourceRemoval(
  this: TuiController,
  serverId: string,
  scope: 'user' | 'workspace',
  observed: MutationSnapshot,
): Promise<TuiMcpSourceEntryPreview | undefined> {
  const port = this.port.mcp?.sourceMutation;
  if (
    !port ||
    !observed.readSet ||
    this.value.mcpMutationFacts !== observed ||
    !this.value.mcpMutationOpen
  )
    return;
  this.mcpMutationRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpMutationRead = read;
  try {
    const preview = await port.preview(
      observed.sessionId,
      { serverId, scope, expectedReadSet: observed.readSet },
      read.signal,
    );
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.mcpMutationOpen &&
      this.value.mcpMutationFacts === observed
    )
      return preview;
  } catch {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ mcpMutationError: 'Source removal preview unavailable' });
  } finally {
    this.reads.delete(read);
  }
  return undefined;
}

export async function submitMcpSourceMutation(
  this: TuiController,
  actionId: 'mcp.source.add' | 'mcp.source.remove',
  input: TuiMcpSourceMutationInput,
  observed: MutationSnapshot,
) {
  const port = this.port.mcp?.sourceMutation,
    session = this.value.snapshot?.view.session;
  if (
    !port ||
    !session ||
    this.disposed ||
    this.mcpMutationBusy ||
    this.value.stale ||
    this.value.snapshotStale ||
    !this.value.mcpMutationOpen ||
    this.value.panel !== 'mcp' ||
    this.value.mcpMutationFacts !== observed ||
    session.id !== observed.sessionId ||
    session.workspaceId !== observed.workspaceId ||
    observed.storeId !== this.port.storeId ||
    !observed.readSet
  )
    return;
  if (this.mcpMutationIntents.size >= 128) {
    this.publish({ mcpMutationError: 'Source mutation intent capacity reached' });
    return;
  }
  const intent: TuiMcpSourceMutationIntent = freezeIntent({
    sessionId: session.id,
    workspaceId: session.workspaceId,
    workspaceIdentity: observed.workspaceIdentity,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp.sources',
      actionId,
      definitionVersion: '1',
      input,
    },
  });
  this.mcpMutationBusy = true;
  const generation = this.generation;
  let outcome: TuiMcpSourceMutationOutcome = { intent, phase: 'outcome_unknown' };
  this.mcpMutationIntents.set(intent.request.commandId, outcome);
  this.publish({
    mcpMutationOutcome: outcome,
    mcpMutationSaved: [...this.mcpMutationIntents.values()],
    mcpMutationError: undefined,
  });
  try {
    const reply = await port.submit(intent, observed);
    if (JSON.stringify(reply.intent) !== JSON.stringify(intent))
      throw Error('mcp_source_mutation_reply_mismatch');
    outcome = freezeIntent(structuredClone(reply));
  } catch {
    if (generation === this.generation && this.value.mcpMutationOpen)
      this.publish({
        mcpMutationError: 'Source mutation unavailable; check original before retry',
      });
  } finally {
    this.mcpMutationBusy = false;
  }
  this.mcpMutationIntents.set(intent.request.commandId, outcome);
  if (!this.disposed) this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
  if (
    !this.disposed &&
    generation === this.generation &&
    this.value.mcpMutationOpen &&
    this.value.mcpMutationOutcome?.intent.request.commandId === intent.request.commandId
  )
    this.publish({ mcpMutationOutcome: outcome });
}

export async function lookupMcpSourceMutation(this: TuiController) {
  const original = this.value.mcpMutationOutcome,
    port = this.port.mcp?.sourceMutation;
  if (
    !original ||
    !port ||
    this.disposed ||
    !this.value.mcpMutationOpen ||
    this.value.panel !== 'mcp'
  )
    return;
  this.mcpMutationRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpMutationRead = read;
  this.publish({ mcpMutationReading: true });
  try {
    const reply = await port.lookup(original.intent, read.signal);
    if (JSON.stringify(reply.intent) !== JSON.stringify(original.intent))
      throw Error('mcp_source_mutation_reply_mismatch');
    if (read.signal.aborted || this.disposed) return;
    const outcome = freezeIntent(structuredClone(reply));
    this.mcpMutationIntents.set(original.intent.request.commandId, outcome);
    this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
    if (
      generation === this.generation &&
      this.value.mcpMutationOpen &&
      this.value.mcpMutationOutcome?.intent.request.commandId === original.intent.request.commandId
    )
      this.publish({ mcpMutationOutcome: outcome, mcpMutationReading: false });
  } catch {
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.mcpMutationOpen &&
      this.value.mcpMutationOutcome?.intent.request.commandId === original.intent.request.commandId
    )
      this.publish({
        mcpMutationError: 'Original source mutation unavailable',
        mcpMutationReading: false,
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function restoreMcpSources(this: TuiController) {
  const port = this.port.mcp?.source;
  if (!port) return false;
  try {
    const rows = await port.list();
    if (rows.length > 128) throw Error('mcp_source_intent_limit');
    const restored = new Map(this.mcpSourceIntents),
      seen = new Set<string>();
    for (const row of rows) {
      const id = row.intent.request.commandId;
      if (seen.has(id)) throw Error('mcp_source_restore_conflict');
      seen.add(id);
      const known = restored.get(id);
      if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
        throw Error('mcp_source_restore_conflict');
      restored.set(id, known ?? freezeIntent(structuredClone(row)));
    }
    if (restored.size > 128) throw Error('mcp_source_intent_limit');
    if (this.disposed) return false;
    this.mcpSourceIntents = restored;
    this.publish({ mcpSourceSaved: [...restored.values()], mcpSourceUnavailable: undefined });
    return true;
  } catch (error) {
    if (!this.disposed)
      this.publish({
        mcpSourceUnavailable:
          error instanceof Error ? error.message : 'mcp_source_journal_unavailable',
      });
    return false;
  }
}

export async function openMcpSources(this: TuiController) {
  this.closeMcpReconnections();
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp?.source;
  if (!session || !port || this.disposed) return;
  this.mcpAuthRead?.abort();
  this.mcpSourceRead?.abort();
  this.mcpSourceLookupRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpSourceRead = read;
  const current = () =>
    !this.disposed &&
    !read.signal.aborted &&
    this.mcpSourceRead === read &&
    generation === this.generation &&
    this.value.panel === 'mcp' &&
    this.value.mcpSourceOpen &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId;
  this.publish({
    panel: 'mcp',
    mcpSourceOpen: true,
    mcpSourceReading: false,
    mcpSource: { read: 'reading' },
    error: undefined,
  });
  try {
    await this.restoreMcpSources();
    if (!current()) return;
    this.publish({
      mcpSourceOutcome: [...this.mcpSourceIntents.values()].find(
        (row) =>
          row.intent.workspaceId === session.workspaceId &&
          row.intent.request.expectedStoreId === this.port.storeId &&
          ['pending', 'outcome_unknown'].includes(row.phase),
      ),
    });
    const facts = await port.read(session.id, read.signal);
    if (!current()) return;
    if (
      facts.storeId !== this.port.storeId ||
      facts.sessionId !== session.id ||
      facts.workspaceId !== session.workspaceId ||
      facts.items.length > 8192
    )
      throw Error('mcp_source_scope_mismatch');
    this.publish({ mcpSource: { facts: freezeIntent(structuredClone(facts)), read: 'ready' } });
  } catch (error) {
    if (current())
      this.publish({
        mcpSource: { read: 'failed' },
        error: error instanceof Error ? error.message : 'mcp_source_unavailable',
      });
  } finally {
    this.reads.delete(read);
  }
}
