/** Safe failure classification and optional bounded provider diagnostic. */
const marker = Symbol.for('@kite-ai/ai.ModelAttemptError.v1');
const details = [
  'connection_refused',
  'connection_timeout',
  'name_resolution_failed',
  'connection_interrupted',
  'rate_limited',
  'request_timeout',
  'service_unavailable',
  'empty_response',
  'missing_terminal',
  'output_identity_conflict',
  'output_text_conflict',
  'tool_input_incomplete',
  'length_limit',
] as const;
export type ModelAttemptDetail = (typeof details)[number];
export class ModelAttemptError extends Error {
  readonly reason: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
  readonly detail?: ModelAttemptDetail;
  declare readonly providerMessage?: string;
  readonly retrySafety: 'safe' | 'unknown' | 'unsafe';
  constructor(
    reason: ModelAttemptError['reason'],
    detail?: ModelAttemptDetail,
    retrySafety: ModelAttemptError['retrySafety'] = 'unknown',
    providerMessage?: string,
  ) {
    super(`MODEL_ATTEMPT_RETRYABLE_FAILURE:${reason}`);
    if (detail !== undefined && !details.includes(detail))
      throw new Error('invalid_model_failure_detail');
    if (providerMessage !== undefined && !validProviderMessage(providerMessage))
      throw new Error('invalid_model_provider_message');
    this.name = 'ModelAttemptError';
    this.reason = reason;
    this.detail = detail;
    this.retrySafety = retrySafety;
    if (providerMessage !== undefined) this.providerMessage = providerMessage;
    Object.defineProperty(this, marker, { value: true });
  }
  /** The independently built AI root and SDK entries can own distinct constructors. */
  static isInstance(error: unknown): error is ModelAttemptError {
    if (!(error instanceof Error)) return false;
    const value = error as ModelAttemptError & { [marker]?: boolean };
    return (
      value[marker] === true &&
      ['safe', 'unknown', 'unsafe'].includes(value.retrySafety) &&
      (value.detail === undefined || details.includes(value.detail)) &&
      (value.providerMessage === undefined || validProviderMessage(value.providerMessage)) &&
      ['provider_unavailable', 'connection_failed', 'stream_incomplete'].includes(value.reason) &&
      value.message === `MODEL_ATTEMPT_RETRYABLE_FAILURE:${value.reason}`
    );
  }
}

function validProviderMessage(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

/** Only known system codes; never inspect or retain remote messages, URLs or bodies. */
export function modelConnectionDetail(error: unknown): ModelAttemptDetail | undefined {
  const codes: Record<string, ModelAttemptDetail> = {
    ECONNREFUSED: 'connection_refused',
    ETIMEDOUT: 'connection_timeout',
    UND_ERR_CONNECT_TIMEOUT: 'connection_timeout',
    UND_ERR_HEADERS_TIMEOUT: 'request_timeout',
    UND_ERR_BODY_TIMEOUT: 'request_timeout',
    ENOTFOUND: 'name_resolution_failed',
    EAI_AGAIN: 'name_resolution_failed',
    ECONNRESET: 'connection_interrupted',
    EPIPE: 'connection_interrupted',
    UND_ERR_SOCKET: 'connection_interrupted',
    ENETDOWN: 'connection_interrupted',
    ENETUNREACH: 'connection_interrupted',
    EHOSTDOWN: 'connection_interrupted',
    EHOSTUNREACH: 'connection_interrupted',
    ConnectionClosed: 'connection_interrupted',
    ConnectionRefused: 'connection_refused',
  };
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    const code = (error as Error & { code?: unknown }).code;
    if (typeof code === 'string' && Object.hasOwn(codes, code)) return codes[code];
    error = error.cause;
  }
  return undefined;
}
