import {
  type AgentClient,
  ClientError,
  type Command,
  parseCursorSequence,
  type Session,
} from '@kite-ai/client';
import type { ForkReplySource } from '../src/message-fork';
import {
  isPendingSessionMutation,
  type NativeRecommendedModel,
  type NativeSessionFacts,
  type NativeSessionSubmission,
} from '../src/native-bridge';

function validNamespaceReport(value: unknown, omitted: unknown) {
  // The Store omits the report when no namespace copy or rebuild was configured.
  if (value === undefined) return omitted === true;
  if (typeof omitted !== 'boolean' || !Array.isArray(value)) return false;
  const seen = new Set<string>();
  let anyOmitted = false;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const row = entry as Record<string, unknown>;
    if (
      Object.keys(row).some(
        (key) =>
          ![
            'extensionId',
            'contentType',
            'contentVersion',
            'ruleVersion',
            'mode',
            'copied',
            'rebuilt',
            'omitted',
          ].includes(key),
      ) ||
      !['extensionId', 'contentType'].every(
        (key) =>
          typeof row[key] === 'string' &&
          String(row[key]).length > 0 &&
          String(row[key]).length <= 256,
      ) ||
      !Number.isSafeInteger(row.contentVersion) ||
      Number(row.contentVersion) < 1 ||
      !(
        row.ruleVersion === null ||
        (typeof row.ruleVersion === 'string' &&
          row.ruleVersion.length > 0 &&
          row.ruleVersion.length <= 128)
      ) ||
      !['copy', 'rebuild', 'omit'].includes(String(row.mode)) ||
      !['copied', 'rebuilt', 'omitted'].every(
        (key) => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0,
      ) ||
      (row.mode !== 'copy' && row.copied !== 0) ||
      (row.mode !== 'rebuild' && row.rebuilt !== 0) ||
      (row.mode !== 'omit' && row.omitted !== 0)
    )
      return false;
    const key = JSON.stringify([row.extensionId, row.contentType, row.contentVersion]);
    if (seen.has(key)) return false;
    seen.add(key);
    anyOmitted ||= Number(row.omitted) > 0;
  }
  return omitted === anyOmitted;
}
type Scope = {
  generation: number;
  selection: number;
  storeId: string;
  sessionId: string;
  workspaceId?: string;
};
type Source = 'selection' | 'directory' | 'message';
type Boundary = NonNullable<NativeSessionSubmission['intent']['boundary']>;
type Observation = { scope: Scope; facts: NativeSessionFacts };
type Entry = { observationId: number; state: NativeSessionSubmission; promise?: Promise<Command> };

function forkTitle(title: string) {
  const name = Array.from(title.trim() || '新对话')
    .slice(0, 120)
    .join('');
  return `${name}（分支）`;
}

/** Main owns submissions; each window retains its own read observations. */
export class NativeSessionMutationOwner {
  readonly entries = new Map<string, Entry>();
  readonly activeObservations = new Set<number>();
  private readonly listeners = new Set<(storeId: string) => void>();
  private sequence = 0;

  nextObservationId() {
    return ++this.sequence;
  }

  subscribe(listener: (storeId: string) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  changed(storeId: string) {
    for (const listener of this.listeners) listener(storeId);
  }
}

export class NativeSessionManagement {
  private readonly observed: Partial<Record<Source, Observation>> = {};
  private readonly reading: Partial<Record<Source, number>> = {};
  private readonly unsubscribe: () => void;
  private closed = false;
  readonly mutationOwner: NativeSessionMutationOwner;
  private readonly client: AgentClient;
  private readonly current: () => Scope | undefined;
  private readonly directoryScope?: (sessionId: string) => Scope | undefined;
  constructor(
    client: AgentClient,
    current: () => Scope | undefined,
    notify: () => void,
    directoryScope?: (sessionId: string) => Scope | undefined,
    mutationOwner = new NativeSessionMutationOwner(),
  ) {
    this.client = client;
    this.current = current;
    this.directoryScope = directoryScope;
    this.mutationOwner = mutationOwner;
    this.unsubscribe = mutationOwner.subscribe((storeId) => {
      if (!this.client.serverInfo?.storeId || this.client.serverInfo.storeId === storeId) notify();
    });
  }
  private get entries() {
    return this.mutationOwner.entries;
  }
  private sameStore(state: NativeSessionSubmission) {
    const storeId = this.client.serverInfo?.storeId;
    return storeId === undefined
      ? state.source === undefined
      : state.intent.expectedStoreId === storeId;
  }
  get submissions() {
    return [...this.entries.values()]
      .filter((entry) => this.sameStore(entry.state))
      .map((entry) => structuredClone(entry.state));
  }
  release(source: Source = 'selection') {
    const observation = this.observed[source];
    if (observation) this.mutationOwner.activeObservations.delete(observation.facts.observationId);
    delete this.observed[source];
    delete this.reading[source];
  }
  close() {
    this.closed = true;
    this.unsubscribe();
    this.release('selection');
    this.release('directory');
    this.release('message');
  }
  private scope(sessionId: string, source: Source) {
    if (this.closed) return undefined;
    return source === 'directory' ? this.directoryScope?.(sessionId) : this.current();
  }
  private same(scope: Scope, source: Source) {
    const now = this.scope(scope.sessionId, source);
    return !!now && (Object.keys(scope) as (keyof Scope)[]).every((key) => now[key] === scope[key]);
  }
  private readView(sessionId: string, source: Source) {
    if (
      source === 'message' ||
      (source === 'directory' && this.client.serverInfo?.capabilities.includes('session_state'))
    )
      return this.client.getSessionState(sessionId, { signal: AbortSignal.timeout(10000) });
    return this.client.getView(sessionId);
  }
  async observe(sessionId: string, source: Source = 'selection'): Promise<NativeSessionFacts> {
    this.release(source);
    const scope = this.scope(sessionId, source);
    if (!scope || scope.sessionId !== sessionId) throw new ClientError('native_selection_changed');
    if (!this.client.serverInfo?.capabilities.includes('sessions'))
      throw new ClientError('capability_unavailable');
    const observationId = this.mutationOwner.nextObservationId();
    this.reading[source] = observationId;
    const view = await this.readView(sessionId, source);
    if (this.reading[source] !== observationId || !this.same(scope, source))
      throw new ClientError('session_observation_changed');
    if (
      view.storeId !== scope.storeId ||
      view.session.id !== sessionId ||
      (scope.workspaceId !== undefined && view.session.workspaceId !== scope.workspaceId)
    )
      throw new ClientError('session_scope_mismatch');
    if (
      source === 'directory' &&
      (view.session.parentSessionId !== null || view.session.deletedAt !== null)
    )
      throw new ClientError('session_scope_mismatch');
    const facts = { observationId, session: structuredClone(view.session) };
    this.observed[source] = { scope: { ...scope }, facts: structuredClone(facts) };
    this.mutationOwner.activeObservations.add(observationId);
    return facts;
  }
  private observation(id: number, source: Source) {
    const observed = this.observed[source];
    if (!observed || observed.facts.observationId !== id || !this.same(observed.scope, source))
      throw new ClientError('session_observation_changed');
    if (observed.facts.session.parentSessionId !== null)
      throw new ClientError('child_session_readonly');
    if (observed.facts.session.deletedAt !== null) throw new ClientError('session_deleted');
    return observed;
  }
  private async verify(observed: Observation, source: Source) {
    const view = await this.readView(observed.scope.sessionId, source);
    if (
      !this.same(observed.scope, source) ||
      (source !== 'selection' && this.observed[source] !== observed)
    )
      throw new ClientError('session_observation_changed');
    const original = observed.facts.session;
    if (
      view.storeId !== observed.scope.storeId ||
      view.session.id !== original.id ||
      view.session.workspaceId !== original.workspaceId ||
      view.session.parentSessionId !== null ||
      view.session.deletedAt !== null
    )
      throw new ClientError('session_scope_mismatch');
    if (
      view.session.controlRevision !== original.controlRevision ||
      view.session.contextSelectionId !== original.contextSelectionId
    )
      throw new ClientError('session_observation_changed');
  }
  submit(
    observationId: number,
    kind: NativeSessionSubmission['kind'],
    title?: string,
    source: Source = 'selection',
    boundary?: Boundary,
    desktop?: { model?: NativeRecommendedModel },
  ) {
    const observed = this.observation(observationId, source),
      original = observed.facts.session;
    if (
      kind !== 'delete' &&
      (typeof title !== 'string' || Buffer.byteLength(title) > 8192 || !title.trim())
    )
      throw new ClientError('invalid_session_title');
    if (kind === 'fork' && !this.client.serverInfo?.capabilities.includes('context'))
      throw new ClientError('capability_unavailable');
    const key = JSON.stringify([
        observationId,
        kind,
        title ?? null,
        ...(boundary ? [boundary] : []),
      ]),
      previous = this.entries.get(key);
    if (previous?.promise) return previous.promise;
    if (
      previous ||
      (source === 'directory' &&
        [...this.entries.values()].some((entry) => entry.observationId === observationId))
    )
      throw new ClientError('session_intent_consumed');
    if (
      [...this.entries.values()].some(
        ({ state }) =>
          state.sessionId === original.id &&
          state.intent.expectedStoreId === observed.scope.storeId &&
          isPendingSessionMutation(state.phase),
      )
    )
      throw new ClientError('session_mutation_pending');
    if (this.entries.size >= 128) {
      const settled = [...this.entries].find(
        ([, entry]) =>
          entry.state.source !== undefined &&
          !entry.promise &&
          (entry.state.phase === 'applied' || entry.state.phase === 'failed') &&
          !this.mutationOwner.activeObservations.has(entry.observationId),
      );
      if (!settled) throw new ClientError('session_intent_limit');
      this.entries.delete(settled[0]);
    }
    const state: NativeSessionSubmission = {
      kind,
      ...(source === 'selection' ? {} : { source, label: original.title || '新对话' }),
      phase: 'saved',
      sessionId: original.id,
      workspaceId: original.workspaceId,
      intent: {
        expectedStoreId: observed.scope.storeId,
        commandId: crypto.randomUUID(),
        ifRevision: original.controlRevision,
        expectedContextSelectionId: original.contextSelectionId,
        ...(kind === 'fork' ? { newSessionId: crypto.randomUUID() } : {}),
        ...(boundary ? { boundary } : {}),
        ...(desktop ? { desktop } : {}),
        ...(title === undefined ? {} : { title }),
      },
    };
    const entry: Entry = { state, observationId };
    this.entries.set(key, entry);
    const changed = () => this.mutationOwner.changed(state.intent.expectedStoreId);
    changed();
    let dispatched = false;
    entry.promise = (async () => {
      try {
        await this.verify(observed, source);
        state.phase = 'submitting';
        dispatched = true;
        changed();
        const input = state.intent;
        const result =
          kind === 'fork'
            ? await this.client.forkSession(
                state.sessionId,
                {
                  expectedStoreId: input.expectedStoreId,
                  commandId: input.commandId,
                  expectedContextSelectionId: input.expectedContextSelectionId,
                  newSessionId: input.newSessionId!,
                  title: input.title!,
                  ...(input.boundary ? { boundary: input.boundary } : {}),
                  ...(input.desktop ? { desktop: input.desktop } : {}),
                },
                source === 'selection' ? undefined : { signal: AbortSignal.timeout(15000) },
              )
            : kind === 'rename'
              ? await this.client.renameSession(state.sessionId, {
                  expectedStoreId: input.expectedStoreId,
                  commandId: input.commandId,
                  ifRevision: input.ifRevision,
                  title: input.title!,
                })
              : await this.client.deleteSession(state.sessionId, {
                  expectedStoreId: input.expectedStoreId,
                  commandId: input.commandId,
                  ifRevision: input.ifRevision,
                });
        this.apply(state, result.command);
        return result.command;
      } catch (error) {
        const value = error as { code?: string; status?: number };
        state.phase =
          !dispatched || (value.status !== undefined && value.status >= 400 && value.status < 500)
            ? 'failed'
            : 'unknown';
        state.error =
          value.code && /^[a-z][a-z0-9_]{0,80}$/.test(value.code)
            ? value.code
            : 'network_outcome_unknown';
        throw error;
      } finally {
        entry.promise = undefined;
        changed();
      }
    })();
    return entry.promise;
  }
  async submitDirectory(
    observationId: number,
    kind: NativeSessionSubmission['kind'],
    title?: string,
  ) {
    if (kind === 'fork')
      title = forkTitle(this.observation(observationId, 'directory').facts.session.title);
    const submitted = this.submit(observationId, kind, title, 'directory');
    const entry = this.entries.get(JSON.stringify([observationId, kind, title ?? null]))!;
    await submitted.catch(() => {});
    return structuredClone(entry.state);
  }
  async forkFromMessage(
    session: Session,
    boundary: Boundary,
    reply: ForkReplySource,
    model?: NativeRecommendedModel,
  ): Promise<NativeSessionSubmission> {
    const { observationId } = await this.observe(session.id, 'message');
    const {
      facts: { session: observed },
      scope,
    } = this.observation(observationId, 'message');
    if (
      observed.workspaceId !== session.workspaceId ||
      observed.contextSelectionId !== session.contextSelectionId
    )
      throw new ClientError('session_observation_changed');
    if (reply.kind === 'local') await this.verifyLocalReply(scope, observed, boundary, reply.runId);
    const title = forkTitle(observed.title);
    const submitted = this.submit(
      observationId,
      'fork',
      title,
      'message',
      boundary,
      model ? { model } : {},
    );
    const entry = this.entries.get(JSON.stringify([observationId, 'fork', title, boundary]))!;
    await submitted.catch(() => {});
    return structuredClone(entry.state);
  }
  private async verifyLocalReply(
    scope: Scope,
    session: Session,
    boundary: Boundary,
    runId: string,
  ) {
    const signal = AbortSignal.timeout(10000);
    const [run, history] = await Promise.all([
      this.client.getRun(runId, { signal }),
      this.client.listSessionHistoryEntries(
        session.id,
        {
          storeId: scope.storeId,
          afterSeq: String(BigInt(boundary.seq) - 1n),
          upperSeq: session.nextSeq,
        },
        { signal },
      ),
    ]);
    const [replyEntry, ...later] = history.entries;
    if (
      run.id !== runId ||
      run.sessionId !== session.id ||
      run.status !== 'completed' ||
      run.isActive ||
      history.storeId !== scope.storeId ||
      history.sessionId !== session.id ||
      history.upperSeq !== session.nextSeq ||
      replyEntry?.id !== boundary.messageId ||
      replyEntry.runId !== runId ||
      replyEntry.firstSeq !== boundary.seq ||
      replyEntry.lastSeq !== boundary.seq ||
      later.some((entry) => entry.runId === runId)
    )
      throw new ClientError('context_boundary_invalid');
  }
  messageSubmission(commandId: string) {
    const entry = [...this.entries.values()].find(
      ({ state }) =>
        state.source === 'message' && state.intent.commandId === commandId && this.sameStore(state),
    );
    return entry ? structuredClone(entry.state) : undefined;
  }
  directorySubmission(commandId: string) {
    const entry = [...this.entries.values()].find(
      ({ state }) =>
        state.source === 'directory' &&
        state.intent.commandId === commandId &&
        this.sameStore(state),
    );
    return entry ? structuredClone(entry.state) : undefined;
  }
  private apply(state: NativeSessionSubmission, command: Command) {
    const input = state.intent,
      receipt = command.receipt;
    if (
      command.id !== input.commandId ||
      command.originStoreId !== input.expectedStoreId ||
      command.sessionId !== (state.kind === 'fork' ? input.newSessionId : state.sessionId) ||
      command.kind !== (state.kind === 'fork' ? 'session.create' : `session.${state.kind}`)
    )
      throw new ClientError('network_outcome_unknown');
    if (command.status === 'rejected') {
      state.phase = 'failed';
      state.error = 'session_mutation_rejected';
      return;
    }
    if (command.status !== 'applied') {
      state.phase = 'unknown';
      return;
    }
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
      throw new ClientError('network_outcome_unknown');
    if (state.kind === 'fork') {
      if (
        receipt.sourceSessionId !== state.sessionId ||
        receipt.sourceSelectionId !== input.expectedContextSelectionId ||
        receipt.sessionId !== input.newSessionId ||
        (input.boundary && receipt.sourceUpperSeq !== input.boundary.seq) ||
        !validNamespaceReport(receipt.namespaceReport, receipt.omittedExtensionState) ||
        typeof receipt.selectionId !== 'string'
      )
        throw new ClientError('network_outcome_unknown');
      if (state.source === 'directory') {
        try {
          if (typeof receipt.sourceUpperSeq !== 'string') throw new ClientError('invalid_cursor');
          parseCursorSequence(receipt.sourceUpperSeq);
        } catch {
          throw new ClientError('network_outcome_unknown');
        }
      }
      state.newSessionId = input.newSessionId;
      state.omittedExtensionState = receipt.omittedExtensionState as boolean;
    } else {
      const session = receipt.session;
      if (
        !session ||
        typeof session !== 'object' ||
        Array.isArray(session) ||
        session.id !== state.sessionId ||
        session.workspaceId !== state.workspaceId ||
        session.controlRevision !== String(BigInt(input.ifRevision) + 1n) ||
        session.parentSessionId !== null ||
        (state.kind === 'rename'
          ? receipt.outcome !== 'renamed' ||
            session.title !== input.title ||
            session.deletedAt !== null
          : receipt.outcome !== 'delete_requested' ||
            receipt.stopConfirmed !== false ||
            typeof session.deletedAt !== 'number' ||
            session.deletedAt <= 0)
      )
        throw new ClientError('network_outcome_unknown');
      state.session = structuredClone(session) as Session;
      if (state.kind === 'delete') state.stopConfirmed = false;
    }
    state.phase = 'applied';
    state.error = undefined;
  }
  lookup(commandId: string) {
    if (this.closed) throw new ClientError('session_intent_missing');
    const entry = [...this.entries.values()].find(
      (entry) => entry.state.intent.commandId === commandId,
    );
    if (!entry) throw new ClientError('session_intent_missing');
    if (!this.sameStore(entry.state)) throw new ClientError('session_scope_mismatch');
    if (entry.promise) return entry.promise;
    entry.promise = this.client
      .getCommand(
        commandId,
        entry.state.source === undefined ? undefined : { signal: AbortSignal.timeout(10000) },
      )
      .then((command) => {
        this.apply(entry.state, command);
        return command;
      })
      .finally(() => {
        entry.promise = undefined;
        this.mutationOwner.changed(entry.state.intent.expectedStoreId);
      });
    return entry.promise;
  }
}
