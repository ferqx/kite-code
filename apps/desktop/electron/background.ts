import { createHash } from 'node:crypto';
import {
  type AgentClient,
  type BackgroundExecutionItem,
  ClientError,
  type Command,
  type ConversationWindow,
  type Message,
} from '@kite-ai/client';
import {
  type NativeBackgroundChild,
  type NativeBackgroundChildChunk,
  type NativeBackgroundChildOpen,
  type NativeBackgroundPage,
  type NativeChildTarget,
  nativeBackgroundPageBytes,
  nativeChildInlineWireLimit,
  nativeChildSteeringEnvelope,
  nativeChildSteeringSource,
} from '../src/background-bridge';
import type { NativeFileChangeDetail } from '../src/file-changes-bridge';
import type { NativeJobOutputScope } from '../src/job-output-bridge';
import { recentConversationWindowRows } from '../src/native-bridge';
import { readNativeHistoryChangeBatch } from '../src/native-history-pages';
import type { NativeOpeningOutputs } from '../src/output-files-bridge';
import {
  childPresentationExecutions,
  type NativeToolMessageFact,
  nativeExecutionWindowLimit,
  nativeRunFact,
  nativeToolExecution,
  nativeToolMessagePageBytes,
  presentableRun,
} from '../src/tool-messages-bridge';
import { nativeChildModel } from './child-model';
import { ChildReplyPreviews } from './child-reply-preview';
import {
  nativeConversationOpening,
  nativeConversationWindow,
  verifyNativeConversationWindow,
} from './conversation-window';
import {
  nativeFileOperationMetadata,
  nativeFileReceiptDetail,
  nativeFileReceiptFacts,
} from './file-changes';
import { NativeInputImageReads } from './input-image-reads';
import { NativeJobOutputReads } from './job-output-reads';
import { NativeModelOutputReads } from './model-output-reads';
import { mergeNativeModelRetryHistory, readNativeModelRetryHistory } from './model-retry-history';
import {
  nativeLiveShellInputFact,
  nativeToolMessageEligible,
  nativeToolMessageFact,
} from './tool-message-fact';

type Scope = {
  generation: number;
  storeId: string;
  subjectId: string;
  rootSessionId?: string;
  viewSelection?: number;
  historyEpoch?: number;
};

export type { Scope as NativeBackgroundScope };

type Directory = {
  readId: string;
  scope: Scope;
  abort: AbortController;
  offset: number;
  items?: BackgroundExecutionItem[];
  observationId: number;
};
type DetailRead = {
  readId: string;
  scope: Scope;
  abort: AbortController;
  independentChild?: true;
  observationId: number;
  bytes?: Uint8Array;
  offset: number;
};
type Detail = DetailRead & { item: BackgroundExecutionItem };
type ChildWindows = {
  key: string;
  pages: ConversationWindow[];
};
type ChildReceipt = {
  lease: Pick<Detail, 'scope' | 'item' | 'observationId' | 'independentChild'>;
  childId: string;
  selection: string;
  messageId: string;
  seq: string;
  hash: string;
  revision?: string;
} & ({ kind: 'file' | 'text' | 'image' } | { kind: 'model'; message: Message });
const childHistoryReaders = 8;
const decimal = (value: string) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new ClientError('background_identity_mismatch');
  return BigInt(value);
};

/** Exact command ID written by builtin Task for input admitted to the child Run. */
export function nativeAgentSteeringInputId(
  storeId: string,
  sessionId: string,
  executionId: string,
) {
  const digest = createHash('sha256')
    .update(JSON.stringify({ executionId, extensionId: 'builtin.task', sessionId, storeId }))
    .digest('hex');
  return `agent-control-${digest}-input`;
}

/** Immutable lineage, separate from mutable lifecycle and current child Session Run. */
export function backgroundIdentity(item: BackgroundExecutionItem) {
  const e = item.execution;
  return JSON.stringify([
    item.seq,
    e.id,
    e.originStoreId,
    e.sessionId,
    e.runId,
    e.originCommandId,
    e.rootSessionId,
    e.rootWorkCommandId,
    e.rootWorkSeq,
    e.parentExecutionId,
    e.cancelWithParent,
    e.childSessionId,
    e.definitionId,
    e.definitionVersion,
    item.session.id,
    item.session.parentSessionId,
    item.session.rootSessionId,
    item.session.workspaceId,
    item.rootSession.id,
    item.rootSession.parentSessionId,
    item.rootSession.workspaceId,
    item.childSession?.id ?? null,
    item.childSession?.parentSessionId ?? null,
    item.childSession?.rootSessionId ?? null,
    item.childSession?.workspaceId ?? null,
    item.childRun?.id ?? null,
    item.childRun?.originCommandId ?? null,
  ]);
}

/** Keep command completeness independent of the snapshot transport's byte chunks. */
function completeShellCommand(
  fact: NativeToolMessageFact,
  nextFact: (offset: number) => NativeToolMessageFact | undefined,
  remainingBytes: number,
) {
  const input = fact.shellInput;
  if (input?.command === undefined) return 0;
  let command = input.command;
  let encodedBytes = Buffer.byteLength(JSON.stringify(command));
  let nextOffset = input.commandNextOffset;
  while (nextOffset != null && encodedBytes <= remainingBytes) {
    const next = nextFact(nextOffset)?.shellInput;
    if (!next?.command || next.commandOffset !== nextOffset)
      throw new ClientError('tool_message_command_offset_invalid');
    command += next.command;
    encodedBytes += Buffer.byteLength(JSON.stringify(next.command)) - 2;
    nextOffset = next.commandNextOffset;
  }
  if (nextOffset == null && encodedBytes <= remainingBytes) {
    fact.shellInput = { ...input, command, commandOffset: 0, commandNextOffset: null };
    return encodedBytes;
  }
  // An original target preview is display only, without a partial command/copy action.
  fact.shellInput = {
    operation: input.operation,
    ...(input.shellId ? { shellId: input.shellId } : {}),
  };
  return 0;
}

/** Each Main-owned scope has its own complete authenticated observation and detail readers. */
export class NativeBackground {
  private directory: Directory | undefined;
  private knownSessions: { scope: Scope; ids: Set<string> } | undefined;
  private observed:
    | { id: number; scope: Scope; items: Map<string, BackgroundExecutionItem> }
    | undefined;
  // Only exact child reads can use the prior directory for admission during refresh
  // and renderer handoff. Controls require the current observation.
  private previousChildObservation: NativeBackground['observed'];
  private observation = 0;
  private readonly outputs = new Map<string, Detail>();
  private readonly shellCommands = new Map<string, AbortController>();
  private readonly children = new Map<string, DetailRead>();
  private childWindows: ChildWindows | undefined;
  readonly childPreviews = new ChildReplyPreviews();
  private childBinding?: Pick<Detail, 'scope' | 'item'>;
  private readonly childReceipts = new Map<string, ChildReceipt>();
  private readonly childTextReads = new Set<AbortController>();
  private childModel: { lease: Detail; reader: NativeModelOutputReads } | undefined;
  private readonly childImageReads = new Map<
    string,
    { lease: Detail; reader?: NativeInputImageReads }
  >();
  private readonly childFileReads = new Map<string, Detail>();
  private readonly output: NativeJobOutputReads;
  private readonly client: AgentClient;
  private readonly current: () => Scope | undefined;
  private readonly currentChild: () => Scope | undefined;
  private readonly openingOutputs?: (
    window: ConversationWindow,
    item: BackgroundExecutionItem,
  ) => NativeOpeningOutputs | undefined;
  private readonly cancellation: {
    prepare(
      item: BackgroundExecutionItem,
      commandId: string,
      verify?: () => void,
    ): Promise<unknown>;
    submit(commandId: string, verify?: () => void): Promise<Command>;
    retire?(commandId: string, verify: () => void): void;
  };
  constructor(
    client: AgentClient,
    current: () => Scope | undefined,
    cancellation: NativeBackground['cancellation'],
    openingOutputs?: NativeBackground['openingOutputs'],
    currentChild = current,
  ) {
    this.client = client;
    this.current = current;
    this.currentChild = currentChild;
    this.cancellation = cancellation;
    this.openingOutputs = openingOutputs;
    this.output = new NativeJobOutputReads(client, (executionId, readId) => {
      const lease = this.outputs.get(readId);
      if (!lease || lease.item.execution.id !== executionId || !this.valid(lease)) return;
      return this.outputScope(lease);
    });
  }
  private valid(lease: Pick<DetailRead, 'scope' | 'abort' | 'independentChild'>) {
    const now = (lease.independentChild ? this.currentChild() : undefined) ?? this.current();
    return (
      !lease.abort.signal.aborted &&
      !!now &&
      Object.keys(lease.scope).every(
        (key) => now[key as keyof Scope] === lease.scope[key as keyof Scope],
      )
    );
  }
  private check(lease: Pick<DetailRead, 'scope' | 'abort' | 'independentChild'>) {
    if (!this.valid(lease)) throw new ClientError('background_observation_changed');
  }
  private scope(independentChild = false) {
    const scope = (independentChild ? this.currentChild() : undefined) ?? this.current();
    if (!scope) throw new ClientError('background_unavailable');
    return { ...scope };
  }
  async open(readId: string): Promise<NativeBackgroundPage> {
    if (this.directory) throw new ClientError('background_read_busy');
    this.previousChildObservation = this.observed?.scope.rootSessionId ? this.observed : undefined;
    this.observed = undefined;
    const lease: Directory = {
      readId,
      scope: this.scope(),
      abort: new AbortController(),
      offset: 0,
      observationId: ++this.observation,
    };
    this.directory = lease;
    try {
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const directory = await this.client.listAllBackgroundExecutions({
        signal: lease.abort.signal,
        rootSessionId: lease.scope.rootSessionId,
        ...(lease.scope.rootSessionId
          ? { includeSourceTool: true, projection: 'environment' }
          : {}),
      });
      this.check(lease);
      if (
        lease.scope.rootSessionId &&
        directory.some((item) => item.rootSession.id !== lease.scope.rootSessionId)
      )
        throw new ClientError('background_identity_mismatch');
      if (this.directory !== lease) throw new ClientError('background_observation_changed');
      const items = directory;
      lease.items = items;
      this.observed = {
        id: lease.observationId,
        scope: { ...lease.scope },
        items: new Map(items.map((item) => [item.execution.id, structuredClone(item)])),
      };
      this.knownSessions = {
        scope: { ...lease.scope },
        ids: new Set(
          items.flatMap((item) => [
            item.rootSession.id,
            item.session.id,
            ...(item.childSession ? [item.childSession.id] : []),
          ]),
        ),
      };
      return this.page(lease);
    } catch (error) {
      this.previousChildObservation = undefined;
      this.close(readId);
      throw error;
    }
  }
  next(readId: string) {
    const lease = this.directory;
    if (!lease || lease.readId !== readId || !lease.items)
      throw new ClientError('background_read_missing');
    if (lease.offset >= lease.items.length) throw new ClientError('background_read_complete');
    return this.page(lease);
  }
  private page(lease: Directory): NativeBackgroundPage {
    this.check(lease);
    const all = lease.items!,
      offset = lease.offset;
    let count = Math.min(200, all.length - offset);
    for (;;) {
      const page: NativeBackgroundPage = {
        kind: 'background.page',
        viewGeneration: lease.scope.generation,
        storeId: lease.scope.storeId,
        readId: lease.readId,
        observationId: lease.observationId,
        ...(lease.scope.rootSessionId
          ? { rootSessionId: lease.scope.rootSessionId, viewSelection: lease.scope.viewSelection }
          : {}),
        startIndex: offset,
        nextIndex: offset + count,
        total: all.length,
        complete: offset + count === all.length,
        entries: all.slice(offset, offset + count),
      };
      if (Buffer.byteLength(JSON.stringify(page)) <= nativeBackgroundPageBytes) {
        lease.offset = page.nextIndex;
        return page;
      }
      if (count <= 1) throw new ClientError('background_page_too_large');
      count = Math.max(1, Math.floor(count / 2));
    }
  }
  close(readId: string) {
    if (this.directory?.readId !== readId) return;
    if (!this.directory.items || this.directory.offset !== this.directory.items.length)
      this.previousChildObservation = undefined;
    this.directory.abort.abort();
    this.directory = undefined;
    // A completed directory's observation remains usable until refresh/reset.
  }
  /** Invalidation routing only. This retained index never grants read or stop admission. */
  includesSession(sessionId: string): boolean {
    const known = this.knownSessions;
    const scope = this.currentChild() ?? this.current();
    return !!(
      known &&
      scope &&
      Object.keys(known.scope).every(
        (key) => known.scope[key as keyof Scope] === scope[key as keyof Scope],
      ) &&
      known.ids.has(sessionId)
    );
  }
  /** A provisional opening hint from the root's verified directory. */
  private childOpeningHint(scope: Scope, target: NativeChildTarget, executionId: string) {
    for (const observation of [this.observed, this.previousChildObservation]) {
      if (
        !observation ||
        !Object.keys(scope).every(
          (key) => observation.scope[key as keyof Scope] === scope[key as keyof Scope],
        )
      )
        continue;
      const item = observation.items.get(executionId);
      if (item?.childSession?.id === target.childSessionId) return item;
    }
    return undefined;
  }
  private target(observationId: number, executionId: string, childRead = false): Detail {
    const scope = this.scope();
    if (
      this.previousChildObservation &&
      Object.keys(scope).some(
        (key) =>
          this.previousChildObservation!.scope[key as keyof Scope] !== scope[key as keyof Scope],
      )
    )
      this.previousChildObservation = undefined;
    const observed =
        this.observed?.id === observationId
          ? this.observed
          : childRead && this.previousChildObservation?.id === observationId
            ? this.previousChildObservation
            : undefined,
      item = observed?.items.get(executionId);
    if (
      !observed ||
      observed.id !== observationId ||
      !item ||
      Object.keys(scope).some(
        (key) => observed.scope[key as keyof Scope] !== scope[key as keyof Scope],
      )
    )
      throw new ClientError('background_observation_changed');
    return {
      readId: '',
      scope,
      abort: new AbortController(),
      item: structuredClone(item),
      observationId,
      offset: 0,
    };
  }
  private async readExact(lease: DetailRead, executionId: string, windowPreview = false) {
    this.check(lease);
    const signal = lease.abort.signal;
    const verify = this.client.verifyConnection({ signal });
    const read = () =>
      this.client.listBackgroundExecutions(
        {
          storeId: lease.scope.storeId,
          executionId,
          limit: 1,
          ...(lease.scope.rootSessionId
            ? { rootSessionId: lease.scope.rootSessionId, includeSourceTool: true }
            : {}),
        },
        { signal },
      );
    // Both checks must pass before an authenticated window can be read. The
    // passive projection can overlap the same connection's identity check.
    const page = windowPreview
      ? (await Promise.all([read(), verify]))[0]
      : await verify.then(() => {
          this.check(lease);
          return read();
        });
    this.check(lease);
    const item = page.items[0];
    if (
      page.items.length !== 1 ||
      !item ||
      item.execution.id !== executionId ||
      (lease.scope.rootSessionId && item.rootSession.id !== lease.scope.rootSessionId)
    )
      throw new ClientError('background_identity_mismatch');
    return item;
  }
  private async fresh(lease: Detail, control = false) {
    const item = await this.readExact(lease, lease.item.execution.id);
    if (backgroundIdentity(item) !== backgroundIdentity(lease.item))
      throw new ClientError('background_identity_mismatch');
    if (
      control &&
      (this.observed?.id !== lease.observationId ||
        item.execution.originStoreId !== lease.scope.storeId ||
        !['planned', 'dispatching', 'running'].includes(item.execution.status) ||
        item.execution.cancelRequested ||
        item.execution.cancelRequestedAt !== null ||
        item.execution.ownerGeneration !== lease.item.execution.ownerGeneration ||
        item.execution.attempt !== lease.item.execution.attempt ||
        item.execution.resultRevision !== lease.item.execution.resultRevision)
    )
      throw new ClientError('background_stop_unavailable');
    return item;
  }
  private async freshChild(lease: Detail) {
    const item = await this.readExact(lease, lease.item.execution.id);
    const original = backgroundIdentity(lease.item);
    if (backgroundIdentity(item) === original) return item;
    const run = item.childRun;
    // The first Run can be attached while an already observed carrier starts.
    // Only passive detail reads may advance from no Run to that exact Run.
    if (
      !lease.item.childRun &&
      run?.sessionId === item.childSession?.id &&
      run?.originCommandId === `child-start-${item.execution.id}` &&
      run.originStoreId === item.execution.originStoreId &&
      run.rootWorkCommandId === item.execution.rootWorkCommandId &&
      run.rootWorkSeq === item.execution.rootWorkSeq &&
      backgroundIdentity({ ...item, childRun: null }) === original
    )
      return item;
    throw new ClientError('background_identity_mismatch');
  }
  async stop(
    observationId: number,
    executionId: string,
    commandId: string,
    authorize?: () => void,
  ) {
    const lease = this.target(observationId, executionId);
    const verify =
      authorize &&
      (() => {
        this.check(lease);
        if (this.observed?.id !== lease.observationId)
          throw new ClientError('background_observation_changed');
        authorize();
      });
    try {
      verify?.();
      const fresh = await this.fresh(lease, true);
      verify?.();
      await this.cancellation.prepare(fresh, commandId, verify);
      await this.fresh(lease, true);
      verify?.();
      return await this.cancellation.submit(commandId, verify);
    } finally {
      lease.abort.abort();
      if (verify) this.cancellation.retire?.(commandId, verify);
    }
  }
  private outputScope(lease: Detail): NativeJobOutputScope {
    return {
      generation: lease.scope.generation,
      viewSelection: lease.observationId,
      historyEpoch: lease.scope.historyEpoch ?? 0,
      storeId: lease.scope.storeId,
      originStoreId: lease.item.execution.originStoreId,
      sessionId: lease.item.session.id,
      workspaceId: lease.item.session.workspaceId,
      executionId: lease.item.execution.id,
    };
  }
  private async shellOutputCommand(lease: Detail, item: BackgroundExecutionItem) {
    const { execution, sourceTool } = item;
    if (
      !lease.scope.rootSessionId ||
      execution.definitionId !== 'shell.command' ||
      execution.definitionVersion !== '1' ||
      !sourceTool ||
      sourceTool.id !== execution.parentExecutionId ||
      sourceTool.definitionVersion !== '1' ||
      !['shell.launch', 'shell.execute'].includes(sourceTool.definitionId)
    )
      return;
    const source = await this.client.getExecution(sourceTool.id, { signal: lease.abort.signal });
    this.check(lease);
    if (
      source.id !== sourceTool.id ||
      source.kind !== 'tool' ||
      source.definitionId !== sourceTool.definitionId ||
      source.definitionVersion !== sourceTool.definitionVersion ||
      source.sessionId !== execution.sessionId ||
      source.originStoreId !== execution.originStoreId ||
      source.rootWorkCommandId !== execution.rootWorkCommandId ||
      source.rootWorkSeq !== execution.rootWorkSeq
    )
      return;
    const input = source.toolInput;
    const command =
      input && typeof input === 'object' && !Array.isArray(input) ? input.command : undefined;
    return typeof command === 'string' && command.length > 0 && command.length <= 262144
      ? command
      : undefined;
  }
  async shellCommand(input: {
    observationId: number;
    executionId: string;
    readId: string;
    label?: true;
  }) {
    if (this.shellCommands.has(input.readId)) throw new ClientError('background_read_busy');
    const lease = this.target(input.observationId, input.executionId);
    if (!lease.scope.rootSessionId) throw new ClientError('background_output_unavailable');
    this.shellCommands.set(input.readId, lease.abort);
    const timer = setTimeout(() => lease.abort.abort(), 3200);
    try {
      const item = await this.fresh(lease);
      const original = await this.shellOutputCommand(lease, item);
      const command =
        input.label && original && original.length > 8192
          ? `${original.slice(0, 8191).replace(/[\uD800-\uDBFF]$/u, '')}…`
          : original;
      return {
        kind: 'background.shellCommand' as const,
        observationId: input.observationId,
        executionId: input.executionId,
        ...(command === undefined ? {} : { command }),
      };
    } finally {
      clearTimeout(timer);
      lease.abort.abort();
      if (this.shellCommands.get(input.readId) === lease.abort)
        this.shellCommands.delete(input.readId);
    }
  }
  closeShellCommand(readId: string) {
    this.shellCommands.get(readId)?.abort();
    this.shellCommands.delete(readId);
  }
  async outputOpen(input: {
    observationId: number;
    executionId: string;
    readId: string;
    knownUpperSeq?: string;
  }) {
    if (this.outputs.has(input.readId)) throw new ClientError('background_read_busy');
    const lease = this.target(input.observationId, input.executionId);
    lease.readId = input.readId;
    this.outputs.set(lease.readId, lease);
    try {
      await this.fresh(lease);
      const result = await this.output.open({
        readId: lease.readId,
        executionId: input.executionId,
        viewSelection: input.observationId,
        historyEpoch: lease.scope.historyEpoch ?? 0,
        knownUpperSeq: lease.scope.rootSessionId ? input.knownUpperSeq : undefined,
      });
      await this.fresh(lease);
      return result;
    } catch (error) {
      this.outputClose(lease.readId);
      throw error;
    }
  }
  async outputNext(readId: string) {
    const lease = this.outputs.get(readId);
    if (!lease) throw new ClientError('background_read_missing');
    try {
      await this.fresh(lease);
      const result = await this.output.next(readId);
      await this.fresh(lease);
      return result;
    } catch (error) {
      this.outputClose(readId);
      throw error;
    }
  }
  outputClose(readId: string) {
    this.output.close(readId);
    this.outputs.get(readId)?.abort.abort();
    this.outputs.delete(readId);
  }
  private childReceiptHandle(entry: ChildReceipt) {
    const handle = createHash('sha256')
      .update(
        JSON.stringify([
          entry.kind,
          entry.lease.scope,
          entry.lease.item.execution.id,
          entry.childId,
          entry.selection,
          entry.messageId,
          entry.seq,
          entry.hash,
          entry.revision,
        ]),
      )
      .digest('hex');
    this.childReceipts.delete(handle);
    this.childReceipts.set(handle, entry);
    while (this.childReceipts.size > 8192)
      this.childReceipts.delete(this.childReceipts.keys().next().value!);
    return handle;
  }
  async childOpen(input: {
    observationId?: number;
    target?: NativeChildTarget;
    executionId: string;
    readId: string;
    cursor?: { afterSeq: string; contextSelectionId: string };
    changes?: { afterCursor: string; contextSelectionId: string };
    preview?: true;
    earlier?: { beforeSeq: string; upperSeq: string; contextSelectionId: string };
    deferredBodies?: true;
  }): Promise<NativeBackgroundChildOpen> {
    if (this.children.has(input.readId)) throw new ClientError('background_read_busy');
    const { changes, target } = input;
    const observed =
      input.observationId === undefined
        ? undefined
        : this.target(input.observationId, input.executionId, true);
    const independentChild = !!target && (input.preview === true || !!changes);
    const scope = observed?.scope ?? this.scope(independentChild);
    if (
      !observed &&
      (!target ||
        scope.rootSessionId !== target.rootSessionId ||
        scope.viewSelection !== target.viewSelection)
    )
      throw new ClientError('background_observation_changed');
    const open: DetailRead = {
      readId: input.readId,
      scope,
      ...(independentChild ? { independentChild: true } : {}),
      abort: observed?.abort ?? new AbortController(),
      observationId: observed?.observationId ?? ++this.observation,
      offset: 0,
    };
    this.children.set(open.readId, open);
    try {
      const lightweight = this.client.serverInfo?.capabilities.includes('session_state');
      const canReadChanges =
        lightweight && this.client.serverInfo?.capabilities.includes('message_changes');
      if (changes && (!scope.rootSessionId || !canReadChanges || input.cursor || input.preview))
        throw new ClientError('background_child_unavailable');
      const canReadWindow =
        scope.rootSessionId &&
        !changes &&
        this.client.serverInfo?.capabilities.includes('conversation_window') === true;
      if (input.earlier && (!input.preview || !canReadWindow))
        throw new ClientError('background_child_unavailable');
      const deferredBodies =
        !!scope.rootSessionId &&
        input.deferredBodies === true &&
        this.client.serverInfo?.capabilities.includes('model_outputs') === true;
      const passive = (input.preview === true && canReadWindow) || !!changes;
      const preview = input.preview === true;
      const latestWindow =
        preview &&
        !input.earlier &&
        canReadWindow &&
        this.client.serverInfo?.capabilities.includes('conversation_window_latest') === true;
      const opening =
        latestWindow && target && !observed
          ? this.childOpeningHint(scope, target, input.executionId)
          : undefined;
      const hintSession = opening?.childSession;
      // Submit the narrowly scoped SQLite read alongside exact-carrier revalidation.
      // Its result is provisional until the fresh carrier confirms the same child and context.
      const openingRead =
        opening && hintSession
          ? this.client
              .readConversationWindow(
                hintSession.id,
                {
                  storeId: scope.storeId,
                  contextSelectionId: hintSession.contextSelectionId,
                  childDispatchId: input.executionId,
                  parentSessionId: opening.session.id,
                  ...nativeConversationOpening(this.client),
                },
                { signal: open.abort.signal },
              )
              .catch(() => undefined)
          : undefined;
      const binding = independentChild && changes ? this.childBinding : undefined;
      const boundChildId = target?.childSessionId ?? observed?.item.childSession?.id;
      // A cursor read can reuse the admitted carrier for this target. The live
      // child State and the message page still prove visibility, ancestry and watermarks.
      const boundItem =
        binding &&
        binding.item.execution.id === input.executionId &&
        binding.item.childSession?.id === boundChildId &&
        this.valid({ scope: binding.scope, abort: open.abort, independentChild: true })
          ? binding.item
          : undefined;
      const item = observed
        ? passive
          ? observed.item
          : await this.freshChild(observed)
        : (boundItem ?? (await this.readExact(open, input.executionId, passive)));
      const lease: Detail = { ...open, item };
      const childId = item.execution.childSessionId;
      if (!childId || !item.childSession || (target && childId !== target.childSessionId))
        throw new ClientError('background_child_unavailable');
      if (preview && (!lease.scope.rootSessionId || !lightweight || input.cursor))
        throw new ClientError('background_child_unavailable');
      const signal = lease.abort.signal,
        parents: Awaited<ReturnType<AgentClient['getExecution']>>[] = [],
        seen = new Set<string>([item.execution.id]);
      // The passive preview uses the exact, authorized directory binding. Full
      // detail also verifies the parent executions used by its control facts.
      let parentId = preview || changes ? null : item.execution.parentExecutionId;
      while (parentId) {
        if (seen.has(parentId)) throw new ClientError('background_child_binding_changed');
        seen.add(parentId);
        const parent = await this.client.getExecution(parentId, { signal });
        this.check(lease);
        if (
          parent.id !== parentId ||
          parent.sessionId !== item.session.id ||
          parent.originStoreId !== item.execution.originStoreId
        )
          throw new ClientError('background_child_binding_changed');
        parents.push(parent);
        parentId = parent.parentExecutionId ?? null;
      }
      const view =
        preview && (!canReadWindow || input.earlier || latestWindow)
          ? undefined
          : await (lightweight
              ? this.client.getSessionState(childId, {
                  signal,
                  ...(changes && boundItem ? { committedChild: true } : {}),
                })
              : this.client.getView(childId, { signal, includeMessages: false }));
      const session = view?.session ?? item.childSession;
      const valid = (candidate: typeof session) =>
        candidate.id === childId &&
        candidate.parentSessionId === item.session.id &&
        candidate.rootSessionId === item.rootSession.id &&
        candidate.workspaceId === item.session.workspaceId &&
        candidate.deletedAt === null;
      if (!valid(session) || (view && view.storeId !== lease.scope.storeId))
        throw new ClientError('background_child_binding_changed');
      if (input.earlier && input.earlier.contextSelectionId !== session.contextSelectionId)
        throw new ClientError('background_child_binding_changed');
      if (
        changes &&
        (item.execution.originStoreId !== scope.storeId ||
          session.contextSelectionId !== changes.contextSelectionId)
      )
        throw new ClientError('cursor_expired');
      let upperSeq = input.earlier?.upperSeq ?? session.nextSeq;
      const messages: NativeBackgroundChild['messages'] = [],
        modelOutputs: NativeBackgroundChild['modelOutputs'] = [],
        ids = new Set<string>();
      const baseSeq =
        input.cursor &&
        lease.scope.rootSessionId &&
        input.cursor.contextSelectionId === session.contextSelectionId &&
        decimal(input.cursor.afterSeq) <= decimal(upperSeq)
          ? input.cursor.afterSeq
          : '0';
      const readWindow = async (beforeSeq?: string, minimumCursor = view?.snapshotCursor) => {
        const window = await this.client.readConversationWindow(
          childId,
          {
            storeId: lease.scope.storeId,
            contextSelectionId: session.contextSelectionId,
            ...(!latestWindow ? { upperSeq } : {}),
            childDispatchId: item.execution.id,
            parentSessionId: item.session.id,
            ...(beforeSeq ? { beforeSeq } : nativeConversationOpening(this.client)),
          },
          { signal },
        );
        this.check(lease);
        return verifyNativeConversationWindow(window, session, lease.scope.storeId, minimumCursor);
      };
      const cacheKey = (water: string) =>
        JSON.stringify([scope, childId, item.execution.id, session.contextSelectionId, water]);
      const chainKey = canReadWindow && deferredBodies ? cacheKey(upperSeq) : undefined;
      const chain =
        chainKey !== undefined && this.childWindows?.key === chainKey
          ? this.childWindows
          : undefined;
      const first = chain?.pages[0];
      // Reuse a contiguous chain only at the same or newer snapshot than this read's authorization view.
      const reuse =
        !preview &&
        baseSeq === '0' &&
        first &&
        chain?.pages.at(-1)?.nextBeforeSeq === null &&
        BigInt(first.snapshotCursor) >= BigInt(view?.snapshotCursor ?? '0')
          ? chain.pages
          : undefined;
      if (!preview && chain) this.childWindows = undefined;
      const prefetched =
        openingRead &&
        hintSession?.id === childId &&
        hintSession.contextSelectionId === session.contextSelectionId &&
        opening?.session.id === item.session.id
          ? await openingRead
          : undefined;
      this.check(lease);
      const window =
        canReadWindow && baseSeq === '0'
          ? (reuse?.[0] ??
            (prefetched
              ? verifyNativeConversationWindow(prefetched, session, scope.storeId)
              : await readWindow(input.earlier?.beforeSeq)))
          : undefined;
      if (latestWindow && window) upperSeq = window.highWaterSeq;
      if (preview && window && chainKey) {
        if (!input.earlier) this.childWindows = { key: cacheKey(upperSeq), pages: [window] };
        else if (chain && this.childWindows === chain) {
          const last = chain.pages.at(-1)!;
          if (
            last.nextBeforeSeq !== input.earlier.beforeSeq ||
            chain.pages.length >= 16 ||
            BigInt(window.snapshotCursor) < BigInt(last.snapshotCursor)
          )
            this.childWindows = undefined;
          else chain.pages.push(window);
        }
      }
      const openingInputs = preview ? window?.openingInputs : undefined;
      const readOutput = async (message: Message) => {
        if (!message.outputBody) throw new ClientError('background_child_history_mismatch');
        const sourceSession = message.originMessage?.sessionId ?? childId,
          runId = message.originMessage ? message.originMessage.runId : message.runId;
        if (message.originMessage) {
          const source = await this.client.getExecution(message.outputBody.executionId, {
            signal,
          });
          this.check(lease);
          if (
            source.id !== message.outputBody.executionId ||
            source.kind !== 'model' ||
            source.sessionId !== sourceSession ||
            source.runId !== runId ||
            source.originStoreId !== message.originMessage.storeId
          )
            throw new ClientError('background_child_binding_changed');
        }
        const snapshot = await this.client.getModelOutput(
          sourceSession,
          message.outputBody.executionId,
          { expectedStoreId: lease.scope.storeId, signal },
        );
        this.check(lease);
        // A live prefix can advance between the journal row and authenticated body read.
        // Keep fixed-log consumers strict; the selected environment may publish that newer
        // verified prefix under the same original Model identity.
        if (
          lease.scope.rootSessionId &&
          !message.outputBody.complete &&
          snapshot.storeId === lease.scope.storeId &&
          snapshot.sessionId === sourceSession &&
          snapshot.executionId === message.outputBody.executionId &&
          snapshot.runId === runId &&
          snapshot.rootSessionId === item.rootSession.id &&
          decimal(snapshot.contentBytes) >= decimal(message.outputBody.contentBytes) &&
          decimal(snapshot.reasoningBytes) >= decimal(message.outputBody.reasoningBytes)
        ) {
          message.outputBody = {
            ...message.outputBody,
            complete: snapshot.output.complete,
            contentBytes: snapshot.contentBytes,
            reasoningBytes: snapshot.reasoningBytes,
            toolCallCount: snapshot.output.toolCalls.length,
          };
          message.content = snapshot.output.content.slice(0, 4096);
        }
        if (
          snapshot.storeId !== lease.scope.storeId ||
          snapshot.sessionId !== sourceSession ||
          snapshot.executionId !== message.outputBody.executionId ||
          snapshot.runId !== runId ||
          snapshot.rootSessionId !== item.rootSession.id ||
          snapshot.output.complete !== message.outputBody.complete ||
          snapshot.contentBytes !== message.outputBody.contentBytes ||
          snapshot.reasoningBytes !== message.outputBody.reasoningBytes ||
          snapshot.output.toolCalls.length !== message.outputBody.toolCallCount
        )
          throw new ClientError('background_child_history_mismatch');
        return { messageId: message.id, snapshot };
      };
      const readOutputs = async (page: Message[]) => {
        if (deferredBodies) return;
        const readable = page.filter(
          (message) =>
            message.outputBody &&
            message.outputBody.readAvailability !== 'unsupported' &&
            message.contentFormat !== 'unsupported',
        );
        for (let offset = 0; offset < readable.length; offset += childHistoryReaders)
          modelOutputs.push(
            ...(await Promise.all(
              readable.slice(offset, offset + childHistoryReaders).map(readOutput),
            )),
          );
      };
      const changePage = changes
        ? await this.readChildChanges(
            lease,
            childId,
            upperSeq,
            changes.afterCursor,
            view!.snapshotCursor,
          )
        : undefined;
      let afterSeq = baseSeq;
      const receiptRuns = new Map<string, NonNullable<typeof window>['runs'][number]>();
      const windowExecutions = new Map<
        string,
        NonNullable<typeof window>['tools'][number]['execution']
      >();
      if (changePage) {
        messages.push(...changePage.messages);
        await readOutputs(messages);
      } else if (preview) {
        const recent = window
          ? window.messages.slice().reverse()
          : await this.client.listMessages(childId, {
              signal,
              upperSeq,
              limit: recentConversationWindowRows,
              newestFirst: true,
              previews: true,
            });
        this.check(lease);
        let previous = decimal(upperSeq) + 1n;
        for (const message of recent) {
          const seq = decimal(message.seq);
          if (message.sessionId !== childId || seq >= previous || ids.has(message.id))
            throw new ClientError('background_child_history_mismatch');
          previous = seq;
          ids.add(message.id);
        }
        messages.push(
          ...recent
            .slice()
            .reverse()
            .filter(
              (message) =>
                window !== undefined ||
                message.role !== 'assistant' ||
                !message.outputBody?.complete ||
                decimal(message.outputBody.contentBytes) <=
                  BigInt(Buffer.byteLength(message.content)),
            ),
        );
        if (
          !input.earlier &&
          !openingInputs?.length &&
          !messages.some(
            (message) =>
              (message.role === 'user' || message.role === 'assistant') && message.content.trim(),
          )
        ) {
          // A tool-only tail or an abbreviated saved reply cannot anchor the completed layout.
          // Keep its original assignment readable while the trace is verified.
          const opening = await this.client.listMessages(childId, {
            signal,
            afterSeq: '0',
            upperSeq,
            limit: 8,
            previews: true,
          });
          this.check(lease);
          const assignment = opening.find(
            (message) => message.role === 'user' && message.content.trim(),
          );
          if (
            assignment &&
            assignment.sessionId === childId &&
            !ids.has(assignment.id) &&
            decimal(assignment.seq) > 0n &&
            decimal(assignment.seq) < decimal(messages[0]?.seq ?? upperSeq) &&
            decimal(assignment.seq) <= decimal(upperSeq)
          )
            messages.unshift(assignment);
        }
      } else if (window) {
        const pages = reuse ?? [window];
        let current = window;
        while (!reuse && current.nextBeforeSeq !== null) {
          current = await readWindow(current.nextBeforeSeq, current.snapshotCursor);
          pages.push(current);
        }
        for (const page of pages.reverse()) {
          for (const message of page.messages) {
            if (ids.has(message.id)) throw new ClientError('background_child_history_mismatch');
            ids.add(message.id);
            messages.push(message);
          }
          for (const run of page.runs) receiptRuns.set(run.id, run);
          for (const { execution, deferred } of page.tools)
            if (!deferred) windowExecutions.set(execution.id, execution);
        }
        await readOutputs(messages);
      } else {
        for (;;) {
          this.check(lease);
          const page = await this.client.listMessages(childId, {
            signal,
            afterSeq,
            upperSeq,
            limit: 200,
            ...(lease.scope.rootSessionId &&
            this.client.serverInfo?.capabilities.includes('session_state') &&
            this.client.serverInfo.capabilities.includes('message_changes')
              ? { previews: true }
              : {}),
          });
          this.check(lease);
          for (const message of page) {
            if (
              message.sessionId !== childId ||
              decimal(message.seq) <= decimal(afterSeq) ||
              decimal(message.seq) > decimal(upperSeq) ||
              ids.has(message.id)
            )
              throw new ClientError('background_child_history_mismatch');
            messages.push(message);
            ids.add(message.id);
            afterSeq = message.seq;
          }
          await readOutputs(page);
          if (page.length < 200) break;
        }
      }
      const final =
        changes && view
          ? view
          : preview && window
            ? { ...window, executions: [] }
            : await (preview
                ? this.client.getSessionState(childId, { signal })
                : this.client.getView(childId, { signal, includeMessages: false }));
      this.check(lease);
      if (
        final.storeId !== lease.scope.storeId ||
        !valid(final.session) ||
        final.session.contextSelectionId !== session.contextSelectionId ||
        decimal(final.session.nextSeq) < decimal(upperSeq)
      )
        throw new ClientError('background_child_binding_changed');
      const childReceipt = (message: Message, kind: 'text' | 'image', hash: string) => ({
        messageId: message.id,
        handle: this.childReceiptHandle({
          lease: {
            scope: lease.scope,
            item,
            observationId: lease.observationId,
            ...(kind === 'text' ? { independentChild: lease.independentChild } : {}),
          },
          childId,
          selection: session.contextSelectionId,
          messageId: message.id,
          seq: message.seq,
          hash,
          kind,
        }),
      });
      const childImage = (message: Message) =>
        childReceipt(
          message,
          'image',
          createHash('sha256').update(JSON.stringify(message)).digest('hex'),
        );
      const steeringSource = (
        message: Message,
        run: NonNullable<typeof window>['runs'][number] | undefined,
      ) => {
        const id = nativeChildSteeringSource(message);
        const carrier = run?.carrierExecutionId;
        if (
          !id ||
          !carrier ||
          run.sessionId !== childId ||
          run.originStoreId !== lease.scope.storeId ||
          run.originCommandId !== `child-start-${carrier}`
        )
          return undefined;
        const body = nativeChildSteeringEnvelope(message.content, carrier, item.session.id);
        const exact = body
          ? id ===
            nativeAgentSteeringInputId(lease.scope.storeId, item.session.id, body.sourceExecutionId)
          : message.deferredText &&
            message.content.startsWith(
              `{"carrierExecutionId":${JSON.stringify(carrier)},"content":"`,
            );
        return exact ? { messageId: message.id, dispatchId: carrier } : undefined;
      };
      let presentation: NativeBackgroundChild['presentation'];
      if (!changePage) {
        for (const run of final.runs)
          if (!preview || presentableRun(run, scope.storeId, childId)) receiptRuns.set(run.id, run);
      }
      if (changePage) {
        presentation = {
          runs: final.runs
            .filter((run) => presentableRun(run, scope.storeId, childId))
            .map(nativeRunFact),
          tools: [],
          executions: [],
        };
      } else if (preview && window) {
        const rows = [...(openingInputs ?? []), ...messages];
        const steering = rows.flatMap((message) => {
          const source = steeringSource(message, receiptRuns.get(message.runId ?? ''));
          return source ? [source] : [];
        });
        presentation = {
          ...nativeConversationWindow(window),
          window: true,
          textHandles: rows.flatMap((message) =>
            message.deferredText
              ? [childReceipt(message, 'text', message.deferredText.sha256)]
              : [],
          ),
          ...(deferredBodies
            ? {
                imageHandles: rows
                  .filter(
                    ({ role, status, images }) =>
                      role === 'user' && status === 'complete' && images?.length,
                  )
                  .map(childImage),
                ...(steering.length ? { steering } : {}),
              }
            : {}),
          openingOutputs: this.openingOutputs?.(window, item),
        };
      } else if (preview) {
        const executions = final.executions.filter(
          (execution) =>
            execution.kind === 'tool' &&
            execution.sessionId === childId &&
            execution.originStoreId === lease.scope.storeId &&
            execution.runId !== null &&
            receiptRuns.has(execution.runId),
        );
        const byId = new Map(executions.map((execution) => [execution.id, execution]));
        const tools: NativeToolMessageFact[] = [];
        let bytes = 0;
        for (let index = messages.length - 1; index >= 0; index--) {
          const message = messages[index]!;
          if (!nativeToolMessageEligible(message) || message.originMessage) continue;
          const execution = byId.get(message.sourceIds[0]);
          if (!execution || execution.runId !== message.runId) continue;
          const fact = nativeToolMessageFact({
            execution,
            run: receiptRuns.get(execution.runId!),
            message,
            messages,
            sessionId: childId,
          });
          if (!fact) continue;
          // A partially read command never becomes complete display evidence.
          if (fact.shellInput?.commandNextOffset != null)
            fact.shellInput = {
              operation: fact.shellInput.operation,
              shellId: fact.shellInput.shellId,
            };
          const size = Buffer.byteLength(JSON.stringify(fact));
          if (bytes + size > 64 * 1024) continue;
          bytes += size;
          tools.push(fact);
        }
        presentation = {
          runs: [...receiptRuns.values()].map(nativeRunFact),
          tools,
          executions: executions
            .filter((execution) => receiptRuns.get(execution.runId!)?.isActive)
            .map((execution) => nativeToolExecution(execution, receiptRuns.get(execution.runId!))),
        };
      }
      if (lease.scope.rootSessionId && !preview && !changePage) {
        const runs = new Map(
          [...receiptRuns.values()]
            .filter((run) => presentableRun(run, lease.scope.storeId, childId))
            .map((run) => [run.id, nativeRunFact(run)]),
        );
        const tools: NonNullable<NativeBackgroundChild['presentation']>['tools'] = [];
        const fileTargets: NonNullable<
          NonNullable<NativeBackgroundChild['presentation']>['fileTargets']
        > = [];
        const textHandles = messages.flatMap((message) =>
          message.deferredText ? [childReceipt(message, 'text', message.deferredText.sha256)] : [],
        );
        const imageHandles: { messageId: string; handle: string }[] = [];
        const steering: NonNullable<
          NonNullable<NativeBackgroundChild['presentation']>['steering']
        > = [];
        const imageHandle = (message: Message) => imageHandles.push(childImage(message));
        let commandBytes = 0;
        let unavailable: true | undefined;
        try {
          const viewExecutions = new Map(windowExecutions);
          for (const execution of final.executions) viewExecutions.set(execution.id, execution);
          const runIds = new Set(
            messages.flatMap((message) =>
              !message.originMessage && message.runId && !runs.has(message.runId)
                ? [message.runId]
                : [],
            ),
          );
          const ids = [...runIds];
          // An older dispatch can fall outside both the view and the loaded message suffix.
          const original = item.childRun?.id;
          if (original && !runs.has(original) && !runIds.has(original)) ids.push(original);
          for (let offset = 0; offset < ids.length; offset += childHistoryReaders) {
            const batch = ids.slice(offset, offset + childHistoryReaders);
            const results = await Promise.allSettled(
              batch.map((id) => receiptRuns.get(id) ?? this.client.getRun(id, { signal })),
            );
            this.check(lease);
            for (const [index, result] of results.entries()) {
              if (result.status === 'rejected') {
                if (!runIds.has(batch[index]!)) continue;
                throw result.reason;
              }
              const run = result.value;
              if (run.id !== batch[index] || run.sessionId !== childId)
                throw new ClientError('background_child_history_mismatch');
              if (presentableRun(run, lease.scope.storeId, childId)) {
                if (runIds.has(run.id)) runs.set(run.id, nativeRunFact(run));
                receiptRuns.set(run.id, run);
              }
            }
          }
          for (let i = 0; i < messages.length; i += childHistoryReaders) {
            const batch = messages.slice(i, i + childHistoryReaders);
            const executions = await Promise.allSettled(
              batch.map((message) =>
                nativeToolMessageEligible(message)
                  ? (viewExecutions.get(message.sourceIds[0]) ??
                    this.client.getExecution(message.sourceIds[0], { signal }))
                  : undefined,
              ),
            );
            this.check(lease);
            for (const [index, message] of batch.entries()) {
              const source = steeringSource(message, receiptRuns.get(message.runId ?? ''));
              if (source) steering.push(source);
              if (
                message.role === 'user' &&
                message.status === 'complete' &&
                message.images?.length
              )
                imageHandle(message);
              if (!nativeToolMessageEligible(message)) continue;
              const result = executions[index]!;
              if (result.status === 'rejected') throw result.reason;
              const execution = result.value!;
              this.check(lease);
              const fact = nativeToolMessageFact({
                execution,
                run: receiptRuns.get(execution.runId ?? ''),
                message,
                messages,
                sessionId: childId,
              });
              if (fact) {
                commandBytes += completeShellCommand(
                  fact,
                  (commandOffset) =>
                    nativeToolMessageFact({
                      execution,
                      run: receiptRuns.get(execution.runId ?? ''),
                      message,
                      messages,
                      sessionId: childId,
                      commandOffset,
                    }),
                  nativeToolMessagePageBytes - commandBytes,
                );
                tools.push(fact);
                if (fact.images?.length) imageHandle(message);
                if (
                  fact.status === 'succeeded' &&
                  !message.originMessage &&
                  ['files.read', 'files.edit', 'files.write'].includes(execution.definitionId)
                ) {
                  const hash = createHash('sha256')
                    .update(JSON.stringify(execution.result))
                    .digest('hex');
                  const changeId = this.childReceiptHandle({
                    lease: {
                      scope: lease.scope,
                      item: lease.item,
                      observationId: lease.observationId,
                    },
                    childId,
                    selection: session.contextSelectionId,
                    messageId: message.id,
                    seq: message.seq,
                    hash,
                    revision: execution.resultRevision,
                    kind: 'file',
                  });
                  const metadata = nativeFileOperationMetadata(message.id, changeId, execution);
                  if (metadata) fileTargets.push(metadata);
                }
              }
            }
          }
        } catch (cause) {
          this.check(lease);
          if (
            cause instanceof ClientError &&
            ['background_child_history_mismatch', 'tool_message_identity_mismatch'].includes(
              cause.code,
            )
          )
            throw cause;
          // Optional presentation failure must not hide the independently verified transcript.
          unavailable = true;
        }
        const liveTools: NonNullable<NativeBackgroundChild['presentation']>['tools'] = [];
        const receipts = new Set(
          messages
            .filter(
              (message) =>
                message.role === 'tool' &&
                message.status === 'complete' &&
                message.sourceIds?.length === 1 &&
                (!message.originMessage || message.originMessage.storeId === lease.scope.storeId),
            )
            .map((message) =>
              JSON.stringify([
                message.sourceIds![0],
                message.originMessage ? message.originMessage.runId : message.runId,
              ]),
            ),
        );
        for (const execution of final.executions) {
          if (
            execution.kind !== 'tool' ||
            execution.sessionId !== childId ||
            execution.originStoreId !== lease.scope.storeId ||
            !execution.runId ||
            !runs.get(execution.runId)?.isActive ||
            receipts.has(JSON.stringify([execution.id, execution.runId]))
          )
            continue;
          const fact = nativeLiveShellInputFact(execution);
          if (!fact) continue;
          commandBytes += completeShellCommand(
            fact,
            (offset) => nativeLiveShellInputFact(execution, offset),
            nativeToolMessagePageBytes - commandBytes,
          );
          liveTools.push(fact);
        }
        const compression = 'compressionProgress' in final ? final.compressionProgress : undefined;
        const compressing = compression && runs.get(compression.runId);
        const modelHistory =
          final.executions.length >= nativeExecutionWindowLimit &&
          this.client.serverInfo?.capabilities.includes('trajectory')
            ? await readNativeModelRetryHistory(
                this.client,
                {
                  storeId: lease.scope.storeId,
                  sessionId: childId,
                  workspaceId: final.session.workspaceId,
                },
                signal,
              ).catch(() => undefined)
            : undefined;
        this.check(lease);
        presentation = {
          ...(unavailable ? { unavailable } : {}),
          ...(compressing?.isActive && compression?.originStoreId === compressing.originStoreId
            ? { compressionProgress: compression }
            : {}),
          runs: [...runs.values()],
          tools,
          fileTargets,
          textHandles,
          imageHandles,
          ...(steering.length ? { steering } : {}),
          liveTools,
          executions: [
            ...mergeNativeModelRetryHistory(
              modelHistory?.executions ?? [],
              childPresentationExecutions(final.executions, lease.scope.storeId, childId, runs).map(
                (execution) => ({
                  ...nativeToolExecution(execution, receiptRuns.get(execution.runId ?? '')),
                  parentExecutionId: execution.parentExecutionId ?? null,
                }),
              ),
            ),
          ],
        };
      }
      if (deferredBodies && presentation) {
        presentation.modelHandles = messages.flatMap((message) => {
          const body = message.outputBody;
          const runId = message.originMessage ? message.originMessage.runId : message.runId;
          if (
            !body ||
            !runId ||
            message.role !== 'assistant' ||
            body.readAvailability === 'unsupported' ||
            message.contentFormat === 'unsupported'
          )
            return [];
          return [
            {
              messageId: message.id,
              handle: this.childReceiptHandle({
                lease: {
                  scope: lease.scope,
                  item,
                  observationId: lease.observationId,
                  independentChild: lease.independentChild,
                },
                childId,
                selection: session.contextSelectionId,
                messageId: message.id,
                seq: message.seq,
                hash: createHash('sha256').update(JSON.stringify(message)).digest('hex'),
                kind: 'model',
                message,
              }),
            },
          ];
        });
      }
      for (const original of parents) {
        const fresh = await this.client.getExecution(original.id, { signal });
        this.check(lease);
        if (
          fresh.id !== original.id ||
          fresh.originStoreId !== original.originStoreId ||
          fresh.sessionId !== original.sessionId ||
          fresh.parentExecutionId !== original.parentExecutionId ||
          fresh.childSessionId !== original.childSessionId
        )
          throw new ClientError('background_child_binding_changed');
      }
      const confirmed = (preview && window) || changePage ? item : await this.freshChild(lease);
      if (presentation && !changePage)
        presentation.dispatchModel = nativeChildModel(confirmed, receiptRuns);
      if (
        preview &&
        (confirmed.childSession?.contextSelectionId !== session.contextSelectionId ||
          confirmed.childSession.deletedAt !== null)
      )
        throw new ClientError('background_child_binding_changed');
      const controlRuns = final.runs.filter(
        (run) =>
          run.carrierExecutionId === item.execution.id &&
          run.originStoreId === item.execution.originStoreId &&
          run.sessionId === childId &&
          run.rootWorkCommandId === item.execution.rootWorkCommandId &&
          run.rootWorkSeq === item.execution.rootWorkSeq,
      );
      const controlIds = new Set(controlRuns.map((run) => run.id));
      const body: NativeBackgroundChild = {
        ...(preview ? { preview: true, beforeSeq: window?.nextBeforeSeq } : {}),
        ...(presentation ? { presentation } : {}),
        ...(!preview && !changePage
          ? {
              control: {
                runs: controlRuns.map(
                  ({
                    id,
                    sessionId,
                    originStoreId,
                    originCommandId,
                    carrierExecutionId,
                    rootWorkCommandId,
                    rootWorkSeq,
                    isActive,
                  }) => ({
                    id,
                    sessionId,
                    originStoreId,
                    originCommandId,
                    carrierExecutionId,
                    rootWorkCommandId,
                    rootWorkSeq,
                    isActive,
                  }),
                ),
                executions: final.executions
                  .filter(
                    (execution) =>
                      execution.runId !== null &&
                      controlIds.has(execution.runId) &&
                      execution.originStoreId === item.execution.originStoreId &&
                      execution.sessionId === childId &&
                      execution.rootWorkCommandId === item.execution.rootWorkCommandId &&
                      execution.rootWorkSeq === item.execution.rootWorkSeq,
                  )
                  .map(
                    ({
                      id,
                      sessionId,
                      originStoreId,
                      runId,
                      rootWorkCommandId,
                      rootWorkSeq,
                      authorization,
                      status,
                      cancelRequestedAt,
                    }) => ({
                      id,
                      sessionId,
                      originStoreId,
                      runId,
                      rootWorkCommandId,
                      rootWorkSeq,
                      authorization,
                      status,
                      cancelRequestedAt,
                    }),
                  ),
              },
            }
          : {}),
        item: confirmed,
        session: window?.session ?? session,
        upperSeq,
        historyCursor:
          changePage?.nextCursor ??
          (canReadChanges
            ? (((input.deferredBodies || latestWindow) && preview
                ? window?.snapshotCursor
                : undefined) ?? view?.snapshotCursor)
            : undefined),
        ...(changePage && changes
          ? {
              changes: {
                afterCursor: changes.afterCursor,
                upperCursor: changePage.upperCursor,
                removedIds: changePage.removedIds,
              },
            }
          : {}),
        ...(input.cursor ? { afterSeq: baseSeq } : {}),
        messages,
        ...(openingInputs?.length ? { openingInputs } : {}),
        modelOutputs,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      this.check(lease);
      if (!input.earlier && scope.rootSessionId) this.childPreviews.observe(scope, body);
      if (target && !changes) this.childBinding = { scope, item: confirmed };
      const known = this.knownSessions;
      if (!known || !this.valid({ ...lease, scope: known.scope }))
        this.knownSessions = { scope: lease.scope, ids: new Set([childId]) };
      else known.ids.add(childId);
      const inline = !!target && passive && bytes.length <= nativeChildInlineWireLimit;
      if (!inline) open.bytes = bytes;
      return {
        kind: 'background.child.opened',
        viewGeneration: lease.scope.generation,
        storeId: lease.scope.storeId,
        readId: lease.readId,
        observationId: lease.observationId,
        executionId: item.execution.id,
        ...(lease.scope.rootSessionId
          ? { rootSessionId: lease.scope.rootSessionId, viewSelection: lease.scope.viewSelection }
          : {}),
        childSessionId: childId,
        childRunId: confirmed.childRun?.id ?? null,
        wireBytes: String(bytes.length),
        wireHash: createHash('sha256').update(bytes).digest('hex'),
        ...(inline ? { inlineWire: bytes.buffer } : {}),
      };
    } catch (error) {
      this.childClose(input.readId);
      throw error;
    }
  }
  private async readChildChanges(
    lease: Detail,
    childId: string,
    upperSeq: string,
    afterCursor: string,
    upperCursor: string | undefined,
  ) {
    if (upperCursor === undefined || decimal(afterCursor) > decimal(upperCursor))
      throw new ClientError('cursor_expired');
    if (afterCursor === upperCursor)
      return { messages: [], removedIds: [], nextCursor: afterCursor, upperCursor };
    const batch = await readNativeHistoryChangeBatch({
      sessionId: childId,
      afterCursor,
      upperCursor,
      upperSeq,
      readPage: async (afterSeq, highWaterSeq) => {
        const page = await this.client.listMessageChanges(
          childId,
          {
            storeId: lease.scope.storeId,
            afterCursor,
            upperCursor,
            upperSeq: highWaterSeq,
            afterSeq,
            previews: 'true',
            limit: 96,
          },
          { signal: lease.abort.signal, committedChild: true },
        );
        this.check(lease);
        return { ...page, changes: page };
      },
    });
    if (!batch) throw new ClientError('background_child_history_mismatch');
    return {
      messages: [...batch.updates.values()],
      removedIds: [...batch.removed],
      nextCursor: batch.nextCursor,
      upperCursor,
    };
  }
  childRead(input: { readId: string; offset: number; limit: number }): NativeBackgroundChildChunk {
    const lease = this.children.get(input.readId);
    if (!lease?.bytes) throw new ClientError('background_read_missing');
    this.check(lease);
    if (
      !Number.isSafeInteger(input.offset) ||
      input.offset !== lease.offset ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 65536
    )
      throw new ClientError('background_offset_invalid');
    const offset = lease.offset,
      end = Math.min(lease.bytes.length, offset + input.limit);
    lease.offset = end;
    return {
      kind: 'background.child.chunk',
      readId: lease.readId,
      offset,
      nextOffset: end,
      eof: end === lease.bytes.length,
      data: Buffer.from(lease.bytes.subarray(offset, end)).toString('base64'),
    };
  }
  childClose(readId: string) {
    const lease = this.children.get(readId);
    lease?.abort.abort();
    if (lease) lease.bytes = undefined;
    this.children.delete(readId);
  }
  async childFile(
    changeId: string,
    readId: string,
    offset = 0,
    view: 'diff' | 'snapshot' = 'diff',
  ): Promise<NativeFileChangeDetail> {
    const entry = this.childReceipts.get(changeId);
    if (entry?.kind !== 'file' || this.childFileReads.has(readId) || this.childFileReads.size >= 32)
      throw new ClientError('background_child_file_unavailable');
    const lease = { ...entry.lease, offset: 0, readId, abort: new AbortController() };
    this.childFileReads.set(readId, lease);
    const signal = lease.abort.signal;
    const original = async () => {
      await this.fresh(lease);
      await this.checkChildReceiptView(lease, entry);
      const [message] = await this.client.listMessages(entry.childId, {
        afterSeq: String(decimal(entry.seq) - 1n),
        upperSeq: entry.seq,
        limit: 1,
        signal,
      });
      if (
        !message ||
        message.id !== entry.messageId ||
        message.seq !== entry.seq ||
        message.sessionId !== entry.childId ||
        message.originMessage ||
        !nativeToolMessageEligible(message)
      )
        throw new ClientError('background_child_history_mismatch');
      const execution = await this.client.getExecution(message.sourceIds[0], { signal });
      const fact = nativeToolMessageFact({
        execution,
        message,
        messages: [message],
        sessionId: entry.childId,
      });
      const hash = createHash('sha256').update(JSON.stringify(execution.result)).digest('hex');
      if (
        fact?.status !== 'succeeded' ||
        hash !== entry.hash ||
        execution.resultRevision !== entry.revision ||
        execution.originStoreId !== lease.scope.storeId
      )
        throw new ClientError('background_child_history_mismatch');
      await this.checkChildReceiptView(lease, entry);
      return nativeFileReceiptFacts(execution);
    };
    try {
      const facts = await original();
      return await nativeFileReceiptDetail(this.client, {
        facts,
        changeId,
        offset,
        view,
        storeId: lease.scope.storeId,
        signal,
        verify: async (snapshot) => {
          this.check(lease);
          if (snapshot) await original();
          await this.client.verifyConnection({ signal });
          this.check(lease);
        },
      });
    } finally {
      this.childFileClose(readId);
    }
  }
  async childImageOpen(handle: string, readId: string, index: number) {
    const entry = this.childReceipts.get(handle);
    if (
      entry?.kind !== 'image' ||
      this.childImageReads.has(readId) ||
      this.childImageReads.size >= 4
    )
      throw new ClientError('background_child_image_unavailable');
    const lease = { ...entry.lease, offset: 0, readId, abort: new AbortController() };
    const operation: { lease: Detail; reader?: NativeInputImageReads } = { lease };
    this.childImageReads.set(readId, operation);
    const signal = lease.abort.signal;
    try {
      await this.fresh(lease);
      await this.checkChildReceiptView(lease, entry);
      const [message] = await this.client.listMessages(entry.childId, {
        afterSeq: String(decimal(entry.seq) - 1n),
        upperSeq: entry.seq,
        limit: 1,
        signal,
        ...(this.client.serverInfo?.capabilities.includes('session_state') &&
        this.client.serverInfo.capabilities.includes('message_changes')
          ? { previews: true }
          : {}),
      });
      this.check(lease);
      if (
        !message ||
        message.id !== entry.messageId ||
        message.seq !== entry.seq ||
        message.sessionId !== entry.childId ||
        createHash('sha256').update(JSON.stringify(message)).digest('hex') !== entry.hash
      )
        throw new ClientError('background_child_history_mismatch');
      const scope = {
        generation: lease.scope.generation,
        viewSelection: lease.scope.viewSelection ?? 0,
        historyEpoch: 0,
        storeId: lease.scope.storeId,
        sessionId: entry.childId,
        workspaceId: lease.item.session.workspaceId,
      };
      const reader = new NativeInputImageReads(
        this.client,
        () => (this.valid(lease) ? scope : undefined),
        () => new Map([[message.id, message]]),
      );
      operation.reader = reader;
      const result = await reader.open({
        method: 'input.image.open',
        ...scope,
        messageId: message.id,
        index,
        readId,
      });
      await this.checkChildReceiptView(lease, entry);
      return result;
    } catch (error) {
      this.childImageClose(readId);
      throw error;
    }
  }
  childImageRead(readId: string, offset: number) {
    const entry = this.childImageReads.get(readId);
    if (!entry?.reader) throw new ClientError('background_child_image_unavailable');
    return entry.reader.read(readId, offset);
  }
  childImageClose(readId: string) {
    const entry = this.childImageReads.get(readId);
    entry?.lease.abort.abort();
    entry?.reader?.close(readId);
    this.childImageReads.delete(readId);
  }
  childFileClose(readId: string) {
    this.childFileReads.get(readId)?.abort.abort();
    this.childFileReads.delete(readId);
  }
  private async checkChildReceiptView(lease: Detail, entry: ChildReceipt) {
    const { storeId, session } = await this.client.getView(entry.childId, {
      signal: lease.abort.signal,
    });
    this.check(lease);
    if (
      storeId !== lease.scope.storeId ||
      session.id !== entry.childId ||
      session.deletedAt !== null ||
      session.parentSessionId !== lease.item.session.id ||
      session.rootSessionId !== lease.item.rootSession.id ||
      session.workspaceId !== lease.item.session.workspaceId ||
      session.contextSelectionId !== entry.selection
    )
      throw new ClientError('background_child_binding_changed');
  }
  async childText(handle: string, offset: string) {
    const entry = this.childReceipts.get(handle);
    if (entry?.kind !== 'text' || this.childTextReads.size >= 16)
      throw new ClientError('background_child_text_unavailable');
    const timeout = AbortSignal.timeout(8_000);
    const lease = { ...entry.lease, offset: 0, readId: '', abort: new AbortController() };
    timeout.addEventListener('abort', () => lease.abort.abort(timeout.reason), { once: true });
    const signal = lease.abort.signal;
    this.childTextReads.add(lease.abort);
    try {
      await this.fresh(lease);
      await this.checkChildReceiptView(lease, entry);
      const chunk = await this.client.readMessageText(
        entry.childId,
        entry.messageId,
        {
          storeId: lease.scope.storeId,
          seq: entry.seq,
          sha256: entry.hash,
          offset,
        },
        { signal },
      );
      await this.checkChildReceiptView(lease, entry);
      return { kind: 'messages.text' as const, ...chunk };
    } finally {
      this.childTextReads.delete(lease.abort);
    }
  }
  async childModelOpen(handle: string, readId: string) {
    const entry = this.childReceipts.get(handle);
    if (entry?.kind !== 'model') throw new ClientError('background_child_model_unavailable');
    if (this.childModel) throw new ClientError('model_output_read_busy');
    const scope = entry.lease.scope;
    if (!scope.viewSelection) throw new ClientError('background_child_unavailable');
    const lease = { ...entry.lease, readId, offset: 0, abort: new AbortController() };
    const reader = new NativeModelOutputReads(this.client, () =>
      this.valid(lease) && this.childModel?.lease === lease
        ? {
            generation: scope.generation,
            selection: scope.viewSelection!,
            storeId: scope.storeId,
            sessionId: entry.childId,
          }
        : undefined,
    );
    this.childModel = { lease, reader };
    try {
      await this.freshChild(lease);
      const { session, storeId } = await this.client.getSessionState(entry.childId, {
        signal: lease.abort.signal,
      });
      this.check(lease);
      if (
        storeId !== scope.storeId ||
        session.id !== entry.childId ||
        session.deletedAt !== null ||
        session.contextSelectionId !== entry.selection ||
        session.parentSessionId !== lease.item.session.id ||
        session.rootSessionId !== lease.item.rootSession.id ||
        session.workspaceId !== lease.item.session.workspaceId
      )
        throw new ClientError('background_child_binding_changed');
      const { message } = entry;
      const origin = message.originMessage;
      const runId = origin ? origin.runId : message.runId;
      if (!message.outputBody || !runId) throw new ClientError('model_output_identity_mismatch');
      return await reader.open(
        {
          readId,
          expectedStoreId: scope.storeId,
          sessionId: entry.childId,
          executionId: message.outputBody.executionId,
        },
        {
          sessionId: origin?.sessionId ?? entry.childId,
          runId,
          rootSessionId: lease.item.rootSession.id,
          originStoreId: origin?.storeId,
          body: message.outputBody,
          livePreview: !origin && !message.toolCalls?.length ? message.content : undefined,
        },
      );
    } catch (error) {
      this.childModelClose(readId);
      throw error;
    }
  }
  childModelRead(input: { readId: string; offset: number; limit: number }) {
    if (this.childModel?.lease.readId !== input.readId)
      throw new ClientError('background_child_model_unavailable');
    return this.childModel.reader.read(input);
  }
  childModelClose(readId: string) {
    const model = this.childModel;
    if (model?.lease.readId !== readId) return;
    this.childModel = undefined;
    model.lease.abort.abort();
    model.reader.release();
  }
  release() {
    this.observed = undefined;
    this.previousChildObservation = undefined;
    this.knownSessions = undefined;
    this.childWindows = undefined;
    this.childPreviews.clear();
    this.childBinding = undefined;
    for (const id of this.outputs.keys()) this.outputClose(id);
    for (const id of this.shellCommands.keys()) this.closeShellCommand(id);
    if (this.directory) this.close(this.directory.readId);
    for (const id of this.children.keys()) this.childClose(id);
    for (const id of this.childFileReads.keys()) this.childFileClose(id);
    for (const id of this.childImageReads.keys()) this.childImageClose(id);
    for (const abort of this.childTextReads) abort.abort();
    if (this.childModel) this.childModelClose(this.childModel.lease.readId);
    this.childReceipts.clear();
  }
}
