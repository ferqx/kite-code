import { createHash } from 'node:crypto';
import { restrictedReviewText } from '../permissions/review-material';
import type { Json } from '../storage/types';
import { privateActionMaterial } from './action-assessment';
import { privateValue } from './shell-assessment';

// Give the independent reviewer the original parameter structure, not just
// derived facts. Protected material stays local and is marked as withheld.
export function reviewArguments(input: Json, protectedSourceHashes = new Set<string>()) {
  let withheld = 0;
  function protectedText(value: string) {
    return restrictedReviewText(value) || privateValue.test(value) || privateActionMaterial(value);
  }
  function project(value: Json): Json {
    if (
      typeof value === 'string' &&
      (protectedText(value) ||
        (protectedSourceHashes.size > 0 &&
          protectedSourceHashes.has(createHash('sha256').update(value).digest('hex'))))
    ) {
      withheld++;
      return { withheld: 'protected' };
    }
    if (Array.isArray(value)) return value.map(project);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).flatMap(([key, child]) => {
          if (protectedText(key) || privateActionMaterial(JSON.stringify({ [key]: 0 }))) {
            withheld++;
            return [];
          }
          return [[key, project(child)]];
        }),
      );
    }
    return value;
  }
  const toolArguments = project(input);
  return { toolArguments, ...(withheld ? { withheldArgumentCount: withheld } : {}) };
}
