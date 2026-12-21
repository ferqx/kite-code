import type {
  ActionContext,
  JobHandle,
  Json,
  OperationRef,
  StopConfirmation,
  ToolDefinition,
} from '../../extensions';
import { createMcpAdapter, McpAdapterError } from '../index';
import { confirmedTransportStop, hash as proofHash } from '../reconnection-proof';
import { decodeMcpStdioProcessEvidence } from '../stdio-process-evidence';
import {
  deferred,
  type Entry,
  type McpLifecycleOptions,
  type McpManagedPublicationSource,
  type McpPublicationCarrier,
  type McpPublicationReservation,
  type McpScopedSourceResolution,
  mcpLifecycleExtensionId,
  mcpSourceConnectionJobId,
  object,
  type PublicationHolder,
  type Server,
  scopeKey,
  type Ticket,
} from './shared';
import { createSkillActions } from './skill-actions';

export function createRegistry(options: McpLifecycleOptions) {
  // Object identity binds review text to the exact selected Tool, not a namesake or stale id.
  const toolReviewMetadata = new WeakMap<
    ToolDefinition,
    {
      name: string;
      description?: string;
      inputSchema: Json;
      annotations?: unknown;
    }
  >();
  const port = options.transportPort;
  const timeout = options.readyTimeoutMs ?? 10000;
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 60000 ||
    options.servers.length > 32
  )
    throw new McpAdapterError('invalid_mcp_configuration');
  const servers = new Map(
    options.servers.map((server) => {
      const captured = structuredClone(server);
      // Validates configuration and computes its fixed digest without constructing a transport.
      const probe = createMcpAdapter({
        id: captured.id,
        transport: captured.transport,
        limits: captured.limits,
      });
      return [captured.id, { ...captured, configDigest: probe.getCatalogue().configDigest }];
    }),
  );
  if (servers.size !== options.servers.length)
    throw new McpAdapterError('invalid_mcp_configuration');
  const tickets = new Map<string, Ticket>();
  const publicationHolders = new Map<string, PublicationHolder>();
  const managedRemovals = new Set<string>();
  const managedRemovalKey = (storeId: string, pluginId: string) =>
    JSON.stringify([storeId, pluginId]);
  function assertManagedSourceNotRemoving(storeId: string, source?: McpScopedSourceResolution) {
    const managed = source?.managedPublicationSource;
    if (managed && managedRemovals.has(managedRemovalKey(storeId, managed.pluginId)))
      throw new McpAdapterError('mcp_source_stale');
  }
  let holderEpoch = 0;
  function claim(
    storeId: string,
    sessionId: string,
    serverId: string,
    executionId: string,
    inputDigest: string,
    mode: Ticket['mode'],
  ): Ticket {
    const scope = scopeKey(storeId, sessionId, serverId);
    if (tickets.has(scope) || publicationHolders.has(scope))
      throw new McpAdapterError('mcp_scope_transition_unconfirmed');
    if (tickets.size >= 512) throw new McpAdapterError('mcp_scope_limit');
    const holder = live.get(scope);
    if (holder?.terminal === 'unknown' || (holder?.stopRequested && holder.terminal !== 'ended'))
      throw new McpAdapterError('mcp_scope_transition_unconfirmed');
    const ticket: Ticket = {
      scope,
      epoch: ++holderEpoch,
      executionId,
      inputDigest,
      holder,
      holderEpoch: holder?.epoch,
      holderRef: holder?.ref ? proofHash(holder.ref) : undefined,
      mode,
      openAllowed: deferred<void>(),
    };
    tickets.set(scope, ticket);
    return ticket;
  }
  function assertTicket(ticket: Ticket) {
    if (closed || tickets.get(ticket.scope) !== ticket || ticket.mode === 'quarantined')
      throw new McpAdapterError('mcp_scope_transition_unconfirmed');
    const entry = live.get(ticket.scope);
    if (
      ticket.holder &&
      (ticket.holder.epoch !== ticket.holderEpoch ||
        (ticket.holderRef !== undefined && proofHash(ticket.holder.ref) !== ticket.holderRef))
    )
      throw new McpAdapterError('mcp_holder_changed');
    if (entry !== ticket.holder && entry !== ticket.newEntry)
      throw new McpAdapterError('mcp_holder_changed');
  }
  function wireFresh(entry: Entry, publicationProbe = false) {
    assertManagedSourceNotRemoving(entry.storeId, entry.source);
    const scope = scopeKey(entry.storeId, entry.sessionId, entry.serverId);
    const ticket = tickets.get(scope);
    if (
      closed ||
      entry.stopRequested ||
      entry.terminal ||
      live.get(scope) !== entry ||
      publicationHolders.has(scope) ||
      (ticket &&
        (ticket.mode === 'quarantined' ||
          (ticket.mode === 'publishing' && !publicationProbe) ||
          (ticket.mode === 'replacing' && entry === ticket.holder) ||
          (entry !== ticket.holder && entry !== ticket.newEntry)))
    )
      throw new McpAdapterError('mcp_scope_transition_unconfirmed');
  }
  function credentialFailure(entry: Entry) {
    try {
      entry.source?.assertCredentialFresh?.();
      return null;
    } catch (error) {
      return error instanceof McpAdapterError ? error.code : 'mcp_connection_unavailable';
    }
  }
  async function confirmPublication(entry: Entry) {
    await entry.confirmPublication?.();
    const scope = scopeKey(entry.storeId, entry.sessionId, entry.serverId);
    const ticket = tickets.get(scope);
    if (ticket?.mode === 'publishing') {
      if (!entry.confirmPublication || ticket.newEntry !== entry || !ticket.completed)
        throw new McpAdapterError('mcp_scope_transition_unconfirmed');
      assertTicket(ticket);
      releaseTicket(ticket);
    }
  }
  async function confirmScopePublication(storeId: string, sessionId: string, serverId: string) {
    const scope = scopeKey(storeId, sessionId, serverId);
    const holder = publicationHolders.get(scope);
    if (holder && !(await completePublicationStop(holder)))
      throw new McpAdapterError('mcp_scope_transition_unconfirmed');
    const entry = live.get(scope);
    if (entry) await confirmPublication(entry);
  }
  const admitted = new Map<
    string,
    {
      storeId: string;
      sessionId: string;
      serverId: string;
      key: string;
      ticket: Ticket;
      parentExecutionId?: string;
      parentInputDigest?: string;
      source?: McpScopedSourceResolution;
      server?: Server;
      withdrawn?: true;
    }
  >();
  const entries = new Map<string, Entry>();
  const unopened = new Map<string, { handle: JobHandle; code: string }>();
  const live = new Map<string, Entry>();
  const starting = new Map<string, ReturnType<typeof deferred<Entry>>>();
  let closed = false;
  function retire(entry: Entry | undefined) {
    if (!entry?.disposed || entry.terminal !== 'ended') return;
    const scope = scopeKey(entry.storeId, entry.sessionId, entry.serverId);
    const publication = publicationHolders.get(scope);
    if (publication?.entry === entry) {
      publication.disposed.resolve();
      return;
    }
    const ticket = tickets.get(scope);
    // A transition still needs the exact old/new holder to verify its durable stop/publication proof.
    if (ticket && (ticket.holder === entry || ticket.newEntry === entry)) return;
    if (entries.get(entry.executionId) === entry) entries.delete(entry.executionId);
    if (live.get(scope) === entry) live.delete(scope);
    const pending = starting.get(entry.executionId);
    if (pending) {
      pending.reject(new McpAdapterError('mcp_connection_unavailable'));
      starting.delete(entry.executionId);
    }
    entry.adapter = undefined;
    entry.scope = undefined;
    entry.source = undefined;
    entry.transport = undefined;
    entry.confirmPublication = undefined;
  }
  function releaseTicket(ticket: Ticket) {
    if (tickets.get(ticket.scope) !== ticket) return;
    tickets.delete(ticket.scope);
    if (ticket.bootstrapId && admitted.get(ticket.bootstrapId)?.ticket === ticket)
      admitted.delete(ticket.bootstrapId);
    const executionId = ticket.bootstrapExecutionId ?? ticket.ref?.executionId;
    if (executionId && !entries.has(executionId)) {
      const pending = starting.get(executionId);
      if (pending) {
        pending.reject(new McpAdapterError('mcp_connection_unavailable'));
        starting.delete(executionId);
      }
    }
    const holder = ticket.holder,
      replacement = ticket.newEntry;
    // The live adapter can retain its original admission closure. Do not leave a linked history
    // of completed transition holders inside that otherwise current connection.
    ticket.holder = undefined;
    ticket.newEntry = undefined;
    ticket.onRef = undefined;
    ticket.verifyUnopened = undefined;
    retire(holder);
    retire(replacement);
  }
  function processEvidence(entry: Entry): Record<string, Json> {
    if (!entry.transport?.readProcessEvidence) return {};
    try {
      const ownedProcesses = decodeMcpStdioProcessEvidence(
        entry.transport.readProcessEvidence(),
        {
          originalStoreId: entry.storeId,
          sessionId: entry.sessionId,
          executionId: entry.executionId,
          serverId: entry.serverId,
          scopeId: scopeKey(entry.storeId, entry.sessionId, entry.serverId),
          configDigest: entry.server.configDigest,
        },
        process.pid,
      );
      if (ownedProcesses) return { ownedProcesses: ownedProcesses as unknown as Json };
    } catch {
      // Evidence is observational. Its failure must not change the original supervision result.
    }
    return { ownedProcessesUnavailable: 'mcp_owned_process_evidence_unavailable' };
  }
  function confirmedStartupFailure(entry: Entry): string | undefined {
    if (entry.terminal !== 'ended' || entry.signal.aborted) return;
    if (entry.failureCode && entry.failureCode !== 'mcp_connection_failed') return;
    try {
      return entry.transport?.readStartupFailure?.()?.code;
    } catch {
      // Optional local evidence cannot change the scope's stop proof.
      return undefined;
    }
  }
  function end(entry: Entry, supervision: 'ended' | 'unknown') {
    if (entry.terminal) return;
    entry.terminal = supervision;
    const startupFailure = entry.stopRequested ? undefined : confirmedStartupFailure(entry);
    if (startupFailure) entry.failureCode = startupFailure;
    entry.adapter?.invalidateCatalogue();
    entry.end.resolve(supervision);
    entry.ready.reject(new McpAdapterError(startupFailure ?? 'mcp_connection_unavailable'));
  }
  function stop(entry: Entry): Promise<StopConfirmation> {
    entry.stopRequested = true;
    entry.adapter?.invalidateCatalogue();
    if (entry.terminal === 'ended') return Promise.resolve({ status: 'already_finished' });
    if (entry.stopping) return entry.stopping;
    const task = (async (): Promise<StopConfirmation> => {
      if (!entry.transport) return { status: 'unknown' };
      let confirmation: StopConfirmation;
      try {
        confirmation = await entry.transport.stop();
      } catch {
        confirmation = { status: 'unknown' };
      }
      if (['stopped', 'already_finished'].includes(confirmation.status)) {
        await entry.adapter?.close();
        end(entry, 'ended');
      }
      return confirmation;
    })();
    entry.stopping = task;
    const clear = () => {
      if (entry.stopping === task) entry.stopping = undefined;
    };
    void task.then(clear, clear);
    return task;
  }

  function releasePublicationHolder(holder: PublicationHolder) {
    if (publicationHolders.get(holder.scope) !== holder) return;
    publicationHolders.delete(holder.scope);
    retire(holder.entry);
  }
  async function completePublicationStop(holder: PublicationHolder): Promise<boolean> {
    if (holder.entry.terminal !== 'ended' || !holder.entry.disposed || !holder.readExecution)
      return false;
    const proof = holder.carrier;
    const stopped = await holder.readExecution(proof).catch(() => null);
    if (
      !stopped ||
      stopped.id !== proof.executionId ||
      stopped.originStoreId !== proof.originStoreId ||
      stopped.originCommandId !== proof.commandId ||
      stopped.sessionId !== proof.sessionId ||
      stopped.definitionId !== proof.definitionId ||
      stopped.definitionVersion !== proof.definitionVersion ||
      stopped.runId !== null ||
      stopped.kind !== 'job' ||
      !['failed', 'cancelled', 'succeeded'].includes(stopped.status) ||
      !/^(0|[1-9][0-9]{0,18})$/u.test(stopped.resultRevision) ||
      object(stopped.result).outcome !== stopped.status ||
      !confirmedTransportStop(stopped, proof)
    )
      return false;
    releasePublicationHolder(holder);
    return true;
  }
  function reserveManagedPublication(input: {
    storeId: string;
    pluginId: string;
    targetServerId?: string | null;
    matchesCurrent(source: McpManagedPublicationSource & { serverId: string }): boolean;
    withdrawActive?: true;
    removal?: true;
  }): McpPublicationReservation {
    if (closed) throw new McpAdapterError('mcp_adapter_closed');
    const removalKey = input.removal ? managedRemovalKey(input.storeId, input.pluginId) : undefined;
    if (removalKey && managedRemovals.has(removalKey))
      throw new McpAdapterError('plugin_update_busy');
    const withdrawActive = input.withdrawActive || input.removal;
    const matchesTarget = (candidate: {
      storeId: string;
      serverId: string;
      source?: McpScopedSourceResolution;
    }) => {
      const source = candidate.source?.managedPublicationSource;
      return (
        candidate.storeId === input.storeId &&
        source?.pluginId === input.pluginId &&
        (input.targetServerId === undefined || input.targetServerId === candidate.serverId) &&
        (input.removal || input.matchesCurrent({ ...source, serverId: candidate.serverId }))
      );
    };
    const targets: PublicationHolder[] = [];
    const reserved: PublicationHolder[] = [];
    const carriers: McpPublicationCarrier[] = [];
    const openings = withdrawActive ? [...admitted.values()].filter(matchesTarget) : [];
    let unverifiedRemovalTarget = false;
    for (const [scope, entry] of live) {
      if (!matchesTarget(entry)) continue;
      const ticket = tickets.get(scope);
      const ref =
        entry.ref ?? (withdrawActive && ticket?.newEntry === entry ? ticket.ref : undefined);
      const existing = publicationHolders.get(scope);
      if (input.removal && existing?.entry === entry) {
        targets.push(existing);
        continue;
      }
      if (
        existing ||
        entries.get(entry.executionId) !== entry ||
        entry.definitionId !== mcpSourceConnectionJobId ||
        (!input.removal && entry.terminal) ||
        (!withdrawActive &&
          (ticket ||
            !entry.scope ||
            !entry.transport ||
            !entry.adapter?.isReadyIdle() ||
            entry.signal.aborted ||
            entry.stopRequested ||
            entry.stopping ||
            entry.failureCode ||
            credentialFailure(entry))) ||
        !ref ||
        ref.executionId !== entry.executionId ||
        ref.originStoreId !== entry.storeId ||
        ref.sessionId !== entry.sessionId ||
        ref.extensionId !== mcpLifecycleExtensionId ||
        ref.childSessionId !== undefined ||
        ref.key !== `connection/${entry.serverId}/${entry.key}`
      ) {
        if (input.removal) unverifiedRemovalTarget = true;
        continue;
      }
      const carrier = Object.freeze({
        originStoreId: entry.storeId,
        sessionId: entry.sessionId,
        executionId: entry.executionId,
        commandId: ref.commandId,
        serverId: entry.serverId,
        configDigest: entry.server.configDigest,
        definitionId: entry.definitionId,
        definitionVersion: entry.definitionVersion,
      });
      carriers.push(carrier);
      const holder = { entry, scope, disposed: deferred<void>(), carrier };
      targets.push(holder);
      reserved.push(holder);
    }
    // No await between capturing readiness and fencing the original wire/connection scope.
    for (const target of reserved) publicationHolders.set(target.scope, target);
    if (removalKey) managedRemovals.add(removalKey);
    let released = false;
    let retirement: Promise<'ended' | 'unknown'> | undefined;
    return {
      carriers: Object.freeze(carriers),
      targetCount: targets.length,
      release() {
        if (released || (retirement && !removalKey)) return;
        released = true;
        if (removalKey) managedRemovals.delete(removalKey);
        if (!retirement) for (const target of reserved) releasePublicationHolder(target);
      },
      retire(readExecution, signal) {
        if (retirement) return retirement;
        if (released) return Promise.resolve('unknown');
        for (const opening of openings) opening.withdrawn = true;
        retirement = Promise.resolve().then(async () => {
          const outcomes = await Promise.allSettled(
            targets.map(async (target) => {
              target.readExecution = readExecution;
              const pendingOpen = withdrawActive && !target.entry.transport;
              const confirmation = await stop(target.entry);
              if (
                !pendingOpen &&
                confirmation.status !== 'stopped' &&
                confirmation.status !== 'already_finished'
              )
                return false;
              // A transport ACK precedes the Runtime's terminal database write. The original
              // dispose hook observes the end of that write attempt, even if it failed.
              if (!target.entry.disposed) {
                const deadline = input.removal && signal ? signal : AbortSignal.timeout(2_000);
                let abort: () => void;
                await Promise.race([
                  target.disposed.promise,
                  new Promise<void>((resolve) => {
                    abort = resolve;
                    if (deadline.aborted) resolve();
                    else deadline.addEventListener('abort', abort, { once: true });
                  }),
                ]).finally(() => deadline.removeEventListener('abort', abort));
              }
              return completePublicationStop(target);
            }),
          );
          return !unverifiedRemovalTarget &&
            outcomes.every((outcome) => outcome.status === 'fulfilled' && outcome.value)
            ? 'ended'
            : 'unknown';
        });
        return retirement;
      },
    };
  }

  async function waitReady(
    ref: OperationRef,
    signal: AbortSignal,
    operations: ActionContext['operations'],
  ) {
    const executionId = ref.executionId!;
    if (!starting.has(executionId)) starting.set(executionId, deferred<Entry>());
    const source = entries.has(executionId)
      ? Promise.resolve(entries.get(executionId)!)
      : starting.get(executionId)!.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort!: () => void;
    const observation = new AbortController();
    const waitSignal = AbortSignal.any([signal, observation.signal]);
    const terminal = async (): Promise<never> => {
      for (;;) {
        try {
          const completed = await operations.wait(ref, {
            signal: waitSignal,
            // A bounded read is not the connection's startup deadline. A Job may
            // still be waiting for its ordinary human approval with zero I/O.
            timeoutMs: 30000,
          });
          if (
            completed.id === ref.executionId &&
            completed.sessionId === ref.sessionId &&
            completed.originStoreId === ref.originStoreId &&
            completed.status === 'failed' &&
            completed.authorization?.dispatched === false &&
            object(object(completed.result).details).code === 'permission_denied'
          )
            throw new McpAdapterError('permission_denied');
        } catch (error) {
          if (!waitSignal.aborted && (error as { code?: string }).code === 'wait_timeout') continue;
          throw error;
        }
        throw new McpAdapterError('mcp_connection_unavailable');
      }
    };
    try {
      return await Promise.race([
        source.then(async (entry) => {
          waitSignal.throwIfAborted();
          // Entry publication happens only inside the admitted Job, before open.
          // Include a hung open/discovery, but never charge human approval time.
          const deadline = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new McpAdapterError('mcp_ready_timeout')),
              entry.readinessTimeoutMs,
            );
          });
          await Promise.race([entry.ready.promise, deadline]);
          return entry;
        }),
        ...(typeof operations.wait === 'function' ? [terminal()] : []),
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(new McpAdapterError('mcp_cancelled_before_ready'));
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
      observation.abort();
    }
  }
  return {
    skillActions: createSkillActions(),
    get closed() {
      return closed;
    },
    set closed(value) {
      closed = value;
    },
    admitted,
    port,
    assertTicket,
    assertManagedSourceNotRemoving,
    entries,
    live,
    tickets,
    unopened,
    get holderEpoch() {
      return holderEpoch;
    },
    set holderEpoch(value) {
      holderEpoch = value;
    },
    timeout,
    starting,
    confirmPublication,
    wireFresh,
    end,
    stop,
    confirmedStartupFailure,
    processEvidence,
    retire,
    servers,
    options,
    releaseTicket,
    confirmScopePublication,
    claim,
    waitReady,
    credentialFailure,
    reserveManagedPublication,
    toolReviewMetadata,
  };
}
