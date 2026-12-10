import { createHash } from 'node:crypto';
import {
  type AgentClient,
  type BackgroundExecutionItem,
  ClientError,
  type Command,
  type Message,
} from '@kite-ai/client';
import {
  type NativeBackgroundChild,
  type NativeBackgroundChildChunk,
  type NativeBackgroundChildOpen,
  type NativeBackgroundPage,
  type NativeChildTarget,
  nativeBackgroundPageBytes,
  nativeChildSteeringEnvelope,
  nativeChildSteeringSource,
} from '../src/background-bridge';
import type { NativeFileChangeDetail } from '../src/file-changes-bridge';
import type { NativeJobOutputScope } from '../src/job-output-bridge';
import {
  type NativeToolMessageFact,
  nativeExecutionWindowLimit,
  nativeRunFact,
  nativeToolExecution,
  nativeToolMessagePageBytes,
  presentableRun,
} from '../src/tool-messages-bridge';
import {
  nativeFileOperationMetadata,
  nativeFileReceiptDetail,
  nativeFileReceiptFacts,
} from './file-changes';
import { NativeInputImageReads } from './input-image-reads';
import { NativeJobOutputReads } from './job-output-reads';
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
  observationId: number;
  bytes?: Uint8Array;
  offset: number;
};
type Detail = DetailRead & { item: BackgroundExecutionItem };
type ChildReceipt = {
  lease: Pick<Detail, 'scope' | 'item' | 'observationId'>;
  childId: string;
  selection: string;
  messageId: string;
  seq: string;
  hash: string;
  revision?: string;
  kind: 'file' | 'text' | 'image';
};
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
  private readonly childReceipts = new Map<string, ChildReceipt>();
  private readonly childTextReads = new Set<AbortController>();
  private readonly childImageReads = new Map<
    string,
    { lease: Detail; reader?: NativeInputImageReads }
  >();
  private readonly childFileReads = new Map<string, Detail>();
  private readonly output: NativeJobOutputReads;
  private readonly client: AgentClient;
  private readonly current: () => Scope | undefined;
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
  ) {
    this.client = client;
    this.current = current;
    this.cancellation = cancellation;
    this.output = new NativeJobOutputReads(client, (executionId, readId) => {
      const lease = this.outputs.get(readId);
      if (!lease || lease.item.execution.id !== executionId || !this.valid(lease)) return;
      return this.outputScope(lease);
    });
  }
  private valid(lease: { scope: Scope; abort: AbortController }) {
    const now = this.current();
    return (
      !lease.abort.signal.aborted &&
      !!now &&
      Object.keys(lease.scope).every(
        (key) => now[key as keyof Scope] === lease.scope[key as keyof Scope],
      )
    );
  }
  private check(lease: { scope: Scope; abort: AbortController }) {
    if (!this.valid(lease)) throw new ClientError('background_observation_changed');
  }
  private scope() {
    const scope = this.current();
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
      const items = await this.client.listAllBackgroundExecutions({
        signal: lease.abort.signal,
        rootSessionId: lease.scope.rootSessionId,
        ...(lease.scope.rootSessionId
          ? { includeSourceTool: true, projection: 'environment' }
          : {}),
      });
      this.check(lease);
      if (
        lease.scope.rootSessionId &&
        items.some((item) => item.rootSession.id !== lease.scope.rootSessionId)
      )
        throw new ClientError('background_identity_mismatch');
      if (this.directory !== lease) throw new ClientError('background_observation_changed');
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
    const scope = this.current();
    return !!(
      known &&
      scope &&
      Object.keys(known.scope).every(
        (key) => known.scope[key as keyof Scope] === scope[key as keyof Scope],
      ) &&
      known.ids.has(sessionId)
    );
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
  private async readExact(lease: DetailRead, executionId: string) {
    this.check(lease);
    await this.client.verifyConnection({ signal: lease.abort.signal });
    this.check(lease);
    const page = await this.client.listBackgroundExecutions(
      {
        storeId: lease.scope.storeId,
        executionId,
        limit: 1,
        ...(lease.scope.rootSessionId
          ? { rootSessionId: lease.scope.rootSessionId, includeSourceTool: true }
          : {}),
      },
      { signal: lease.abort.signal },
    );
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
    preview?: true;
  }): Promise<NativeBackgroundChildOpen> {
    if (this.children.has(input.readId)) throw new ClientError('background_read_busy');
    const observed =
      input.observationId === undefined
        ? undefined
        : this.target(input.observationId, input.executionId, true);
    const scope = observed?.scope ?? this.scope();
    const target = input.target;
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
      abort: observed?.abort ?? new AbortController(),
      observationId: observed?.observationId ?? ++this.observation,
      offset: 0,
    };
    this.children.set(open.readId, open);
    try {
      const item = observed
        ? await this.fresh(observed)
        : await this.readExact(open, input.executionId);
      const lease: Detail = { ...open, item };
      const childId = item.execution.childSessionId;
      if (!childId || !item.childSession || (target && childId !== target.childSessionId))
        throw new ClientError('background_child_unavailable');
      const lightweight = this.client.serverInfo?.capabilities.includes('session_state');
      const preview = input.preview === true;
      if (preview && (!lease.scope.rootSessionId || !lightweight || input.cursor))
        throw new ClientError('background_child_unavailable');
      const signal = lease.abort.signal,
        parents: Awaited<ReturnType<AgentClient['getExecution']>>[] = [],
        seen = new Set<string>([item.execution.id]);
      // The passive preview uses the exact, authorized directory binding. Full
      // detail also verifies the parent executions used by its control facts.
      let parentId = preview ? null : item.execution.parentExecutionId;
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
      const view = preview
        ? undefined
        : await (lightweight
            ? this.client.getSessionState(childId, { signal })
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
      const upperSeq = session.nextSeq,
        messages: NativeBackgroundChild['messages'] = [],
        modelOutputs: NativeBackgroundChild['modelOutputs'] = [],
        ids = new Set<string>();
      const baseSeq =
        input.cursor &&
        lease.scope.rootSessionId &&
        input.cursor.contextSelectionId === session.contextSelectionId &&
        decimal(input.cursor.afterSeq) <= decimal(upperSeq)
          ? input.cursor.afterSeq
          : '0';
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
      let afterSeq = baseSeq;
      if (preview) {
        const recent = await this.client.listMessages(childId, {
          signal,
          upperSeq,
          limit: 24,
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
                message.role !== 'assistant' ||
                !message.outputBody?.complete ||
                decimal(message.outputBody.contentBytes) <=
                  BigInt(Buffer.byteLength(message.content)),
            ),
        );
        if (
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
          const readable = page.filter(
            (message) =>
              message.outputBody &&
              message.outputBody.readAvailability !== 'unsupported' &&
              message.contentFormat !== 'unsupported',
          );
          for (let i = 0; i < readable.length; i += childHistoryReaders) {
            const batch = await Promise.all(
              readable.slice(i, i + childHistoryReaders).map(readOutput),
            );
            modelOutputs.push(...batch);
          }
          if (page.length < 200) break;
        }
      }
      const final = await (preview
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
      let presentation: NativeBackgroundChild['presentation'];
      if (preview) {
        const receiptRuns = new Map(
          final.runs
            .filter((run) => presentableRun(run, lease.scope.storeId, childId))
            .map((run) => [run.id, run]),
        );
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
      if (lease.scope.rootSessionId && !preview) {
        const receiptRuns = new Map(final.runs.map((run) => [run.id, run]));
        const runs = new Map(
          final.runs
            .filter((run) => presentableRun(run, lease.scope.storeId, childId))
            .map((run) => [run.id, nativeRunFact(run)]),
        );
        const tools: NonNullable<NativeBackgroundChild['presentation']>['tools'] = [];
        const fileTargets: NonNullable<
          NonNullable<NativeBackgroundChild['presentation']>['fileTargets']
        > = [];
        const textHandles = messages.flatMap((message) =>
          message.deferredText
            ? [
                {
                  messageId: message.id,
                  handle: this.childReceiptHandle({
                    lease: {
                      scope: lease.scope,
                      item: lease.item,
                      observationId: lease.observationId,
                    },
                    childId,
                    selection: session.contextSelectionId,
                    messageId: message.id,
                    seq: message.seq,
                    hash: message.deferredText.sha256,
                    kind: 'text',
                  }),
                },
              ]
            : [],
        );
        const imageHandles: { messageId: string; handle: string }[] = [];
        const steering: NonNullable<
          NonNullable<NativeBackgroundChild['presentation']>['steering']
        > = [];
        const imageHandle = (message: Message) =>
          imageHandles.push({
            messageId: message.id,
            handle: this.childReceiptHandle({
              lease: { scope: lease.scope, item: lease.item, observationId: lease.observationId },
              childId,
              selection: session.contextSelectionId,
              messageId: message.id,
              seq: message.seq,
              hash: createHash('sha256').update(JSON.stringify(message)).digest('hex'),
              kind: 'image',
            }),
          });
        let commandBytes = 0;
        let unavailable: true | undefined;
        try {
          const viewExecutions = new Map(
            final.executions.map((execution) => [execution.id, execution]),
          );
          const runIds = new Set(
            messages.flatMap((message) =>
              !message.originMessage && message.runId && !runs.has(message.runId)
                ? [message.runId]
                : [],
            ),
          );
          const ids = [...runIds];
          for (let offset = 0; offset < ids.length; offset += childHistoryReaders) {
            const batch = ids.slice(offset, offset + childHistoryReaders);
            const results = await Promise.allSettled(
              batch.map((id) => receiptRuns.get(id) ?? this.client.getRun(id, { signal })),
            );
            this.check(lease);
            for (const [index, result] of results.entries()) {
              if (result.status === 'rejected') throw result.reason;
              const run = result.value;
              if (run.id !== batch[index] || run.sessionId !== childId)
                throw new ClientError('background_child_history_mismatch');
              if (presentableRun(run, lease.scope.storeId, childId)) {
                runs.set(run.id, nativeRunFact(run));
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
              const steerId = nativeChildSteeringSource(message);
              const run = steerId ? receiptRuns.get(message.runId ?? '') : undefined;
              const carrier = run?.carrierExecutionId;
              if (
                steerId &&
                carrier &&
                run?.sessionId === childId &&
                run.originStoreId === lease.scope.storeId &&
                run.originCommandId === `child-start-${carrier}`
              ) {
                const body = nativeChildSteeringEnvelope(message.content, carrier, item.session.id);
                const exact = body
                  ? steerId ===
                    nativeAgentSteeringInputId(
                      lease.scope.storeId,
                      item.session.id,
                      body.sourceExecutionId,
                    )
                  : message.deferredText &&
                    message.content.startsWith(
                      `{"carrierExecutionId":${JSON.stringify(carrier)},"content":"`,
                    );
                if (exact) steering.push({ messageId: message.id, dispatchId: carrier });
              }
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
        const compression = final.compressionProgress;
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
              final.executions
                .filter(
                  (execution) =>
                    (execution.kind === 'tool' ||
                      (execution.kind === 'model' && execution.parentExecutionId == null)) &&
                    execution.sessionId === childId &&
                    execution.originStoreId === lease.scope.storeId &&
                    execution.runId !== null &&
                    runs.has(execution.runId),
                )
                .map((execution) => ({
                  ...nativeToolExecution(execution, receiptRuns.get(execution.runId ?? '')),
                  parentExecutionId: execution.parentExecutionId ?? null,
                })),
            ),
          ],
        };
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
      const confirmed = await this.fresh(lease);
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
        ...(preview ? { preview: true } : {}),
        ...(presentation ? { presentation } : {}),
        ...(!preview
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
        item,
        session,
        upperSeq,
        ...(input.cursor ? { afterSeq: baseSeq } : {}),
        messages,
        modelOutputs,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      this.check(lease);
      const known = this.knownSessions;
      if (!known || !this.valid({ scope: known.scope, abort: lease.abort }))
        this.knownSessions = { scope: lease.scope, ids: new Set([childId]) };
      else known.ids.add(childId);
      open.bytes = bytes;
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
        childRunId: item.childRun?.id ?? null,
        wireBytes: String(bytes.length),
        wireHash: createHash('sha256').update(bytes).digest('hex'),
      };
    } catch (error) {
      this.childClose(input.readId);
      throw error;
    }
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
  release() {
    this.observed = undefined;
    this.previousChildObservation = undefined;
    this.knownSessions = undefined;
    if (this.directory) this.close(this.directory.readId);
    for (const id of this.outputs.keys()) this.outputClose(id);
    for (const id of this.shellCommands.keys()) this.closeShellCommand(id);
    for (const id of this.children.keys()) this.childClose(id);
    for (const id of this.childFileReads.keys()) this.childFileClose(id);
    for (const id of this.childImageReads.keys()) this.childImageClose(id);
    for (const abort of this.childTextReads) abort.abort();
    this.childReceipts.clear();
  }
}
