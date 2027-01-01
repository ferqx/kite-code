import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  frozenTokenModel,
  frozenTokenModelBinding,
} from '@kite-ai/agent/context-estimate';
import {
  type AgentClient,
  ClientError,
  type Execution,
  type Message,
  type Run,
} from '@kite-ai/client';
import { NativeDisplayCache } from '../src/native-display-cache';
import {
  contextUsageCandidate,
  modelUsageMessageKey,
  type NativeContextUsagePage,
  type NativeModelUsagePage,
  type NativeToolExecution,
  type NativeToolMessageFact,
  type NativeToolMessagePage,
  type NativeToolMessageRequest,
  type NativeToolMessageScope,
  type NativeToolRunPage,
  nativeShellJobMatches,
  nativeShellJobSettlement,
  nativeShellOutputPageBytes,
  nativeToolMessagePageBytes,
  presentableRun,
} from '../src/tool-messages-bridge';
import { nativePluginSkillTargetId, nativeToolRequestTarget } from '../src/tool-request-target';
import { NativeMcpToolLabelBudget, nativeMcpToolLabel } from './mcp-tool-label';
import { nativeMcpImageReceipt } from './tool-images';
import {
  nativeAgentDisplayName,
  nativeAgentSpawnBeforeStart,
  nativeFileCreationCandidate,
  nativeLiveShellInputFact,
  nativeMessageMatchesStoredText,
  nativeToolMessageEligible,
  nativeToolMessageFact,
  nativeWebFetchBatchCandidate,
  shellEnvironmentEvidence,
  verifiedShellExecutionCwd,
} from './tool-message-fact';

type Lease = { readId: string; scope: NativeToolMessageScope; abort: AbortController };
type ShellJobScope = Omit<NativeToolMessageScope, 'workspaceId'>;
const shellJobScopeKey = (scope: ShellJobScope) =>
  JSON.stringify([
    scope.generation,
    scope.storeId,
    scope.sessionId,
    scope.viewSelection,
    scope.historyEpoch,
  ]);
const shellJobWatchLimit = 128;
const runReadConcurrency = 8;
const toolReadConcurrency = 4;
type TerminalRunFact = { messageId: string; run: NativeToolRunPage['runs'][number] };
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
function frozenContextWindow(run: Run, modelId: string): number | undefined {
  const model = frozenTokenModel(run.configuration, modelId);
  const capacity = object(model?.modelCapabilities)?.contextWindowTokens;
  if (
    capacity === undefined &&
    typeof model?.provider === 'string' &&
    typeof model.model === 'string'
  )
    return DEFAULT_CONTEXT_WINDOW_TOKENS;
  return typeof capacity === 'number' && Number.isSafeInteger(capacity) && capacity > 0
    ? capacity
    : undefined;
}
const source = (message: Message) =>
  message.originMessage
    ? { sessionId: message.originMessage.sessionId, runId: message.originMessage.runId }
    : { sessionId: message.sessionId, runId: message.runId };

/** Result identity is established by the Execution, never by a repeated toolCallId. */
export class NativeToolMessages {
  private readonly reads = new Map<string, Lease>();
  private readonly terminalRuns = new NativeDisplayCache<TerminalRunFact[]>();
  private runBoundary?: string;
  private shellJobs?: { key: string; watches: Map<string, { cursor?: string }> };
  private readonly client: AgentClient;
  private readonly current: () => NativeToolMessageScope | undefined;
  private readonly messages: () => ReadonlyMap<string, Message>;
  private readonly liveExecutions: () => readonly Execution[];
  private readonly mayReuseTerminalRuns: () => boolean;
  private readonly shellBranch?: (
    scope: NativeToolMessageScope,
    cwd: string,
    signal: AbortSignal,
    epoch?: string,
    checkoutIdentity?: string,
  ) => Promise<
    string | null | undefined | NonNullable<NativeToolMessageFact['shellExecutionEnvironment']>
  >;
  constructor(
    client: AgentClient,
    current: () => NativeToolMessageScope | undefined,
    messages: () => ReadonlyMap<string, Message>,
    liveExecutions: () => readonly Execution[] = () => [],
    mayReuseTerminalRuns: () => boolean = () => false,
    shellBranch?: (
      scope: NativeToolMessageScope,
      cwd: string,
      signal: AbortSignal,
      epoch?: string,
      checkoutIdentity?: string,
    ) => Promise<
      string | null | undefined | NonNullable<NativeToolMessageFact['shellExecutionEnvironment']>
    >,
  ) {
    this.client = client;
    this.current = current;
    this.messages = messages;
    this.liveExecutions = liveExecutions;
    this.mayReuseTerminalRuns = mayReuseTerminalRuns;
    this.shellBranch = shellBranch;
  }
  private watchShellJob(scope: NativeToolMessageScope, id: string) {
    if (id.length > 256) return;
    const key = shellJobScopeKey(scope);
    if (this.shellJobs?.key !== key) this.shellJobs = { key, watches: new Map() };
    const watches = this.shellJobs.watches;
    if (!watches.has(id)) {
      if (watches.size >= shellJobWatchLimit) {
        const oldest =
          [...watches].find(([, watch]) => watch.cursor)?.[0] ?? watches.keys().next().value;
        if (oldest) watches.delete(oldest);
      }
      watches.set(id, {});
    }
    const watch = watches.get(id)!;
    return (discard: 'mismatch' | 'terminal') => {
      if ((discard === 'mismatch' || !watch.cursor) && watches.get(id) === watch)
        watches.delete(id);
    };
  }
  watchesShellJob(scope: ShellJobScope, id: string) {
    return this.shellJobs?.key === shellJobScopeKey(scope) && this.shellJobs.watches.has(id);
  }
  observeShellJobFinished(scope: ShellJobScope, id: string, cursor: string) {
    const watch =
      this.shellJobs?.key === shellJobScopeKey(scope) ? this.shellJobs.watches.get(id) : undefined;
    if (watch && (!watch.cursor || BigInt(watch.cursor) < BigInt(cursor))) watch.cursor = cursor;
  }
  shellJobCompletions(
    scope: ShellJobScope,
    observedCursor: string,
  ): readonly (readonly [string, string])[] {
    if (this.shellJobs?.key !== shellJobScopeKey(scope)) return [];
    return [...this.shellJobs.watches].flatMap(([id, watch]) =>
      watch.cursor && BigInt(watch.cursor) <= BigInt(observedCursor)
        ? [[id, watch.cursor] as const]
        : [],
    );
  }
  private check(lease: Lease) {
    const now = this.current();
    if (
      this.reads.get(lease.readId) !== lease ||
      lease.abort.signal.aborted ||
      !now ||
      Object.keys(lease.scope).some(
        (key) =>
          now[key as keyof NativeToolMessageScope] !==
          lease.scope[key as keyof NativeToolMessageScope],
      )
    )
      throw new ClientError('native_selection_changed');
  }
  private open(input: Extract<NativeToolMessageRequest, { messageIds: string[] }>): Lease {
    const ids =
      'executionIds' in input && input.executionIds !== undefined
        ? input.executionIds
        : input.messageIds;
    if (
      (ids.length < 1 && input.method !== 'toolMessages.contextUsage') ||
      ids.length > 32 ||
      new Set(ids).size !== ids.length ||
      ('executionIds' in input && input.executionIds !== undefined && input.messageIds.length !== 0)
    )
      throw new ClientError('invalid_native_request');
    const scope = this.current();
    if (
      !scope ||
      scope.generation !== input.generation ||
      scope.viewSelection !== input.viewSelection ||
      scope.historyEpoch !== input.historyEpoch
    )
      throw new ClientError('native_selection_changed');
    if (this.reads.has(input.readId) || this.reads.size >= 64)
      throw new ClientError('tool_message_read_busy');
    const lease = { readId: input.readId, scope: { ...scope }, abort: new AbortController() };
    this.reads.set(input.readId, lease);
    return lease;
  }
  async runs(
    input: Extract<NativeToolMessageRequest, { method: 'toolMessages.runs' }>,
  ): Promise<NativeToolRunPage> {
    const lease = this.open(input),
      { scope } = lease;
    try {
      const admission = await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const boundary = JSON.stringify([scope.generation, scope.storeId, scope.historyEpoch]);
      if (
        this.runBoundary !== boundary ||
        admission?.dataAvailability !== 'available' ||
        !this.mayReuseTerminalRuns()
      ) {
        this.terminalRuns.clear();
        this.runBoundary = boundary;
      }
      const key = JSON.stringify([scope.workspaceId, scope.sessionId]);
      const retained = new Map(this.terminalRuns.get(key)?.map((row) => [row.run.id, row]));
      const settled = new Map<string, TerminalRunFact>();
      let reused = false;
      const runs: NativeToolRunPage['runs'] = [],
        sources = new Map<string, string>();
      for (const id of input.messageIds) {
        const message = this.messages().get(id);
        if (!message || message.sessionId !== scope.sessionId)
          throw new ClientError('tool_message_unavailable');
        // A sealed Fork/Include has a fixed historical boundary. A later source Run is not its terminal fact.
        if (!message.originMessage && message.runId && !sources.has(message.runId))
          sources.set(message.runId, id);
      }
      const entries = [...sources];
      for (let index = 0; index < entries.length; index += runReadConcurrency) {
        const batch = await Promise.all(
          entries.slice(index, index + runReadConcurrency).map(async ([runId, id]) => {
            const saved = retained.get(runId);
            if (saved?.messageId === id && this.mayReuseTerminalRuns()) {
              reused = true;
              return saved.run;
            }
            const run = await this.client.getRun(runId, { signal: lease.abort.signal });
            this.check(lease);
            if (run.id !== runId || run.sessionId !== scope.sessionId)
              throw new ClientError('tool_message_identity_mismatch');
            if (!presentableRun(run, scope.storeId, scope.sessionId)) return;
            const fact = {
              id: run.id,
              originStoreId: run.originStoreId,
              sessionId: run.sessionId,
              status: run.status,
              isActive: run.isActive,
              createdAt: run.createdAt,
              finishedAt: run.finishedAt,
              reason: run.reason,
              ...(run.agentContinuationOf ? { agentContinuationOf: run.agentContinuationOf } : {}),
              ...(run.conversationTurnId ? { conversationTurnId: run.conversationTurnId } : {}),
            };
            if (
              run.originStoreId === scope.storeId &&
              !run.isActive &&
              typeof run.finishedAt === 'number' &&
              ['completed', 'failed', 'cancelled'].includes(run.status)
            )
              settled.set(runId, { messageId: id, run: fact });
            return fact;
          }),
        );
        for (const fact of batch) if (fact) runs.push(fact);
      }
      const confirmed = await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      for (const [runId, id] of entries) {
        const message = this.messages().get(id);
        if (
          !message ||
          message.runId !== runId ||
          message.originMessage ||
          message.sessionId !== scope.sessionId
        )
          throw new ClientError('native_selection_changed');
      }
      if (confirmed?.dataAvailability !== 'available' || !this.mayReuseTerminalRuns()) {
        this.terminalRuns.clear();
        if (reused) throw new ClientError('native_selection_changed');
      } else if (settled.size) {
        const completed = new Map(this.terminalRuns.get(key)?.map((row) => [row.run.id, row]));
        for (const [id, row] of settled) completed.set(id, row);
        this.terminalRuns.set(key, [...completed.values()]);
      }
      return { kind: 'toolMessages.runs', readId: input.readId, scope: { ...scope }, runs };
    } finally {
      this.close(input.readId);
    }
  }
  /** Numeric forecast of the current selected context, separate from cumulative cache receipts. */
  async contextUsage(
    input: Extract<NativeToolMessageRequest, { method: 'toolMessages.contextUsage' }>,
    active?: NativeToolExecution,
  ): Promise<NativeContextUsagePage> {
    if (input.messageIds.length > 1) throw new ClientError('invalid_native_request');
    const lease = this.open(input),
      { scope } = lease;
    try {
      const page: NativeContextUsagePage = {
        kind: 'toolMessages.contextUsage',
        readId: input.readId,
        scope: { ...scope },
      };
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      if (
        input.activeExecutionId &&
        (input.activeExecutionId !== active?.id ||
          active.sessionId !== scope.sessionId ||
          active.originStoreId !== scope.storeId)
      )
        return page;
      const readLatest = !active && input.messageIds.length === 0;
      const options = { signal: lease.abort.signal };
      const before = readLatest
        ? await this.client.getSessionState(scope.sessionId, options)
        : undefined;
      this.check(lease);
      if (
        before &&
        (before.storeId !== scope.storeId ||
          before.session.id !== scope.sessionId ||
          before.session.workspaceId !== scope.workspaceId ||
          before.session.deletedAt !== null)
      )
        throw new ClientError('native_selection_changed');
      if (before && !before.snapshotCursor) return page;
      const tail =
        before &&
        (await this.client.listMessages(scope.sessionId, {
          ...options,
          newestFirst: true,
          upperSeq: before.session.nextSeq,
          previews: true,
          limit: 24,
        }));
      this.check(lease);
      if (tail && before) {
        let upper = BigInt(before.session.nextSeq) + 1n;
        for (const entry of tail) {
          const seq = BigInt(entry.seq);
          if (entry.sessionId !== scope.sessionId || seq >= upper)
            throw new ClientError('model_usage_identity_mismatch');
          upper = seq;
        }
      }
      const candidate = tail
        ? tail.find((entry) => contextUsageCandidate(entry, true))
        : input.messageIds[0] && this.messages().get(input.messageIds[0]);
      if (!active && !candidate && before) return page;
      if (!active && (!candidate || candidate.sessionId !== scope.sessionId))
        throw new ClientError('tool_message_unavailable');
      const message = candidate && contextUsageCandidate(candidate, true) ? candidate : undefined;
      const original = message ? source(message) : active;
      const executionId = message?.sourceIds[0] ?? active?.id;
      if (!original?.runId || !executionId) return page;
      const key = message && modelUsageMessageKey(message);
      const content = message?.content;
      const execution = await this.client.getExecution(executionId, {
        signal: lease.abort.signal,
      });
      this.check(lease);
      if (
        execution.id !== executionId ||
        execution.sessionId !== original.sessionId ||
        execution.originStoreId !== (message?.originMessage?.storeId ?? scope.storeId) ||
        execution.runId !== original.runId
      )
        throw new ClientError('model_usage_identity_mismatch');
      if (
        execution.kind !== 'model' ||
        (message &&
          (execution.status !== 'succeeded' ||
            !nativeMessageMatchesStoredText(message, object(execution.result)?.content))) ||
        (active &&
          (execution.definitionId !== active.definitionId ||
            execution.parentExecutionId ||
            !['running', 'dispatching', 'succeeded'].includes(execution.status)))
      )
        return page;
      const query = { storeId: scope.storeId, executionId: execution.id };
      const getEstimate = (projection: {
        includeBreakdown?: 'true';
        includeModelBinding?: 'true';
      }) => {
        this.check(lease);
        return this.client.getContextEstimate(
          scope.sessionId,
          { ...query, ...projection },
          options,
        );
      };
      const fallback = (projection: Parameters<typeof getEstimate>[0]) => (error: unknown) => {
        if (!(error instanceof ClientError) || error.code !== 'invalid_request') throw error;
        return getEstimate(projection);
      };
      const estimate = await getEstimate({ includeBreakdown: 'true', includeModelBinding: 'true' })
        .catch(fallback({ includeBreakdown: 'true' }))
        .catch(fallback({}))
        .catch((error: unknown) => {
          if (
            message?.originMessage &&
            error instanceof ClientError &&
            error.code === 'model_input_scope_denied'
          )
            return undefined;
          // An older sealed request may not contain newly completed image evidence.
          // Its frozen model window still belongs to the exact observed request.
          if (
            !(error instanceof ClientError) ||
            !['context_estimate_unavailable', 'invalid_response'].includes(error.code)
          )
            throw error;
          return undefined;
        });
      this.check(lease);
      let contextWindowTokens = estimate?.contextWindowTokens;
      let modelBindingDigest = estimate?.modelBindingDigest;
      if (contextWindowTokens === undefined && !message?.originMessage) {
        const run = await this.client.getRun(original.runId, { signal: lease.abort.signal });
        this.check(lease);
        if (
          run.id !== original.runId ||
          run.sessionId !== scope.sessionId ||
          run.originStoreId !== scope.storeId
        )
          throw new ClientError('model_usage_identity_mismatch');
        contextWindowTokens = frozenContextWindow(run, execution.definitionId);
        modelBindingDigest ??= frozenTokenModelBinding(run.configuration, execution.definitionId);
      }
      // The final fence needs Session metadata, not the full View's message and
      // execution bodies. Older Services fall back through the SDK.
      const view = await this.client.getSessionState(scope.sessionId, {
        signal: lease.abort.signal,
      });
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      if (before && key) {
        if (
          before.session.nextSeq !== view.session.nextSeq ||
          before.session.contextSelectionId !== view.session.contextSelectionId ||
          before.snapshotCursor !== view.snapshotCursor ||
          (estimate && estimate.snapshotCursor !== view.snapshotCursor)
        )
          throw new ClientError('context_selection_changed');
        page.latest = {
          upperSeq: view.session.nextSeq,
          snapshotCursor: before.snapshotCursor!,
          messageKey: key,
        };
      } else if (message) {
        const current = this.messages().get(message.id);
        if (
          !current ||
          modelUsageMessageKey(current) !== key ||
          current.content !== content ||
          current.deferredText?.bytes !== message.deferredText?.bytes ||
          current.deferredText?.sha256 !== message.deferredText?.sha256
        )
          throw new ClientError('native_selection_changed');
      }
      if (
        view.storeId !== scope.storeId ||
        view.session.id !== scope.sessionId ||
        view.session.workspaceId !== scope.workspaceId ||
        view.session.deletedAt !== null ||
        (estimate &&
          (estimate.storeId !== scope.storeId ||
            estimate.sessionId !== scope.sessionId ||
            estimate.runId !== execution.runId ||
            estimate.modelInputExecutionId !== execution.id ||
            estimate.modelId !== execution.definitionId ||
            estimate.contextSelectionId !== view.session.contextSelectionId))
      )
        throw new ClientError('context_selection_changed');
      if (message?.originMessage && !estimate)
        return { ...page, historicalEstimateUnavailable: true };
      const breakdown = estimate?.breakdown;
      const totalInputTokens = estimate?.totalInputTokens;
      if (
        !execution.definitionId ||
        (estimate?.forecastUnavailable &&
          (!estimate.lastActualInput ||
            estimate.lastActualInput.inputTokens !== totalInputTokens)) ||
        (totalInputTokens !== undefined &&
          (!Number.isSafeInteger(totalInputTokens) || totalInputTokens < 0)) ||
        (contextWindowTokens !== undefined &&
          (!Number.isSafeInteger(contextWindowTokens) || contextWindowTokens <= 0))
      )
        return page; // malformed optional display facts are not session access failures
      page.context = {
        modelId: execution.definitionId,
        contextSelectionId: view.session.contextSelectionId,
        ...(totalInputTokens === undefined ? {} : { totalInputTokens }),
        ...(estimate?.source === 'reported_baseline' ? { reportedBaseline: true } : {}),
        ...(estimate?.forecastUnavailable ? { forecastUnavailable: true } : {}),
        ...(estimate?.lastActualInput ? { lastActualInput: estimate.lastActualInput } : {}),
        ...(modelBindingDigest ? { modelBindingDigest } : {}),
        ...(breakdown ? { breakdown } : {}),
        ...(estimate?.usableInputTokens === undefined
          ? {}
          : { usableInputTokens: estimate.usableInputTokens }),
        ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
      };
      if (view.snapshotCursor && estimate?.snapshotCursor === view.snapshotCursor)
        page.revision = { upperSeq: view.session.nextSeq, snapshotCursor: view.snapshotCursor };
      return page;
    } finally {
      this.close(input.readId);
    }
  }
  async usage(
    input: Extract<NativeToolMessageRequest, { method: 'toolMessages.usage' }>,
  ): Promise<NativeModelUsagePage> {
    const lease = this.open(input),
      { scope } = lease;
    try {
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const entries: NativeModelUsagePage['entries'] = [];
      const observed = new Map<string, { key: string; content: string }>();
      for (const id of input.messageIds) {
        const message = this.messages().get(id);
        if (!message || message.sessionId !== scope.sessionId)
          throw new ClientError('tool_message_unavailable');
        const key = modelUsageMessageKey(message),
          content = message.content;
        observed.set(id, { key, content });
        const origin = source(message);
        if (
          message.role !== 'assistant' ||
          message.status !== 'complete' ||
          message.contentFormat === 'unsupported' ||
          !origin.runId ||
          message.sourceIds?.length !== 1
        )
          continue;
        const execution = await this.client.getExecution(message.sourceIds[0]!, {
          signal: lease.abort.signal,
        });
        this.check(lease);
        const current = this.messages().get(id);
        if (!current || modelUsageMessageKey(current) !== key || current.content !== content)
          throw new ClientError('native_selection_changed');
        if (
          execution.id !== message.sourceIds[0] ||
          !execution.originStoreId ||
          execution.sessionId !== origin.sessionId ||
          execution.runId !== origin.runId ||
          (message.originMessage && execution.originStoreId !== message.originMessage.storeId)
        )
          throw new ClientError('model_usage_identity_mismatch');
        if (execution.originStoreId !== scope.storeId && !message.originMessage) {
          const run = await this.client.getRun(origin.runId, { signal: lease.abort.signal });
          this.check(lease);
          if (
            run.id !== origin.runId ||
            run.originStoreId !== execution.originStoreId ||
            !presentableRun(run, scope.storeId, origin.sessionId) ||
            run.isActive
          )
            throw new ClientError('model_usage_identity_mismatch');
        }
        const result = object(execution.result),
          usage = object(result?.usage);
        if (
          execution.kind !== 'model' ||
          execution.status !== 'succeeded' ||
          result?.content !== content ||
          !usage ||
          usage.cachedInputTokens === undefined
        )
          continue;
        const total = usage.inputTokens,
          cached = usage.cachedInputTokens;
        if (
          typeof total !== 'number' ||
          typeof cached !== 'number' ||
          !Number.isSafeInteger(total) ||
          !Number.isSafeInteger(cached) ||
          total < 0 ||
          cached < 0 ||
          cached > total
        )
          throw new ClientError('model_usage_unavailable');
        if (total > 0)
          entries.push({
            messageId: message.id,
            executionId: execution.id,
            originStoreId: execution.originStoreId,
            cacheHitTokens: cached,
            cacheMissTokens: total - cached,
          });
      }
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      for (const [id, receipt] of observed) {
        const message = this.messages().get(id);
        if (
          !message ||
          modelUsageMessageKey(message) !== receipt.key ||
          message.content !== receipt.content
        )
          throw new ClientError('native_selection_changed');
      }
      return { kind: 'toolMessages.usage', readId: input.readId, scope: { ...scope }, entries };
    } finally {
      this.close(input.readId);
    }
  }
  async list(
    input: Extract<NativeToolMessageRequest, { method: 'toolMessages.list' }>,
  ): Promise<NativeToolMessagePage> {
    if (
      (input.includeAgentMessageBody !== undefined || input.includeMcpBody !== undefined) &&
      ((input.includeAgentMessageBody !== undefined && input.includeMcpBody !== undefined) ||
        (input.includeAgentMessageBody ?? input.includeMcpBody) !== true ||
        input.executionIds !== undefined ||
        input.commandOffsets !== undefined ||
        input.messageIds.length !== 1)
    )
      throw new ClientError('invalid_native_request');
    if (
      input.executionIds !== undefined &&
      (!Array.isArray(input.executionIds) ||
        input.executionIds.length < 1 ||
        input.executionIds.length > 32 ||
        input.messageIds.length !== 0 ||
        new Set(input.executionIds).size !== input.executionIds.length)
    )
      throw new ClientError('invalid_native_request');
    const commandIds =
      input.executionIds?.map((id) => `native-execution:${id}`) ?? input.messageIds;
    if (
      input.commandOffsets !== undefined &&
      (!input.commandOffsets ||
        typeof input.commandOffsets !== 'object' ||
        Array.isArray(input.commandOffsets) ||
        Object.entries(input.commandOffsets).some(
          ([id, offset]) =>
            !commandIds.includes(id) ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset > 524288,
        ))
    )
      throw new ClientError('invalid_native_request');
    const lease = this.open(input),
      { scope } = lease;
    const labelBudget = new NativeMcpToolLabelBudget(lease.abort.signal);
    try {
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const entries: NativeToolMessagePage['entries'] = [];
      const labels = new Map<string, ReturnType<typeof nativeMcpToolLabel>>();
      const receiptRuns = new Map<string, Run | undefined>();
      const childNames = new Map<string, string | undefined>();
      const labelFor = (execution: Execution) => {
        const key = JSON.stringify([
          execution.originStoreId,
          execution.sessionId,
          execution.runId,
          execution.definitionId,
          execution.definitionVersion,
        ]);
        if (!labels.has(key))
          labels.set(
            key,
            nativeMcpToolLabel(
              this.client,
              execution,
              scope.storeId,
              scope.sessionId,
              labelBudget,
            ).catch(() => {
              this.check(lease);
              return undefined;
            }),
          );
        return labels.get(key)!;
      };
      let shellOutputBytes = 0;
      for (const id of input.executionIds ?? []) {
        const observed = this.liveExecutions().find((execution) => execution.id === id);
        if (
          observed?.kind !== 'tool' ||
          observed.originStoreId !== scope.storeId ||
          observed.sessionId !== scope.sessionId ||
          !observed.runId
        )
          throw new ClientError('tool_message_unavailable');
        if (
          !/^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.test(observed.definitionId) &&
          (observed.definitionVersion !== '1' ||
            !['shell.execute', 'shell.launch', 'shell.read', 'shell.wait', 'shell.stop'].includes(
              observed.definitionId,
            ))
        )
          continue;
        const execution = await this.client.getExecution(id, { signal: lease.abort.signal });
        this.check(lease);
        const current = this.liveExecutions().find((item) => item.id === id);
        if (
          !current ||
          [
            'id',
            'kind',
            'originStoreId',
            'sessionId',
            'runId',
            'definitionId',
            'definitionVersion',
            'toolCallId',
          ].some(
            (key) =>
              execution[key as keyof Execution] !== observed[key as keyof Execution] ||
              current[key as keyof Execution] !== observed[key as keyof Execution],
          )
        )
          throw new ClientError('tool_message_identity_mismatch');
        const fact = nativeLiveShellInputFact(
          execution,
          input.commandOffsets?.[`native-execution:${id}`] ?? 0,
        );
        if (fact) entries.push(fact);
        else if (execution.toolCallId) {
          const label = await labelFor(execution);
          this.check(lease);
          entries.push({
            messageId: `native-execution:${execution.id}`,
            executionId: execution.id,
            definitionId: execution.definitionId,
            definitionVersion: execution.definitionVersion,
            status: execution.status,
            resultRevision: execution.resultRevision,
            ...label,
            inputSource: {
              storeId: scope.storeId,
              sessionId: scope.sessionId,
              runId: execution.runId!,
              toolCallId: execution.toolCallId,
            },
          });
        }
      }
      const readTool = async (id: string) => {
        const message = this.messages().get(id);
        if (!message || message.sessionId !== scope.sessionId)
          throw new ClientError('tool_message_unavailable');
        if (!nativeToolMessageEligible(message)) return;
        const execution = await this.client.getExecution(message.sourceIds[0]!, {
          signal: lease.abort.signal,
        });
        this.check(lease);
        return { id, message, execution };
      };
      const pages = async function* () {
        for (let index = 0; index < input.messageIds.length; index += toolReadConcurrency) {
          const batch = input.messageIds.slice(index, index + toolReadConcurrency);
          yield* await Promise.all(batch.map(readTool));
        }
      };
      for await (const tool of pages()) {
        if (!tool) continue;
        const { id, message, execution } = tool;
        let receiptRun: Run | undefined;
        const worktreeIssue =
          execution.definitionId === 'git.worktree' &&
          execution.definitionVersion === '1' &&
          ['succeeded', 'failed', 'outcome_unknown'].includes(execution.status);
        const creatingFile = nativeFileCreationCandidate(execution);
        const taskReceipt =
          execution.definitionVersion === '1' &&
          (['task.events', 'task.message', 'task.follow_up', 'task.interrupt'].includes(
            execution.definitionId,
          ) ||
            (execution.definitionId === 'task.spawn' &&
              (execution.status === 'succeeded' ||
                (execution.status === 'failed' &&
                  object(object(execution.result)?.details)?.accepted === null) ||
                (execution.originStoreId === scope.storeId &&
                  nativeAgentSpawnBeforeStart(execution) !== undefined))));
        const optionalReceipt =
          taskReceipt ||
          worktreeIssue ||
          creatingFile ||
          (execution.status === 'succeeded' &&
            (execution.definitionId === 'files.edit' ||
              execution.definitionId === 'files.write')) ||
          nativePluginSkillTargetId(
            nativeToolRequestTarget(
              execution.toolInput,
              execution.definitionId,
              execution.definitionVersion,
            ),
            execution,
          ) !== undefined ||
          nativeWebFetchBatchCandidate(execution) ||
          (execution.definitionId === 'mcp.connect' &&
            execution.definitionVersion === '1' &&
            execution.status === 'succeeded');
        if (
          execution.runId &&
          (optionalReceipt ||
            (execution.status === 'succeeded' &&
              execution.definitionId === 'files.read' &&
              ['4', '5'].includes(execution.definitionVersion) &&
              object(object(execution.result)?.details)?.exists === false))
        ) {
          receiptRun = receiptRuns.get(execution.runId);
          if (!receiptRuns.has(execution.runId) || (!receiptRun && !optionalReceipt)) {
            try {
              receiptRun = await this.client.getRun(execution.runId, {
                signal: lease.abort.signal,
              });
              this.check(lease);
            } catch (cause) {
              this.check(lease);
              // Optional receipt classification cannot withdraw the original Tool result.
              if (!optionalReceipt) throw cause;
            }
            receiptRuns.set(execution.runId, receiptRun);
          }
        }
        const fact = nativeToolMessageFact({
          execution,
          ...(receiptRun ? { run: receiptRun } : {}),
          message,
          messages: this.messages().values(),
          sessionId: scope.sessionId,
          commandOffset: input.commandOffsets?.[id] ?? 0,
          includeAgentMessageBody: input.includeAgentMessageBody,
        });
        if (fact) {
          if (
            execution.originStoreId === scope.storeId &&
            execution.sessionId === scope.sessionId &&
            !message.originMessage &&
            nativeMcpImageReceipt(execution)
          ) {
            const result = object(execution.result);
            const details = object(result?.details);
            const refs = Array.isArray(result?.artifactRefs) ? result.artifactRefs.map(object) : [];
            const body = refs.find((ref) => ref && ref.id === details?.bodyArtifactId);
            if (
              details?.truncated === true &&
              body &&
              typeof body.id === 'string' &&
              body.mediaType === 'text/plain; charset=utf-8' &&
              typeof body.size === 'string' &&
              object(body.scope)?.kind === 'execution' &&
              object(body.scope)?.id === execution.id
            ) {
              fact.mcpSavedText = true;
              if (input.includeMcpBody) {
                const { content } = await this.client.readArtifact(
                  scope.sessionId,
                  {
                    expectedStoreId: scope.storeId,
                    refId: body.id,
                    scope: { kind: 'execution', id: execution.id },
                  },
                  {
                    signal: lease.abort.signal,
                    expectedReference: {
                      size: body.size,
                      mediaType: body.mediaType,
                      storeId: scope.storeId,
                    },
                  },
                );
                this.check(lease);
                if (String(content.byteLength) !== body.size)
                  throw new ClientError('tool_message_identity_mismatch');
                fact.mcpFullBody = new TextDecoder('utf-8', { fatal: true }).decode(content);
              }
            }
          }
          const control = fact.agentControl;
          if (control && execution.originStoreId === scope.storeId) {
            const id = control.childSessionId;
            if (!childNames.has(id)) {
              const child = await this.client
                .getSessionState(id, { signal: lease.abort.signal })
                .catch(() => undefined);
              this.check(lease);
              const session = child?.session;
              childNames.set(
                id,
                child?.storeId === scope.storeId &&
                  session?.id === id &&
                  session.parentSessionId === scope.sessionId &&
                  session.rootSessionId === scope.sessionId &&
                  session.workspaceId === scope.workspaceId &&
                  session.deletedAt === null
                  ? nativeAgentDisplayName(session.title)
                  : undefined,
              );
            }
            const name = childNames.get(id);
            if (name) fact.agentControl = { ...control, name };
          }
          if (
            fact.shellJobExecutionId &&
            !message.originMessage &&
            !(input.commandOffsets?.[id] ?? 0)
          ) {
            // Arm the exact verified launch before the Job GET: a completion can
            // arrive after the Store snapshot but before its response is delivered.
            const finishWatch = this.watchShellJob(scope, fact.shellJobExecutionId);
            try {
              const job = await this.client.getExecution(fact.shellJobExecutionId, {
                signal: lease.abort.signal,
              });
              this.check(lease);
              const identity = {
                ...execution,
                executionId: execution.id,
                jobExecutionId: fact.shellJobExecutionId,
              };
              fact.shellJobSettlement = nativeShellJobSettlement(
                job,
                identity,
                !!fact.shellSession,
              );
              if (
                nativeShellJobMatches(job, identity) &&
                (job.status === 'succeeded' || job.status === 'failed') &&
                execution.authorization?.dispatched === true
              ) {
                const result = object(job.result);
                const details = object(result?.details);
                const cwd =
                  result?.outcome === job.status ? verifiedShellExecutionCwd(details) : undefined;
                if (cwd) fact.shellExecutionEnvironment = shellEnvironmentEvidence(cwd, result);
              }
              if (!nativeShellJobMatches(job, identity)) finishWatch?.('mismatch');
              else if (['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(job.status))
                finishWatch?.('terminal');
            } catch {
              // The verified launch remains readable when its optional Job result is unavailable.
            }
            this.check(lease);
          }
          if (fact.shellDisplay?.output !== undefined) {
            const bytes = Buffer.byteLength(JSON.stringify(fact.shellDisplay.output));
            shellOutputBytes += bytes;
            if (input.messageIds.length > 1 && shellOutputBytes > nativeShellOutputPageBytes)
              throw new ClientError('tool_message_page_too_large');
          }
          const label = await labelFor(execution);
          this.check(lease);
          entries.push(label ? { ...fact, ...label } : fact);
        }
      }
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const branch = this.shellBranch;
      const environments = new Map<
        string,
        {
          cwd: string;
          epoch?: string;
          checkoutIdentity?: string;
          facts: NonNullable<NativeToolMessageFact['shellExecutionEnvironment']>[];
        }
      >();
      // A late poll can accompany a newer starter in the same page. Bound
      // branch reads to distinct directories rather than trusting message delivery order.
      for (const entry of [...entries].reverse()) {
        const environment = entry.shellExecutionEnvironment;
        if (!environment) continue;
        const epoch = entry.executionRootEpoch;
        const checkoutIdentity = environment.checkoutIdentity;
        const key = JSON.stringify([environment.cwd, epoch, checkoutIdentity]);
        const same = environments.get(key);
        if (same) same.facts.push(environment);
        else if (environments.size < 4)
          environments.set(key, {
            cwd: environment.cwd,
            epoch,
            checkoutIdentity,
            facts: [environment],
          });
      }
      if (branch && environments.size) {
        const signal = AbortSignal.any([lease.abort.signal, AbortSignal.timeout(1200)]);
        await Promise.all(
          [...environments.values()].map(async ({ cwd, epoch, checkoutIdentity, facts }) => {
            try {
              const observed = await branch(scope, cwd, signal, epoch, checkoutIdentity);
              if (observed !== undefined)
                for (const value of facts) {
                  if (observed !== null && typeof observed === 'object')
                    Object.assign(value, observed);
                  else value.branch = observed;
                }
            } catch {
              // Receipt remains readable without optional branch metadata.
            }
          }),
        );
      }
      this.check(lease);
      for (const entry of entries) {
        const environment = entry.shellExecutionEnvironment;
        if (environment) delete environment.checkoutIdentity;
        if (environment && environment.branch === undefined) {
          delete entry.shellExecutionEnvironment;
          entry.shellExecutionEnvironmentReset = true;
        }
      }
      const page: NativeToolMessagePage = {
        kind: 'toolMessages.page',
        readId: input.readId,
        scope: { ...scope },
        entries,
      };
      // Only the newly added command transport gets this stricter budget. Existing
      // ask/image metadata retains the IPC response limit it already had.
      if (
        Buffer.byteLength(JSON.stringify(entries.map((entry) => entry.shellInput?.command))) >
        nativeToolMessagePageBytes
      )
        throw new ClientError('tool_message_page_too_large');
      return page;
    } finally {
      labelBudget.close();
      this.close(input.readId);
    }
  }
  close(readId: string) {
    this.reads.get(readId)?.abort.abort();
    this.reads.delete(readId);
  }
  release(preserveTerminalRuns = false) {
    this.shellJobs = undefined;
    if (!preserveTerminalRuns) this.terminalRuns.clear();
    for (const readId of this.reads.keys()) this.close(readId);
  }
}
