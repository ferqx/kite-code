import {
  createPinnedWebNetworkPort,
  type PinnedWebNetworkOptions,
  type WebHop,
  type WebNetworkPort,
} from '@kite-ai/agent/web-fetch';

type Binding = Pick<WebHop, 'executionId' | 'sessionId' | 'originStoreId'>;
type Options = {
  signal: AbortSignal;
  /** Trusted host policy and exits only. Never accept a resolver or test bypass here. */
  network?: Pick<
    PinnedWebNetworkOptions,
    | 'policy'
    | 'proxy'
    | 'dnsOverHttps'
    | 'recoverFakeIp'
    | 'recoverProxiedTeredoDns'
    | 'certificateAuthority'
  >;
  admitHop: PinnedWebNetworkOptions['admitHop'];
};
const documentLimit = 1024 * 1024;
const documentTimeout = 20_000;
const mediaTypes = new Set([
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/octet-stream',
]);

export function normalizeRemoteSkillDocumentUrl(value: string) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s\p{C}]/u.test(value))
    throw Error('remote_skill_url_invalid');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error('remote_skill_url_invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    value.includes('#') ||
    value.includes('?')
  )
    throw Error('remote_skill_url_invalid');
  return url.href;
}

/** Fetch a single direct public HTTPS document, using the web transport's pinned DNS/TLS. */
export async function acquireRemoteSkillDocument(
  value: string,
  binding: Binding,
  options: Options,
  network: WebNetworkPort = createPinnedWebNetworkPort({
    policy: options.network?.policy ?? { mode: 'public' },
    ...(options.network?.proxy ? { proxy: options.network.proxy } : {}),
    ...(options.network?.dnsOverHttps ? { dnsOverHttps: options.network.dnsOverHttps } : {}),
    ...(options.network?.recoverFakeIp ? { recoverFakeIp: true } : {}),
    ...(options.network?.recoverProxiedTeredoDns ? { recoverProxiedTeredoDns: true } : {}),
    ...(options.network?.certificateAuthority
      ? { certificateAuthority: options.network.certificateAuthority }
      : {}),
    admitHop: options.admitHop,
  }),
): Promise<{ url: string; bytes: Uint8Array }> {
  const url = normalizeRemoteSkillDocumentUrl(value);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(documentTimeout)]);
  signal.throwIfAborted();
  const port = network.openRequest?.() ?? network;
  const response = await port.request(
    { ...binding, originalUrl: url, url, hop: 0, resource: 'page' },
    { signal },
  );
  if (
    response.status !== 200 ||
    response.location ||
    !mediaTypes.has(response.contentType.split(';', 1)[0]!.trim().toLowerCase())
  ) {
    await response.body.cancel().catch(() => {});
    throw Error('remote_skill_response_invalid');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > documentLimit) throw Error('remote_skill_document_limit');
      chunks.push(chunk.value);
    }
    const bytes = Buffer.concat(chunks, size);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text || text.includes('\0')) throw Error('remote_skill_document_invalid');
    return { url, bytes };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
