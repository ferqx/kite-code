import { displayText } from '@kite-ai/ui/desktop/messages';

export function imageRequestOutcomeUnknown(reason: unknown): boolean {
  return (
    reason === 'image_window_outcome_unknown' ||
    reason === 'image_observation_outcome_unknown' ||
    reason === 'image_delivery_outcome_unknown'
  );
}

/** Only persisted, closed reason codes determine this copy. Never display provider text,
 * archived paths, hashes, or a speculative HTTP/network cause in the transcript. */
export function nativeImageFailure(
  reason: string | null | undefined,
): { summary: string; text: string } | undefined {
  if (imageRequestOutcomeUnknown(reason))
    return {
      summary: displayText('content', 'imageResultUnconfirmed'),
      text: displayText('content', 'automaticResendsStoppedCheckSavedRepliesAnd'),
    };
  switch (reason) {
    case 'image_member_provider_limit':
      return {
        summary: displayText('content', 'singleImageStillExceedsProviderLimit'),
        text: displayText('content', 'theProviderRejectedASingleImageUse'),
      };
    case 'image_context_too_large':
      return {
        summary: displayText('content', 'previousImageTotalExceededLimit'),
        text: displayText('content', 'previousRunStoppedSendTextSpecifyingWhich'),
      };
    case 'image_window_member_too_large':
    case 'image_member_local_limit':
      return {
        summary: displayText('content', 'imageExceedsCurrentLimit'),
        text: displayText('content', 'imageWasNotResizedOrOmittedAutomatically'),
      };
    case 'model_request_body_too_large':
      return {
        summary: displayText('content', 'requestExceedsProviderLimit'),
        text: displayText('content', 'requestRejectedWithoutRetryReduceInputOr'),
      };
    case 'image_delivery_limit':
      return {
        summary: displayText('content', 'imageRequestStillRejected'),
        text: displayText('content', 'automaticRetriesStoppedReduceContentOrSwitch'),
      };
    case 'image_source_missing':
      return {
        summary: displayText('content', 'savedImageUnavailable'),
        text: displayText('content', 'managedCopyMissingProvideTheOriginalAnd'),
      };
    case 'image_source_unverified':
    case 'image_window_scope_invalid':
    case 'tool_images_invalid':
    case 'image_window_invalid_input':
      return {
        summary: displayText('content', 'imageSourceUnverified'),
        text: displayText('content', 'processingStoppedProvideAnAccessibleOriginalOr'),
      };
    case 'image_window_not_dispatched':
      return {
        summary: displayText('content', 'imageRequestNotSent'),
        text: displayText('content', 'chatOrAccessChangedCheckTheChat'),
      };
    case 'image_observation_invalid':
    case 'image_observation_incomplete':
    case 'image_delivery_unconfirmed':
      return {
        summary: displayText('content', 'imageProcessingIncomplete'),
        text: displayText('content', 'successUnconfirmedCheckSavedResultsAndSpecify'),
      };
    case 'image_delivery_pending':
      return {
        summary: displayText('content', 'imagesStillPending'),
        text: displayText('content', 'deliveryUnconfirmedFinishImageProcessingBeforeCompacting'),
      };
    default:
      return undefined;
  }
}
