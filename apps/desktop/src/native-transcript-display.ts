import type { Message } from '@kite-ai/client';
import { NativeDisplayCache, sameNativeDisplayValue } from './native-display-cache';
import type { desktopTranscript } from './native-transcript';

type Transcript = ReturnType<typeof desktopTranscript>;

export function visibleEditPrefix(
  messages: Transcript['messages'],
  targetId: string,
  replacement?: string,
) {
  const target = messages.findIndex(
    (message) => message.id === targetId && message.role === 'user',
  );
  if (target < 0) return messages;
  const editedTurn = messages[target]?.turnId;
  const lifecycle = (message: Transcript['messages'][number]) =>
    message.systemKind === 'turn_timing' || message.systemKind === 'turn_terminal';
  const precedingTurns = new Set(
    messages
      .slice(0, target)
      .filter((message) => !lifecycle(message))
      .map((message) => message.turnId)
      .filter(Boolean),
  );
  return messages
    .filter((message, index) =>
      lifecycle(message)
        ? message.turnId !== editedTurn && precedingTurns.has(message.turnId)
        : index <= target,
    )
    .map((message) =>
      message.id === targetId && replacement !== undefined
        ? { ...message, text: replacement }
        : message,
    );
}

/** Compression is a session status between inputs; the raw transcript keeps every attempt. */
export function visibleCompressionMessages(messages: Transcript['messages']) {
  let latest: Transcript['messages'][number] | undefined;
  let count = 0;
  for (const message of messages) {
    if (message.role === 'user') latest = undefined;
    else if (message.systemKind === 'compaction') {
      latest = message;
      count++;
    }
  }
  return count === 0 || (count === 1 && latest)
    ? messages
    : messages.filter((message) => message.systemKind !== 'compaction' || message === latest);
}

type Reply = { identity: string; text: string } | undefined;

function executionMetadata(previous: Transcript, current: Transcript): Transcript['messages'] {
  const lifecycle = (message: Transcript['messages'][number]) => {
    const kind = message.systemKind;
    return (
      message.tracePending ||
      kind === 'agent_result' ||
      kind === 'turn_timing' ||
      kind === 'turn_terminal' ||
      kind === 'turn_failure' ||
      kind === 'model_connection'
    );
  };
  const turns = new Set(
    current.messages
      .filter((message) => message.systemKind === 'turn_timing')
      .map((message) => message.turnId),
  );
  const openedSummaries = new Set(
    current.messages
      .filter((message) => message.agentResultOpening)
      .map((message) => message.turnId),
  );
  const awaitingOpening = current.turnActivity?.awaitingAgentResultOpening
    ? current.turnActivity.turnId
    : undefined;
  if (!turns.size && !openedSummaries.size && !awaitingOpening) return previous.messages;
  const fresh = new Map(current.messages.map((message) => [message.id, message]));
  const unchangedTerminalTurns = new Set<string>();
  const regrouped = new Set<string>();
  for (const message of previous.messages) {
    if (!message.turnId) continue;
    if (
      message.systemKind === 'turn_terminal' &&
      message.turnTerminalStatus &&
      fresh.get(message.id)?.turnTerminalStatus === message.turnTerminalStatus
    )
      unchangedTerminalTurns.add(message.turnId);
    if (message.systemKind === 'turn_timing') {
      const timing = fresh.get(message.id);
      if (timing && timing.conversationTurnId !== message.conversationTurnId)
        regrouped.add(message.turnId);
    }
  }
  const messages = previous.messages.flatMap((message) => {
    const next = fresh.get(message.id);
    // Let the ordered merge below place the verified reconnect. A late summary
    // owner can absorb a formerly independent row even if both Runs have ended.
    if (
      message.modelReconnectTurnId &&
      (next ||
        regrouped.has(message.modelReconnectTurnId) ||
        (message.turnId && regrouped.has(message.turnId)))
    )
      return [];
    if (awaitingOpening && message.turnId === awaitingOpening && message.role !== 'user') return [];
    if (
      message.systemKind !== 'agent_result' &&
      !turns.has(message.turnId) &&
      !openedSummaries.has(next?.turnId)
    )
      return [message];
    if (lifecycle(message)) {
      if (next) return [next];
      if (
        message.systemKind === 'model_connection' &&
        message.settled &&
        message.turnId &&
        unchangedTerminalTurns.has(message.turnId)
      )
        return [message];
      return [];
    }
    if (!next) return [message];
    // Preserve verified tool grouping while the metadata/body readers are held.
    // Keep the observed model phase current independently of tool metadata.
    const turnId = openedSummaries.has(next.turnId) ? next.turnId : message.turnId;
    if (
      turnId === message.turnId &&
      message.settled === next.settled &&
      message.streaming === next.streaming &&
      message.finalReply === next.finalReply &&
      message.copyText === next.copyText
    )
      return [message];
    return [
      {
        ...message,
        turnId,
        settled: next.settled,
        streaming: next.streaming,
        finalReply: next.finalReply,
        copyText: next.copyText,
      },
    ];
  });
  const retainedIds = new Set(messages.map((message) => message.id));
  let pending: Transcript['messages'] = [];
  const added = new Set<string>();
  const insertions = new Map<string, Transcript['messages']>();
  for (const message of current.messages) {
    if (retainedIds.has(message.id)) {
      if (pending.length) {
        const previous = insertions.get(message.id);
        if (previous) {
          for (const row of pending) previous.push(row);
        } else insertions.set(message.id, pending);
        pending = [];
      }
    } else if (
      !added.has(message.id) &&
      (lifecycle(message) || openedSummaries.has(message.turnId))
    ) {
      added.add(message.id);
      pending.push(message);
    }
  }
  if (!insertions.size) return pending.length ? messages.concat(pending) : messages;
  // Preserve the retained order and attach each new row before the next retained
  // row in the fresh snapshot, without shifting the retained array per insertion.
  const merged: Transcript['messages'] = [];
  for (const message of messages) {
    const preceding = insertions.get(message.id);
    if (preceding) {
      for (const row of preceding) merged.push(row);
      insertions.delete(message.id);
    }
    merged.push(message);
  }
  return merged.concat(pending);
}

type DisplayReading = {
  messages: readonly Message[];
  replies: readonly Reply[];
  transcript: Transcript;
};

function sameReplySource(previous: Message, next: Message) {
  if (
    previous.runId !== next.runId ||
    previous.sessionId !== next.sessionId ||
    previous.originMessage ||
    // A short inline stream can first acquire an output reference at finish.
    // It must point back to the same model execution.
    (next.outputBody &&
      (next.sourceIds?.length !== 1 || next.sourceIds[0] !== next.outputBody.executionId))
  )
    return false;
  if (previous.role === 'user')
    return (
      previous.inputKind === 'input.steer' ||
      (previous.inputKind === 'interaction.answer' && previous.answerDeliveryKind === 'input.steer')
    );
  return (
    previous.role === 'assistant' &&
    previous.status === 'incomplete' &&
    previous.id === next.id &&
    previous.seq === next.seq &&
    previous.contextSelectionId === next.contextSelectionId &&
    (!previous.outputBody || previous.outputBody.executionId === next.outputBody?.executionId) &&
    sameNativeDisplayValue(previous.sourceIds, next.sourceIds) &&
    sameNativeDisplayValue(previous.files, next.files) &&
    sameNativeDisplayValue(previous.images, next.images)
  );
}

// The final body and its Run can arrive in separate reads. The new body must
// replace the stream immediately without turning verified guides into new Turns.
function guidedReply(retained: DisplayReading, current: DisplayReading): Transcript | undefined {
  const turnId = retained.transcript.turnActivity?.turnId;
  const tail = current.messages.at(-1);
  const prior = retained.messages.at(-1);
  if (
    !turnId ||
    current.transcript.turnActivity ||
    !prior ||
    tail?.role !== 'assistant' ||
    !tail.runId ||
    tail.originMessage ||
    tail.compression ||
    tail.toolCalls?.length ||
    tail.outputBody?.toolCallCount ||
    !sameReplySource(prior, tail) ||
    current.messages.length !== retained.messages.length + (prior.role === 'user' ? 1 : 0) ||
    current.transcript.messages.some((row) => row.turnId === turnId) ||
    !current.transcript.messages.some(
      (row) => row.id === tail.id && row.role === 'assistant' && !row.turnId,
    )
  )
    return;

  const group = retained.transcript.messages.filter((row) => row.turnId === turnId);
  const timing = group.find((row) => row.systemKind === 'turn_timing');
  if (!timing || !group.some((row) => row.inputKind === 'input.steer')) return;
  for (let i = 0; i < current.messages.length - 1; i++)
    if (!sameNativeDisplayValue(current.messages[i], retained.messages[i])) return;
  const verified = new Map(group.map((row) => [row.id, row]));
  if (!verified.has(prior.id)) return;
  // Use only grouping keys and the original timing anchor. All bodies,
  // activity, terminal status and action eligibility come from the new read.
  const messages = current.transcript.messages.map((row) => {
    if (row.turnId || (row.id !== tail.id && !verified.has(row.id))) return row;
    return { ...row, turnId, inputKind: verified.get(row.id)?.inputKind };
  });
  messages.push(timing);
  return { ...current.transcript, messages };
}

/** Retain verified grouping only; current readers and actions keep their independent admission. */
export class NativeTranscriptDisplay {
  private readonly cache = new NativeDisplayCache<DisplayReading>();
  private bridge: unknown;
  private boundary: string | undefined;

  project(
    input: DisplayReading & {
      bridge: unknown;
      boundary: string;
      key?: string;
      loading: boolean;
      unavailable: boolean;
      complete: boolean;
    },
  ): Transcript {
    if (this.bridge !== input.bridge || this.boundary !== input.boundary) {
      this.cache.clear();
      this.bridge = input.bridge;
      this.boundary = input.boundary;
    }
    if (!input.key) return input.transcript;
    if (input.unavailable) {
      this.cache.delete(input.key);
      return input.transcript;
    }
    const retained = this.cache.get(input.key);
    if (
      input.loading &&
      retained &&
      sameNativeDisplayValue(retained.messages, input.messages) &&
      sameNativeDisplayValue(retained.replies, input.replies)
    )
      return {
        ...retained.transcript,
        messages: executionMetadata(retained.transcript, input.transcript),
        turnActivity: input.transcript.turnActivity,
      };
    if (input.loading && retained) return guidedReply(retained, input) ?? input.transcript;
    if (!input.loading && input.complete)
      this.cache.set(input.key, {
        messages: input.messages,
        replies: input.replies,
        transcript: input.transcript.messages.some((message) => message.failure?.readingOnly)
          ? {
              ...input.transcript,
              messages: input.transcript.messages.filter(
                (message) => !message.failure?.readingOnly,
              ),
            }
          : input.transcript,
      });
    return input.transcript;
  }
}
