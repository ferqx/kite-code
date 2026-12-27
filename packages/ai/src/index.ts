import type { ModelAdapterSnapshot } from './request-snapshot';

export { ModelAccessError } from './model-access';
export { ModelAttemptError } from './model-attempt';
export {
  ModelContextOverflowError,
  ModelRequestFormatError,
  ModelRequestLimitError,
} from './model-request-limit';
export { ModelRequestPreparationError, prepareModelRequest } from './model-request-preparation';

export {
  type ModelAdapterSnapshot,
  type ReasoningEffort,
  reasoningEffortLevels,
  reasoningEfforts,
} from './request-snapshot';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  /** Complete JSON argument text. A call is not dispatchable before finish. */
  readonly arguments: string;
}

export interface ModelMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  /** Inline immutable image bytes, encoded as base64; user input or exact tool result. */
  readonly images?: readonly ModelImage[];
  readonly toolCalls?: readonly ModelToolCall[];
  readonly toolCallId?: string;
  readonly sourceIds?: readonly string[];
  /** Opaque adapter continuation. Private model history, never display text or authority. */
  readonly continuation?: Json;
}

/** Destination-bound adapter transport data, separate from the regular reasoning output. */
export function sealedModelHistory(message: ModelMessage) {
  const value = message.continuation;
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.format === 'deepseek-chat-reasoning-v1'
    ? value
    : undefined;
}

/** Only the matching DeepSeek adapter uses this continuation for requests with tools. */
export async function boundModelHistory(request: ModelRequest, model: ModelAdapter) {
  if (!request.messages.some(sealedModelHistory)) return request;
  const binding = request.tools.length
    ? await model.privateHistoryBinding?.(request.modelId)
    : undefined;
  return {
    ...request,
    messages: request.messages.map((message) => {
      const value = sealedModelHistory(message);
      if (!value || (binding && value.binding === binding && value.route === request.modelId))
        return message;
      const { continuation: _sealed, ...plain } = message;
      return plain;
    }),
  };
}

export const imageMediaTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export interface ModelImage {
  readonly mediaType: (typeof imageMediaTypes)[number];
  readonly data: string;
}
export function isModelImage(value: unknown): value is ModelImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const image = value as Record<string, unknown>;
  return (
    Object.keys(image).sort().join(',') === 'data,mediaType' &&
    imageMediaTypes.includes(image.mediaType as ModelImage['mediaType']) &&
    typeof image.data === 'string' &&
    image.data.length > 0 &&
    image.data.length % 4 === 0 &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(image.data)
  );
}

export interface ModelTool {
  readonly strict?: boolean;
  readonly id: string;
  readonly definitionVersion: string;
  readonly description?: string;
  readonly inputSchema: Readonly<Record<string, Json>>;
}

export type NativeWebSearchCapability = 'supported' | 'unsupported' | 'unknown';
export type NativeWebSearchObservation =
  | {
      kind: 'activity';
      callId: string;
      status: 'searching' | 'completed' | 'failed' | 'incomplete';
      query?: string;
    }
  | { kind: 'source'; url: string; title?: string }
  | {
      kind: 'citation';
      url: string;
      title?: string;
      blockIndex?: number;
      text?: string;
      blockStartUtf16?: number;
      startUtf16?: number;
      endUtf16?: number;
    };

export interface ModelRequest {
  readonly responseSchema?: Readonly<Record<string, Json>>;
  /** Host-authorized setting, not a model-visible argument. Absence never declares search. */
  readonly nativeWebSearch?: { readonly dialect: 'openai-web-search'; readonly required?: boolean };
  readonly modelId: string;
  readonly requestId: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ModelTool[];
}

export interface ModelUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** Reported total; never reconstructed from partial input/output measurements. */
  readonly totalTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly reasoningTokens?: number;
  /** The Provider usage object only, excluding response text, headers and credentials. */
  readonly raw?: Readonly<Record<string, Json>>;
}

export type ModelEvent =
  | { readonly type: 'web_search'; readonly observation: NativeWebSearchObservation }
  | { readonly type: 'text_delta'; readonly text: string }
  | { readonly type: 'reasoning_delta'; readonly text: string }
  /** A request usage snapshot, independent of successful response completion. */
  | { readonly type: 'usage'; readonly usage: ModelUsage }
  | ({ readonly type: 'tool_call' } & ModelToolCall)
  | {
      readonly type: 'finish';
      readonly webSearchTruncated?: true;
      readonly reason: 'stop' | 'tool_calls' | 'length' | 'cancelled';
      readonly usage: ModelUsage;
      readonly continuation?: Json;
    };

/** One ordinary model step across its admitted guidance updates. Never serialized. */
export interface ModelSteering {
  readonly lifetime: AbortSignal;
  readonly signal: AbortSignal;
  readonly inputs: readonly string[];
  readonly trailingNotice?: string;
  /** A transport can retain the reasoning stream only for a superseding steer. */
  interrupt?: () => void;
  /** An ambiguous native handoff must not enter the connection retry loop. */
  unconfirmed?: boolean;
}

export interface ModelStreamOptions {
  /** Carry the same tool schemas without permitting calls on a maintenance request. */
  readonly toolChoice?: 'none';
  readonly signal: AbortSignal;
  /** Optional opaque host routing hint, never part of message content. */
  readonly promptCacheKey?: string;
  /** The host's admitted execution scope, outside the model input. */
  readonly session?: { readonly storeId: string; readonly sessionId: string };
  readonly steering?: ModelSteering;
}

export interface ModelAdapter {
  supportsDisabledTools?(modelId: string): boolean;
  structuredMode?(modelId: string): 'strict-tool' | 'schema' | 'tool' | undefined;
  /** A one-way destination identifier for host-sealed private assistant history. */
  privateHistoryBinding?(modelId: string): Promise<string | undefined>;
  nativeWebSearchCapability?(modelId: string): NativeWebSearchCapability;
  /** Pure binding facts, captured before dispatch. Absence means adapter metadata is unavailable. */
  describeRequest?(request: ModelRequest): ModelAdapterSnapshot;
  stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent>;
}

export interface FixedModel extends ModelAdapter {
  /** Immutable copies of the requests this adapter actually received. */
  readonly requests: readonly ModelRequest[];
}

/** Deterministic local adapter. No Provider, network, retries or implicit finish. */
export function createFixedModel(
  responses: readonly (readonly (ModelEvent | Error)[])[],
): FixedModel {
  const requests: ModelRequest[] = [];
  let nextResponse = 0;
  return {
    get requests() {
      return requests.map((request) => structuredClone(request));
    },
    async *stream(request, { signal }) {
      signal.throwIfAborted();
      requests.push(structuredClone(request));
      const events = responses[nextResponse++];
      if (!events) throw new Error('Fixed model response sequence exhausted.');
      for (const event of events) {
        signal.throwIfAborted();
        if (event instanceof Error) throw event;
        yield structuredClone(event);
      }
    },
  };
}
