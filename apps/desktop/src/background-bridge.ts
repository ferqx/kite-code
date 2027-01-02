import type {
  BackgroundExecutionItem,
  Execution,
  Message,
  ModelOutputSnapshot,
  Run,
  Session,
  SessionView,
} from '@kite-ai/client';
import type { ConversationHistoryStart } from '@kite-ai/ui/desktop';
import type { NativeFileChange } from './file-changes-bridge';
import type { NativeJobOutputPage } from './job-output-bridge';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from './tool-messages-bridge';

export const nativeBackgroundPageBytes = 524288;

export function nativeChildSteeringSource(message: Message) {
  const id = message.sourceIds?.length === 1 ? message.sourceIds[0] : undefined;
  if (
    message.role === 'user' &&
    message.status === 'complete' &&
    !message.originMessage &&
    id &&
    /^agent-control-[a-f0-9]{64}-input$/u.test(id) &&
    ((message.inputKind === 'input.steer' && message.originCommandId === id) ||
      (message.inputKind === undefined && message.originCommandId === undefined))
  )
    return id;
  return undefined;
}

export function nativeChildSteeringEnvelope(
  text: string,
  dispatchId: string,
  parentSessionId: string,
) {
  if (!text.startsWith(`{"carrierExecutionId":${JSON.stringify(dispatchId)},"content":"`)) return;
  try {
    const envelope = JSON.parse(text);
    if (
      envelope?.kind === 'agent_message' &&
      envelope.carrierExecutionId === dispatchId &&
      envelope.sourceSessionId === parentSessionId &&
      typeof envelope.sourceExecutionId === 'string' &&
      envelope.sourceExecutionId &&
      typeof envelope.content === 'string' &&
      Object.keys(envelope).length === 5
    )
      return { sourceExecutionId: envelope.sourceExecutionId, text: envelope.content };
  } catch {
    // A saved preview may end inside the encoded instruction.
  }
  return undefined;
}

export type NativeChildTarget = {
  rootSessionId: string;
  viewSelection: number;
  childSessionId: string;
};

export type NativeBackgroundRequest = (
  | { method: 'background.open'; generation: number; readId: string }
  | { method: 'background.next' | 'background.close'; generation: number; readId: string }
  | {
      method: 'background.stop';
      generation: number;
      observationId: number;
      executionId: string;
      commandId: string;
    }
  | {
      method: 'background.output.open';
      generation: number;
      observationId: number;
      executionId: string;
      readId: string;
      knownUpperSeq?: string;
    }
  | {
      method: 'background.shellCommand';
      generation: number;
      observationId: number;
      executionId: string;
      readId: string;
      label?: true;
    }
  | { method: 'background.shellCommand.close'; generation: number; readId: string }
  | ({
      method: 'background.child.open';
      cursor?: { afterSeq: string; contextSelectionId: string };
      changes?: { afterCursor: string; contextSelectionId: string };
      preview?: true;
      earlier?: { beforeSeq: string; upperSeq: string; contextSelectionId: string };
      deferredBodies?: true;
      generation: number;
      executionId: string;
      readId: string;
    } & (
      | { observationId: number; target?: never }
      | { observationId?: never; target: NativeChildTarget }
    ))
  | {
      method: 'background.output.next' | 'background.output.close' | 'background.child.close';
      generation: number;
      readId: string;
    }
  | {
      method: 'background.child.read';
      generation: number;
      readId: string;
      offset: number;
      limit: number;
    }
  | {
      method: 'background.child.file';
      generation: number;
      changeId: string;
      readId: string;
      offset?: number;
      view?: 'diff' | 'snapshot';
    }
  | { method: 'background.child.file.close'; generation: number; readId: string }
  | { method: 'background.child.text'; generation: number; handle: string; offset: string }
  | { method: 'background.child.model.open'; generation: number; handle: string; readId: string }
  | {
      method: 'background.child.model.read';
      generation: number;
      readId: string;
      offset: number;
      limit: number;
    }
  | { method: 'background.child.model.close'; generation: number; readId: string }
  | {
      method: 'background.child.image.open';
      generation: number;
      handle: string;
      readId: string;
      index: number;
    }
  | { method: 'background.child.image.read'; generation: number; readId: string; offset: number }
  | { method: 'background.child.image.close'; generation: number; readId: string }
) & { surface?: 'environment' };
export type NativeBackgroundPage = {
  kind: 'background.page';
  viewGeneration: number;
  storeId: string;
  readId: string;
  observationId: number;
  rootSessionId?: string;
  viewSelection?: number;
  startIndex: number;
  nextIndex: number;
  total: number;
  complete: boolean;
  entries: BackgroundExecutionItem[];
};
export type NativeBackgroundChild = {
  preview?: true;
  /** Continuation of a verified preview window, or null at the start. */
  beforeSeq?: string | null;
  /** Display coverage after assembling the confirmed pages or merging the original rows. */
  historyStart?: ConversationHistoryStart;
  /** Verified conversation presentation, separate from the exact carrier's control observations. */
  presentation?: {
    unavailable?: true;
    window?: true;
    openingOutputs?: import('./output-files-bridge').NativeOpeningOutputs;
    reviews?: import('@kite-ai/client').Interaction[];
    runs: NativeRunFact[];
    tools: NativeToolMessageFact[];
    /** Original live Shell inputs only; never Tool receipts or control authority. */
    liveTools?: NativeToolMessageFact[];
    /** Scoped tool facts and top-level Model phases consumed by the shared transcript. */
    executions: NativeToolExecution[];
    fileTargets?: NativeFileChange[];
    textHandles?: { messageId: string; handle: string }[];
    modelHandles?: { messageId: string; handle: string }[];
    imageHandles?: { messageId: string; handle: string }[];
    /** Verified child-run steering source; original stored text remains untouched. */
    steering?: { messageId: string; dispatchId: string }[];
    compressionProgress?: SessionView['compressionProgress'];
  };
  control?: {
    runs: Pick<
      Run,
      | 'id'
      | 'sessionId'
      | 'originStoreId'
      | 'originCommandId'
      | 'carrierExecutionId'
      | 'rootWorkCommandId'
      | 'rootWorkSeq'
      | 'isActive'
    >[];
    executions: Pick<
      Execution,
      | 'id'
      | 'sessionId'
      | 'originStoreId'
      | 'runId'
      | 'rootWorkCommandId'
      | 'rootWorkSeq'
      | 'authorization'
      | 'status'
      | 'cancelRequestedAt'
    >[];
  };
  item: BackgroundExecutionItem;
  session: Session;
  upperSeq: string;
  /** Store change cursor observed with this child reading. */
  historyCursor?: string;
  changes?: { afterCursor: string; upperCursor: string; removedIds: string[] };
  /** Present only for the incremental environment consumer; earlier rows remain verified. */
  afterSeq?: string;
  messages: Message[];
  openingInputs?: Message[];
  modelOutputs: { messageId: string; snapshot: ModelOutputSnapshot }[];
};
export type NativeBackgroundChildOpen = {
  kind: 'background.child.opened';
  viewGeneration: number;
  storeId: string;
  readId: string;
  observationId: number;
  rootSessionId?: string;
  viewSelection?: number;
  executionId: string;
  childSessionId: string;
  childRunId: string | null;
  wireBytes: string;
  wireHash: string;
  inlineWire?: ArrayBuffer;
};
export const nativeChildInlineWireLimit = 2 * 1024 * 1024;
export type NativeBackgroundChildChunk = {
  kind: 'background.child.chunk';
  readId: string;
  offset: number;
  nextOffset: number;
  eof: boolean;
  data: string;
};
export type NativeBackgroundResult =
  | NativeBackgroundPage
  | {
      kind: 'background.shellCommand';
      observationId: number;
      executionId: string;
      command?: string;
    }
  | NativeJobOutputPage
  | NativeBackgroundChildOpen
  | NativeBackgroundChildChunk;

export function childModelExecution(message: Message) {
  if (message.role !== 'assistant' || message.contentFormat === 'unsupported') return;
  if (message.outputBody)
    return message.outputBody.readAvailability !== 'unsupported'
      ? message.outputBody.executionId
      : undefined;
  if (
    message.firstOutput === 'reasoning' &&
    message.sourceIds?.length === 1 &&
    !message.compression &&
    !message.agentMessage &&
    !message.agentResult
  )
    return message.sourceIds[0];
  return undefined;
}

/** Only a public Model reply already visible in the verified child history may stream. */
export function childReplySource(message: Message) {
  if (
    message.role !== 'assistant' ||
    !message.runId ||
    message.sourceIds?.length !== 1 ||
    message.originMessage ||
    message.compression ||
    message.agentMessage ||
    message.agentResult ||
    message.contentFormat === 'unsupported' ||
    message.outputBody?.readAvailability === 'unsupported' ||
    (!message.content && (!message.outputBody || message.outputBody.contentBytes === '0'))
  )
    return;
  const executionId = message.sourceIds[0];
  if (!executionId || (message.outputBody && message.outputBody.executionId !== executionId))
    return;
  return { sessionId: message.sessionId, messageId: message.id, runId: message.runId, executionId };
}
