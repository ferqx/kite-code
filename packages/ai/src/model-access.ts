/** Explicit access rejection without provider response details. */
const modelAccessFailure = {
  401: 'model_authentication_failed',
  402: 'model_payment_required',
  403: 'model_permission_denied',
} as const;

export class ModelAccessError extends Error {
  readonly code: (typeof modelAccessFailure)[keyof typeof modelAccessFailure];

  constructor(status: keyof typeof modelAccessFailure) {
    const code = modelAccessFailure[status];
    super(code);
    this.name = 'ModelAccessError';
    this.code = code;
  }
}
