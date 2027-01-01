import { createHmac, randomBytes } from 'node:crypto';
import type { Json } from '../extensions';
import { restrictedReviewText } from './review-material';

// Only an exact, explicit user quotation can match. The keyed proof is
// specific to one approval and cannot be used as an unkeyed text digest.
const key = randomBytes(32);
export function formComparison(identity: string, text: string) {
  if (!text || text.length > 512 || restrictedReviewText(text) || /\p{C}/u.test(text)) return;
  return createHmac('sha256', key)
    .update(JSON.stringify([identity, text]))
    .digest('hex');
}

export function matchesFormQuote(args: Record<string, Json>, context?: Json[]) {
  if (
    typeof args.formComparison !== 'string' ||
    !/^[a-f0-9]{64}$/.test(args.formComparison) ||
    typeof args.identity !== 'string' ||
    args.method !== 'click'
  )
    return false;
  for (const item of context ?? []) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      item.source !== 'user' ||
      item.kind === 'ask_user' ||
      typeof item.text !== 'string'
    )
      continue;
    for (const match of item.text
      .slice(0, 32768)
      .matchAll(
        /“([^“”]{1,512})”|「([^「」]{1,512})」|"([^"\n]{1,512})"|‘([^‘’]{1,512})’|«([^«»]{1,512})»/gu,
      )) {
      const literal = match.slice(1).find(Boolean);
      if (literal && formComparison(args.identity, literal) === args.formComparison) return true;
    }
  }
  return false;
}
