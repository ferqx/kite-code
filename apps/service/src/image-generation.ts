import { AgentError } from '@kite-ai/agent';
import type { ImageGenerationPort } from '@kite-ai/agent/files';
import { discoverProviderModels, safeProviderEndpoint } from './model-providers';

const maxBytes = 16 * 1024 * 1024;
const maxEncoded = 4 * Math.ceil(maxBytes / 3);
const maxResponse = maxEncoded + 64 * 1024;
const defaultOpenAIImageModel = 'gpt-image-2.6-sunburst';
// Codex login uses its own server-side model mapping, independent of the public API catalog.
const codexImageModel = 'gpt-image-2';

/** Stable release names only. A dated snapshot, preview, or similarly named fine-tune is not a release channel. */
export function latestOpenAIImageModel(names: readonly string[], disabled?: ReadonlySet<string>) {
  const releases = names.flatMap((name) => {
    const match = /^gpt-image-([1-9]\d{0,8})(?:\.(0|[1-9]\d{0,8}))?(?:-(sunburst|flare))?$/.exec(
      name,
    );
    if (!match || Number(match[1]) < 2) return [];
    const variant = match[3] === 'sunburst' ? 2 : match[3] === 'flare' ? 0 : 1;
    return [{ name, major: Number(match[1]), minor: Number(match[2] ?? 0), variant }];
  });
  if (!releases.length)
    return disabled?.has(defaultOpenAIImageModel) ? undefined : defaultOpenAIImageModel;
  releases.sort(
    (a, b) =>
      b.major - a.major ||
      b.minor - a.minor ||
      b.variant - a.variant ||
      a.name.localeCompare(b.name),
  );
  return releases.find(({ name }) => !disabled?.has(name))?.name;
}

async function readImagePayload(response: Response, signal: AbortSignal, limit: number) {
  signal.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) throw new AgentError('image_generation_invalid_response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (Number(response.headers.get('content-length')) > limit)
      throw new AgentError('image_generation_too_large');
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new AgentError('image_generation_too_large');
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
  signal.throwIfAborted();
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
    ) as { data?: unknown; error?: { code?: unknown } } | null;
  } catch {
    throw new AgentError('image_generation_invalid_response');
  }
}

// Only translate documented discriminators. Error messages can echo private
// prompts and upstream credentials and must never enter a tool receipt.
async function rejectionCode(response: Response, signal: AbortSignal) {
  const fallback = `image_generation_http_${response.status}`;
  if (![400, 402, 403, 404, 422, 429].includes(response.status)) {
    void response.body?.cancel().catch(() => {});
    return fallback;
  }
  const payload = await readImagePayload(
    response,
    AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    16 * 1024,
  ).catch(() => null);
  switch (payload?.error?.code) {
    case 'moderation_blocked':
    case 'content_policy_violation':
      return 'image_generation_moderation_blocked';
    case 'insufficient_quota':
    case 'billing_hard_limit_reached':
      return 'image_generation_insufficient_quota';
    case 'rate_limit_exceeded':
      return 'image_generation_rate_limit';
    case 'model_not_found':
      return 'image_generation_model_unavailable';
    default:
      return fallback;
  }
}

async function readImage(response: Response, signal: AbortSignal) {
  const value = await readImagePayload(response, signal, maxResponse);
  const invalid = new AgentError('image_generation_invalid_response');
  if (!Array.isArray(value?.data) || value.data.length !== 1 || value.error) throw invalid;
  const encoded = value.data[0]?.b64_json;
  if (typeof encoded !== 'string' || !encoded || encoded.length % 4 !== 0) throw invalid;
  if (encoded.length > maxEncoded) throw new AgentError('image_generation_too_large');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > maxBytes) throw new AgentError('image_generation_too_large');
  if (!bytes.length || bytes.toString('base64') !== encoded) throw invalid;
  return bytes;
}

/** A separate billed request. Never follow redirects, fetch image URLs, or retry an ambiguous POST. */
export function imageGenerationBinding(
  options: {
    baseURL: string;
    transport: typeof fetch;
  } & (
    | { provider: 'codex'; authorization: (runId: string) => Record<string, string> }
    | { provider: 'openai'; apiKey?: string; disabledModels?: ReadonlySet<string> }
  ),
): ImageGenerationPort {
  return async ({ prompt, runId, signal }) => {
    signal.throwIfAborted();
    let endpoint: string;
    let headers: Headers;
    try {
      endpoint = `${safeProviderEndpoint(options.baseURL)}/images/generations`;
      if (options.provider === 'openai' && !options.apiKey)
        return { outcome: 'failed', code: 'image_generation_connection_unavailable' };
      headers = new Headers(
        options.provider === 'codex'
          ? options.authorization(runId)
          : { authorization: `Bearer ${options.apiKey}` },
      );
      headers.set('accept', 'application/json');
      headers.set('content-type', 'application/json');
    } catch {
      return { outcome: 'failed', code: 'image_generation_connection_unavailable' };
    }
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
    let model = codexImageModel;
    if (options.provider === 'openai') {
      // A restricted key may allow Images but not model discovery. No prompt goes to /models.
      const names = await discoverProviderModels(
        options.baseURL,
        options.apiKey,
        AbortSignal.any([requestSignal, AbortSignal.timeout(3000)]),
        options.transport,
      ).catch(() => []);
      if (requestSignal.aborted)
        return { outcome: 'cancelled', code: 'image_generation_cancelled' };
      const latest = latestOpenAIImageModel(names, options.disabledModels);
      if (!latest) return { outcome: 'failed', code: 'image_generation_model_disabled' };
      model = latest;
    }
    try {
      const response = await options.transport(endpoint, {
        method: 'POST',
        headers,
        signal: requestSignal,
        credentials: 'omit',
        redirect: 'manual',
        body: JSON.stringify({
          model,
          prompt,
          n: 1,
          output_format: 'png',
          size: 'auto',
          quality: 'auto',
        }),
      });
      if (!response.ok) {
        return {
          outcome: response.status >= 500 || response.status === 408 ? 'outcome_unknown' : 'failed',
          code: await rejectionCode(response, requestSignal),
        };
      }
      const bytes = await readImage(response, requestSignal);
      return { outcome: 'succeeded', bytes, requestedModel: model };
    } catch (error) {
      if (
        error instanceof AgentError &&
        ['image_generation_invalid_response', 'image_generation_too_large'].includes(error.code)
      )
        return { outcome: 'failed', code: error.code };
      return {
        outcome: 'outcome_unknown',
        code: signal.aborted
          ? 'image_generation_interrupted'
          : requestSignal.aborted
            ? 'image_generation_timeout'
            : 'image_generation_transport_failed',
      };
    }
  };
}
