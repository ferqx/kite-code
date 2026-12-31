import { createHash } from 'node:crypto';
import {
  type AgentClient,
  type BackgroundExecutionItem,
  ClientError,
  type Command,
  canonicalCallerCommandRequest,
  canonicalModelBody,
  type Execution,
  type Interaction,
  readOrdinaryCommandApplication,
  type SessionView,
  validateRequest,
} from '@kite-ai/client';
import {
  annotationReceiptRefs,
  type BrowserDraftDocument,
  browserDraftImagesMatch,
  browserDraftMatches,
  browserDraftProofText,
  composeBrowserDraft,
} from '../src/browser-annotation-content';
import { projectReferences, readContentReferences } from '../src/content-references';
import type {
  NativeCallerCommandRequest,
  NativeCallerIntent,
  NativeCallerMetadata,
  NativeCallerRecord,
  NativeDraft,
} from '../src/native-bridge';
import { recoverRejectedAttachments } from './pending-attachment-recovery';
import type { PrivateData } from './private-data';
export const callerCanonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(callerCanonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${callerCanonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  const json = JSON.stringify(value);
  if (json === undefined) throw Error('caller_storage_unavailable');
  return json;
};
export const callerTextDigest = (text: string) => createHash('sha256').update(text).digest('hex');
export const callerDigest = (value: unknown) => callerTextDigest(callerCanonical(value));
export function nativeDraftProof(draft: NativeDraft): NonNullable<NativeCallerIntent['draft']> {
  const refs = annotationReceiptRefs(draft);
  return {
    id: draft.id,
    revision: String(draft.revision),
    textDigest: callerTextDigest(browserDraftProofText(draft)),
    ...(refs.length && (draft.references?.length || draft.outputFiles?.length)
      ? { projectionDigest: callerTextDigest(composeBrowserDraft(draft)) }
      : {}),
    ...(refs.length
      ? { browserAnnotations: refs, promptTextDigest: callerTextDigest(draft.content) }
      : {}),
  };
}
/** Native DB9 adds public extension envelopes without broadening the shared five-command caller. */
export function canonicalNativeCallerRequest(request: NativeCallerCommandRequest): string {
  if (request.kind !== 'extension.invoke') return canonicalCallerCommandRequest(request);
  validateRequest('ExtensionCommandRequest', request);
  closed(request, [
    'kind',
    'expectedStoreId',
    'commandId',
    'extensionId',
    'actionId',
    'definitionVersion',
    'input',
  ]);
  const { expectedStoreId: _store, commandId: _command, ...body } = request;
  return canonicalModelBody(body);
}
export function callerTarget(
  scope: NativeCallerIntent['scope'],
  request: NativeCallerCommandRequest,
): NativeCallerIntent['target'] {
  switch (request.kind) {
    case 'run.start':
    case 'extension.invoke':
      return { kind: 'session', id: scope.sessionId };
    case 'input.steer':
      return {
        kind: 'run',
        id: request.targetRunId,
        contextSelectionId: request.contextSelectionId,
      };
    case 'input.follow_up':
      return {
        kind: 'after_run',
        id: request.afterRunId,
        contextSelectionId: request.contextSelectionId,
      };
    case 'command.cancel':
      return { kind: 'command', id: request.targetCommandId };
    case 'execution.cancel':
      return { kind: 'execution', id: request.executionId };
    default:
      throw Error('caller_storage_unavailable');
  }
}
function closed(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== keys.sort().join(',')
  )
    throw Error('caller_storage_unavailable');
}
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
export function validateCallerRecord(raw: unknown): NativeCallerRecord {
  closed(raw, ['intent', 'phase']);
  const item = raw.intent;
  const hasDraft = !!item && typeof item === 'object' && 'draft' in item;
  closed(item, [
    'scope',
    'subjectId',
    'request',
    'target',
    'bodyDigest',
    'requestDigest',
    ...(hasDraft ? ['draft'] : []),
    ...(item && typeof item === 'object' && 'queuedReferences' in item ? ['queuedReferences'] : []),
    ...(item && typeof item === 'object' && 'referenceSpan' in item ? ['referenceSpan'] : []),
  ]);
  if ('referenceSpan' in item) {
    const span = item.referenceSpan;
    if (
      !Array.isArray(span) ||
      span.length !== 2 ||
      !span.every(Number.isSafeInteger) ||
      span[0] < 0 ||
      span[1] <= span[0] ||
      typeof (item.request as { content?: unknown })?.content !== 'string' ||
      span[1] > (item.request as { content: string }).content.length
    )
      throw Error('caller_storage_unavailable');
  }
  if ('queuedReferences' in item) {
    const refs = readContentReferences(item.queuedReferences as NativeDraft['references']);
    const request = item.request as { content?: string; kind?: string };
    if (
      !refs.length ||
      (request?.kind !== 'input.follow_up' && request?.kind !== 'input.steer') ||
      typeof request.content !== 'string' ||
      !Array.isArray(item.referenceSpan) ||
      item.referenceSpan[1] !== request.content.length ||
      projectReferences(
        request.content.slice(0, Math.max(0, item.referenceSpan[0] - 2)),
        [],
        refs,
      ) !== request.content
    )
      throw Error('caller_storage_unavailable');
  }
  closed(item.scope, ['storeId', 'sessionId', 'workspaceId']);
  if (
    !Object.values(item.scope).every(id) ||
    typeof item.subjectId !== 'string' ||
    !item.subjectId ||
    item.subjectId.length > 256 ||
    !['submitting', 'unknown', 'accepted', 'applied', 'rejected'].includes(String(raw.phase))
  )
    throw Error('caller_storage_unavailable');
  const request = item.request as NativeCallerCommandRequest;
  const canonical = canonicalNativeCallerRequest(request);
  if (
    request.expectedStoreId !== item.scope.storeId ||
    item.bodyDigest !== callerDigest(request) ||
    item.requestDigest !== callerTextDigest(canonical) ||
    callerCanonical(item.target) !==
      callerCanonical(callerTarget(item.scope as NativeCallerIntent['scope'], request))
  )
    throw Error('caller_storage_unavailable');
  if (hasDraft) {
    if (request.kind === 'extension.invoke') throw Error('caller_storage_unavailable');
    const annotated =
      !!item.draft && typeof item.draft === 'object' && 'browserAnnotations' in item.draft;
    closed(item.draft, [
      'id',
      'revision',
      'textDigest',
      ...(annotated &&
      item.draft &&
      typeof item.draft === 'object' &&
      'projectionDigest' in item.draft
        ? ['projectionDigest']
        : []),
      ...(annotated ? ['browserAnnotations', 'promptTextDigest'] : []),
    ]);
    if (annotated) {
      if (
        !Array.isArray(item.draft.browserAnnotations) ||
        !item.draft.browserAnnotations.length ||
        item.draft.browserAnnotations.length > 4 ||
        typeof item.draft.promptTextDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(item.draft.promptTextDigest) ||
        !('content' in request) ||
        callerTextDigest(request.content) !== (item.draft.projectionDigest ?? item.draft.textDigest)
      )
        throw Error('caller_storage_unavailable');
      for (const ref of item.draft.browserAnnotations) {
        closed(ref, ['id', 'version', 'imageHash']);
        if (
          !id(ref.id) ||
          !Number.isSafeInteger(ref.version) ||
          Number(ref.version) < 1 ||
          typeof ref.imageHash !== 'string' ||
          !/^[a-f0-9]{64}$/.test(ref.imageHash)
        )
          throw Error('caller_storage_unavailable');
      }
      if (
        new Set(item.draft.browserAnnotations.map((ref) => ref.id)).size !==
        item.draft.browserAnnotations.length
      )
        throw Error('caller_storage_unavailable');
      const images = 'images' in request ? request.images : undefined;
      const refs = item.draft.browserAnnotations;
      if (
        !images ||
        images.length < refs.length ||
        refs.some(
          (ref, index) =>
            images[images.length - refs.length + index]?.reference.hash !== ref.imageHash,
        )
      )
        throw Error('caller_storage_unavailable');
    }
    if (
      typeof item.draft.id !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.draft.id) ||
      typeof item.draft.textDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.draft.textDigest) ||
      typeof item.draft.revision !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(item.draft.revision) ||
      BigInt(item.draft.revision) > 9223372036854775807n
    )
      throw Error('caller_storage_unavailable');
  }
  return structuredClone(raw) as NativeCallerRecord;
}
export function callerMetadata(row: NativeCallerRecord): NativeCallerMetadata {
  const { request, queuedReferences: _private, ...rest } = row.intent;
  return {
    ...rest,
    request: {
      kind: request.kind,
      commandId: request.commandId,
      expectedStoreId: request.expectedStoreId,
      ...(request.kind === 'extension.invoke'
        ? { extensionId: request.extensionId, actionId: request.actionId }
        : {}),
      ...(request.kind === 'input.steer' && request.queuedInputCommandId
        ? { queuedInputCommandId: request.queuedInputCommandId }
        : {}),
    },
    phase: row.phase === 'submitting' ? 'unknown' : row.phase,
  };
}
/** A pending approval identifies its exact undispatched tool, or existing cancellable Job. */
function pendingApprovalExecution(execution: Execution, card: Interaction) {
  const human = execution.authorization?.human;
  return (
    ((execution.kind === 'tool' &&
      execution.status === 'planned' &&
      execution.authorization?.dispatched !== true) ||
      (execution.kind === 'job' &&
        ['planned', 'dispatching', 'running'].includes(execution.status))) &&
    execution.cancelRequestedAt === null &&
    human?.state === 'pending' &&
    !human.accepted &&
    card.kind === 'approval' &&
    card.state === 'pending' &&
    card.executionId === execution.id &&
    card.sessionId === execution.sessionId &&
    card.originStoreId === execution.originStoreId &&
    card.runId === execution.runId &&
    card.definitionId === execution.definitionId &&
    card.definitionVersion === execution.definitionVersion &&
    card.id === human.interactionId &&
    card.revision === human.revision
  );
}

/** Node main owns durable requests. A persisted row grants no cold POST authority. */
export class NativeCallerJournal {
  private readonly first = new Map<
    string,
    {
      intent: NativeCallerIntent;
      verify?: () => void;
      approval?: { card: Interaction; verify: () => void };
      observedView?: Pick<SessionView, 'storeId' | 'session'>;
    }
  >();
  private readonly inflight = new Map<string, Promise<Command>>();
  // One result per retained rejected queue input. Clearing the caller removes its result.
  private readonly inputWithdrawals = new Map<string, boolean>();
  private readonly client: AgentClient;
  private readonly data: PrivateData;
  constructor(client: AgentClient, data: PrivateData) {
    this.client = client;
    this.data = data;
  }
  records() {
    return this.data.callers();
  }
  record(commandId: string) {
    return this.data.caller(commandId);
  }
  withdrawal(commandId: string) {
    return this.inputWithdrawals.get(commandId);
  }
  prepare(
    sessionId: string,
    raw: NativeCallerCommandRequest,
    draft?: NativeCallerIntent['draft'],
    beforePersist?: () => Promise<void>,
    observedView?: Pick<SessionView, 'storeId' | 'session'>,
    referenceSpan?: readonly [number, number],
    submission?: BrowserDraftDocument,
  ) {
    return this.prepareIntent(sessionId, raw, draft, {
      submission,
      beforePersist,
      observedView,
      referenceSpan,
    });
  }

  prepareWorktree(sessionId: string, raw: NativeCallerCommandRequest) {
    const original = this.data
      .worktreeStarts?.()
      .find(
        ({ request, continuation }) =>
          request.intent.commandId === raw.commandId || continuation?.commandId === raw.commandId,
      );
    const prepared =
      original?.continuation?.commandId === raw.commandId
        ? original.continuation.prepared
        : original?.prepared;
    if (
      !original ||
      !prepared ||
      original.request.creation.sessionId !== sessionId ||
      callerDigest(prepared) !== callerDigest(raw)
    )
      throw new ClientError('caller_intent_missing');
    return this.prepareIntent(sessionId, raw, nativeDraftProof(original.draft), {
      originalDraft: original.draft,
    });
  }
  /** Main supplies an authenticated original directory item; renderer cannot name a child Session. */
  async prepareBackgroundStop(
    item: BackgroundExecutionItem,
    commandId: string,
    verify?: () => void,
  ) {
    const storeId = this.client.serverInfo?.storeId,
      subjectId = this.client.serverInfo?.subjectId;
    const root = await this.client.getView(item.rootSession.id),
      source = await this.client.getCommand(item.execution.originCommandId);
    if (
      !storeId ||
      !subjectId ||
      item.execution.kind !== 'job' ||
      item.execution.originStoreId !== storeId ||
      item.execution.sessionId !== item.session.id ||
      root.storeId !== storeId ||
      root.session.id !== item.rootSession.id ||
      root.session.parentSessionId !== null ||
      root.session.deletedAt !== null ||
      root.session.workspaceId !== item.session.workspaceId ||
      item.session.rootSessionId !== root.session.id ||
      source.id !== item.execution.originCommandId ||
      source.sessionId !== item.session.id ||
      source.originStoreId !== storeId ||
      source.subjectId !== subjectId
    )
      throw Error('caller_scope_unavailable');
    return this.prepareIntent(
      item.session.id,
      {
        kind: 'execution.cancel',
        expectedStoreId: storeId,
        commandId,
        executionId: item.execution.id,
      },
      undefined,
      { backgroundRoot: root.session.id, beforePersist: verify, beforeDispatch: verify },
    );
  }
  /** Main supplies the displayed exact approval; the renderer cannot name a child Session. */
  async prepareApprovalStop(card: Interaction, commandId: string, verify: () => void) {
    const storeId = this.client.serverInfo?.storeId;
    const subjectId = this.client.serverInfo?.subjectId;
    if (!storeId || !subjectId || card.originStoreId !== storeId)
      throw Error('caller_scope_unavailable');
    const fresh = await this.client.getInteraction(card.presentationSessionId, card.id, {
      storeId,
      origin: 'current',
    });
    if (fresh.state !== 'pending' || callerCanonical(fresh) !== callerCanonical(card))
      throw Error('caller_scope_unavailable');
    verify();
    return this.prepareIntent(
      card.sessionId,
      {
        kind: 'execution.cancel',
        expectedStoreId: storeId,
        commandId,
        executionId: card.executionId,
      },
      undefined,
      {
        backgroundRoot: card.presentationSessionId,
        approval: { card: structuredClone(fresh), verify },
        beforePersist: verify,
      },
    );
  }
  private async prepareIntent(
    sessionId: string,
    raw: NativeCallerCommandRequest,
    draft?: NativeCallerIntent['draft'],
    {
      backgroundRoot,
      approval,
      submission,
      referenceSpan,
      beforePersist,
      beforeDispatch,
      originalDraft,
      observedView,
      editSignal,
    }: {
      backgroundRoot?: string;
      approval?: { card: Interaction; verify: () => void };
      submission?: BrowserDraftDocument;
      referenceSpan?: readonly [number, number];
      beforePersist?: () => Promise<void> | void;
      beforeDispatch?: () => void;
      originalDraft?: NativeDraft;
      observedView?: Pick<SessionView, 'storeId' | 'session'>;
      editSignal?: AbortSignal;
    } = {},
  ) {
    const canonical = canonicalNativeCallerRequest(raw),
      request = JSON.parse(JSON.stringify(raw)) as NativeCallerCommandRequest;
    const view = editSignal
        ? await this.client.getSessionState(sessionId, { signal: editSignal })
        : (observedView ??
          this.first.get(request.commandId)?.observedView ??
          (await this.client.getView(sessionId))),
      scope = {
        storeId: request.expectedStoreId,
        sessionId,
        workspaceId: view.session.workspaceId,
      };
    const subjectId = this.client.serverInfo?.subjectId;
    if (
      view.storeId !== scope.storeId ||
      view.session.id !== sessionId ||
      (view.session.parentSessionId !== null &&
        (request.kind !== 'execution.cancel' || view.session.rootSessionId !== backgroundRoot)) ||
      view.session.deletedAt !== null ||
      this.client.serverInfo?.storeId !== scope.storeId ||
      !subjectId
    )
      throw Error('caller_scope_unavailable');
    const existing = this.record(request.commandId);
    if (existing) {
      if (
        callerDigest(existing.intent.scope) !== callerDigest(scope) ||
        existing.intent.subjectId !== subjectId ||
        existing.intent.bodyDigest !== callerDigest(request) ||
        (draft && callerDigest(existing.intent.draft) !== callerDigest(draft))
      )
        throw Error('caller_intent_conflict');
      const pending = beforePersist?.();
      if (pending) await pending;
      return existing;
    }
    if (request.kind === 'input.steer' || request.kind === 'input.follow_up') {
      if (view.session.contextSelectionId !== request.contextSelectionId)
        throw Error('caller_scope_unavailable');
      const targetRunId = request.kind === 'input.steer' ? request.targetRunId : request.afterRunId;
      if (targetRunId !== null) {
        const run = await this.client.getRun(targetRunId);
        if (
          run.originStoreId !== scope.storeId ||
          run.sessionId !== sessionId ||
          run.id !== targetRunId
        )
          throw Error('caller_scope_unavailable');
      }
    }
    if (request.kind === 'command.cancel') {
      const command = await this.client.getCommand(request.targetCommandId);
      if (
        command.id !== request.targetCommandId ||
        command.sessionId !== sessionId ||
        command.originStoreId !== scope.storeId
      )
        throw Error('caller_scope_unavailable');
    }
    if (request.kind === 'execution.cancel') {
      const execution = await this.client.getExecution(request.executionId);
      if (
        execution.id !== request.executionId ||
        execution.sessionId !== sessionId ||
        execution.originStoreId !== scope.storeId ||
        !(approval
          ? pendingApprovalExecution(execution, approval.card)
          : execution.kind === 'job') ||
        !['planned', 'dispatching', 'running'].includes(execution.status)
      )
        throw Error('caller_scope_unavailable');
    }
    let queuedReferences: NativeDraft['references'];
    // Delivery owns the immutable click-time snapshot. Only attach a consumption
    // proof if a matching autosave exists, never consume a different revision.
    if (submission) {
      if (
        !('content' in request) ||
        !browserDraftMatches(submission, request.content) ||
        !browserDraftImagesMatch(submission, 'images' in request ? request.images : undefined)
      )
        throw Error('draft_content_mismatch');
      try {
        const saved = this.data.read({
          storeId: scope.storeId,
          workspaceId: scope.workspaceId,
          rootSessionId: sessionId,
        });
        if (
          browserDraftProofText(saved) === browserDraftProofText(submission) &&
          browserDraftMatches(saved, request.content)
        )
          draft = nativeDraftProof(saved);
      } catch {
        /* Draft storage is optional. The command journal below is still required. */
      }
    }
    let document = submission;
    if (draft && !submission) {
      const original = originalDraft ?? this.data.readId(draft.id);
      if (
        original.storeId !== scope.storeId ||
        original.workspaceId !== scope.workspaceId ||
        original.rootSessionId !== sessionId ||
        String(original.revision) !== draft.revision ||
        callerCanonical(nativeDraftProof(original)) !== callerCanonical(draft) ||
        !('content' in request) ||
        !browserDraftMatches(original, request.content) ||
        !browserDraftImagesMatch(original, 'images' in request ? request.images : undefined)
      )
        throw Error('caller_draft_unavailable');
      document = original;
    }
    if (document) {
      const original = document;
      if (
        (request.kind === 'input.follow_up' || request.kind === 'input.steer') &&
        referenceSpan &&
        original.references?.length &&
        !request.images?.length &&
        !request.files?.length &&
        !original.browserAnnotations?.length &&
        !original.outputFiles?.length
      )
        queuedReferences = original.references;
    }
    const pending = beforePersist?.();
    if (pending) await pending;
    // Two windows may still be presenting the same pending card. A different
    // command ID must not bypass the first unconfirmed stop for this execution.
    if (
      approval &&
      this.records().some(
        ({ intent, phase }) =>
          phase !== 'rejected' &&
          intent.subjectId === subjectId &&
          intent.scope.storeId === scope.storeId &&
          intent.scope.sessionId === sessionId &&
          intent.request.kind === 'execution.cancel' &&
          intent.request.executionId === approval.card.executionId,
      )
    )
      throw new ClientError('caller_submission_pending');
    const row = validateCallerRecord({
      intent: {
        scope,
        subjectId,
        request,
        target: callerTarget(scope, request),
        bodyDigest: callerDigest(request),
        requestDigest: callerTextDigest(canonical),
        ...(queuedReferences ? { queuedReferences } : {}),
        ...(referenceSpan ? { referenceSpan } : {}),
        ...(draft ? { draft } : {}),
      },
      phase: 'submitting',
    });
    const saved = this.data.beginCaller(row);
    if (saved.created)
      this.first.set(request.commandId, {
        intent: structuredClone(saved.value.intent),
        verify: beforeDispatch,
        approval,
        observedView,
      });
    return saved.value;
  }
  private original(commandId: string) {
    const row = this.record(commandId);
    if (!row) throw Error('caller_intent_missing');
    return row;
  }
  prepareMessageEdit(
    sessionId: string,
    request: Extract<NativeCallerCommandRequest, { kind: 'run.start' }>,
    verify: () => void,
    signal: AbortSignal,
    referenceSpan?: readonly [number, number],
  ) {
    return this.prepareIntent(sessionId, request, undefined, {
      referenceSpan,
      beforePersist: verify,
      beforeDispatch: verify,
      editSignal: signal,
    });
  }
  private async checked(row: NativeCallerRecord, command: Command, signal?: AbortSignal) {
    const i = row.intent,
      r = i.request;
    if (
      command.id !== r.commandId ||
      command.kind !== r.kind ||
      command.originStoreId !== i.scope.storeId ||
      command.sessionId !== i.scope.sessionId ||
      command.subjectId !== i.subjectId ||
      command.requestDigest !== i.requestDigest
    )
      throw Error('caller_receipt_unavailable');
    const view =
      signal && (command.status !== 'rejected' || (r.kind === 'run.start' && r.edit))
        ? await this.client.getSessionState(i.scope.sessionId, { signal })
        : await this.client.getView(i.scope.sessionId, { signal });
    if (
      view.storeId !== i.scope.storeId ||
      view.session.id !== i.scope.sessionId ||
      view.session.workspaceId !== i.scope.workspaceId
    )
      throw Error('caller_receipt_unavailable');
    if (command.status === 'needs_review') throw Error('caller_receipt_unavailable');
    if (r.kind === 'run.start' || r.kind === 'input.follow_up' || r.kind === 'input.steer') {
      const applied = await readOrdinaryCommandApplication(this.client, command, {
        ...(r.kind === 'input.steer' ? { targetRunId: r.targetRunId } : {}),
        ...(signal ? { signal } : {}),
      });
      if (command.status === 'applied' && !applied) throw Error('caller_receipt_unavailable');
    }
    if (command.status === 'applied') {
      const receipt = command.receipt;
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
        throw Error('caller_receipt_unavailable');
      if (r.kind === 'extension.invoke') {
        if (typeof receipt.executionId !== 'string') throw Error('caller_receipt_unavailable');
        const execution = await this.client.getExecution(receipt.executionId);
        if (
          execution.id !== receipt.executionId ||
          execution.originStoreId !== i.scope.storeId ||
          execution.sessionId !== i.scope.sessionId ||
          execution.runId !== null ||
          execution.parentExecutionId !== null ||
          execution.kind !== 'job' ||
          execution.definitionId !== `${r.extensionId}/${r.actionId}` ||
          execution.definitionVersion !== r.definitionVersion
        )
          throw Error('caller_receipt_unavailable');
        if (
          ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status) &&
          (receipt.status !== execution.status ||
            typeof receipt.preparingNextAttempt !== 'boolean' ||
            typeof receipt.finalizationDigest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(receipt.finalizationDigest) ||
            !/^[1-9][0-9]{0,18}$/.test(execution.resultRevision) ||
            BigInt(execution.resultRevision) > 9223372036854775807n)
        )
          throw Error('caller_receipt_unavailable');
        if (
          this.client.serverInfo?.storeId !== i.scope.storeId ||
          this.client.serverInfo.subjectId !== i.subjectId
        )
          throw Error('caller_receipt_unavailable');
      }
      if (
        (r.kind === 'command.cancel' &&
          (receipt.kind !== r.kind ||
            receipt.targetCommandId !== r.targetCommandId ||
            receipt.outcome !== 'cancel_requested')) ||
        (r.kind === 'execution.cancel' &&
          (receipt.kind !== r.kind ||
            receipt.executionId !== r.executionId ||
            receipt.outcome !== 'cancel_requested'))
      )
        throw Error('caller_receipt_unavailable');
      if (r.kind === 'input.steer' && receipt.contextSelectionId !== r.contextSelectionId)
        throw Error('caller_receipt_unavailable');
    }
    const queueRejection =
      command.status === 'rejected' && (r.kind === 'input.follow_up' || r.kind === 'input.steer');
    const withdrawn = queueRejection && (await this.verifyWithdrawal(command, i));
    const saved = this.data.finishCaller(r.commandId, command.status, withdrawn);
    if (queueRejection && saved.phase === 'rejected')
      this.inputWithdrawals.set(r.commandId, withdrawn);
    if (
      saved.phase === 'rejected' &&
      command.status === 'rejected' &&
      !withdrawn &&
      'messages' in view
    )
      await recoverRejectedAttachments(this.client, this.data, saved, command, view);
    return command;
  }
  private async verifyWithdrawal(command: Command, intent: NativeCallerIntent): Promise<boolean> {
    const original = command.receipt;
    if (
      !original ||
      typeof original !== 'object' ||
      Array.isArray(original) ||
      original.outcome !== 'withdrawn_before_apply'
    )
      return false;
    if (
      !id(original.withdrawCommandId) ||
      original.withdrawCommandId === command.id ||
      !Number.isSafeInteger(command.cancelRequestedAt)
    )
      throw new ClientError('caller_receipt_unavailable');
    const withdrawal = await this.client.getCommand(original.withdrawCommandId);
    const confirmed = withdrawal.receipt;
    if (
      withdrawal.id !== original.withdrawCommandId ||
      withdrawal.kind !== 'input.withdraw' ||
      withdrawal.status !== 'applied' ||
      withdrawal.originStoreId !== intent.scope.storeId ||
      withdrawal.sessionId !== intent.scope.sessionId ||
      withdrawal.subjectId !== intent.subjectId ||
      this.client.serverInfo?.storeId !== intent.scope.storeId ||
      this.client.serverInfo.subjectId !== intent.subjectId ||
      !confirmed ||
      typeof confirmed !== 'object' ||
      Array.isArray(confirmed) ||
      confirmed.outcome !== 'input_withdrawn' ||
      confirmed.targetCommandId !== command.id
    )
      throw new ClientError('caller_receipt_unavailable');
    return true;
  }
  async lookup(commandId: string, signal?: AbortSignal) {
    const pending = this.inflight.get(commandId);
    if (pending) return pending;
    if (this.first.has(commandId)) throw new ClientError('caller_submission_pending');
    const row = this.original(commandId);
    if (
      row.intent.request.kind === 'extension.invoke' &&
      (this.client.serverInfo?.storeId !== row.intent.scope.storeId ||
        this.client.serverInfo.subjectId !== row.intent.subjectId)
    )
      throw Error('caller_scope_unavailable');
    let readingOriginal = true;
    try {
      const command = await this.client.getCommand(commandId, { signal });
      readingOriginal = false;
      return await this.checked(row, command, signal);
    } catch (error) {
      // A durable pre-dispatch rejection can have no public command. A lost
      // lookup of the linked withdrawal leaves the original outcome unresolved.
      if (
        readingOriginal &&
        row.phase === 'rejected' &&
        ['input.follow_up', 'input.steer'].includes(row.intent.request.kind) &&
        error instanceof ClientError &&
        error.code === 'command_not_found' &&
        error.status === 404 &&
        this.client.serverInfo?.storeId === row.intent.scope.storeId &&
        this.client.serverInfo.subjectId === row.intent.subjectId &&
        this.inputWithdrawals.get(commandId) !== true
      )
        this.inputWithdrawals.set(commandId, false);
      if (row.phase !== 'rejected') this.data.finishCaller(commandId, 'unknown');
      throw error;
    }
  }
  submit(commandId: string, verify?: () => void, signal?: AbortSignal): Promise<Command> {
    const pending = this.inflight.get(commandId);
    if (pending) return pending;
    const row = this.original(commandId);
    const first = this.first.get(commandId);
    if (first?.verify && first.verify !== verify)
      throw new ClientError('caller_submission_pending');
    this.first.delete(commandId);
    if (!first) return this.lookup(commandId, signal);
    if (callerCanonical(first.intent) !== callerCanonical(row.intent))
      throw Error('caller_intent_conflict');
    const r = row.intent.request;
    const pendingRequest = (async () => {
      let responseReceived = false;
      let attempted = false;
      try {
        if (r.kind === 'execution.cancel') {
          const execution = await this.client.getExecution(r.executionId);
          if (
            execution.id !== r.executionId ||
            execution.originStoreId !== row.intent.scope.storeId ||
            execution.sessionId !== row.intent.scope.sessionId ||
            this.client.serverInfo?.storeId !== row.intent.scope.storeId ||
            this.client.serverInfo.subjectId !== row.intent.subjectId ||
            !(first.approval
              ? pendingApprovalExecution(execution, first.approval.card)
              : execution.kind === 'job') ||
            !['planned', 'dispatching', 'running'].includes(execution.status)
          )
            throw Error('caller_scope_unavailable');
          first.approval?.verify();
        }
        first.verify?.();
        // A failed read or stale approval above cannot have submitted this
        // request. Once the client call starts, only the original receipt counts.
        attempted = true;
        const command =
          r.kind === 'extension.invoke'
            ? await this.client.invokeExtension(row.intent.scope.sessionId, r)
            : r.kind === 'run.start'
              ? await this.client.startRun(row.intent.scope.sessionId, r, { signal })
              : r.kind === 'input.steer'
                ? await this.client.steer(row.intent.scope.sessionId, r)
                : r.kind === 'input.follow_up'
                  ? await this.client.followUp(row.intent.scope.sessionId, r)
                  : r.kind === 'command.cancel'
                    ? await this.client.cancelCommand(row.intent.scope.sessionId, r)
                    : await this.client.cancelExecution(row.intent.scope.sessionId, r);
        responseReceived = true;
        return await this.checked(row, command, signal);
      } catch (error) {
        const stoppedTarget =
          !responseReceived &&
          r.kind === 'input.steer' &&
          error instanceof ClientError &&
          (error.code === 'input_target_stopped' ||
            (r.queuedInputCommandId !== undefined &&
              [
                'input_not_found',
                'input_already_consumed',
                'input_target_changed',
                'input_queue_steer_compression_active',
                'context_selection_changed',
              ].includes(error.code))) &&
          error.status !== undefined &&
          error.status >= 400 &&
          error.status < 500;
        const rejectedEdit =
          !responseReceived &&
          r.kind === 'run.start' &&
          r.edit !== undefined &&
          error instanceof ClientError &&
          (error.status === 400 || error.status === 409) &&
          [
            'context_boundary_invalid',
            'message_edit_attachment_unavailable',
            'context_boundary_unpaired',
            'context_execution_unsettled',
            'context_selection_changed',
            'context_selection_too_complex',
            'invalid_input_request',
          ].includes(error.code);
        const saved = this.data.finishCaller(
          commandId,
          !attempted || stoppedTarget || rejectedEdit ? 'rejected' : 'unknown',
        );
        if (stoppedTarget && saved.phase === 'rejected' && !this.inputWithdrawals.has(commandId))
          this.inputWithdrawals.set(commandId, false);
        throw error;
      } finally {
        this.inflight.delete(commandId);
      }
    })();
    this.inflight.set(commandId, pendingRequest);
    return pendingRequest;
  }
  /** A prepared row never grants a later observation permission to perform its first POST. */
  releaseFirst(commandId: string) {
    this.first.delete(commandId);
  }
  rejectUndispatched(commandId: string, verify?: () => void) {
    if (this.first.get(commandId)?.verify !== verify) return false;
    if (!this.first.delete(commandId)) return false;
    const rejected = this.data.finishCaller(commandId, 'rejected');
    if (['input.follow_up', 'input.steer'].includes(rejected.intent.request.kind))
      this.inputWithdrawals.set(commandId, false);
    return true;
  }
  clear(commandId: string) {
    this.first.delete(commandId);
    if (this.record(commandId)?.intent.request.kind === 'extension.invoke')
      return this.clearExtension(commandId);
    const cleared = this.data.clearCaller(commandId);
    this.inputWithdrawals.delete(commandId);
    return cleared;
  }
  private async clearExtension(commandId: string) {
    const command = await this.lookup(commandId);
    if (command.status === 'rejected') {
      this.data.clearCaller(commandId);
      return;
    }
    const receipt = command.receipt;
    if (
      !receipt ||
      typeof receipt !== 'object' ||
      Array.isArray(receipt) ||
      command.status !== 'applied' ||
      receipt.preparingNextAttempt !== false ||
      !['succeeded', 'failed', 'cancelled'].includes(String(receipt.status))
    )
      throw Error('caller_clear_unconfirmed');
    this.data.clearCaller(commandId);
  }
}
