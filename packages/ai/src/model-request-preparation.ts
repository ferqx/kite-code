/** Only use at a known local boundary before handing the request to the transport. */
const marker = Symbol.for('@kite-ai/ai.ModelRequestPreparationError.v1');
const codes = {
  construct: 'model_request_construction_failed',
  serialize: 'model_request_serialization_failed',
  decode: 'model_request_decode_failed',
} as const;
export class ModelRequestPreparationError extends Error {
  readonly code;
  readonly requestSent = false;
  readonly stage: keyof typeof codes;
  constructor(stage: keyof typeof codes) {
    if (!Object.hasOwn(codes, stage)) throw new Error('invalid_request_stage');
    super(codes[stage]);
    this.stage = stage;
    this.code = codes[stage];
    this.name = 'ModelRequestPreparationError';
    Object.defineProperty(this, marker, { value: true });
  }
  static isInstance(error: unknown): error is ModelRequestPreparationError {
    if (!(error instanceof Error)) return false;
    const value = error as ModelRequestPreparationError & { [marker]?: boolean };
    return (
      value[marker] === true &&
      Object.hasOwn(codes, value.stage) &&
      value.code === codes[value.stage] &&
      value.requestSent === false
    );
  }
}

// Keep the boundary synchronous. Never classify an asynchronous transport rejection by its name.
export function prepareModelRequest<T>(
  stage: ModelRequestPreparationError['stage'],
  prepare: () => T,
): T {
  try {
    return prepare();
  } catch {
    throw new ModelRequestPreparationError(stage);
  }
}
