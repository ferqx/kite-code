import { McpCredentialUnavailableBeforeRequest } from '@kite-ai/agent/mcp';
import {
  isMcpRegistryCredentialHeader,
  type McpRegistryCredential,
} from '@kite-ai/agent/mcp-entry';
import {
  type KnowledgeApp,
  knowledgeEndpoints,
  memosCredential,
  obsidianCredential,
  obsidianMcpEndpoint,
  tencentDocsMcpEndpoint,
  yuqueApiEndpoint,
  zoteroLocalGrant,
} from '@kite-ai/plugins/releases';
import { serviceCertificate } from './mcp-service-certificate';
import { obsidianRoots, selectObsidianEndpoint } from './obsidian-endpoint';
import { siyuanRequest } from './siyuan-mcp';
import { handleYuqueMcpRequest } from './yuque-readonly';

export class McpHttpPortError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'McpHttpPortError';
  }
}
export type AppCredential = {
  header: McpRegistryCredential;
  tencentDocsAuthorization?: true;
  knowledgeApp?: KnowledgeApp;
  obsidianLocal?: true;
  yuqueReadOnlyAdapter?: true;
  withHeaders<T>(request: (headers: Record<string, string>) => Promise<T>): Promise<T>;
  onUnauthorized?(): void;
};

type AdapterScope = Omit<AppCredential, 'withHeaders' | 'onUnauthorized'>;
export function adapterScope(scope: AdapterScope) {
  const { header, tencentDocsAuthorization, knowledgeApp, obsidianLocal, yuqueReadOnlyAdapter } =
    scope;
  return { header, tencentDocsAuthorization, knowledgeApp, obsidianLocal, yuqueReadOnlyAdapter };
}
export function validAppAdapter(url: string, scope: AdapterScope) {
  return !(
    (scope.tencentDocsAuthorization &&
      (scope.header !== 'authorization' || url !== tencentDocsMcpEndpoint)) ||
    (scope.knowledgeApp &&
      (scope.header !== 'authorization' || url !== knowledgeEndpoints[scope.knowledgeApp])) ||
    (scope.obsidianLocal && (scope.header !== 'authorization' || url !== obsidianMcpEndpoint)) ||
    (scope.yuqueReadOnlyAdapter && (scope.header !== 'authorization' || url !== yuqueApiEndpoint))
  );
}
export async function openAppAdapter(
  url: URL,
  scope: AppCredential | undefined,
  signal: AbortSignal,
  timeout: number,
  bounded: <T>(work: () => Promise<T>, signal: AbortSignal) => Promise<T>,
  trustFor: (
    kind: 'obsidian' | 'memos',
    endpoint: string,
  ) => { ca: string; fingerprint: string } | undefined,
  skipVerification: boolean,
) {
  const app = scope?.knowledgeApp;
  const localApp = app && app !== 'memos';
  let destination = url;
  const obsidianLocal = scope?.obsidianLocal === true;
  let obsidianAddress: string | undefined;
  let certificate: string | undefined;
  let trusted: string | undefined;

  let appTrust: ReturnType<typeof trustFor>;
  if (obsidianLocal || app === 'memos') {
    const parse = obsidianLocal ? obsidianCredential : memosCredential;
    const saved = await bounded(
      () =>
        scope!.withHeaders(async (headers) => {
          const value = parse(headers.authorization?.slice(7) ?? '');
          return value && { endpoint: value.endpoint, certificate: value.certificate };
        }),
      signal,
    );
    if (!saved) throw new McpHttpPortError('mcp_http_configuration_invalid');
    certificate = saved.certificate;

    if (certificate) trusted = serviceCertificate(certificate, new URL(saved.endpoint));
    else if (
      !skipVerification &&
      (saved.endpoint === 'auto' || saved.endpoint.startsWith('https://'))
    )
      appTrust = trustFor(
        obsidianLocal ? 'obsidian' : 'memos',
        saved.endpoint === 'auto' ? obsidianMcpEndpoint : saved.endpoint,
      );
    if (obsidianLocal) {
      obsidianAddress = saved.endpoint;
      const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
      destination = await selectObsidianEndpoint(
        obsidianAddress,
        probeSignal,
        undefined,
        trusted ?? appTrust?.ca,
        appTrust?.fingerprint,
        skipVerification,
      ).catch(() => {
        throw new McpHttpPortError(
          signal.aborted ? 'mcp_http_request_aborted' : 'mcp_http_request_failed',
        );
      });
    } else destination = new URL(saved.endpoint);
  } else if (localApp) {
    destination = new URL(
      {
        joplin: 'http://127.0.0.1:41184/mcp',
        zotero: 'http://127.0.0.1:23120/mcp',
        siyuan: 'http://127.0.0.1:6806/',
      }[app],
    );
  }

  return {
    destination,
    appTrust,
    directLocal: obsidianLocal || !!localApp,
    ca: trusted ?? (obsidianLocal ? obsidianRoots() : undefined),
    dispatch: !scope
      ? undefined
      : async (
          headers: Headers,
          method: string | undefined,
          bytes: Uint8Array | undefined,
          allowToolCalls: boolean,
          requestSignal: AbortSignal,
          assertFresh: () => void,
          send: (
            url?: URL,
            method?: string,
            headers?: Headers,
            body?: Uint8Array,
          ) => Promise<Response>,
        ) => {
          const expected = typeof scope.header === 'string' ? [scope.header] : scope.header;
          let requestStarted = false;
          try {
            return await scope.withHeaders((material) => {
              const values = Object.entries(material);
              if (
                values.length !== expected.length ||
                values.some(([name, value]) => {
                  const format =
                    name === 'authorization' && !scope.tencentDocsAuthorization
                      ? /^Bearer [!-~]{1,4096}$/u
                      : /^[!-~]{1,4096}$/u;
                  return (
                    !isMcpRegistryCredentialHeader(name) ||
                    !expected.includes(name) ||
                    headers.has(name) ||
                    typeof value !== 'string' ||
                    !format.test(value)
                  );
                })
              )
                throw new McpHttpPortError('mcp_http_credential_unavailable');
              if (obsidianLocal) {
                const saved = obsidianCredential(material.authorization!.slice(7));
                if (
                  !saved ||
                  saved.certificate !== certificate ||
                  saved.endpoint !== obsidianAddress
                )
                  throw new McpHttpPortError('mcp_http_endpoint_changed');
                headers.set('authorization', `Bearer ${saved.token}`);
                assertFresh();
                requestStarted = true;
                return send();
              }
              if (app) {
                const secret = material.authorization!.slice(7);
                const url = new URL(destination);
                if (app === 'memos') {
                  const saved = memosCredential(secret);
                  if (!saved || saved.certificate !== certificate || saved.endpoint !== url.href)
                    throw new McpHttpPortError('mcp_http_endpoint_changed');
                  headers.set('authorization', 'Bearer ' + saved.token);
                } else if (app === 'joplin') {
                  url.searchParams.set('token', secret);
                } else if (app === 'zotero' && secret !== zoteroLocalGrant) {
                  throw new McpHttpPortError('mcp_http_credential_unavailable');
                }
                assertFresh();
                requestStarted = true;
                if (app === 'siyuan')
                  return siyuanRequest(method, bytes, allowToolCalls, async (path, args) => {
                    const target = new URL(path, destination);
                    if (target.origin !== destination.origin)
                      throw new McpHttpPortError('mcp_http_endpoint_changed');
                    const kernelHeaders = new Headers({
                      host: destination.host,
                      authorization: 'Token ' + secret,
                      'content-type': 'application/json',
                    });
                    return send(
                      target,
                      'POST',
                      kernelHeaders,
                      new TextEncoder().encode(JSON.stringify(args)),
                    );
                  });
                return send(url);
              }
              if (scope.yuqueReadOnlyAdapter) {
                const token = material.authorization!.slice('Bearer '.length);
                return handleYuqueMcpRequest({
                  method: method,
                  body: bytes,
                  allowToolCalls: allowToolCalls,
                  async read(url) {
                    if (url.origin !== destination.origin || !url.pathname.startsWith('/api/v2/'))
                      throw new McpHttpPortError('mcp_http_endpoint_changed');
                    const yuqueHeaders = new Headers({
                      accept: 'application/json',
                      host: destination.host,
                      'user-agent': 'Kite',
                      'x-auth-token': token,
                    });
                    assertFresh();
                    requestStarted = true;
                    return send(url, 'GET', yuqueHeaders, new Uint8Array());
                  },
                });
              }
              for (const [name, value] of values) headers.set(name, value);
              assertFresh();
              const pending = send();
              requestStarted = true;
              return pending;
            });
          } catch (error) {
            if (!requestStarted && !requestSignal.aborted)
              throw new McpCredentialUnavailableBeforeRequest();
            throw error;
          }
        },
  };
}
