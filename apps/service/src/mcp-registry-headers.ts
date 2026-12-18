import { McpCredentialUnavailableBeforeRequest } from '@kite-ai/agent/mcp';
import {
  isMcpRegistryCredentialHeader,
  type McpRegistryCredential,
} from '@kite-ai/agent/mcp-entry';

const joplinMaterialKey = 'x-kite-joplin-token';

export class McpHttpPortError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'McpHttpPortError';
  }
}
export type AppCredential = {
  appMode?: import('@kite-ai/plugins/releases').McpAuthMode;
  header: McpRegistryCredential;
  withHeaders<T>(request: (headers: Record<string, string>) => Promise<T>): Promise<T>;
  onUnauthorized?(): void;
};

export async function sendWithRegistryCredential(
  scope: AppCredential,
  headers: Headers,
  requestSignal: AbortSignal,
  assertFresh: () => void,
  send: (joplinToken?: string) => Promise<Response>,
) {
  const joplin = scope.appMode === 'joplinToken';
  const siyuan = scope.appMode === 'siyuanToken';
  const expected: readonly string[] = joplin
    ? [joplinMaterialKey]
    : scope.appMode === 'none'
      ? []
      : scope.appMode === 'apiKey'
        ? ['x-api-key']
        : typeof scope.header === 'string'
          ? [scope.header]
          : scope.header;
  let requestStarted = false;
  try {
    return await scope.withHeaders((material) => {
      const values = Object.entries(material);
      if (
        ((joplin || siyuan) && scope.header !== 'authorization') ||
        headers.has(joplinMaterialKey) ||
        (joplin && headers.has('authorization')) ||
        values.length !== expected.length ||
        values.some(([name, value]) => {
          const format =
            name === 'authorization' && scope.appMode !== 'custom'
              ? siyuan
                ? /^Token [!-~]{1,4096}$/u
                : /^Bearer [!-~]{1,4096}$/u
              : /^[!-~]{1,4096}$/u;
          return (
            (joplin
              ? name !== joplinMaterialKey
              : name === joplinMaterialKey || !isMcpRegistryCredentialHeader(name)) ||
            !expected.includes(name) ||
            headers.has(name) ||
            typeof value !== 'string' ||
            !format.test(value)
          );
        })
      )
        throw new McpHttpPortError('mcp_http_credential_unavailable');
      assertFresh();
      if (!joplin) for (const [name, value] of values) headers.set(name, value);
      const pending = joplin ? send(material[joplinMaterialKey]) : send();
      requestStarted = true;
      return pending;
    });
  } catch (error) {
    if (!requestStarted && !requestSignal.aborted)
      throw new McpCredentialUnavailableBeforeRequest();
    throw error;
  }
}
