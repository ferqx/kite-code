import {
  type AgentClient,
  type BackgroundExecutionItem,
  ClientError,
  type Command,
  type Execution,
  type SelectContextRequest,
  type SelectedContextPage,
} from '@kite-ai/client';
import type { ContextSubmission } from '../src/controller';
import type { NativeContextFacts, NativeContextResultFacts } from '../src/native-bridge';
import { finishedShellReadRun, manualCompressionAdmission } from '../src/native-compression-status';
import type { NativeModelChoice } from '../src/native-model-picker';
import { currentOperationStatuses } from '../src/operation-status';
import { NativeCompression } from './compression';
export type ContextViewScope = {
  generation: number;
  selection: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
};
export type { NativeContextFacts } from '../src/native-bridge';
export type IncludeScope = {
  storeId: string;
  sessionId: string;
  contextSelectionId: string;
  targetRunId?: string;
};
/** A public-page view and frozen caller intents; it does not select or reconstruct Model input. */
export class NativeContext {
  private readonly client: AgentClient;
  private readonly current: () => ContextViewScope | undefined;
  private readonly notify: () => void;
  private observed:
    | {
        scope: ContextViewScope;
        facts: NativeContextFacts;
        lastSourceId?: string;
        boundaries: Map<string, string>;
        readId?: string;
        historicalResults: readonly BackgroundExecutionItem['execution'][];
        abort: AbortController;
      }
    | undefined;
  private reading: { abort: AbortController; readId?: string } | undefined;
  private sequence = 0;
  private lastLookupId?: string;
  private readonly compression: NativeCompression;
  private readonly intents = new Map<
    string,
    { state: ContextSubmission; promise?: Promise<Command> }
  >();
  constructor(
    client: AgentClient,
    current: () => ContextViewScope | undefined,
    notify: () => void,
  ) {
    this.client = client;
    this.current = current;
    this.notify = notify;
    this.compression = new NativeCompression(client, notify);
  }
  get submissions() {
    const scope = this.current();
    return currentOperationStatuses(
      [...this.intents.values()].map(({ state }) => state),
      (state) => ['saved', 'submitting', 'unknown', 'queued'].includes(state.phase),
      (state) =>
        state.sessionId === scope?.sessionId && state.intent.expectedStoreId === scope.storeId,
      (state) => state.intent.commandId === this.lastLookupId,
    ).map((state) => structuredClone(state));
  }
  get compressionSubmissions() {
    return this.compression.submissionsFor(this.current());
  }
  maintainCompression(
    observationId: number,
    kind: 'compress' | 'reset',
    focus?: string,
    model?: NativeModelChoice,
  ) {
    const { scope, facts } = this.observe(observationId);
    return this.submitCompression(
      scope,
      facts.page.selection.id,
      facts.page.compression?.id ?? null,
      kind,
      focus,
      undefined,
      true,
      model,
    );
  }
  async compressCurrent(
    sessionId: string,
    viewSelection: number,
    selectionId: string,
    commandId?: string,
    model?: NativeModelChoice,
  ) {
    const scope = this.current();
    if (scope?.sessionId !== sessionId || scope.selection !== viewSelection)
      throw new ClientError('native_selection_changed');
    if (!this.client.serverInfo?.capabilities.includes('context'))
      throw new ClientError('capability_unavailable');
    return this.submitCompression(
      scope,
      selectionId,
      null,
      'compress',
      undefined,
      commandId,
      false,
      model,
    );
  }
  private async readCompressionId(scope: ContextViewScope, selectionId: string) {
    const page = await this.client.getContext(scope.sessionId, {
      storeId: scope.storeId,
      contextSelectionId: selectionId,
      messageLimit: 1,
      sourceLimit: 1,
    });
    if (
      !this.same(scope) ||
      page.selection.id !== selectionId ||
      page.selection.sessionId !== scope.sessionId
    )
      throw new ClientError('compression_selection_changed');
    return page.compression?.id ?? null;
  }
  private submitCompression(
    scope: ContextViewScope,
    selectionId: string,
    compressionId: string | null,
    kind: 'compress' | 'reset',
    focus?: string,
    commandId?: string,
    verifyPoint = true,
    model?: NativeModelChoice,
  ) {
    return this.compression.submit(
      {
        sessionId: scope.sessionId,
        rootSessionId: scope.sessionId,
        storeId: scope.storeId,
        selectionId,
        compressionId,
        kind,
        focus,
        commandId,
        ...model,
      },
      async () => {
        const view = await this.verified(scope, selectionId, {
          manualCompression: kind === 'compress',
        });
        if (
          view.session.parentSessionId !== null ||
          (view.session.rootSessionId ?? view.session.id) !== scope.sessionId
        )
          throw new ClientError('child_session_readonly');
        if (verifyPoint && (await this.readCompressionId(scope, selectionId)) !== compressionId)
          throw new ClientError('compression_selection_changed');
      },
    );
  }
  lookupCompression(commandId: string) {
    return this.compression.lookup(commandId);
  }
  observeCompressionRejection(storeId: string, sessionId: string, commandId: string) {
    return this.compression.observeRejection(storeId, sessionId, commandId);
  }
  observeCompressionRunFinished(storeId: string, sessionId: string, runId: string) {
    return this.compression.observeRunFinished(storeId, sessionId, runId);
  }
  release() {
    this.reading?.abort.abort();
    this.observed?.abort.abort();
    this.reading = undefined;
    this.observed = undefined;
  }
  close(readId: string) {
    if (this.reading?.readId === readId) {
      this.reading.abort.abort();
      this.reading = undefined;
    }
    if (this.observed?.readId === readId) {
      this.observed.abort.abort();
      this.observed = undefined;
    }
  }
  private same(scope: ContextViewScope) {
    const now = this.current();
    return (
      !!now &&
      Object.keys(scope).every(
        (key) => now[key as keyof ContextViewScope] === scope[key as keyof ContextViewScope],
      )
    );
  }
  async read(sessionId: string, next = false, readId?: string): Promise<NativeContextFacts> {
    const scope = this.current();
    if (!scope || scope.sessionId !== sessionId) throw new ClientError('native_selection_changed');
    const previous = next ? this.observed : undefined;
    if (next && (!previous || !this.same(previous.scope)))
      throw new ClientError('context_observation_changed');
    const page = previous?.facts.page;
    if (page && page.nextAfterSeq === null && page.nextAfterSourceId === null)
      throw new ClientError('context_page_end');
    this.release();
    if (!this.client.serverInfo?.capabilities.includes('context'))
      throw new ClientError('capability_unavailable');
    const abort = new AbortController();
    const reading = { abort, readId };
    this.reading = reading;
    try {
      const query = {
        storeId: scope.storeId,
        byteLimit: 8 * 1048576,
        ...(page
          ? {
              contextSelectionId: page.selection.id,
              upperSeq: page.highWaterSeq,
              afterSeq: page.nextAfterSeq ?? page.highWaterSeq,
              ...((page.nextAfterSourceId ?? previous?.lastSourceId) === undefined
                ? {}
                : { afterSourceId: page.nextAfterSourceId ?? previous?.lastSourceId }),
            }
          : {}),
      };
      let messageLimit = 200,
        sourceLimit = 100;
      let value = await this.client.getContext(
        scope.sessionId,
        {
          storeId: scope.storeId,
          byteLimit: 8 * 1048576,
          messageLimit: 200,
          sourceLimit: 100,
          ...(page
            ? {
                contextSelectionId: page.selection.id,
                upperSeq: page.highWaterSeq,
                afterSeq: page.nextAfterSeq ?? page.highWaterSeq,
                ...((page.nextAfterSourceId ?? previous?.lastSourceId) === undefined
                  ? {}
                  : { afterSourceId: page.nextAfterSourceId ?? previous?.lastSourceId }),
              }
            : {}),
        },
        { signal: abort.signal },
      );
      const selectedId = value.selection.id,
        highWaterSeq = value.highWaterSeq;
      while (
        Buffer.byteLength(
          JSON.stringify({
            observationId: this.sequence + 1,
            page: value,
            historicalResults: {
              startIndex: previous?.facts.historicalResults.startIndex ?? 0,
              nextIndex: Number.MAX_SAFE_INTEGER,
              total: Number.MAX_SAFE_INTEGER,
              executions: [],
            },
          }),
        ) >
        4 * 1048576 - 1024
      ) {
        abort.signal.throwIfAborted();
        if (!this.same(scope)) throw new ClientError('native_selection_changed');
        if (messageLimit === 1 && sourceLimit === 1)
          throw new ClientError('context_page_too_large');
        messageLimit = Math.max(1, Math.floor(messageLimit / 2));
        sourceLimit = Math.max(1, Math.floor(sourceLimit / 2));
        value = await this.client.getContext(
          scope.sessionId,
          {
            ...query,
            contextSelectionId: selectedId,
            upperSeq: highWaterSeq,
            messageLimit,
            sourceLimit,
          },
          { signal: abort.signal },
        );
      }
      abort.signal.throwIfAborted();
      if (!this.same(scope)) throw new ClientError('native_selection_changed');
      if (value.selection.id !== selectedId || value.highWaterSeq !== highWaterSeq)
        throw new ClientError('context_selection_changed');
      if (
        value.selection.sessionId !== scope.sessionId ||
        (page &&
          (value.selection.id !== page.selection.id || value.highWaterSeq !== page.highWaterSeq))
      )
        throw new ClientError('context_selection_changed');
      const boundaries = previous?.boundaries ?? new Map<string, string>();
      for (const message of value.messages)
        if (message.status === 'complete') boundaries.set(message.id, message.seq);
      let historicalResults = previous?.historicalResults;
      if (!historicalResults) {
        const view = await this.client.getView(scope.sessionId, { signal: abort.signal });
        if (
          !this.same(scope) ||
          view.storeId !== scope.storeId ||
          view.session.id !== scope.sessionId ||
          view.session.workspaceId !== scope.workspaceId ||
          view.session.deletedAt !== null
        )
          throw new ClientError('context_selection_changed');
        const items = await this.client.listAllBackgroundExecutions({
          workspaceId: scope.workspaceId,
          rootSessionId: view.session.rootSessionId ?? view.session.id,
          signal: abort.signal,
        });
        abort.signal.throwIfAborted();
        if (!this.same(scope)) throw new ClientError('native_selection_changed');
        historicalResults = items
          .filter(
            (item) =>
              item.execution.sessionId === scope.sessionId &&
              item.execution.kind === 'job' &&
              item.execution.delivery === 'suppressed',
          )
          .map((item) => structuredClone(item.execution));
      }
      const facts: NativeContextFacts = {
        ...(await this.resultPage(
          historicalResults,
          scope,
          abort,
          previous?.facts.historicalResults.startIndex ?? 0,
          ++this.sequence,
          value,
        )),
        page: structuredClone(value),
      };
      this.observed = {
        scope: { ...scope },
        facts,
        boundaries,
        lastSourceId: value.resultSources.at(-1)?.id ?? previous?.lastSourceId,
        readId,
        historicalResults,
        abort,
      };
      return facts;
    } finally {
      if (this.reading === reading) this.reading = undefined;
    }
  }
  private async resultPage(
    directory: readonly BackgroundExecutionItem['execution'][],
    scope: ContextViewScope,
    abort: AbortController,
    startIndex: number,
    observationId: number,
    page?: SelectedContextPage,
  ): Promise<NativeContextResultFacts> {
    const executions: Execution[] = [];
    const facts: NativeContextResultFacts = {
      observationId,
      historicalResults: {
        startIndex,
        nextIndex: Number.MAX_SAFE_INTEGER,
        total: directory.length,
        executions,
      },
    };
    const budget = 4 * 1048576 - 1024;
    let bytes = Buffer.byteLength(JSON.stringify(page ? { ...facts, page } : facts));
    for (const original of directory.slice(startIndex, startIndex + 200)) {
      const execution = await this.client.getExecution(original.id, { signal: abort.signal });
      abort.signal.throwIfAborted();
      if (!this.same(scope)) throw new ClientError('native_selection_changed');
      if (
        execution.id !== original.id ||
        execution.sessionId !== scope.sessionId ||
        execution.kind !== 'job' ||
        execution.originStoreId !== original.originStoreId ||
        execution.resultRevision !== original.resultRevision ||
        execution.delivery !== original.delivery ||
        execution.status !== original.status
      )
        throw new ClientError('historical_result_changed');
      const size = Buffer.byteLength(JSON.stringify(execution)) + (executions.length ? 1 : 0);
      if (bytes + size > budget) {
        if (!executions.length && !page) throw new ClientError('context_results_page_too_large');
        // Keep the entire result for the next window; a full Context page may
        // leave no room for any result, without increasing the IPC budget.
        break;
      }
      bytes += size;
      executions.push(execution);
    }
    const nextIndex = startIndex + executions.length;
    facts.historicalResults.nextIndex = nextIndex < directory.length ? nextIndex : null;
    return facts;
  }
  async nextResults(observationId: number): Promise<NativeContextResultFacts> {
    const observed = this.observe(observationId),
      startIndex = observed.facts.historicalResults.nextIndex;
    if (startIndex === null) throw new ClientError('context_results_end');
    if (this.reading) throw new ClientError('context_read_busy');
    const reading = { abort: observed.abort, readId: observed.readId };
    this.reading = reading;
    try {
      const facts = await this.resultPage(
        observed.historicalResults,
        observed.scope,
        observed.abort,
        startIndex,
        observationId,
      );
      if (this.observed !== observed) throw new ClientError('context_observation_changed');
      observed.facts = { ...observed.facts, ...facts };
      return facts;
    } finally {
      if (this.reading === reading) this.reading = undefined;
    }
  }
  private observe(observationId: number) {
    const value = this.observed;
    if (!value || value.facts.observationId !== observationId || !this.same(value.scope))
      throw new ClientError('context_observation_changed');
    return value;
  }
  private async verified(
    observedScope: ContextViewScope,
    selectionId: string,
    {
      include: scope,
      manualCompression = false,
    }: { include?: IncludeScope; manualCompression?: boolean } = {},
  ) {
    const view =
      manualCompression && this.client.serverInfo?.capabilities.includes('session_state')
        ? await this.client.getSessionState(observedScope.sessionId)
        : await this.client.getView(observedScope.sessionId);
    if (!this.same(observedScope)) throw new ClientError('native_selection_changed');
    if (
      view.storeId !== observedScope.storeId ||
      view.session.id !== observedScope.sessionId ||
      view.session.workspaceId !== observedScope.workspaceId ||
      view.session.contextSelectionId !== selectionId ||
      view.session.deletedAt !== null
    )
      throw new ClientError('context_selection_changed');
    if (
      scope &&
      (scope.storeId !== view.storeId ||
        scope.sessionId !== view.session.id ||
        scope.contextSelectionId !== view.session.contextSelectionId)
    )
      throw new ClientError('context_selection_changed');
    if (manualCompression) {
      const { blocker, historicalShellReads } = manualCompressionAdmission(view);
      if (blocker) throw new ClientError(blocker);
      // Active executions can outlive the bounded Run history returned in the View.
      const checked = new Map<string, Awaited<ReturnType<AgentClient['getRun']>>>();
      for (const read of historicalShellReads) {
        const run =
          checked.get(read.runId) ??
          (await this.client.getRun(read.runId).catch((error) => {
            if (error instanceof ClientError && error.status === 404)
              throw new ClientError('compression_shell_read_unverified');
            throw error;
          }));
        if (!this.same(observedScope)) throw new ClientError('native_selection_changed');
        if (!finishedShellReadRun(run, observedScope.sessionId, read))
          throw new ClientError('compression_shell_read_unverified');
        checked.set(read.runId, run);
      }
      return view;
    }
    const active = view.runs.filter((run) => run.isActive);
    if (scope?.targetRunId) {
      if (
        active.length !== 1 ||
        active[0]!.id !== scope.targetRunId ||
        active[0]!.sessionId !== scope.sessionId
      )
        throw new ClientError('input_target_changed');
    } else if (
      active.length ||
      view.executions.some((execution) =>
        ['planned', 'dispatching', 'running', 'outcome_unknown'].includes(execution.status),
      )
    )
      throw new ClientError('input_busy');
    return view;
  }
  rewind(observationId: number, boundary: SelectContextRequest['boundary']) {
    const observed = this.observe(observationId);
    if (boundary && observed.boundaries.get(boundary.messageId) !== boundary.seq)
      throw new ClientError('context_boundary_unavailable');
    return this.save(
      {
        sessionId: observed.scope.sessionId,
        kind: 'rewind',
        phase: 'saved',
        intent: {
          expectedStoreId: observed.scope.storeId,
          commandId: crypto.randomUUID(),
          expectedContextSelectionId: observed.facts.page.selection.id,
          boundary: structuredClone(boundary),
        },
      },
      async () => {
        await this.verified(observed.scope, observed.facts.page.selection.id);
      },
    );
  }
  include(observationId: number, executionId: string, resultRevision: string, scope: IncludeScope) {
    const observed = this.observe(observationId),
      frozen = structuredClone(scope);
    if (
      frozen.storeId !== observed.scope.storeId ||
      frozen.sessionId !== observed.scope.sessionId ||
      frozen.contextSelectionId !== observed.facts.page.selection.id
    )
      throw new ClientError('context_selection_changed');
    return this.save(
      {
        sessionId: frozen.sessionId,
        kind: 'include',
        executionId,
        phase: 'saved',
        intent: {
          expectedStoreId: frozen.storeId,
          commandId: crypto.randomUUID(),
          expectedContextSelectionId: frozen.contextSelectionId,
          resultRevision,
          ...(frozen.targetRunId ? { targetRunId: frozen.targetRunId } : {}),
        },
      },
      async () => {
        const execution = await this.client.getExecution(executionId);
        if (
          execution?.id !== executionId ||
          execution.sessionId !== frozen.sessionId ||
          execution.resultRevision !== resultRevision ||
          execution?.kind !== 'job' ||
          !execution.originStoreId ||
          execution.delivery !== 'suppressed' ||
          !['succeeded', 'failed', 'cancelled'].includes(execution.status)
        )
          throw new ClientError('historical_result_unavailable');
        await this.verified(observed.scope, observed.facts.page.selection.id, { include: frozen });
      },
    );
  }
  private save(state: ContextSubmission, verify: () => Promise<void>): Promise<Command> {
    const key = JSON.stringify([
      state.sessionId,
      state.kind,
      state.executionId,
      state.intent.expectedStoreId,
      state.intent.expectedContextSelectionId,
      'boundary' in state.intent ? state.intent.boundary : state.intent.resultRevision,
      'targetRunId' in state.intent ? state.intent.targetRunId : null,
    ]);
    const old = this.intents.get(key);
    if (old?.promise) return old.promise;
    if (old) throw new ClientError('context_intent_already_saved');
    if (
      [...this.intents.values()].some(
        (entry) =>
          entry.state.sessionId === state.sessionId &&
          entry.state.intent.expectedStoreId === state.intent.expectedStoreId &&
          ['saved', 'submitting', 'unknown', 'queued'].includes(entry.state.phase),
      )
    )
      throw new ClientError('context_intent_pending');
    const entry: { state: ContextSubmission; promise?: Promise<Command> } = {
      state: structuredClone(state),
    };
    this.intents.set(key, entry);
    this.notify();
    entry.promise = (async () => {
      let dispatched = false;
      try {
        await verify();
        entry.state = { ...entry.state, phase: 'submitting' };
        this.notify();
        dispatched = true;
        const response =
          entry.state.kind === 'rewind'
            ? await this.client.rewind(
                entry.state.sessionId,
                entry.state.intent as SelectContextRequest,
              )
            : await this.client.includeResult(
                entry.state.sessionId,
                entry.state.executionId!,
                entry.state.intent as import('@kite-ai/client').IncludeResultRequest,
              );
        return this.apply(entry, response.command);
      } catch (error) {
        const known =
          error instanceof ClientError &&
          error.problem &&
          error.status !== undefined &&
          [400, 401, 403, 404, 409, 410, 413, 422, 429].includes(error.status);
        entry.state = {
          ...entry.state,
          phase: !dispatched || known ? 'failed' : 'unknown',
          error: error instanceof ClientError ? error.code : 'network_outcome_unknown',
        };
        throw error;
      } finally {
        entry.promise = undefined;
        this.notify();
      }
    })();
    return entry.promise;
  }
  private apply(entry: { state: ContextSubmission }, command: Command) {
    const state = entry.state;
    if (
      command.id !== state.intent.commandId ||
      command.originStoreId !== state.intent.expectedStoreId ||
      command.sessionId !== state.sessionId ||
      command.kind !== (state.kind === 'rewind' ? 'context.select' : 'result.include')
    )
      throw new ClientError('context_receipt_mismatch');
    const receipt = command.receipt as { outcome?: string; runId?: string } | null;
    const phase =
      command.status === 'applied'
        ? 'applied'
        : command.status === 'rejected'
          ? 'failed'
          : state.kind === 'include' &&
              command.status === 'accepted' &&
              'targetRunId' in state.intent &&
              state.intent.targetRunId &&
              receipt?.outcome === 'result_queued' &&
              receipt.runId === state.intent.targetRunId
            ? 'queued'
            : 'unknown';
    entry.state = { ...state, phase, receipt: structuredClone(command), error: undefined };
    return command;
  }
  lookup(commandId: string) {
    const entry = [...this.intents.values()].find(
      (value) => value.state.intent.commandId === commandId,
    );
    if (!entry) throw new ClientError('context_intent_not_saved');
    if (entry.promise) return entry.promise;
    entry.promise = this.client
      .getCommand(commandId)
      .then((command) => {
        const result = this.apply(entry, command);
        this.lastLookupId = commandId;
        return result;
      })
      .finally(() => {
        entry.promise = undefined;
        this.notify();
      });
    return entry.promise;
  }
}
