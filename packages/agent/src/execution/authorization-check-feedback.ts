import { AgentError, type Json } from '../storage/types';

const failureDescriptions: Readonly<Record<string, string>> = {
  authorization_check_context_unavailable:
    'the verified conversation for this operation could not be prepared for review',
  authorization_check_preparation_unavailable:
    'the trusted Shell review facts could not be prepared for this operation',
  authorization_check_preparation_failed: 'preparing the trusted review materials failed',
  authorization_check_timeout: 'the approval check exceeded its time budget',
  model_failed: 'the approval model call failed',
  model_request_construction_failed:
    'the approval request could not be constructed locally before sending',
  model_request_serialization_failed:
    'the approval request could not be serialized locally before sending',
  model_request_format_rejected: 'the provider rejected the uncompressed review request (HTTP 415)',
  model_request_decode_failed:
    'the local approval request body could not be decoded before sending',
  model_context_overflow:
    'the complete approval request exceeded the approval model context window',
  model_request_body_too_large:
    'the complete approval request exceeded the provider request size limit',
  model_payment_required: 'the approval model provider reported a payment issue (HTTP 402)',
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable':
    'the approval model provider was unavailable',
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed': 'the approval model connection failed',
  'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete':
    'the approval model stream ended without a complete response',
  model_preparation_failed: 'the approval model request could not be prepared',
  artifact_reference_conflict:
    'the approval request could not be saved because an artifact identity conflicted',
  model_response_incomplete: 'the approval model response was incomplete',
  authorization_check_output_empty: 'the approval model returned no decision',
  authorization_check_output_limit:
    'the approval model reached its output token limit without a complete response',
  authorization_check_output_invalid: 'the approval model returned an invalid decision',
  check_not_succeeded: 'the approval check did not complete successfully',
};

/** Only a verified unavailable check may produce this feedback; adapter text stays private. */
export class AuthorizationCheckUnavailableError extends AgentError {
  readonly check: {
    decision: 'unavailable' | 'timeout';
    executionId: string;
    failureCode: string;
  };

  constructor(checkExecutionId: string, reason: string, result: Json) {
    const code =
      result && typeof result === 'object' && !Array.isArray(result) ? result.code : null;
    const failureCode =
      typeof code === 'string' && Object.hasOwn(failureDescriptions, code)
        ? code
        : reason === 'check_output_invalid'
          ? 'authorization_check_output_invalid'
          : 'check_not_succeeded';
    super(
      failureCode === 'authorization_check_timeout'
        ? 'authorization_check_timeout'
        : 'authorization_check_unavailable',
      failureCode === 'authorization_check_timeout'
        ? 'Automatic approval timed out without a decision. This operation was not executed because the current policy does not allow it to continue after a timeout. This is not a user refusal or cancellation. Continue the task using permitted operations; do not infer broader permissions.'
        : `Automatic approval could not complete: ${failureDescriptions[failureCode]}. This operation was not executed. No approval or rejection decision was made. This technical failure is not a user or policy refusal. Continue the task using permitted operations; any later request still follows its own approval rules.`,
    );
    this.check = {
      decision: failureCode === 'authorization_check_timeout' ? 'timeout' : 'unavailable',
      executionId: checkExecutionId,
      failureCode,
    };
  }
}
