import { displayText } from './i18n';
import { canDisplayToolOutcome } from './tool-receipt-display';

import type { Message, WebFetchBatchPage } from './types';

type WebFetchBatchDisplay = {
  readonly pages: readonly WebFetchBatchPage[];
  readonly succeeded: number;
  readonly label: string;
};

/** Read only host-projected facts, never infer a batch outcome from requests or page body text. */
export function webFetchBatchDisplay(message: Message): WebFetchBatchDisplay | undefined {
  const input = message.webFetchBatch?.pages;
  if (
    message.toolName !== 'web_fetch' ||
    !message.settled ||
    !canDisplayToolOutcome(message) ||
    message.dispatchCommitted === false ||
    message.decisionRefresh ||
    message.toolStopping ||
    (message.approval && message.approval.state !== 'approved') ||
    (message.status !== 'completed' && message.status !== 'failed') ||
    !Array.isArray(input) ||
    input.length < 1 ||
    input.length > 5
  )
    return;
  if (input.some((page) => !page || !Number.isSafeInteger(page.index))) return;
  const pages = [...input].sort((left, right) => left.index - right.index);
  if (
    pages.some(
      (page, index) =>
        page.index !== index || (page.outcome !== 'succeeded' && page.outcome !== 'failed'),
    )
  )
    return;
  const succeeded = pages.filter((page) => page.outcome === 'succeeded').length;
  const anyPageSucceeded = succeeded > 0;
  if ((message.status === 'completed') !== anyPageSucceeded) return;
  return {
    pages,
    succeeded,
    label: anyPageSucceeded
      ? succeeded < pages.length
        ? displayText('activity', 'partialPageRead', [succeeded, pages.length])
        : pages.length > 1
          ? displayText('activity', 'checkedMultiplePages')
          : displayText('activity', 'checked')
      : displayText('activity', 'failedToReadPage'),
  };
}

/** Known categories and a validated HTTP status are the only displayable failure details. */
export function webFetchPageLabel(page: WebFetchBatchPage): string {
  if (page.outcome === 'succeeded') return displayText('activity', 'readSuccessfully');
  switch (page.reason) {
    case 'invalid_url':
      return displayText('activity', 'invalidUrl');
    case 'denied':
      return displayText('activity', 'pageAccessDenied');
    case 'timeout':
      return displayText('activity', 'readTimedOut');
    case 'http': {
      const status = page.httpStatus;
      return typeof status === 'number' &&
        Number.isSafeInteger(status) &&
        status >= 100 &&
        status <= 599 &&
        (status < 200 || status >= 300)
        ? displayText('activity', 'readFailedHttp', [status])
        : displayText('activity', 'noReadablePageContent');
    }
    default:
      return displayText('activity', 'noBodyText');
  }
}
