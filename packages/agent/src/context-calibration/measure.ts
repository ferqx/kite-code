import {
  type ContextProjectionInput,
  projectModelContext,
  sameContextMessage,
} from '../context-estimate';

const prior = [0.13, 0.47, 0.22, 0.34, 0.45, 0.045, 0.45, 0.71, 0.8] as const;
export function countTextChunk(s: string, f = Array<number>(24).fill(0)): number {
  let t = 0,
    prev = 0,
    alpha = 0,
    spaces = 0;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    const k =
      (n >= 97 && n <= 122) || (n >= 65 && n <= 90)
        ? 0
        : n >= 48 && n <= 57
          ? 3
          : n === 10
            ? 6
            : n <= 32
              ? 5
              : n < 128
                ? 4
                : n >= 0x3400 && n <= 0x9fff
                  ? 7
                  : 8;
    f[k]!++;
    t += prior[k];
    if (k === 0) {
      if (!alpha) {
        f[1]!++;
        t += prior[1];
        if (prev === 32) f[9]!++;
        else if (prev === 95) f[10]!++;
        else if (prev >= 48 && prev <= 57) f[11]!++;
      } else if (n <= 90 && prev >= 97) {
        f[2]!++;
        t += prior[2];
      }
      if (n <= 90) f[12]!++;
      if (++alpha > 8) f[13]!++;
    } else alpha = 0;
    if (k === 3) {
      if (prev < 48 || prev > 57) f[14]!++;
      if (i > 0 && s.charCodeAt(i - 1) === 46) f[15]!++;
    }
    if (k === 4) {
      if (
        prev > 32 &&
        prev < 128 &&
        !((prev >= 48 && prev <= 57) || (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122))
      )
        f[16]!++;
      if (prev === n) f[17]!++;
      if (n === 95 || n === 47 || n === 92) f[18]!++;
      if (n === 34 || n === 39) f[19]!++;
    }
    if (k === 5) {
      if (++spaces === 2) f[20]!++;
      if (spaces > 1) f[21]!++;
    } else spaces = 0;
    if (k === 7 && !(prev >= 0x3400 && prev <= 0x9fff)) f[22]!++;
    if (k === 8 && n >= 0xd800 && n <= 0xdfff) f[23]!++;
    prev = n;
  }
  return Math.round(t);
}
export function measureProjection(input: ContextProjectionInput, unreliable = false) {
  const { request } = input;
  const f = Array<number>(24).fill(0);
  // Cache per projection only. Repeated chunks still contribute all 24 features.
  const chunks = new Map<string, { features: number[]; tokens: number }>();
  const count = (s: string) => {
    let entry = chunks.get(s);
    if (!entry) {
      const features = Array<number>(f.length).fill(0);
      entry = { features, tokens: countTextChunk(s, features) };
      if (chunks.size >= 128) chunks.delete(chunks.keys().next().value!);
      chunks.set(s, entry);
    }
    for (let i = 0; i < f.length; i++) f[i]! += entry.features[i]!;
    return entry.tokens;
  };
  const p = projectModelContext(
    request,
    unreliable ? undefined : input.baseline,
    count,
    unreliable ? undefined : input.measuredOutputs,
  );
  let cipher = 0;
  let prefix = 0,
    newImage = false;
  for (const message of request.messages) {
    const previous = p.source === 'reported_baseline' && input.baseline?.request.messages[prefix];
    if (previous && sameContextMessage(previous, message)) {
      prefix++;
      continue;
    }
    if (message.images?.length) newImage = true;
    if (
      !unreliable &&
      message.sourceIds?.length === 1 &&
      input.measuredOutputs?.has(message.sourceIds[0]!)
    )
      continue;
    const value = message.continuation;
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      value.protocol !== 'responses' ||
      !Array.isArray(value.content)
    )
      continue;
    for (const piece of value.content) {
      const part = piece as {
        type?: unknown;
        providerOptions?: { openai?: { reasoningEncryptedContent?: unknown } };
      } | null;
      const data = part?.providerOptions?.openai?.reasoningEncryptedContent;
      if (part?.type === 'reasoning' && typeof data === 'string') cipher += data.length;
    }
  }
  const base = p.source === 'reported_baseline';
  return {
    projection: p,
    measurement: {
      f,
      cipher,
      measured: p.measuredInputTokens,
      raw: p.totalInputTokens,
      base,
      unreliable,
      newImage,
    },
  };
}
export function measure(input: ContextProjectionInput, unreliable = false) {
  return measureProjection(input, unreliable).measurement;
}
export type Measurement = ReturnType<typeof measure>;
