import {
  ModelAccessError,
  ModelContextOverflowError,
  ModelRequestFormatError,
  ModelRequestLimitError,
  ModelRequestPreparationError,
} from '@kite-ai/ai';
import { AgentError } from '../storage/types';

export function internalModelFailureCode(error: unknown): string {
  if (
    ModelRequestFormatError.isInstance(error) ||
    ModelRequestPreparationError.isInstance(error) ||
    error instanceof AgentError ||
    (error instanceof ModelAccessError && error.code === 'model_payment_required')
  )
    return error.code;
  if (ModelContextOverflowError.isInstance(error) || ModelRequestLimitError.isInstance(error))
    return error.message;
  return 'model_failed';
}
