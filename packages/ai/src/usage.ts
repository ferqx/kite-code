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
