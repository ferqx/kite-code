import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
} from './components/ui/alert-dialog';
import { useTranslation } from './i18n';

export const messageTokenLimit = 100_000;
export type MessageLimitReason =
  | 'messageEnvelopeTooLong'
  | 'promptAndCommentsTooLong'
  | 'messageEstimateFailed';

// Short text cannot exceed the token limit: byte-pair encoding starts with bytes.
// Defer the vocabulary and cap work on long unbroken runs, like context-estimate.ts.
export function exceedsMessageTokens(text: string): false | Promise<boolean> {
  if (
    text.length * 3 <= messageTokenLimit ||
    new TextEncoder().encode(text).length <= messageTokenLimit
  )
    return false;
  return estimateLongMessage(text);
}
async function estimateLongMessage(text: string) {
  const { countTokens } = await import('gpt-tokenizer/encoding/cl100k_base');
  const counts = new Map<string, number>();
  const disallowedSpecial = new Set<string>();
  let total = 0;
  let yieldAt = performance.now() + 12;
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + 1024, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    const chunk = text.slice(start, end);
    let count = counts.get(chunk);
    if (count === undefined) {
      count = countTokens(chunk, { disallowedSpecial });
      if (counts.size >= 128) counts.delete(counts.keys().next().value!);
      counts.set(chunk, count);
    }
    total += count;
    if (total > messageTokenLimit) return true;
    start = end;
    if (performance.now() > yieldAt) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      yieldAt = performance.now() + 12;
    }
  }
  return false;
}

export function MessageLimitDialog({
  reason,
  close,
  focus,
}: {
  reason: MessageLimitReason;
  close: () => void;
  focus?: () => void;
}) {
  const t = useTranslation('activity');
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <AlertDialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (focus) {
            event.preventDefault();
            focus();
          }
        }}
      >
        <AlertDialogTitle>{t(reason)}</AlertDialogTitle>
        <AlertDialogFooter>
          <AlertDialogAction>{t('messageLimitDismiss')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
