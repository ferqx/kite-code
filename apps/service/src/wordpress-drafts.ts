import { Buffer } from 'node:buffer';
import { z } from 'zod';

const requestWindowMs = 12_000;
const maxResponseBytes = 32 * 1024;
const siteCredentials = z.strictObject({
  site: z.string().trim().min(1).max(2_048),
  username: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^:\p{Cc}]+$/u),
  applicationPassword: z
    .string()
    .max(64)
    .transform((value) => value.replace(/ /g, ''))
    .pipe(z.string().regex(/^[a-z0-9]{24}$/i)),
});

export const wordpressDraftInput = z.strictObject({
  title: z.string().trim().min(1).max(500),
  content: z.string().trim().min(1).max(100_000),
});

const postId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const draftReceipt = z.object({ id: postId, status: z.literal('draft') });
const credentialProof = z.object({ uuid: z.uuid() });
const self = z.object({
  id: postId,
  // Application Passwords inherit the WordPress user's full privileges. Require a
  // contributor-equivalent identity so publishing is disallowed at the site too.
  capabilities: z.object({
    edit_posts: z.literal(true),
    publish_posts: z.literal(false).optional(),
  }),
});

export type WordPressCredentials = z.input<typeof siteCredentials>;
export type WordPressDraftInput = z.input<typeof wordpressDraftInput>;

export type WordPressDraftErrorCode =
  | 'wordpress_invalid_connection'
  | 'wordpress_invalid_draft'
  | 'wordpress_auth_failed'
  | 'wordpress_connection_failed'
  | 'wordpress_draft_rejected'
  | 'wordpress_draft_outcome_unknown';

export class WordPressDraftError extends Error {
  readonly code: WordPressDraftErrorCode;
  constructor(code: WordPressDraftErrorCode) {
    super(code);
    this.code = code;
  }
}

function siteUrl(raw: string) {
  if (/[\\?#\p{Cc}]/u.test(raw)) throw new WordPressDraftError('wordpress_invalid_connection');
  const parsed = URL.parse(raw);
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname)
    throw new WordPressDraftError('wordpress_invalid_connection');
  // REST URLs are built locally, never accepted from a tool input or API response.
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/`;
  return parsed;
}

export function normalizeWordPressCredentials(input: WordPressCredentials) {
  const parsed = siteCredentials.safeParse(input);
  if (!parsed.success) throw new WordPressDraftError('wordpress_invalid_connection');
  return { ...parsed.data, site: siteUrl(parsed.data.site).href };
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    throw new Error('wordpress_response_invalid');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('wordpress_response_invalid');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxResponseBytes) throw new Error('wordpress_response_too_large');
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** The sole mutation in this client creates a fresh draft; there is no generic REST passthrough. */
// The integration owner must inject an admitted transport tied to this installation's site.
// Deliberately do not fall back to ambient fetch for arbitrary, not-yet-bound hosts.
export function createWordPressDraftClient(
  input: WordPressCredentials,
  request: (url: URL, init: RequestInit) => Promise<Response>,
) {
  const { site, username, applicationPassword } = normalizeWordPressCredentials(input);
  const base = new URL(site);
  const authorization = `Basic ${Buffer.from(`${username}:${applicationPassword}`).toString('base64')}`;
  const introspect = new URL('wp-json/wp/v2/users/me/application-passwords/introspect', base);
  introspect.searchParams.set('_fields', 'uuid');
  const user = new URL('wp-json/wp/v2/users/me', base);
  user.searchParams.set('context', 'edit');
  user.searchParams.set('_fields', 'id,capabilities');
  const posts = new URL('wp-json/wp/v2/posts', base);
  posts.searchParams.set('_fields', 'id,status');

  function send(target: URL, signal?: AbortSignal, body?: string) {
    const deadline = AbortSignal.timeout(requestWindowMs);
    return request(target, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        accept: 'application/json',
        authorization,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      ...(body === undefined ? {} : { body }),
    });
  }

  async function checkedGet(target: URL, signal?: AbortSignal) {
    try {
      const response = await send(target, signal);
      if (response.status === 401 || response.status === 403 || response.status === 404)
        throw new WordPressDraftError('wordpress_auth_failed');
      if (!response.ok) throw new WordPressDraftError('wordpress_connection_failed');
      return await responseJson(response);
    } catch (error) {
      if (error instanceof WordPressDraftError) throw error;
      throw new WordPressDraftError('wordpress_connection_failed');
    }
  }

  return {
    async verify(signal?: AbortSignal) {
      if (!credentialProof.safeParse(await checkedGet(introspect, signal)).success)
        throw new WordPressDraftError('wordpress_auth_failed');
      const identity = self.safeParse(await checkedGet(user, signal));
      if (!identity.success) throw new WordPressDraftError('wordpress_auth_failed');
      return { userId: identity.data.id };
    },
    async createDraft(input: WordPressDraftInput, signal?: AbortSignal) {
      const draft = wordpressDraftInput.safeParse(input);
      if (!draft.success || signal?.aborted)
        throw new WordPressDraftError('wordpress_invalid_draft');
      try {
        const response = await send(
          posts,
          signal,
          JSON.stringify({
            title: draft.data.title,
            content: draft.data.content,
            status: 'draft',
          }),
        );
        // A network error, redirect, unexpected status/body or server error does not prove that
        // the operation had no effect. Never retry automatically or expose untrusted error text.
        if ([400, 401, 403, 404, 405, 413, 415, 422].includes(response.status))
          throw new WordPressDraftError('wordpress_draft_rejected');
        if (response.status !== 201)
          throw new WordPressDraftError('wordpress_draft_outcome_unknown');
        const receipt = draftReceipt.safeParse(await responseJson(response));
        if (!receipt.success) throw new WordPressDraftError('wordpress_draft_outcome_unknown');
        return receipt.data;
      } catch (error) {
        if (error instanceof WordPressDraftError) throw error;
        throw new WordPressDraftError('wordpress_draft_outcome_unknown');
      }
    },
  };
}
