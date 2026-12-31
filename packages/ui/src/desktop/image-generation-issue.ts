import { displayText } from './i18n';

import type { Message } from './types';

const failures = () =>
  new Map([
    [
      'image_generation_processor_unavailable',
      displayText('activity', 'imageVerificationUnavailable'),
    ],
    [
      'image_generation_validation_interrupted',
      displayText('activity', 'imageVerificationIncomplete'),
    ],
    [
      'image_generation_unavailable',
      displayText('activity', 'imageGenerationUnavailableCheckProviderAndModel'),
    ],
    [
      'image_generation_connection_unavailable',
      displayText('activity', 'connectionUnavailableCheckSignInOrApi'),
    ],
    [
      'image_generation_model_disabled',
      displayText('activity', 'enableAnImageModelInProvidersModels'),
    ],
    [
      'image_generation_model_unavailable',
      displayText('activity', 'checkImageModelAvailabilityAndAccountPermissions'),
    ],
    [
      'image_generation_invalid_prompt',
      displayText('activity', 'imageDescriptionEmptyOrTooLongEdit'),
    ],
    [
      'image_generation_moderation_blocked',
      displayText('activity', 'providerContentReviewFailedReviseTheImage'),
    ],
    [
      'image_generation_insufficient_quota',
      displayText('activity', 'imageQuotaExceededCheckBalanceAndUsage'),
    ],
    ['image_generation_rate_limit', displayText('activity', 'tooManyImageRequestsTryLater')],
    [
      'image_generation_http_400',
      displayText('activity', 'providerDeclinedRequestCheckDescriptionAndImage'),
    ],
    [
      'image_generation_http_401',
      displayText('activity', 'authenticationFailedSignInAgainOrCheck'),
    ],
    [
      'image_generation_http_402',
      displayText('activity', 'billingFailedCheckBalanceAndBillingSettings'),
    ],
    [
      'image_generation_http_403',
      displayText('activity', 'requestDeniedCheckImageGenerationPermissions'),
    ],
    ['image_generation_http_404', displayText('activity', 'checkSupportForTheImageApiAnd')],
    [
      'image_generation_http_413',
      displayText('activity', 'requestTooLargeShortenTheImageDescription'),
    ],
    [
      'image_generation_http_422',
      displayText('activity', 'providerCouldNotProcessRequestCheckDescription'),
    ],
    ['image_generation_http_429', displayText('activity', 'providerRateOrQuotaLimitReachedCheck')],
    ['image_generation_too_large', displayText('activity', 'imageNotSavedOriginalExceeds16Mib')],
    [
      'image_generation_invalid_response',
      displayText('activity', 'noUsableImageReturnedCheckPngOutput'),
    ],
    [
      'image_generation_invalid_image',
      displayText('activity', 'pngValidationFailedImageNotSavedCheck'),
    ],
  ]);

function unknownReason(text: string) {
  switch (text.split('.', 1)[0]) {
    case 'image_generation_interrupted':
      return displayText('activity', 'interruptedAfterSending');
    case 'image_generation_transport_failed':
      return displayText('activity', 'lostConnectionToProvider');
    case 'image_generation_timeout':
    case 'image_generation_http_408':
    case 'image_generation_http_504':
      return displayText('activity', 'timedOutWaitingForTheImage');
    default:
      return /^image_generation_http_5\d\d(?:\.|$)/.test(text)
        ? displayText('activity', 'providerServiceError')
        : '';
  }
}

/** The receipt controls the outcome. Never infer a rejection or a charge from prose. */
export function imageGenerationIssue(message: Message) {
  if (
    message.toolName !== 'generate_image' ||
    message.dispatchCommitted === false ||
    message.approval?.state === 'rejected' ||
    message.decisionRefresh
  )
    return;
  if (
    message.status === 'unknown' &&
    ['image_generation_delivery_unconfirmed', 'image_generation_cleanup_unconfirmed'].includes(
      message.text.trim(),
    )
  )
    return {
      title: displayText('activity', 'imageResultUnconfirmed'),
      description:
        message.text.trim() === 'image_generation_delivery_unconfirmed'
          ? displayText('activity', 'imageDeliveryUnconfirmed')
          : displayText('activity', 'imageVerificationIncomplete'),
    };
  if (message.status === 'unknown')
    return {
      title: displayText('activity', 'imageResultUnconfirmed'),
      description: displayText('activity', 'theProviderMayHaveChargedYouCheck', [
        unknownReason(message.text.trim()),
      ]),
    };
  if (message.status === 'failed')
    return {
      title: displayText('activity', 'imageGenerationFailed'),
      description:
        failures().get(message.text.trim()) ??
        displayText('activity', 'noUsableImageCheckToolDetailsAnd'),
    };
  if (message.status === 'cancelled' && message.dispatchCommitted)
    return { title: displayText('activity', 'imageGenerationStopped'), description: undefined };
  return undefined;
}
