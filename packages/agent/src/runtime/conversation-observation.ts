import type { ArtifactContentStore } from '../artifact-port';
import { canonicalJson } from '../json';
import type { ConversationReadLanes, Store } from '../storage/port';
import type { CommandRecord, ExecutionRecord, Json, MessageRecord } from '../storage/types';

type Projection = {
  options: {
    store: Store;
    conversationReads?: ConversationReadLanes;
    artifacts?: Pick<ArtifactContentStore, 'read'>;
  };
};

// A read-only projection has no Run owner, dispatch queue, model or tool registry.
export function createConversationObservation(
  store: Store,
  artifacts: Pick<ArtifactContentStore, 'read'>,
) {
  const projection: Projection = { options: { store, artifacts } };
  return {
    getMessageOrigin: (input: Parameters<Store['getMessageOrigin']>[0]) =>
      store.getMessageOrigin(input),
    listMessageChanges: listMessageChanges.bind(projection),
    readConversationWindow: readConversationWindow.bind(projection),
  };
}

export async function listMessageChanges(
  this: Projection,
  input: Parameters<Store['listMessageChanges']>[0],
  signal?: AbortSignal,
) {
  const store =
    (await this.options.conversationReads?.forSession(input.sessionId)) ?? this.options.store;
  const page = await store.listMessageChanges(input, signal);
  signal?.throwIfAborted();
  return {
    ...page,
    messages: await Promise.all(page.messages.map((message) => publicMessage.call(this, message))),
  };
}

export async function readConversationWindow(
  this: Projection,
  input: Parameters<Store['readConversationWindow']>[0],
  signal?: AbortSignal,
) {
  const { humanInputModels, ...window } = await (
    this.options.conversationReads ?? this.options.store
  ).readConversationWindow(input, signal);
  signal?.throwIfAborted();
  // The window contains tool rows, while the child ID lives on the separate Job.
  if (
    this.options.conversationReads &&
    (window.tools.some((tool) => tool.definitionId === 'task.spawn') ||
      window.deferredTools.some((tool) => tool.definitionId === 'task.spawn'))
  )
    void this.options.conversationReads.children().catch(() => {});
  const sources = new Map(humanInputModels.map((execution) => [execution.id, execution]));
  return {
    ...window,
    messages: await Promise.all(
      window.messages.map((message) =>
        publicMessage.call(this, message, sources.get(message.sourceIds?.[0] ?? '') ?? null),
      ),
    ),
  };
}

export async function publicMessage(
  this: Projection,
  message: MessageRecord,
  known?: ExecutionRecord | null,
) {
  return publicAgentMailMessage.call(
    this,
    await publicHumanInputMessage.call(this, message, known),
  );
}

/** Resolve presentation from the original mailbox receipt, without publishing another input. */
export async function publicAgentMailMessage(
  this: Projection,
  message: MessageRecord,
): Promise<MessageRecord> {
  if (message.role !== 'user') return message;
  const candidates = new Set(message.sourceIds ?? []);
  // This only locates a candidate. Its real Command and receipt establish identity below.
  if (message.id.startsWith('agent-mail-')) candidates.add(message.id.slice('agent-mail-'.length));
  for (const id of candidates) {
    const internalReceipt =
      message.id === `agent-mail-${id}` &&
      message.sourceIds?.length === 1 &&
      message.sourceIds[0] === id &&
      message.contextSelectionId !== undefined;
    const unavailable: MessageRecord = {
      ...message,
      role: 'system',
      content: 'Agent 消息暂不可读，无法核实原始接收记录。',
    };
    let command: CommandRecord | null;
    try {
      command = await this.options.store.getCommand(id);
    } catch {
      if (internalReceipt) return unavailable;
      continue;
    }
    if (command?.kind !== 'agent.message') {
      if (internalReceipt) return unavailable;
      continue;
    }
    if (!message.runId) return unavailable;
    try {
      const storeId = (await this.options.store.getMetadata()).storeId;
      const mail = await this.options.store.getAgentMessage({
        expectedStoreId: storeId,
        sessionId: message.sessionId,
        subjectId: command.subjectId,
        messageId: command.id,
      });
      if (
        mail?.kind !== 'message' ||
        mail.state !== 'received' ||
        mail.originStoreId !== storeId ||
        command.originStoreId !== storeId ||
        mail.receivedMessageId !== message.id ||
        mail.targetSessionId !== message.sessionId ||
        mail.receivedRunId !== message.runId ||
        mail.receivedContextSelectionId !== message.contextSelectionId ||
        message.sourceIds?.length !== 1 ||
        message.sourceIds[0] !== mail.id ||
        command.sessionId !== mail.sourceSessionId
      )
        return unavailable;
      const sender = await this.options.store.getExecution(mail.sourceExecutionId);
      const source = await this.options.store.getSession(mail.sourceSessionId);
      const target = await this.options.store.getSession(mail.targetSessionId);
      const run = await this.options.store.getRun(message.runId);
      const origin = sender && (await this.options.store.getCommand(sender.originCommandId));
      if (
        sender?.kind !== 'tool' ||
        sender.status !== 'succeeded' ||
        sender.sessionId !== mail.sourceSessionId ||
        sender.originStoreId !== storeId ||
        !source ||
        !target ||
        source.rootSessionId !== target.rootSessionId ||
        source.workspaceId !== target.workspaceId ||
        (source.parentSessionId !== target.id && target.parentSessionId !== source.id) ||
        !run ||
        run.sessionId !== target.id ||
        run.originStoreId !== storeId ||
        run.contextSelectionId !== mail.receivedContextSelectionId ||
        !origin ||
        origin.originStoreId !== storeId ||
        origin.subjectId !== command.subjectId ||
        origin.sessionId !== source.id ||
        command.rootWorkCommandId !== sender.rootWorkCommandId ||
        command.rootWorkSeq !== sender.rootWorkSeq ||
        (command.request as { sourceExecutionId?: string }).sourceExecutionId !== sender.id
      )
        return unavailable;
      const projected: MessageRecord = {
        ...message,
        role: 'system',
        content: 'Agent 消息正文暂不可读。',
        agentMessage: {
          messageId: mail.id,
          sourceSessionId: source.id,
          sourceExecutionId: sender.id,
          name: source.title,
          contentComplete: false,
        },
      };
      try {
        if (
          !this.options.artifacts ||
          mail.body.storeId !== storeId ||
          mail.body.sessionId !== source.id ||
          mail.body.subjectId !== command.subjectId ||
          mail.body.scope.kind !== 'execution' ||
          mail.body.scope.id !== sender.id
        )
          return projected;
        const original = await this.options.store.getArtifactReference({
          expectedStoreId: storeId,
          refId: mail.body.id,
          sessionId: source.id,
          subjectId: command.subjectId,
          scope: mail.body.scope,
        });
        if (
          !original ||
          canonicalJson(original as unknown as Json) !== canonicalJson(mail.body as unknown as Json)
        )
          return projected;
        const bytes = await this.options.artifacts.read({
          expectedStoreId: storeId,
          refId: original.id,
          sessionId: original.sessionId,
          subjectId: original.subjectId,
          scope: original.scope,
        });
        return {
          ...projected,
          content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          agentMessage: { ...projected.agentMessage!, contentComplete: true },
        };
      } catch {
        return projected;
      }
    } catch {
      return unavailable;
    }
  }
  return message;
}

export async function publicHumanInputMessage(
  this: Projection,
  message: import('../storage/types').MessageRecord,
  known?: ExecutionRecord | null,
) {
  if (message.role !== 'assistant' || message.sourceIds?.length !== 1) return message;
  const execution =
    known === undefined ? await this.options.store.getExecution(message.sourceIds[0]!) : known;
  const marker = (
    execution?.decisionSource as {
      humanInputInterpretation?: { inputCommandId?: string; inputDigest?: string };
    } | null
  )?.humanInputInterpretation;
  if (
    !marker?.inputCommandId ||
    !marker.inputDigest ||
    execution?.sessionId !== message.sessionId ||
    execution.runId !== message.runId
  )
    return message;
  const raw = await this.options.store.getCommand(marker.inputCommandId);
  if (
    raw?.kind !== 'human.input' ||
    raw.requestDigest !== marker.inputDigest ||
    raw.sessionId !== message.sessionId ||
    raw.originStoreId !== execution.originStoreId
  )
    return message;
  const observation = (
    raw.receipt as {
      observation?: {
        executionId?: string;
        messageId?: string;
        answer?: string | null;
        clarification?: string | null;
      };
    }
  ).observation;
  const exact = observation?.executionId === execution.id && observation.messageId === message.id;
  // The original Model response remains available in its exact inspector and
  // stored history. Ordinary conversation displays the bounded human answer.
  const content = exact
    ? observation.clarification || observation.answer || '输入关联已记录。'
    : message.status === 'incomplete'
      ? '正在核实这条输入与原工作的关联…'
      : '输入解释已保存，等待核实原输入的关联。';
  return { ...message, content, modelOutput: undefined };
}
