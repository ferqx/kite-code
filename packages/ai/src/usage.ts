import type { LanguageModelUsage } from 'ai';
import type { Json, ModelUsage } from './index';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function normalize(
  raw: Record<string, unknown> | undefined,
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  totalTokens: number | undefined,
  cached: number | undefined,
  written: number | undefined,
  reasoning: number | undefined,
): ModelUsage {
  // A single component cannot exceed the provider's entire request. Do not
  // assume equality: some providers also bill categories we cannot attribute.
  if (totalTokens !== undefined) {
    if (inputTokens !== undefined && inputTokens > totalTokens) {
      inputTokens = cached = written = undefined;
    }
    if (outputTokens !== undefined && outputTokens > totalTokens) {
      outputTokens = reasoning = undefined;
    }
  }
  const read =
    cached !== undefined && (inputTokens === undefined || cached <= inputTokens)
      ? cached
      : undefined;
  return {
    inputTokens: inputTokens ?? null,
    outputTokens: outputTokens ?? null,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(read === undefined ? {} : { cachedInputTokens: read }),
    ...(written !== undefined && (inputTokens === undefined || written <= inputTokens - (read ?? 0))
      ? { cacheWriteInputTokens: written }
      : {}),
    ...(reasoning !== undefined && (outputTokens === undefined || reasoning <= outputTokens)
      ? { reasoningTokens: reasoning }
      : {}),
    ...(raw ? { raw: JSON.parse(JSON.stringify(raw)) as Record<string, Json> } : {}),
  };
}

/** Preserve the actual usage object, including fields an SDK schema does not recognize. */
export function compatibleModelUsage(
  value: unknown,
  protocol: 'chat-completions' | 'responses' = 'chat-completions',
): ModelUsage {
  const raw = object(value);
  const responses = protocol === 'responses';
  const field = (chat: string, response: string, ...details: string[]) => {
    for (const name of responses ? [response, chat] : [chat, response]) {
      if (!details.length) {
        const value = count(raw?.[name]);
        if (value !== undefined) return value;
        continue;
      }
      const group = object(raw?.[name]);
      for (const detail of details) {
        const value = count(group?.[detail]);
        if (value !== undefined) return value;
      }
    }
    return undefined;
  };
  let input = field('prompt_tokens', 'input_tokens');
  const output = field('completion_tokens', 'output_tokens');
  const total = count(raw?.total_tokens);
  const reasoning =
    field(
      'completion_tokens_details',
      'output_tokens_details',
      'reasoning_tokens',
      'thinking_tokens',
    ) ?? count(raw?.reasoning_tokens);
  const directRead = count(raw?.cache_read_input_tokens);
  const directWrite =
    count(raw?.cache_created_input_tokens) ??
    count(raw?.cache_creation_input_tokens) ??
    count(raw?.cache_write_tokens);
  // Chat proxies can forward native Messages counters. An input_tokens alias
  // with separate cache buckets has two possible meanings. Only a matching
  // provider total disambiguates this shape; never silently undercount history.
  if (
    !responses &&
    count(raw?.prompt_tokens) === undefined &&
    input !== undefined &&
    (directRead || directWrite)
  ) {
    const inclusive = input + (directRead ?? 0) + (directWrite ?? 0);
    if (total === undefined || output === undefined) input = undefined;
    else if (total === inclusive + output) input = inclusive;
    else if (total !== input + output) input = undefined;
  }
  // Some Chat gateways report visible completion and separate reasoning. Require
  // an exact, independently reported total before treating them as disjoint.
  const separate =
    !responses &&
    count(raw?.prompt_tokens) !== undefined &&
    count(raw?.completion_tokens) !== undefined &&
    input !== undefined &&
    output !== undefined &&
    reasoning !== undefined &&
    total !== undefined &&
    total === input + output + reasoning;
  return normalize(
    raw,
    input,
    separate ? output + reasoning : output,
    total,
    field('prompt_tokens_details', 'input_tokens_details', 'cached_tokens') ??
      count(raw?.prompt_cache_hit_tokens) ??
      directRead ??
      count(raw?.cached_tokens),
    field(
      'prompt_tokens_details',
      'input_tokens_details',
      'cache_write_tokens',
      'cache_creation_tokens',
      'cache_creation_input_tokens',
    ) ?? directWrite,
    reasoning,
  );
}

// Keep just the counter evidence across frames. The public raw field is always the
// latest provider object. An ambiguous input alias can be resolved by a later total.
type Wire = Record<string, unknown>;
const streamEvidence = new WeakMap<ModelUsage, Wire>();
const inputNames = ['prompt_tokens', 'input_tokens'];
const outputNames = ['completion_tokens', 'output_tokens'];
const buckets = [
  {
    side: 'input',
    names: ['prompt_cache_hit_tokens', 'cache_read_input_tokens', 'cached_tokens'],
    groups: ['prompt_tokens_details', 'input_tokens_details'],
    details: ['cached_tokens'],
  },
  {
    side: 'input',
    names: ['cache_created_input_tokens', 'cache_creation_input_tokens', 'cache_write_tokens'],
    groups: ['prompt_tokens_details', 'input_tokens_details'],
    details: ['cache_write_tokens', 'cache_creation_tokens', 'cache_creation_input_tokens'],
  },
  {
    side: 'output',
    names: ['reasoning_tokens'],
    groups: ['completion_tokens_details', 'output_tokens_details'],
    details: ['reasoning_tokens', 'thinking_tokens'],
  },
];
function copyCounters(before: Wire, frame: Wire) {
  const merged: Wire = {};
  const supplied = (names: string[]) => names.some((k) => Object.hasOwn(frame, k));
  const copy = (names: string[], from: Wire) => {
    for (const k of names) if (Object.hasOwn(from, k)) merged[k] = from[k];
  };
  function replace(names: string[]) {
    if (!supplied(names)) {
      copy(names, before);
      return false;
    }
    copy(names, frame);
    return names.some((k) => Object.hasOwn(before, k) && frame[k] !== before[k]);
  }
  const inputChanged = replace(inputNames),
    outputChanged = replace(outputNames);
  if (Object.hasOwn(frame, 'total_tokens')) merged.total_tokens = frame.total_tokens;
  else if (!inputChanged && !outputChanged) copy(['total_tokens'], before);
  for (const { side, names, groups, details } of buckets) {
    const explicit =
      supplied(names) ||
      groups.some(
        (g) =>
          Object.hasOwn(frame, g) &&
          (!object(frame[g]) || details.some((k) => Object.hasOwn(object(frame[g])!, k))),
      );
    if (!explicit && (side === 'output' ? outputChanged : inputChanged)) continue;
    const source = explicit ? frame : before;
    copy(names, source);
    for (const g of groups) {
      const group = object(source[g]);
      if (group)
        for (const k of details)
          if (Object.hasOwn(group, k)) merged[g] = { ...object(merged[g]), [k]: group[k] };
    }
  }
  return merged;
}
export function streamModelUsage(
  previous: ModelUsage | undefined,
  raw: Wire,
  protocol: 'chat-completions' | 'responses' | undefined,
): ModelUsage {
  const before = previous && (streamEvidence.get(previous) ?? previous.raw);
  const evidence = copyCounters(before ?? {}, raw);
  const hasInput = inputNames.some((k) => Object.hasOwn(raw, k)),
    hasOutput = outputNames.some((k) => Object.hasOwn(raw, k));
  const total = count(evidence.total_tokens);
  if (total !== undefined && before) {
    const trial = compatibleModelUsage({ ...evidence, total_tokens: undefined }, protocol);
    const merged = compatibleModelUsage(evidence, protocol);
    const input = merged.inputTokens ?? trial.inputTokens,
      output = merged.outputTokens ?? trial.outputTokens;
    const conflict =
      (input ?? 0) + (output ?? 0) > total ||
      (input !== null &&
        output !== null &&
        // Chat gateways may send cache buckets or separate reasoning after the total.
        // Keep the original aliases until that evidence arrives.
        protocol === 'responses' &&
        input + output !== total &&
        Object.hasOwn(raw, 'total_tokens') &&
        (hasInput || hasOutput));
    if (conflict) {
      if (!Object.hasOwn(raw, 'total_tokens')) delete evidence.total_tokens;
      else {
        if (!hasInput) for (const name of inputNames) delete evidence[name];
        if (!hasOutput) for (const name of outputNames) delete evidence[name];
        for (const { side, names, groups } of buckets) {
          if (side === 'output' ? hasOutput : hasInput) continue;
          for (const name of [...names, ...groups])
            if (!Object.hasOwn(raw, name)) delete evidence[name];
        }
      }
    }
  }
  const result: ModelUsage = {
    ...compatibleModelUsage(evidence, protocol),
    raw: JSON.parse(JSON.stringify(raw)),
  };
  streamEvidence.set(result, evidence);
  return result;
}
/** Opaque SDK Models supply normalized facts; do not guess their wire protocol. */
export function sdkModelUsage(usage: LanguageModelUsage): ModelUsage {
  return normalize(
    usage.raw,
    count(usage.inputTokens),
    count(usage.outputTokens),
    count(usage.totalTokens),
    count(usage.inputTokenDetails.cacheReadTokens),
    count(usage.inputTokenDetails.cacheWriteTokens),
    count(usage.outputTokenDetails.reasoningTokens),
  );
}
