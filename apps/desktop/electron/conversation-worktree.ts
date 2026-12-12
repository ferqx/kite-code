import { startupWorktreeContinuedLocally } from '@kite-ai/agent/storage';
import { type AgentClient, ClientError, type StartCommandRequest } from '@kite-ai/client';
import type {
  StartupWorktreeAttemptView,
  StartupWorktreeReceipt,
  StartupWorktreeRequest,
} from '@kite-ai/service/paired';
import type { NativeConversationResult, NativeRequest, NativeState } from '../src/native-bridge';
import { callerDigest, type NativeCallerJournal } from './caller-journal';
import { inputFileImportId, worktreeAttachmentId } from './input-files';
import {
  type NativeWorktreeStart,
  type PrivateData,
  type StoredNativeWorktreeStart,
  worktreeContinuationPrefix,
} from './private-data';

type Send = Extract<NativeRequest, { method: 'conversation.send' }>;
type WorktreeRow = NonNullable<NativeState['conversationWorktrees']>[number];
type Preparation = NonNullable<NativeState['worktreePreparation']>;
export type StartupWorktreePort = (
  request: StartupWorktreeRequest,
  options?: { signal?: AbortSignal },
) => Promise<StartupWorktreeReceipt>;

// The bridge preserves undefined optional fields, while SQLite and HTTP carry JSON.
function worktreeJSON<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function definitive(error: unknown) {
  if (error instanceof ClientError && error.status !== undefined)
    return error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
  return ![
    'startup_worktree_outcome_unknown',
    'startup_worktree_unavailable',
    'network_outcome_unknown',
    'service_draining',
    'runtime_draining',
    'data_unavailable',
    'connection_superseded',
    'native_generation_changed',
    'permission_intent_pending',
    'permission_outcome_unknown',
  ].includes(errorCode(error));
}

function errorCode(error: unknown) {
  const code = error instanceof ClientError ? error.code : (error as Error)?.message;
  return code && /^[a-z][a-z0-9_]{1,80}$/u.test(code)
    ? code
    : 'conversation_environment_unavailable';
}

function pendingFileImports(entry: NativeWorktreeStart) {
  return !!entry.request.fileIds?.length && !entry.fileImportsReleased;
}

function workspaceContinuation({ expectedStoreId, commandId }: Send['intent']) {
  return { commandId: worktreeContinuationPrefix + callerDigest([expectedStoreId, commandId]) };
}

function worktreeOutcome(row: StartupWorktreeAttemptView | undefined) {
  if (row?.phase === 'failed') return 'failed';
  if (row?.phase === 'cleaning') return row.code ? 'failed' : 'cancelled';
  // The Service reports this phase after recording the stop, while its original job is still live.
  if (row?.phase === 'cancelling' || row?.phase === 'cancelled') return 'cancelled';
  return undefined;
}

function originalAttempt(entry: NativeWorktreeStart, row: StartupWorktreeAttemptView) {
  const { creation, intent } = entry.request;
  return (
    row.commandId === intent.commandId &&
    row.storeId === creation.expectedStoreId &&
    row.workspaceId === creation.workspaceId &&
    row.sessionId === creation.sessionId &&
    row.creationCommandId === creation.commandId
  );
}

/** Owns the Main-side staging journal. After submission the paired Service owns all writes. */
export class NativeConversationWorktrees {
  private readonly records = new Map<string, StoredNativeWorktreeStart>();
  private readonly results = new Map<string, NativeConversationResult>();
  private readonly observed = new Map<string, StartupWorktreeAttemptView>();
  private readonly advancing = new Map<string, Promise<void>>();
  private polling?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private loaded = false;
  private readonly client: AgentClient;
  private readonly port: StartupWorktreePort;
  private readonly data: () => PrivateData;
  private readonly journal: () => NativeCallerJournal;
  private readonly prepare: (
    value: NativeWorktreeStart,
    commandId?: string,
  ) => Promise<StartCommandRequest>;
  private readonly notify: () => void;
  private readonly abort = new AbortController();

  constructor(
    client: AgentClient,
    port: StartupWorktreePort,
    data: () => PrivateData,
    journal: () => NativeCallerJournal,
    prepare: (value: NativeWorktreeStart, commandId?: string) => Promise<StartCommandRequest>,
    notify: () => void,
  ) {
    this.client = client;
    this.port = (input) => port(input, { signal: this.abort.signal });
    this.data = data;
    this.journal = journal;
    this.prepare = prepare;
    this.notify = notify;
  }

  private get storeId() {
    return this.client.serverInfo?.storeId;
  }

  private load() {
    if (this.loaded) return;
    const storeId = this.storeId;
    if (!storeId) return;
    for (const entry of this.data().worktreeStarts?.() ?? []) {
      if (entry.request.intent.expectedStoreId === storeId) {
        const id = entry.request.intent.commandId;
        this.records.set(id, entry);
        if (!entry.settled || entry.terminal) this.publish(entry);
      }
    }
    this.loaded = true;
  }

  private save(value: NativeWorktreeStart) {
    const data = this.data();
    if (!data.saveWorktreeStart) throw new ClientError('draft_storage_unavailable');
    this.records.set(value.request.intent.commandId, data.saveWorktreeStart(value));
  }

  get busy() {
    return [...this.records.values()].some((entry) => !entry.settled);
  }

  hasAcceptedAttempt(scope: { storeId: string; sessionId: string; workspaceId: string }) {
    for (const row of this.observed.values()) {
      if (
        row.phase === 'accepted' &&
        row.storeId === scope.storeId &&
        row.sessionId === scope.sessionId &&
        row.workspaceId === scope.workspaceId
      )
        return true;
    }
    return false;
  }

  blocksSend(sessionId: string, preparationRevision?: number) {
    this.load();
    return [...this.records.values()].some(
      (entry) =>
        !entry.settled &&
        (entry.continuation ||
          !worktreeOutcome(this.observed.get(entry.request.intent.commandId))) &&
        (entry.request.creation.sessionId === sessionId ||
          (preparationRevision !== undefined &&
            entry.request.attachmentSessionId === undefined &&
            entry.request.preparationRevision === preparationRevision)),
    );
  }

  private worktree(
    row: StartupWorktreeAttemptView | undefined,
    entry?: NativeWorktreeStart,
  ): NonNullable<NativeConversationResult['worktree']> {
    const continuing =
      row?.continuationCommandId ??
      (!row || row.phase === 'reserved' || row.phase === 'creating'
        ? entry?.continuation?.commandId
        : undefined);
    const switched =
      !!continuing && (entry?.settled ?? row?.code === startupWorktreeContinuedLocally);
    return {
      branch: row?.branch ?? row?.startBranch ?? entry?.request.worktree?.branch ?? 'HEAD',
      status: continuing
        ? switched
          ? 'cancelled'
          : 'cancelling'
        : row?.phase === 'accepted'
          ? 'created'
          : (worktreeOutcome(row) ??
            entry?.terminal ??
            (entry?.cancel ? 'cancelling' : 'creating')),
      ...(continuing && {
        continuation: { commandId: continuing, ...(switched && { switched: true }) },
      }),
    };
  }

  private publish(entry: NativeWorktreeStart, receipt?: NativeConversationResult['input']) {
    const id = entry.request.intent.commandId;
    const row = this.observed.get(id);
    const worktree = this.worktree(row, entry);
    const { status, continuation } = worktree;
    const failed = continuation
      ? !!continuation.switched && (!!entry.continuation?.failure || receipt?.phase === 'rejected')
      : status === 'failed' || status === 'cancelled' || receipt?.phase === 'rejected';
    const result: NativeConversationResult = {
      kind: 'conversation',
      commandId: id,
      stage: status === 'created' || continuation?.switched ? 'input' : 'create',
      phase: failed ? 'failed' : receipt || continuation?.switched ? 'accepted' : 'sending',
      worktree,
      ...(row
        ? {
            creation: {
              phase: 'created' as const,
              input: { ...entry.request.creation, firstInputCommandId: id },
            },
          }
        : {}),
      ...(receipt ? { input: receipt } : {}),
      code: continuation
        ? continuation.switched
          ? (entry.continuation?.failure ?? receipt?.error)
          : undefined
        : (entry.failure ??
          row?.code ??
          (status === 'cancelled' ? 'conversation_worktree_cancelled' : receipt?.error)),
    };
    this.results.set(id, result);
    return result;
  }

  private preparation(entry: NativeWorktreeStart): Preparation | undefined {
    const { request, draft } = entry;
    const result = this.results.get(request.intent.commandId);
    if (!result || result.input?.command?.status === 'applied') return;
    return {
      result,
      draft,
      draftIdentity: { id: draft.id, revision: draft.revision },
      creation: request.creation,
      worktree: request.worktree ?? {},
      attachmentSessionId: request.attachmentSessionId,
      workspaceId: request.creation.workspaceId,
      attachmentRevision: request.attachmentRevision,
      hasAttachments: !!(
        request.imageIds?.length ||
        request.fileIds?.length ||
        request.intent.images?.length ||
        request.intent.files?.length
      ),
    };
  }

  state(): Pick<
    NativeState,
    'conversationWorktrees' | 'worktreePreparation' | 'worktreePreparations'
  > {
    const rows: WorktreeRow[] = [...this.observed.values()].map((value) => {
      const entry = this.records.get(value.commandId);
      const worktree = this.worktree(value, entry);
      // A local preparation rejection leaves the saved message without attachment references.
      const failedImages =
        worktree.status === 'failed' && entry?.failure
          ? entry.frozenAttachmentItems
              ?.filter((item) => item.kind === 'image')
              .map(({ name }) => ({ name }))
          : undefined;
      return {
        commandId: value.commandId,
        sessionId: value.sessionId,
        workspaceId: value.workspaceId,
        ...worktree,
        ...(value.phase === 'creating' && { requestSubmitted: true }),
        ...(value.gitCommands && { gitCommands: value.gitCommands }),
        ...(failedImages?.length && { failedImages }),
        reason: this.results.get(value.commandId)?.code ?? value.code,
      };
    });
    const records = [...this.records.values()];
    for (const [index, entry] of records.entries()) {
      const { creation, intent } = entry.request;
      if (this.observed.has(intent.commandId)) continue;
      const result = this.results.get(intent.commandId);
      if (!result?.worktree) continue;
      const successor = records
        .slice(index + 1)
        .find(
          (value) =>
            value.request.creation.sessionId === creation.sessionId &&
            this.observed.has(value.request.intent.commandId),
        );
      const before = rows.findIndex((row) => row.commandId === successor?.request.intent.commandId);
      rows.splice(before === -1 ? rows.length : before, 0, {
        ...result.worktree,
        commandId: intent.commandId,
        sessionId: creation.sessionId,
        workspaceId: creation.workspaceId,
        reason: result.code,
      });
    }
    const last = records.at(-1);
    const worktreePreparation = last && this.preparation(last);
    const worktreePreparations: Omit<Preparation, 'draft'>[] = [];
    const latestBySession = new Map(
      records.map((entry) => [entry.request.creation.sessionId, entry]),
    );
    for (const entry of latestBySession.values()) {
      const preparation = this.preparation(entry);
      if (!preparation || preparation.result.creation?.phase !== 'created') continue;
      if (
        preparation.result.worktree?.status === 'created' &&
        preparation.result.input?.phase === 'rejected'
      )
        continue;
      const { draft: _draft, ...metadata } = preparation;
      worktreePreparations.push(metadata);
    }
    return {
      conversationWorktrees: rows,
      ...(worktreePreparation ? { worktreePreparation } : {}),
      worktreePreparations,
    };
  }

  send(input: Send): NativeConversationResult {
    this.load();
    const request = worktreeJSON(input);
    const { creation, intent, preparationRevision, continueFromWorktreeFailure } = request;
    const previous = this.records.get(intent.commandId);
    if (previous) {
      if (callerDigest(previous.request) !== callerDigest(request))
        throw new ClientError('caller_intent_conflict');
      return this.results.get(intent.commandId) ?? this.publish(previous);
    }
    const bound = request.attachmentSessionId !== undefined;
    if (
      preparationRevision === undefined ||
      !request.worktree ||
      request.targetBranch ||
      this.blocksSend(creation.sessionId, bound ? undefined : preparationRevision)
    )
      throw new ClientError('conversation_submission_pending');
    if (bound || continueFromWorktreeFailure) {
      const prior = [...this.records.values()]
        .reverse()
        .find((entry) => entry.request.creation.sessionId === creation.sessionId);
      const observed = prior && this.observed.get(prior.request.intent.commandId);
      const outcome = observed ? worktreeOutcome(observed) : prior?.terminal;
      if (
        !prior ||
        callerDigest(prior.request.creation) !== callerDigest(creation) ||
        (observed && (!originalAttempt(prior, observed) || observed.continuationCommandId)) ||
        (bound && (request.attachmentSessionId !== creation.sessionId || !observed || !outcome)) ||
        (continueFromWorktreeFailure &&
          (prior.request.intent.commandId !== continueFromWorktreeFailure || outcome !== 'failed'))
      )
        throw new ClientError('conversation_original_unresolved');
    }
    if (
      request.attachmentRevision === undefined &&
      (request.imageIds?.length || request.fileIds?.length)
    )
      throw new ClientError('attachment_revision_conflict');
    const data = this.data();
    const scope = {
      storeId: intent.expectedStoreId,
      workspaceId: creation.workspaceId,
      rootSessionId: creation.sessionId,
    };
    const original = data.read(
      bound
        ? scope
        : {
            storeId: intent.expectedStoreId,
            workspaceId: 'new-conversation',
            rootSessionId: 'new-conversation',
          },
    );
    const text = intent.content + (request.draftLineEndings ?? '');
    if (
      original.revision !== preparationRevision ||
      original.content !== text ||
      original.browserAnnotations?.length ||
      original.outputFiles?.length
    )
      throw new ClientError('draft_revision_conflict');
    const draft = worktreeJSON(
      bound ? original : data.save(scope, data.read(scope).revision, text),
    );
    const entry: NativeWorktreeStart = {
      request,
      draft,
      ...(continueFromWorktreeFailure && { continuation: workspaceContinuation(intent) }),
    };
    this.save(entry);
    const result = this.publish(entry);
    this.refresh();
    return result;
  }

  lookup(commandId: string) {
    this.load();
    const result = this.results.get(commandId);
    if (result) this.refresh();
    return result;
  }

  cancel(commandId: string, continueInWorkspace?: true): NativeConversationResult {
    this.load();
    const entry = this.records.get(commandId);
    if (!entry) throw new ClientError('caller_intent_missing');
    const phase = this.observed.get(commandId)?.phase;
    const input = this.results.get(commandId)?.input;
    if (
      entry.terminal ||
      entry.cancel ||
      entry.continuation ||
      entry.failure ||
      (continueInWorkspace && phase === 'accepted') ||
      phase === 'cleaning' ||
      phase === 'cancelling' ||
      phase === 'failed' ||
      phase === 'cancelled'
    )
      return this.publish(entry, input);
    const updated: NativeWorktreeStart = continueInWorkspace
      ? { ...entry, continuation: workspaceContinuation(entry.request.intent) }
      : { ...entry, cancel: true };
    this.save(updated);
    const result = this.publish(updated, input);
    this.refresh();
    return result;
  }

  refresh() {
    if (this.closed) return;
    if (!this.polling) {
      clearTimeout(this.timer);
      this.polling = this.poll()
        .catch(() => {
          // A failed read reveals nothing about the already saved attempt.
        })
        .finally(() => {
          this.polling = undefined;
          if (
            !this.closed &&
            [...this.records.values()].some((entry) => this.needsAdvance(entry))
          ) {
            this.timer = setTimeout(() => this.refresh(), 750);
            this.timer.unref();
          }
        });
    }
    // A record can be releasing staged files long after another record is ready
    // to reserve a session or forward a stop. Only the observation is shared.
    return this.polling.then(async () => {
      if (this.closed) return;
      await Promise.all(
        [...this.records.values()]
          .filter((entry) => this.needsAdvance(entry))
          .map((entry) => this.advanceOnce(entry)),
      );
    });
  }

  private needsAdvance(entry: NativeWorktreeStart) {
    return (
      !entry.settled ||
      (entry.terminal && pendingFileImports(entry)) ||
      (entry.cancel && !entry.cancelSent && !entry.terminal)
    );
  }

  private advanceOnce(entry: NativeWorktreeStart) {
    const id = entry.request.intent.commandId;
    const pending = this.advancing.get(id);
    if (pending) return pending;
    const previous = this.results.get(id);
    const update = Promise.resolve()
      .then(async () => {
        if (this.closed || this.storeId !== entry.request.intent.expectedStoreId) return;
        const current = this.records.get(id)!;
        if (!current.settled) await this.advance(id);
        else if (current.terminal && pendingFileImports(current))
          await this.repairFileImports(current);
        else if (current.cancel && !current.cancelSent && !current.terminal)
          await this.forwardStop(current);
      })
      .catch(() => {})
      .finally(() => {
        this.advancing.delete(id);
        if (!this.closed && JSON.stringify(previous) !== JSON.stringify(this.results.get(id)))
          this.notify();
      });
    this.advancing.set(id, update);
    return update;
  }

  async readHistory(sessionId: string) {
    const storeId = this.storeId;
    if (this.closed || !storeId) return;
    try {
      const { attempts } = await this.port({
        operation: 'lookup',
        expectedStoreId: storeId,
        sessionId,
      });
      if (this.closed || this.storeId !== storeId) return;
      for (const row of attempts) {
        if (row.storeId === storeId && row.sessionId === sessionId) this.observe(row);
      }
      if (attempts.length) this.notify();
    } catch {
      // A read failure preserves the last verified history.
    }
  }

  private async poll() {
    this.load();
    const storeId = this.storeId;
    if (!storeId) return;
    const previous = JSON.stringify(this.state());
    const { attempts } = await this.port({ operation: 'lookup', expectedStoreId: storeId });
    if (this.closed || this.storeId !== storeId) return;
    for (const row of attempts) {
      if (row.storeId !== storeId) throw new ClientError('store_identity_mismatch');
      this.observe(row);
    }
    if (!this.closed && previous !== JSON.stringify(this.state())) this.notify();
  }

  private observe(row: StartupWorktreeAttemptView) {
    const old = this.observed.get(row.commandId);
    if (old && BigInt(old.revision) > BigInt(row.revision)) return;
    const entry = this.records.get(row.commandId);
    if (entry && !originalAttempt(entry, row)) return;
    if (
      old?.revision === row.revision &&
      (old.gitProgressRevision ?? 0) > (row.gitProgressRevision ?? 0)
    )
      row = { ...row, gitCommands: old.gitCommands, gitProgressRevision: old.gitProgressRevision };
    this.observed.set(row.commandId, row);
    if (
      entry &&
      (row.continuationCommandId || worktreeOutcome(row) || (entry.settled && entry.terminal))
    ) {
      if (!this.results.get(row.commandId)?.creation) this.consumeInitialPreparation(entry);
      this.publish(entry, this.results.get(row.commandId)?.input);
    }
  }

  private consumeInitialPreparation(entry: NativeWorktreeStart) {
    const { request, draft } = entry;
    if (request.preparationRevision === undefined || request.attachmentSessionId !== undefined)
      return;
    try {
      this.data().consumePreparation?.(
        request.preparationRevision,
        draft,
        request.intent.commandId,
      );
    } catch {
      // Only the exact saved preparation may be cleared. The session already has its own copy.
    }
  }

  private async forwardStop(entry: NativeWorktreeStart) {
    const { expectedStoreId, commandId } = entry.request.intent;
    const { attempts } = await this.port(
      entry.failure
        ? { operation: 'failPreparation', expectedStoreId, commandId, reason: entry.failure }
        : {
            operation: 'cancel',
            expectedStoreId,
            commandId,
            ...(entry.continuation && { continuationCommandId: entry.continuation.commandId }),
          },
    );
    if (this.closed || expectedStoreId !== this.storeId) return;
    const row = attempts.find((attempt) => attempt.commandId === commandId);
    if (!row || !originalAttempt(entry, row)) return;
    this.observe(row);
    this.save({ ...this.records.get(commandId)!, cancelSent: true });
  }

  private async releaseFileImports(entry: NativeWorktreeStart, deliveryCommandId?: string) {
    const { fileIds, creation, intent } = entry.request;
    const { sessionId, expectedStoreId } = creation;
    const signal = this.abort.signal;
    for (const draftId of fileIds ?? []) {
      signal.throwIfAborted();
      if (this.storeId !== expectedStoreId) throw new ClientError('store_identity_mismatch');
      const id = inputFileImportId(
        expectedStoreId,
        sessionId,
        worktreeAttachmentId(deliveryCommandId ?? intent.commandId, draftId),
      );
      const file = await this.client
        .getInputFileImport(sessionId, id, { signal })
        .catch((error) => {
          if (
            error instanceof ClientError &&
            error.code === 'input_file_not_found' &&
            error.status === 404
          )
            return undefined;
          throw error;
        });
      signal.throwIfAborted();
      if (this.storeId !== expectedStoreId || (file && file.originStoreId !== expectedStoreId))
        throw new ClientError('store_identity_mismatch');
      if (file?.state === 'prepared')
        await this.client.releaseInputFileImport(sessionId, id, { signal });
    }
  }

  private async repairFileImports(entry: NativeWorktreeStart) {
    const { commandId, expectedStoreId } = entry.request.intent;
    const known = this.observed.get(commandId);
    const row =
      known ??
      (await this.port({ operation: 'lookup', expectedStoreId, commandId })).attempts.find(
        (attempt) => attempt.commandId === commandId,
      );
    if (this.closed || this.storeId !== expectedStoreId) return;
    if (row && !originalAttempt(entry, row))
      throw new ClientError('conversation_original_unresolved');
    if (row?.phase === 'failed' || row?.phase === 'cancelled') {
      await this.releaseFileImports(entry);
      if (entry.continuation?.failure)
        await this.releaseFileImports(entry, entry.continuation.commandId);
    } else if (row || entry.prepared) return;
    if (!this.closed && this.storeId === expectedStoreId) {
      this.save({ ...entry, fileImportsReleased: true });
    }
  }

  private async advanceContinuation(entry: NativeWorktreeStart, row: StartupWorktreeAttemptView) {
    const original = entry.request.intent.commandId;
    const { expectedStoreId, sessionId } = entry.request.creation;
    const scope = { expectedStoreId, commandId: original };
    const active = () => !this.closed && this.storeId === expectedStoreId;
    let continuation = entry.continuation!;
    const continuationCommandId = continuation.commandId;
    if (row.code !== startupWorktreeContinuedLocally) {
      try {
        let request: Omit<StartCommandRequest, 'expectedStoreId' | 'commandId'> | undefined;
        if (!continuation.failure) {
          const prepared =
            continuation.prepared ?? worktreeJSON(await this.prepare(entry, continuationCommandId));
          if (!active()) return;
          if (!continuation.prepared) {
            continuation = { ...continuation, prepared };
            entry = { ...entry, continuation };
            this.save(entry);
          }
          await this.journal().prepareWorktree(sessionId, prepared);
          this.journal().releaseFirst(continuationCommandId);
          if (!active()) return;
          const { expectedStoreId: _store, commandId: _id, ...body } = prepared;
          request = body;
        }
        const result = await this.port({
          operation: 'continueInWorkspace',
          ...scope,
          continuationCommandId,
          request,
        });
        if (!active()) return;
        const confirmed = result.attempts.find((attempt) => originalAttempt(entry, attempt));
        if (confirmed) this.observe(confirmed);
        if (
          confirmed?.code !== startupWorktreeContinuedLocally ||
          confirmed.continuationCommandId !== continuationCommandId
        )
          return;
      } catch (error) {
        if (active() && !continuation.failure && definitive(error)) {
          this.save({ ...entry, continuation: { ...continuation, failure: errorCode(error) } });
        }
        return;
      }
    }
    let receipt: NativeConversationResult['input'];
    if (!continuation.failure) {
      const command = await this.journal().lookup(continuationCommandId);
      if (!active() || command.status === 'accepted') return;
      if (command.status === 'rejected')
        continuation = { ...continuation, failure: 'conversation_continue_explicit' };
      receipt = {
        sessionId,
        intent: { kind: 'run.start', expectedStoreId, commandId: continuationCommandId },
        phase: command.status === 'applied' ? 'applied' : 'rejected',
        command,
      };
    } else if (this.data().caller(continuationCommandId)) {
      this.data().finishCaller(continuationCommandId, 'rejected');
      this.data().clearCaller(continuationCommandId);
    }
    if (this.data().caller(original)) {
      this.data().finishCaller(original, 'rejected');
      this.data().clearCaller(original);
    }
    entry = { ...entry, continuation, settled: true, terminal: 'cancelled' };
    this.save(entry);
    this.publish(entry, receipt);
  }

  private async advance(id: string) {
    let entry: NativeWorktreeStart = this.records.get(id)!;
    const { request } = entry;
    const creation = request.creation;
    const scope = { expectedStoreId: creation.expectedStoreId, commandId: id };
    let row = this.observed.get(id);
    if (!row) {
      try {
        const known = await this.port({ operation: 'lookup', ...scope });
        row = known.attempts.find((attempt) => attempt.commandId === id);
        if (!row) {
          const result = await this.port({
            operation: 'reserve',
            ...scope,
            workspaceId: creation.workspaceId,
            sessionId: creation.sessionId,
            creationCommandId: creation.commandId,
            title: creation.title,
            content: request.intent.content,
            startBranch: request.worktree?.branch,
          });
          row = result.attempts.find((attempt) => attempt.commandId === id);
        }
      } catch (error) {
        if (!definitive(error)) return;
        if (this.closed) return;
        entry = {
          ...this.records.get(id)!,
          continuation: undefined,
          failure: errorCode(error),
          settled: true,
          terminal: 'failed',
          fileImportsReleased: true,
        };
        this.save(entry);
        this.publish(entry);
        return;
      }
      if (!row) return;
    }
    if (this.closed || this.storeId !== scope.expectedStoreId) return;
    if (!originalAttempt(entry, row)) throw new ClientError('conversation_original_unresolved');
    this.observe(row);
    entry = this.records.get(id)!;
    if (!this.results.get(id)?.creation) {
      this.consumeInitialPreparation(entry);
      this.publish(entry);
      this.notify();
    }
    if (
      (entry.cancel || entry.failure || entry.continuation) &&
      !entry.cancelSent &&
      (row.phase === 'reserved' ||
        row.phase === 'creating' ||
        (row.phase === 'accepted' && !entry.continuation))
    ) {
      await this.forwardStop(entry);
      if (this.closed || this.storeId !== scope.expectedStoreId) return;
      entry = this.records.get(id)!;
      row = this.observed.get(id) ?? row;
    }
    if (entry.continuation) {
      if (row.continuationCommandId === entry.continuation.commandId) {
        await this.advanceContinuation(entry, row);
        return;
      }
      if (row.phase === 'reserved' || row.phase === 'creating') return;
      // The worktree or an earlier stop already won the Store transaction.
      entry = { ...entry, continuation: undefined, cancelSent: undefined };
      this.save(entry);
    }
    if (row.phase === 'cancelled' || row.phase === 'failed') {
      if (pendingFileImports(entry)) {
        this.publish(entry);
        await this.releaseFileImports(entry);
        if (this.closed || this.storeId !== scope.expectedStoreId) return;
      }
      entry = {
        ...entry,
        settled: true,
        terminal: entry.failure ? 'failed' : row.phase,
        fileImportsReleased: true,
      };
      if (entry.prepared && this.data().caller(id)) {
        this.data().finishCaller(id, 'rejected');
        this.data().clearCaller(id);
      }
      this.save(entry);
      this.publish(entry);
      return;
    }
    if (row.phase === 'accepted') {
      const command = await this.journal().lookup(id);
      const input: NativeConversationResult['input'] = {
        sessionId: creation.sessionId,
        intent: { kind: 'run.start', ...scope },
        phase:
          command.status === 'applied'
            ? 'applied'
            : command.status === 'rejected'
              ? 'rejected'
              : 'accepted',
        command,
      };
      if (input.phase === 'applied' || input.phase === 'rejected') {
        if (input.phase === 'applied') this.consumeInitialPreparation(entry);
        entry = { ...entry, settled: true };
        this.save(entry);
      }
      this.publish(entry, input);
      return;
    }
    if (!entry.cancel && !entry.failure && !entry.continuation && row.phase === 'reserved') {
      try {
        const prepared = entry.prepared ?? worktreeJSON(await this.prepare(entry));
        if (this.closed) return;
        entry = { ...this.records.get(id)!, prepared };
        this.save(entry);
        if (!entry.cancel && !entry.continuation && !this.closed) {
          await this.journal().prepareWorktree(creation.sessionId, prepared);
          this.journal().releaseFirst(id);
          entry = this.records.get(id)!;
          if (!entry.cancel && !entry.continuation && !this.closed) {
            const { expectedStoreId: _storeId, commandId: _id, ...body } = prepared;
            const result = await this.port({ operation: 'submit', ...scope, request: body });
            for (const attempt of result.attempts) this.observe(attempt);
          }
        }
      } catch (error) {
        if (!this.closed && definitive(error)) {
          entry = this.records.get(id)!;
          if (!entry.cancel && !entry.continuation) {
            entry = { ...entry, failure: errorCode(error) };
            this.save(entry);
          }
        }
      }
    }
    this.publish(entry);
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    clearTimeout(this.timer);
    await this.polling;
    await Promise.allSettled(this.advancing.values());
  }
}
