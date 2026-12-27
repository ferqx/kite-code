import { type Change, interactionAttachment } from '@kite-ai/client';
import { callerKey } from '../caller';
import type { FileToken } from '../file-candidates';
import {
  mergeTuiDomain,
  type TuiDomainState,
  type TuiReadDomain,
  tuiAdmissionTarget,
  tuiChangeDomains,
  tuiReadDomains,
} from '../observation';
import { permissionChangeAffectsSession } from '../permissions';
import type { TuiIntent, TuiSnapshot, TuiStartSubmission, TuiState } from './contracts';
import type { TuiController } from './core';

export function needsAutomaticRead(this: TuiController) {
  return (
    !!this.value.sessionId &&
    !this.value.panel &&
    (this.value.snapshotStale ||
      this.value.snapshot?.pendingInputsUnavailable ||
      (this.value.intent?.sessionId === this.value.sessionId &&
        this.value.intent?.phase === 'unknown') ||
      (this.answerIntent?.sessionId === this.value.sessionId &&
        this.answerIntent?.phase === 'unknown') ||
      this.pendingCaller()?.phase === 'unknown' ||
      this.automaticRecoveryIntents().length > 0 ||
      (this.value.management?.intent.sessionId === this.value.sessionId &&
        ['outcome_unknown', 'accepted', 'queued'].includes(this.value.management.status)) ||
      [...this.value.jobStops.values()].some(
        (stop) => stop.phase === 'unknown' && stop.target.sessionId === this.value.sessionId,
      ))
  );
}

export function scheduleAutomaticRead(this: TuiController) {
  if (this.disposed || this.recoveryRunning || this.recoveryTimer) return;
  if (!this.needsAutomaticRead()) {
    this.recoveryAttempt = 0;
    return;
  }
  const sessionId = this.value.sessionId;
  this.recoveryTimer = setTimeout(
    async () => {
      this.recoveryTimer = undefined;
      if (this.disposed || sessionId !== this.value.sessionId) {
        this.scheduleAutomaticRead();
        return;
      }
      if (!this.needsAutomaticRead()) {
        this.recoveryAttempt = 0;
        return;
      }
      if (this.busy) {
        this.scheduleAutomaticRead();
        return;
      }
      this.recoveryRunning = true;
      try {
        // Read the frozen original receipt only. Never mint an ID or repeat a write.
        if (
          (this.value.intent?.sessionId === this.value.sessionId &&
            this.value.intent?.phase === 'unknown') ||
          (this.answerIntent?.sessionId === this.value.sessionId &&
            this.answerIntent?.phase === 'unknown') ||
          this.pendingCaller()?.phase === 'unknown'
        )
          await this.lookup();
        for (const saved of this.automaticRecoveryIntents()) {
          if (this.disposed || this.value.panel || sessionId !== this.value.sessionId) break;
          await this.lookupRecovery(saved.intent.request.commandId);
        }
        if (
          this.value.management &&
          this.value.management.intent.sessionId === sessionId &&
          ['outcome_unknown', 'accepted', 'queued'].includes(this.value.management.status)
        )
          await this.lookupManagement(undefined, true);
        if (
          [...this.value.jobStops.values()].some(
            (stop) => stop.phase === 'unknown' && stop.target.sessionId === sessionId,
          )
        )
          await this.lookupJobStop(sessionId);
        if (!this.disposed && !this.value.panel && sessionId === this.value.sessionId)
          await this.refresh();
      } catch {
        // Preserve original identities and fences until a later read succeeds.
      } finally {
        this.recoveryRunning = false;
        this.recoveryAttempt++;
        this.scheduleAutomaticRead();
      }
    },
    Math.min(10000, 500 * 2 ** Math.min(this.recoveryAttempt, 5)),
  );
  this.recoveryTimer.unref?.();
}

export function publish(this: TuiController, patch: Partial<TuiState>) {
  if (this.disposed) return;
  if (patch.panel && !this.value.panel) this.managementRead?.abort();
  const next = { ...this.value, ...patch };
  if ('error' in patch) next.errorSource = patch.errorSource;
  if ('notice' in patch && !('noticeFragments' in patch)) next.noticeFragments = undefined;
  this.value = {
    ...next,
    stale: next.snapshotStale || next.observationError !== undefined,
    error: next.error ?? next.observationError,
    errorSource:
      next.error === undefined && next.observationError ? 'observation' : next.errorSource,
  };
  for (const listener of this.listeners) listener();
  this.scheduleAutomaticRead();
}

export function reading(this: TuiController) {
  const read = new AbortController();
  this.reads.add(read);
  return read;
}

export async function list(this: TuiController) {
  if (this.disposed) return;
  this.directoryRead?.abort();
  const read = this.reading();
  this.directoryRead = read;
  this.publish({ sessionDirectoryLoading: true, sessionDirectoryError: undefined });
  try {
    const sessions = await this.port.listSessions(read.signal);
    if (!read.signal.aborted && this.directoryRead === read)
      this.publish({ sessions, sessionDirectoryError: undefined });
  } catch (error) {
    if (!read.signal.aborted && this.directoryRead === read)
      this.publish({
        sessionDirectoryError: error instanceof Error ? error.message : 'directory_failed',
      });
  } finally {
    this.reads.delete(read);
    if (this.directoryRead === read) {
      this.directoryRead = undefined;
      this.publish({ sessionDirectoryLoading: false });
    }
  }
}

export function observationUnavailable(this: TuiController, code: string) {
  const error = `observation_unavailable:${code}`;
  this.retireDomainReads();
  this.historyRead?.abort();
  this.permissionRefreshRead?.abort();
  this.permissionRead?.abort();
  this.mcpReconnectionRead?.abort();
  this.publish({
    observationState: 'unknown',
    observationError: error,
    snapshotStale: true,
    domains: Object.fromEntries(tuiReadDomains.map((domain) => [domain, { phase: 'unavailable' }])),
    errorSource: 'observation',
    mcpReconnectionObservation: undefined,
    mcpReconnectionReading: false,
    mcpReconnectionObserving: false,
    error,
    ...(this.value.status
      ? { status: { ...this.value.status, connection: 'unknown' as const } }
      : {}),
  });
}

export function observationReady(this: TuiController, storeId: string) {
  if (storeId !== this.port.storeId) {
    this.observationUnavailable('store_changed');
    return;
  }
  const recovering = this.value.observationState === 'unknown';
  this.retireDomainReads();
  this.publish({
    observationState: 'ready',
    observationError: undefined,
    error: this.value.errorSource === 'observation' ? undefined : this.value.error,
    errorSource: this.value.errorSource === 'observation' ? undefined : this.value.errorSource,
  });
  if (recovering) this.checkUnobservedStart();
}

export async function readFileCandidates(this: TuiController, token?: FileToken) {
  this.fileRead?.abort();
  this.fileRead = undefined;
  if (!token || !this.port.fileCandidates || this.value.loading || this.value.snapshotStale) {
    this.publish({ fileCandidates: undefined });
    return;
  }
  const scope = this.draftScope();
  if (!scope) return;
  const read = this.reading();
  this.fileRead = read;
  const generation = this.generation;
  const revision = this.draftVersions.get(scope.sessionId) ?? 0;
  const current = () =>
    !read.signal.aborted &&
    this.fileRead === read &&
    generation === this.generation &&
    revision === (this.draftVersions.get(scope.sessionId) ?? 0) &&
    this.value.sessionId === scope.sessionId;
  this.publish({
    fileCandidates: { key: token.key, scope, phase: 'reading', paths: [], unavailable: [] },
  });
  try {
    const paths: string[] = [],
      seen = new Set<string>(),
      cursors = new Set<string>();
    let cursor: string | undefined, snapshot: string | undefined;
    let unavailable: readonly { path: string; reason: string }[] = [];
    do {
      const page = await this.port.fileCandidates.read(
        scope,
        { query: token.query, ...(cursor ? { cursor } : {}) },
        read.signal,
      );
      if (!current()) return;
      if (
        page.scope.storeId !== scope.storeId ||
        page.scope.sessionId !== scope.sessionId ||
        page.scope.workspaceId !== scope.workspaceId ||
        page.query !== token.query ||
        !page.snapshotId ||
        (snapshot && snapshot !== page.snapshotId)
      )
        throw new Error('file_candidate_page_identity_mismatch');
      snapshot = page.snapshotId;
      for (const path of page.paths) {
        if (
          !path ||
          path.startsWith('/') ||
          path.split('/').some((part) => !part || part === '.' || part === '..') ||
          path.includes('\0') ||
          seen.has(path)
        )
          throw new Error('file_candidate_path_invalid');
        seen.add(path);
        paths.push(path);
      }
      unavailable = page.unavailable;
      cursor = page.nextCursor ?? undefined;
      if (cursor) {
        if (!page.paths.length || cursors.has(cursor))
          throw new Error('file_candidate_cursor_invalid');
        cursors.add(cursor);
      }
    } while (cursor);
    if (current())
      this.publish({
        fileCandidates: { key: token.key, scope, phase: 'ready', paths, unavailable },
      });
  } catch (error) {
    if (current())
      this.publish({
        fileCandidates: {
          key: token.key,
          scope,
          phase: 'failed',
          paths: [],
          unavailable: [],
          error: error instanceof Error ? error.message : 'file_candidates_unavailable',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}

export function setDraft(this: TuiController, draft: string) {
  if (draft !== this.value.draft) this.fileRecoveryRead?.abort();
  this.fileRead?.abort();
  if (this.value.sessionId) {
    this.drafts.set(this.value.sessionId, draft);
    this.draftVersions.set(
      this.value.sessionId,
      (this.draftVersions.get(this.value.sessionId) ?? 0) + 1,
    );
  }
  this.publish({ draft, fileCandidates: undefined });
  const scope = this.draftScope();
  if (scope)
    try {
      this.port.drafts?.edit(scope, draft);
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
}

export async function createSession(this: TuiController, create: () => Promise<string>) {
  if (this.disposed || this.sessionCreation) return;
  this.sessionCreation = {
    sessionId: this.value.sessionId,
    generation: this.generation,
    draft: this.value.draft,
  };
  this.publish({ creatingSession: true });
  try {
    return await create();
  } finally {
    this.sessionCreation = undefined;
    this.publish({ creatingSession: false });
  }
}

export async function selectCreatedSession(
  this: TuiController,
  sessionId: string,
  sourceId = this.value.sessionId,
) {
  const creation = this.sessionCreation;
  if (
    this.value.sessionId !== sourceId ||
    (creation && (creation.sessionId !== sourceId || creation.generation !== this.generation))
  )
    return;
  const carriedDraft = creation?.draft === '' ? this.value.draft : '';
  const scope = carriedDraft ? this.draftScope() : undefined;
  const revision = scope && this.draftVersions.get(scope.sessionId);
  await this.select(sessionId, carriedDraft ? { initialDraft: carriedDraft } : undefined);
  if (
    scope &&
    this.value.sessionId === sessionId &&
    this.value.snapshot?.view.session.id === sessionId &&
    this.value.draft === carriedDraft &&
    this.draftVersions.get(scope.sessionId) === revision
  ) {
    try {
      if (this.port.drafts && !this.port.drafts.flush()) return;
      this.port.drafts?.edit(scope, '');
      this.drafts.set(scope.sessionId, '');
      this.draftVersions.set(scope.sessionId, (revision ?? 0) + 1);
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
  }
}

export async function select(
  this: TuiController,
  sessionId: string,
  options: {
    preserveReconnectionReview?: boolean;
    reconcile?: boolean;
    initialDraft?: string;
  } = {},
) {
  if (this.disposed) return;
  // An event refresh must not cancel the activation that is still reconciling
  // this Session. New explicit navigation keeps its normal cancellation path.
  const activationGeneration = this.generation;
  while (options.reconcile === false && this.sessionActivation?.sessionId === sessionId) {
    const completed = await this.sessionActivation.done;
    if (
      !completed ||
      this.disposed ||
      this.generation !== activationGeneration ||
      this.value.sessionId !== sessionId
    )
      return;
  }
  const same = this.value.sessionId === sessionId;
  this.retireDomainReads();
  if (!same) {
    this.fileRead?.abort();
    this.publish({ fileCandidates: undefined });
  }
  const selectingHistory = this.value.sessionId !== undefined && !same;
  const preserveReconnectionReview =
    same && options.preserveReconnectionReview && !this.value.stale;
  if (!preserveReconnectionReview) this.mcpReconnectionRead?.abort();
  if (!same) {
    this.permissionFactsError = undefined;
    this.activationFailure = undefined;
    this.closeSessionDeletion();
    this.clearedDisplay = undefined;
    this.fileRecoveryRead?.abort();
    this.port.drafts?.flush();
    for (const read of this.reads) read.abort();
    ++this.generation;
  }
  this.historyRead?.abort();
  const generation = this.generation;
  const historyGeneration = ++this.historyGeneration;
  this.publish({
    sessionId,
    localMessages: same ? this.value.localMessages : [],
    snapshot: same ? this.value.snapshot : undefined,
    fullOutputs: same ? this.value.fullOutputs : new Map(),
    loadedOutputBodies: same ? this.value.loadedOutputBodies : new Map(),
    outputReadFailures: same ? this.value.outputReadFailures : new Set(),
    attachment: same ? this.value.attachment : undefined,
    context: same ? this.value.context : undefined,
    managementRequests: same ? this.value.managementRequests : undefined,
    fileRecovery: same ? this.value.fileRecovery : undefined,
    models: same ? this.value.models : undefined,
    sessionModelId: this.sessionModels.get(sessionId),
    modelOutcome: same ? this.value.modelOutcome : undefined,
    mcp: same ? this.value.mcp : undefined,
    mcpTools: same ? this.value.mcpTools : undefined,
    mcpOutcome: same ? this.value.mcpOutcome : undefined,
    mcpConnection: same ? this.value.mcpConnection : undefined,
    mcpConnectionReading: false,
    mcpReconnectionOpen: same ? this.value.mcpReconnectionOpen : false,
    mcpReconnection: same ? this.value.mcpReconnection : undefined,
    // Same-scope event refresh must not withdraw a separate human confirmation.
    // Explicit selection and a changed Workspace still invalidate this observation.
    mcpReconnectionObservation: preserveReconnectionReview
      ? this.value.mcpReconnectionObservation
      : undefined,
    mcpReconnectionReading: preserveReconnectionReview ? this.value.mcpReconnectionReading : false,
    mcpReconnectionObserving: preserveReconnectionReview
      ? this.value.mcpReconnectionObserving
      : false,
    mcpMutationOpen: same ? this.value.mcpMutationOpen : false,
    mcpMutationFacts: same ? this.value.mcpMutationFacts : undefined,
    mcpMutationOutcome: same ? this.value.mcpMutationOutcome : undefined,
    mcpMutationFactsReading: same ? this.value.mcpMutationFactsReading : false,
    mcpMutationReading: same ? this.value.mcpMutationReading : false,
    mcpDetailServerId: same ? this.value.mcpDetailServerId : undefined,
    mcpDirectoryAuth: same ? this.value.mcpDirectoryAuth : undefined,
    mcpAuthOpen: same ? this.value.mcpAuthOpen : false,
    mcpAuthServerId: same ? this.value.mcpAuthServerId : undefined,
    mcpAuthStatus: same ? this.value.mcpAuthStatus : undefined,
    mcpAuthOutcome: same ? this.value.mcpAuthOutcome : undefined,
    mcpAuthReading: same ? this.value.mcpAuthReading : false,
    mcpAuthError: undefined,
    mcpSourceOpen: same ? this.value.mcpSourceOpen : false,
    mcpSource: same ? this.value.mcpSource : undefined,
    mcpSourceOutcome: same ? this.value.mcpSourceOutcome : undefined,
    mcpSourceReading: false,
    permissions: same ? this.value.permissions : undefined,
    permissionOutcome: same ? this.value.permissionOutcome : undefined,
    status: same ? this.value.status : undefined,
    skills: same ? this.value.skills : undefined,
    mcpPromptCommands: same ? this.value.mcpPromptCommands : undefined,
    mcpPromptSelections: same ? this.value.mcpPromptSelections : undefined,
    panel: same ? this.value.panel : undefined,
    executionReading: same ? this.value.executionReading : undefined,
    planning: same ? this.value.planning : false,
    chooserRequested: false,
    notice: same ? this.value.notice : undefined,
    draft: this.drafts.get(sessionId) ?? options.initialDraft ?? '',
    loading: !same || !this.value.snapshot,
    domains: undefined,
    error: undefined,
  });
  const read = this.reading();
  this.historyRead = read;
  let finishActivation: ((completed: boolean) => void) | undefined;
  const activation = {
    sessionId,
    done: new Promise<boolean>((resolve) => {
      finishActivation = resolve;
    }),
  };
  this.sessionActivation = activation;
  let activationCompleted = false;
  try {
    let reconciliationError: string | undefined;
    if (options.reconcile !== false && this.port.reconcileSession) {
      try {
        await this.port.reconcileSession(sessionId, read.signal);
      } catch (error) {
        reconciliationError =
          error instanceof Error ? error.message : 'session_reconciliation_failed';
      }
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        historyGeneration !== this.historyGeneration
      )
        return;
    }
    const snapshot = await this.port.readSession(sessionId, read.signal);
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      historyGeneration !== this.historyGeneration
    )
      return;
    if (options.reconcile !== false)
      this.activationFailure = reconciliationError
        ? { sessionId, error: reconciliationError }
        : undefined;
    const domains: Partial<Record<TuiReadDomain, TuiDomainState>> = {
      ...(snapshot.domains ??
        Object.fromEntries(
          tuiReadDomains.map((domain) => [
            domain,
            { phase: 'fresh', cursor: snapshot.view.snapshotCursor },
          ]),
        )),
    };
    for (const [domain, entry] of this.domainReads) {
      if (entry.applied < entry.revision)
        domains[domain] = { ...domains[domain], phase: 'refreshing' };
    }
    this.applySnapshot(snapshot, {
      same,
      restoreDraft: true,
      initialDraft: options.initialDraft,
      reconciliationError,
      domains,
      snapshotStale: domains.execution?.phase !== 'fresh' || domains.admission?.phase !== 'fresh',
    });
    // A root control can change before this newly selected child's View arrives.
    // Read its current controls once the actual root/Workspace scope is known.
    if (!same) void this.refreshPermissions();
    activationCompleted = !reconciliationError;
    if (selectingHistory) this.checkUnobservedStart();
    // An explicit history selection may carry accepted requests from the old
    // process. Resolve their original public IDs once; never submit them again.
    if (selectingHistory && this.port.callers) {
      const pending = [...this.value.callers.values()].filter(
        (row) =>
          row.intent.scope.storeId === this.port.storeId &&
          row.intent.scope.sessionId === sessionId &&
          ['unknown', 'submitting'].includes(row.phase),
      );
      for (const row of pending) {
        if (read.signal.aborted || generation !== this.generation || this.disposed) break;
        await this.lookupCaller(callerKey(row.intent));
      }
    }
  } catch (error) {
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      historyGeneration === this.historyGeneration
    ) {
      this.mcpReconnectionRead?.abort();
      this.publish({
        loading: false,
        snapshotStale: true,
        errorSource: 'snapshot',
        mcpReconnectionObservation: undefined,
        mcpReconnectionReading: false,
        mcpReconnectionObserving: false,
        error: error instanceof Error ? error.message : 'read_failed',
      });
    }
  } finally {
    if (this.sessionActivation === activation) this.sessionActivation = undefined;
    finishActivation?.(activationCompleted);
    this.reads.delete(read);
  }
}

export function retireDomainReads(this: TuiController) {
  ++this.domainEpoch;
  for (const entry of this.domainReads.values()) entry.read?.abort();
  this.domainReads.clear();
  this.fullRefreshDirty = false;
  this.fullRefresh = undefined;
}

export function domainState(this: TuiController, domain: TuiReadDomain, state: TuiDomainState) {
  const domains = { ...this.value.domains, [domain]: state };
  this.publish({
    domains,
    snapshotStale:
      domains.execution?.phase !== 'fresh' ||
      domains.admission?.phase !== 'fresh' ||
      this.activationFailure?.sessionId === this.value.sessionId,
  });
}

export function changed(this: TuiController, change: Change) {
  const snapshot = this.value.snapshot;
  const domains = snapshot
    ? tuiChangeDomains(change, snapshot, this.port.messageChanges === true)
    : change.sessionId === this.value.sessionId
      ? tuiReadDomains
      : [];
  if (domains.length) void this.refresh(domains, change.cursor);
  const start = this.currentStartSubmission;
  if (
    start &&
    start.scope.sessionId === change.sessionId &&
    start.commandId === change.objectId &&
    ['command.rejected', 'command.needs_review'].includes(change.type)
  )
    void this.observeStartFailure(start);
  if (snapshot && permissionChangeAffectsSession(change, snapshot.view, this.port.storeId))
    void this.refreshPermissions(change);
}

export function checkUnobservedStart(this: TuiController) {
  const start = this.currentStartSubmission;
  if (start && !this.hasObservedStart(start)) void this.observeStartFailure(start);
}

export function hasObservedStart(this: TuiController, start: TuiStartSubmission) {
  return this.observedStartCommandId === start.commandId || this.hasRecordedStart(start);
}

export async function observeStartFailure(this: TuiController, start: TuiStartSubmission) {
  const generation = this.generation;
  try {
    const command = await this.port.getCommand(start.commandId, start.scope.sessionId);
    if (
      this.disposed ||
      this.generation !== generation ||
      this.currentStartSubmission !== start ||
      this.hasObservedStart(start) ||
      command.id !== start.commandId ||
      command.sessionId !== start.scope.sessionId ||
      command.originStoreId !== start.scope.storeId ||
      command.kind !== 'run.start' ||
      !['rejected', 'needs_review'].includes(command.status)
    )
      return;
    this.recordRejectedInput(command);
    if (
      command.status === 'rejected' &&
      !this.value.draft &&
      (this.draftVersions.get(start.scope.sessionId) ?? 0) === start.draftVersion
    )
      this.setDraft(start.content);
    const intent: TuiIntent = {
      sessionId: command.sessionId,
      commandId: command.id,
      kind: command.kind,
      phase: command.status === 'rejected' ? 'rejected' : 'unknown',
    };
    if (intent.phase === 'unknown') this.unknownIntents.set(command.id, intent);
    else this.unknownIntents.delete(command.id);
    this.publish({
      ...(intent.phase === 'rejected' ? { startSubmission: undefined } : {}),
      intent,
    });
  } catch {
    // The notification alone does not establish a new disposition.
  }
}

export function refresh(
  this: TuiController,
  domains: readonly TuiReadDomain[] = tuiReadDomains,
  cursor?: string,
): Promise<void> {
  if (this.disposed || !this.value.sessionId) return Promise.resolve();
  if (!this.port.readSessionDomain) return this.refreshFullSnapshot();
  const tasks: Promise<void>[] = [];
  for (const domain of domains) {
    let entry = this.domainReads.get(domain);
    if (!entry) {
      entry = { revision: 0, applied: 0 };
      this.domainReads.set(domain, entry);
    }
    ++entry.revision;
    if (cursor && (!entry.cursor || BigInt(cursor) > BigInt(entry.cursor))) entry.cursor = cursor;
    this.domainState(domain, {
      ...this.value.domains?.[domain],
      phase: 'refreshing',
      error: undefined,
    });
    if (!entry.task) {
      const owned = entry;
      owned.task = this.readDomain(domain, owned).finally(() => {
        owned.task = undefined;
        if (
          !this.disposed &&
          this.value.snapshot &&
          this.domainReads.get(domain) === owned &&
          owned.applied < owned.revision
        )
          return this.refresh([domain]);
        return undefined;
      });
    }
    tasks.push(entry.task!);
  }
  return Promise.all(tasks).then(() => {});
}

export async function readDomain(
  this: TuiController,
  domain: TuiReadDomain,
  entry: NonNullable<ReturnType<typeof this.domainReads.get>>,
) {
  const generation = this.generation,
    epoch = this.domainEpoch,
    sessionId = this.value.sessionId;
  const current = () =>
    !this.disposed &&
    generation === this.generation &&
    epoch === this.domainEpoch &&
    sessionId === this.value.sessionId &&
    this.domainReads.get(domain) === entry;
  // Let all invalidations in this callback batch register before beginning I/O.
  await Promise.resolve();
  while (current() && entry.applied < entry.revision) {
    const activation = this.sessionActivation;
    if (activation && activation.sessionId === sessionId) {
      if (!(await activation.done) || !current()) return;
    }
    if (domain !== 'execution' && domain !== 'history' && domain !== 'models')
      await this.domainReads.get('execution')?.task;
    if (!current()) return;
    const source = this.value.snapshot;
    if (!source) return;
    const revision = entry.revision;
    const read = this.reading();
    entry.read = read;
    try {
      if (domain === 'admission' && this.value.domains?.execution?.phase === 'unavailable')
        throw Error('execution_observation_unavailable');
      const update = await this.port.readSessionDomain!(domain, source, entry.cursor, read.signal);
      if (!current() || read.signal.aborted) return;
      if (update.domain !== domain) throw Error('tui_read_domain_mismatch');
      if (update.domain === 'metadata' && update.sessionId !== sessionId)
        throw Error('tui_identity_mismatch');
      const latest = this.value.snapshot!;
      let observedCursor: string | undefined;
      if (update.domain === 'execution') {
        const view = update.facts.view;
        observedCursor = view.snapshotCursor;
        if (
          view.storeId !== this.port.storeId ||
          view.session.id !== sessionId ||
          view.session.workspaceId !== source.view.session.workspaceId
        )
          throw Error('tui_identity_mismatch');
        const oldCursor = this.value.domains?.execution?.cursor;
        if (oldCursor && BigInt(observedCursor) < BigInt(oldCursor))
          throw Error('tui_observation_cursor_regressed');
      } else if (update.domain === 'history') observedCursor = update.cursor;
      else {
        if (revision !== entry.revision) continue;
        if (
          update.domain === 'admission' &&
          (tuiAdmissionTarget(update.source) !== tuiAdmissionTarget(latest.view) ||
            update.source.session.workspaceId !== source.view.session.workspaceId)
        ) {
          ++entry.revision;
          continue;
        }
      }
      if (observedCursor && entry.cursor && BigInt(observedCursor) < BigInt(entry.cursor)) {
        if (revision !== entry.revision) continue;
        throw Error('tui_observation_target_not_covered');
      }
      const next = mergeTuiDomain(latest, update);
      const targetChanged =
        update.domain === 'execution' &&
        tuiAdmissionTarget(latest.view) !== tuiAdmissionTarget(next.view);
      const dependenciesChanged =
        update.domain === 'execution' &&
        JSON.stringify([
          latest.view.runs,
          latest.view.executions,
          latest.view.session.contextSelectionId,
        ]) !==
          JSON.stringify([
            next.view.runs,
            next.view.executions,
            next.view.session.contextSelectionId,
          ]);
      const domains: Partial<Record<TuiReadDomain, TuiDomainState>> = {
        ...this.value.domains,
        [domain]: { phase: 'fresh', ...(observedCursor ? { cursor: observedCursor } : {}) },
        ...(targetChanged ? { admission: { phase: 'refreshing' as const } } : {}),
      };
      this.applySnapshot(next, {
        domain,
        domains,
        snapshotStale: domains.execution?.phase !== 'fresh' || domains.admission?.phase !== 'fresh',
      });
      entry.applied = entry.revision;
      if (targetChanged) void this.refresh(['admission']);
      if (dependenciesChanged) void this.refresh(['display', 'progress', 'live', 'jobs', 'labels']);
      if (update.domain === 'history') void this.refresh(['display']);
    } catch (error) {
      if (!current() || read.signal.aborted) return;
      if (revision !== entry.revision) continue;
      entry.applied = revision;
      this.domainState(domain, {
        ...this.value.domains?.[domain],
        phase: 'unavailable',
        error: error instanceof Error ? error.message : 'read_failed',
      });
    } finally {
      this.reads.delete(read);
      if (entry.read === read) entry.read = undefined;
    }
  }
}

export function refreshFullSnapshot(this: TuiController): Promise<void> {
  this.fullRefreshDirty = true;
  if (this.fullRefresh) return this.fullRefresh;
  const generation = this.generation,
    epoch = this.domainEpoch,
    sessionId = this.value.sessionId!;
  const current = () =>
    !this.disposed &&
    generation === this.generation &&
    epoch === this.domainEpoch &&
    sessionId === this.value.sessionId;
  const task = (async () => {
    await Promise.resolve();
    while (current() && this.fullRefreshDirty) {
      this.fullRefreshDirty = false;
      if (this.sessionActivation?.sessionId === sessionId && !(await this.sessionActivation.done))
        return;
      if (!current()) return;
      const read = this.reading();
      try {
        const snapshot = await this.port.readSession(sessionId, read.signal);
        if (current() && !read.signal.aborted) this.applySnapshot(snapshot);
      } catch (error) {
        if (current() && !read.signal.aborted)
          this.publish({
            snapshotStale: true,
            errorSource: 'snapshot',
            error: error instanceof Error ? error.message : 'read_failed',
          });
      } finally {
        this.reads.delete(read);
      }
    }
  })().finally(() => {
    if (this.fullRefresh === task) {
      this.fullRefresh = undefined;
      if (current() && this.fullRefreshDirty) return this.refreshFullSnapshot();
    }
    return undefined;
  });
  this.fullRefresh = task;
  return task;
}

export function applySnapshot(
  this: TuiController,
  snapshot: TuiSnapshot,
  options: {
    same?: boolean;
    restoreDraft?: boolean;
    initialDraft?: string;
    snapshotStale?: boolean;
    reconciliationError?: string;
    domains?: TuiState['domains'];
    domain?: TuiReadDomain;
  } = {},
) {
  const { same = true, restoreDraft = false, snapshotStale = false, reconciliationError } = options;
  const sessionId = snapshot.view.session.id;
  if (
    snapshot.storeId !== this.port.storeId ||
    snapshot.view.storeId !== this.port.storeId ||
    snapshot.view.session.id !== this.value.sessionId ||
    ((!options.domain || options.domain === 'history') &&
      snapshot.messages.some((m) => m.sessionId !== sessionId)) ||
    ((!options.domain || options.domain === 'admission') &&
      (snapshot.pendingInputs?.some(
        (input) =>
          input.sessionId !== sessionId ||
          input.originStoreId !== this.port.storeId ||
          input.status !== 'accepted' ||
          input.cancelRequestedAt !== null ||
          !['input.steer', 'input.follow_up'].includes(input.kind) ||
          input.kind !== input.request.kind,
      ) ||
        snapshot.interactions.some(
          (i) => i.originStoreId !== this.port.storeId || i.presentationSessionId !== sessionId,
        )))
  )
    throw new Error('tui_identity_mismatch');
  if (same && this.value.snapshot?.view.session.workspaceId !== snapshot.view.session.workspaceId) {
    this.fileRead?.abort();
    this.publish({ fileCandidates: undefined });
    this.mcpToolsRead?.abort();
    this.mcpConnectionRead?.abort();
    this.mcpReconnectionRead?.abort();
    this.mcpMutationRead?.abort();
    this.mcpMutationFactsRead?.abort();
    this.mcpAuthRead?.abort();
    this.mcpSourceRead?.abort();
    this.mcpSourceLookupRead?.abort();
    this.publish({
      mcpReconnection: undefined,
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
      mcpMutationOpen: false,
      mcpMutationFacts: undefined,
      mcpMutationOutcome: undefined,
      mcpMutationFactsReading: false,
      mcpMutationReading: false,
      mcpSource: undefined,
      mcpSourceOutcome: undefined,
      mcpSourceReading: false,
      mcpTools: undefined,
      mcpConnection: undefined,
      mcpConnectionReading: false,
    });
  }
  if (
    same &&
    this.value.snapshot?.view.session.contextSelectionId !==
      snapshot.view.session.contextSelectionId
  ) {
    this.fileRecoveryRead?.abort();
    if (!this.value.fileRecovery?.intent) this.publish({ fileRecovery: undefined });
  }
  let draft = this.value.draft;
  if (restoreDraft && (this.port.drafts || options.initialDraft !== undefined)) {
    const scope = {
      storeId: this.port.storeId,
      workspaceId: snapshot.view.session.workspaceId,
      sessionId,
    };
    try {
      if (!this.drafts.has(sessionId)) {
        const stored = this.port.drafts?.read(scope);
        draft = stored || options.initialDraft || '';
        if (!stored && options.initialDraft) this.port.drafts?.edit(scope, draft);
      } else this.port.drafts?.edit(scope, draft);
      this.drafts.set(sessionId, draft);
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
  }
  const historyChanged = !options.domain || options.domain === 'history';
  const start = this.value.startSubmission;
  if (
    start?.scope.sessionId === sessionId &&
    start.scope.workspaceId === snapshot.view.session.workspaceId &&
    this.findSubmittedRun(start, snapshot)
  )
    this.observedStartCommandId = start.commandId;
  const fullOutputs = historyChanged
    ? new Map(
        [...this.value.fullOutputs].filter(([id]) => {
          const old = this.value.snapshot?.messages.find((m) => m.id === id);
          const next = snapshot.messages.find((m) => m.id === id);
          return old && next && JSON.stringify(old.outputBody) === JSON.stringify(next.outputBody);
        }),
      )
    : this.value.fullOutputs;
  this.publish({
    snapshot,
    ...(options.domains ? { domains: options.domains } : {}),
    ...(this.value.errorSource === 'snapshot' && !snapshotStale && !this.activationFailure
      ? { error: undefined }
      : {}),
    ...(reconciliationError
      ? {
          error: `会话执行状态核对失败：${reconciliationError}；已保留可读历史。`,
          errorSource: 'snapshot' as const,
        }
      : {}),
    planning: restoreDraft
      ? (this.planningDrafts.get(
          this.planningKey({
            storeId: this.port.storeId,
            workspaceId: snapshot.view.session.workspaceId,
            sessionId,
          }),
        )?.enabled ?? false)
      : this.value.planning,
    attachments:
      !options.domain || options.domain === 'admission'
        ? new Map(
            [...this.value.attachments].filter(([key]) => {
              const [store, source, presentation, id, revision] = JSON.parse(key);
              const current = snapshot.interactions.find(
                (item) =>
                  item.originStoreId === store &&
                  item.sessionId === source &&
                  item.presentationSessionId === presentation &&
                  item.id === id,
              );
              if (!current) return presentation !== snapshot.view.session.id;
              if (current.revision !== revision || current.state !== 'pending') return false;
              try {
                return this.attachmentProofs.get(key) === interactionAttachment(current)?.key;
              } catch {
                return false;
              }
            }),
          )
        : this.value.attachments,
    draft,
    fullOutputs,
    loadedOutputBodies: historyChanged
      ? new Map([...this.value.loadedOutputBodies].filter(([id]) => fullOutputs.has(id)))
      : this.value.loadedOutputBodies,
    loading: false,
    snapshotStale: snapshotStale || this.activationFailure?.sessionId === this.value.sessionId,
    context:
      this.value.context?.selection.id === snapshot.view.session.contextSelectionId
        ? this.value.context
        : undefined,
  });
}
