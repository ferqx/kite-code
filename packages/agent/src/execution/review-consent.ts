import type { Json } from '../storage/types';
import { privateActionMaterial } from './action-assessment';
import { textHash } from './review-history';
import { privateValue } from './shell-assessment';

// Bind a reference to the operation, the ordered authority record and the
// actual complete user event. Only the reference is copied into model output.
// The original text remains local to adjudication and is never persisted.
function object(v: Json | undefined) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
}
export function userSources(context: Json[], fingerprint: string, precise = false) {
  const entries = new Map<string, string>();
  if (
    !precise &&
    !context.some(
      (c) =>
        c &&
        typeof c === 'object' &&
        !Array.isArray(c) &&
        c.source === 'user' &&
        typeof c.text === 'string' &&
        c.text.length > 240,
    )
  )
    return entries;
  const key = textHash(JSON.stringify([fingerprint, context])).slice(0, 24);
  function bind(path: string, text: Json | undefined) {
    if (typeof text !== 'string') return;
    const value = text.trim();
    if (value && !privateValue.test(value) && !privateActionMaterial(value))
      entries.set(path + '.' + key, value);
  }
  for (const [index, row] of context.entries()) {
    const event = object(row);
    if (event?.source !== 'user') continue;
    const path = 'context[' + index + ']';
    if (event.kind !== 'ask_user' && !event.questions) bind(path, event.text);
    else if (Array.isArray(event.questions)) {
      // An answer must stand on its own. Never reference question wording,
      // unselected options or an aggregate of separate user decisions.
      for (const [i, raw] of event.questions.entries()) {
        const answer = object(raw);
        const prefix = path + '.questions[' + i + ']';
        bind(prefix + '.text', answer?.text);
        if (Array.isArray(answer?.selectedOptions))
          for (const [j, selected] of answer.selectedOptions.entries())
            bind(prefix + '.selectedOptions[' + j + '].label', object(selected)?.label);
      }
    }
  }
  return entries;
}

export function resolveConsent(sources: ReadonlyMap<string, string>, source: Json | undefined) {
  if (source === null) return;
  if (typeof source !== 'string' || !sources.has(source)) throw Error('invalid_consent_source');
  return sources.get(source);
}
