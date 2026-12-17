import { McpCredentialUnavailableBeforeRequest } from '@kite-ai/agent/mcp';
import {
  isMcpRegistryCredentialHeader,
  type McpRegistryCredential,
} from '@kite-ai/agent/mcp-entry';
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
  send: () => Promise<Response>,
) {
  const expected: readonly string[] =
    scope.appMode === 'none'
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
        values.length !== expected.length ||
        values.some(([name, value]) => {
          const format =
            name === 'authorization' && scope.appMode !== 'custom'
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
}
