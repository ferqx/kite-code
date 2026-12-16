import { createHash } from 'node:crypto';
import type { OwnedCredentialScope } from '@kite-ai/agent/config';
import { createMcpOAuthProvider, type McpOAuthVault } from '@kite-ai/agent/mcp';
import type { openProfileAppTransport } from './mcp-http-port';
import { openMcpOAuthBrowser } from './mcp-oauth-browser';
import { createMcpOAuthSession, McpOAuthSessionError } from './mcp-oauth-session';
import type { createSourceContext } from './mcp-sources/create-source-context';
import type { McpSourceConfigurationOptions } from './mcp-sources/shared';
import { readAppTools } from './plugin-account-tools';
import type { AppAccountInput } from './plugin-authorization';
import { acquireUserMcpOAuth } from './user-mcp-credentials';

type Connection = {
  server: Parameters<typeof openProfileAppTransport>[0]['server'];
  assertCurrent(): void;
};
type Binding = NonNullable<
  ReturnType<NonNullable<McpSourceConfigurationOptions['pluginAccountBinding']>>
>;
type AppOperation = Extract<AppAccountInput, { operation: 'login' | 'revoke' | 'clear' }>;
type TokenOperation =
  | Extract<AppAccountInput, { operation: 'save' }>
  | (Omit<AppOperation, 'operation'> & { operation: 'clear' });
type AccountServices = Pick<
  ReturnType<typeof createSourceContext>,
  'options' | 'oauthChallenges' | 'rejectedAppGrants' | 'registryCredentials'
>;
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const denied = (): never => {
  throw new McpOAuthSessionError('mcp_oauth_scope_changed');
};

// A built-in app keeps one account across projects and compatible releases.
// The separate activation digest still fences callbacks after disable or replacement.
export function pluginOAuthScope(
  profileId: string,
  storeId: string,
  pluginId: string,
  serverId: string,
  binding: Binding,
): OwnedCredentialScope {
  if (binding.header) return denied();
  return {
    namespace: 'mcp.oauth',
    ownerDigest: digest([
      'kite-bundled-app-oauth',
      profileId,
      storeId,
      pluginId,
      serverId,
      binding.installInstance,
      binding.endpoint,
    ]),
  };
}

export function createPluginAccounts({
  options,
  oauthChallenges,
  rejectedAppGrants,
  registryCredentials,
}: AccountServices) {
  return (input: AppAccountInput, verify: () => Promise<void>) => {
    const { expectedStoreId, pluginId, serverId, revision, installation } = input;
    const identity = digest([expectedStoreId, pluginId, serverId, installation]);
    const resolve = () => {
      const binding = options.pluginAccountBinding?.(pluginId, serverId);
      if (!binding || binding.revision !== revision || binding.installation !== installation)
        return denied();
      return binding;
    };
    const binding = resolve();
    const assertCurrent = () => {
      const current = resolve();
      if (
        current.endpoint !== binding.endpoint ||
        current.installInstance !== binding.installInstance ||
        current.header !== binding.header ||
        current.tencentDocsAuthorization !== binding.tencentDocsAuthorization ||
        current.knowledgeApp !== binding.knowledgeApp ||
        current.obsidianLocal !== binding.obsidianLocal ||
        current.yuqueReadOnlyAdapter !== binding.yuqueReadOnlyAdapter
      )
        return denied();
    };
    const server = { id: serverId, url: binding.endpoint };
    if (binding.header) {
      if (binding.header !== 'authorization') return denied();
      const target = {
        endpoint: binding.endpoint,
        installInstance: binding.installInstance,
        header: binding.header,
        tencentDocsAuthorization: binding.tencentDocsAuthorization,
        knowledgeApp: binding.knowledgeApp,
        obsidianLocal: binding.obsidianLocal,
        yuqueReadOnlyAdapter: binding.yuqueReadOnlyAdapter,
        revision: binding.sourceRevision,
      };
      const manage = async (
        update:
          | { operation: 'status' }
          | { operation: 'save'; observation: string; secret: string }
          | { operation: 'clear'; observation: string },
        signal: AbortSignal,
      ) => {
        const result = await registryCredentials.manage(
          { expectedStoreId, pluginId, serverId, ...update },
          target,
          { signal, confirmSession: verify, assertCurrent },
        );
        return { ...result, requiresLogin: false };
      };
      return {
        identity,
        bearer: true as const,
        async connection(): Promise<Connection> {
          const pin = await registryCredentials.pin(
            { storeId: expectedStoreId, pluginId, serverId },
            target,
            assertCurrent,
          );
          return {
            server: {
              ...server,
              registryCredential: {
                header: 'authorization',
                tencentDocsAuthorization: binding.tencentDocsAuthorization,
                knowledgeApp: binding.knowledgeApp,
                obsidianLocal: binding.obsidianLocal,
                yuqueReadOnlyAdapter: binding.yuqueReadOnlyAdapter,
                withHeaders: async (consume) => pin.use(consume),
              },
            },
            assertCurrent() {
              assertCurrent();
              pin.assertStoredCurrent();
            },
          };
        },
        async tools(signal: AbortSignal) {
          const pin = await registryCredentials.pin(
            { storeId: expectedStoreId, pluginId, serverId },
            target,
            assertCurrent,
          );
          return readAppTools(
            input,
            {
              ...server,
              registryCredential: {
                header: 'authorization',
                tencentDocsAuthorization: binding.tencentDocsAuthorization,
                knowledgeApp: binding.knowledgeApp,
                obsidianLocal: binding.obsidianLocal,
                yuqueReadOnlyAdapter: binding.yuqueReadOnlyAdapter,
                withHeaders: async (consume) => pin.use(consume),
              },
            },
            options.http,
            verify,
            () => {
              assertCurrent();
              pin.assertStoredCurrent();
            },
            signal,
          );
        },
        read: (signal: AbortSignal) => manage({ operation: 'status' }, signal),
        write: (request: TokenOperation, signal: AbortSignal) =>
          manage(
            request.operation === 'save'
              ? { operation: 'save', observation: request.observation, secret: request.secret }
              : { operation: 'clear', observation: request.observation },
            signal,
          ),
      };
    }

    const { credentialVault, profile, oauth } = options;
    if (
      !credentialVault.readOwned ||
      !credentialVault.writeOwned ||
      !credentialVault.statusOwned ||
      !credentialVault.removeOwned
    )
      throw new McpOAuthSessionError('mcp_credential_store_unavailable');
    const vault = credentialVault as McpOAuthVault;
    const scope = pluginOAuthScope(
      profile.profileAccessKey,
      expectedStoreId,
      pluginId,
      serverId,
      binding,
    );
    const observation = (revision: string | null, requiresLogin: boolean) =>
      digest([identity, revision, requiresLogin]);
    const providerFor = (signal: AbortSignal) =>
      createMcpOAuthProvider({
        vault,
        scope,
        redirectUrl: new URL('http://127.0.0.1/oauth/callback'),
        signal,
        assertFresh: assertCurrent,
        now: oauth?.now,
      });
    const read = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      assertCurrent();
      const status = await vault.statusOwned(scope);
      if (status !== 'available')
        throw new McpOAuthSessionError(
          status === 'locked' ? 'mcp_credential_store_locked' : 'mcp_credential_store_unavailable',
        );
      const provider = providerFor(signal);
      try {
        const state = await provider.getTokenState();
        const requiresLogin =
          !state.present ||
          oauthChallenges.get(scope.ownerDigest)?.status === 'reauth_required' ||
          rejectedAppGrants.get(scope.ownerDigest) === state.tokenRevision ||
          !(await provider.hasUsableToken());
        signal.throwIfAborted();
        assertCurrent();
        return {
          credentialPresent: state.present,
          requiresLogin,
          observation: observation(state.tokenRevision, requiresLogin),
        };
      } finally {
        provider.cancel();
      }
    };
    return {
      identity,
      bearer: false as const,
      async connection(): Promise<Connection> {
        let revision: string | undefined;
        const check = () => {
          assertCurrent();
          if (revision && rejectedAppGrants.get(scope.ownerDigest) === revision) denied();
        };
        return {
          assertCurrent: check,
          server: {
            ...server,
            async managementCredential(_binding, { signal }) {
              const release = await acquireUserMcpOAuth(scope, signal);
              const provider = providerFor(signal);
              try {
                check();
                if (revision && (await provider.getTokenState()).tokenRevision !== revision)
                  return denied();
                const grant = await createMcpOAuthSession({
                  vault,
                  scope,
                  signal,
                  serverUrl: binding.endpoint,
                  assertFresh: assertCurrent,
                  network: oauth?.network,
                  now: oauth?.now,
                  openBrowser: async () => denied(),
                  onRefreshRejected: (value) => rejectedAppGrants.set(scope.ownerDigest, value),
                }).credential();
                if (!grant) return denied();
                revision = grant.tokenRevision;
                return await provider.readAccessToken(grant.tokenRevision);
              } finally {
                provider.cancel();
                release();
              }
            },
            onUnauthorized() {
              if (revision) rejectedAppGrants.set(scope.ownerDigest, revision);
            },
          },
        };
      },
      read,
      async tools(signal: AbortSignal) {
        const provider = providerFor(signal);
        let release: (() => void) | undefined;
        try {
          release = await acquireUserMcpOAuth(scope, signal);
          const status = await read(signal);
          if (!status.credentialPresent || status.requiresLogin) return denied();
          await verify();
          const grant = await createMcpOAuthSession({
            vault,
            scope,
            signal,
            serverUrl: binding.endpoint,
            assertFresh: assertCurrent,
            network: oauth?.network,
            now: oauth?.now,
            openBrowser: async () => denied(),
            onRefreshRejected: (revision) => rejectedAppGrants.set(scope.ownerDigest, revision),
          }).credential();
          if (!grant) return denied();
          const check = () => {
            assertCurrent();
            if (rejectedAppGrants.get(scope.ownerDigest) === grant.tokenRevision) denied();
          };
          const result = await readAppTools(
            input,
            {
              ...server,
              managementCredential: () => provider.readAccessToken(grant.tokenRevision),
              onUnauthorized: () => rejectedAppGrants.set(scope.ownerDigest, grant.tokenRevision),
            },
            options.http,
            verify,
            check,
            signal,
          );
          if ((await provider.getTokenState()).tokenRevision !== grant.tokenRevision)
            return denied();
          // A successful refresh retires the detail panel's credential observation.
          if (status.observation !== observation(grant.tokenRevision, false))
            result.credentialRefreshed = true;
          return result;
        } finally {
          provider.cancel();
          release?.();
        }
      },
      async authorize(
        request: AppOperation,
        signal: AbortSignal,
        progress: (stage: 'browser' | 'callback') => void,
      ) {
        const timeout = AbortSignal.timeout(15000);
        const release = await acquireUserMcpOAuth(scope, AbortSignal.any([signal, timeout])).catch(
          (error) => {
            if (timeout.aborted) throw new McpOAuthSessionError('mcp_oauth_serial_unavailable');
            throw error;
          },
        );
        try {
          const status = await read(signal);
          if (status.observation !== request.observation) return denied();
          await verify();
          signal.throwIfAborted();
          assertCurrent();
          const challenge = oauthChallenges.get(scope.ownerDigest);
          const session = createMcpOAuthSession({
            vault,
            scope,
            signal,
            serverUrl: binding.endpoint,
            assertFresh: assertCurrent,
            openBrowser: oauth?.openBrowser ?? openMcpOAuthBrowser,
            network: oauth?.network,
            callbackTimeoutMs: oauth?.callbackTimeoutMs,
            now: oauth?.now,
            resourceMetadataUrl: challenge?.resourceMetadataUrl,
            scopes: challenge?.scopes,
            desktopLogin: { verify, progress },
          });
          let unsupported = false;
          if (request.operation === 'login') {
            if (status.requiresLogin) await session.login();
          } else if (request.operation === 'clear') {
            await session.clear();
          } else if ((await session.revoke()) === 'not_supported') {
            // Keep the same installation and grant locked through local removal.
            await session.clear();
            unsupported = true;
          }
          oauthChallenges.delete(scope.ownerDigest);
          rejectedAppGrants.delete(scope.ownerDigest);
          return unsupported ? 'not_supported' : 'completed';
        } finally {
          release();
        }
      },
    };
  };
}
