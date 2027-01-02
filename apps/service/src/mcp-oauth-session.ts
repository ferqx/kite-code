import {
  createMcpOAuthProvider,
  McpCredentialError,
  McpOAuthError,
  type McpOAuthProviderOptions,
} from '@kite-ai/agent/mcp';
import { googleWorkspaceReadOnlyScopes } from '@kite-ai/plugins/google-workspace';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  type OAuthClientInformationMixed,
  OAuthError,
  OAuthErrorCode,
  type OAuthServerInfo,
  refreshAuthorization,
  registerClient,
  resolveClientMetadata,
  selectResourceURL,
  startAuthorization,
  validateAuthorizationResponseIssuer,
} from '@modelcontextprotocol/client';
import { type FetchListener, listenFetch } from './fetch-listener';
import type { McpOAuthLauncherObserver } from './mcp-oauth-browser';
import {
  decodeMcpOAuthLauncherObservation,
  type McpOAuthLauncherObservation,
} from './mcp-oauth-launcher-evidence';
import {
  createMcpOAuthNetwork,
  McpOAuthNetworkError,
  type McpOAuthNetworkOptions,
} from './mcp-oauth-network';
import {
  type PluginAuthorizationOutcome,
  pluginAuthorizationPage,
} from './plugin-authorization-page';

export class McpOAuthSessionError extends McpCredentialError {
  constructor(code: string) {
    super(code);
    this.name = 'McpOAuthSessionError';
  }
}

/** An unusable grant, distinct from a failed network request or an unknown vault write. */
export class McpOAuthGrantRejected extends McpOAuthSessionError {
  constructor() {
    super('mcp_oauth_reauth_required');
  }
}

// The SDK validates the metadata issuer. Keep the host's stricter URL policy
// and exact advertised spelling, including any explicit trailing slash.
export function checkMcpOAuthIssuer(
  info: OAuthServerInfo,
  serverUrl: string,
  allowLoopbackForTests: boolean,
) {
  const metadata = info.authorizationServerMetadata;
  if (!metadata) return;
  const { issuer } = metadata;
  const selected = info.resourceMetadata?.authorization_servers?.[0];
  const url = URL.canParse(issuer) ? new URL(issuer) : undefined;
  // Google Workspace MCP metadata advertises the root with a slash while its
  // authorization server returns the canonical issuer without one. Preserve
  // that canonical value for RFC 9207; never normalize arbitrary issuers.
  const knownGoogleIssuer =
    googleWorkspaceReadOnlyScopes.has(serverUrl) &&
    info.resourceMetadata?.resource === serverUrl &&
    selected === 'https://accounts.google.com/' &&
    info.resourceMetadata.authorization_servers?.length === 1 &&
    issuer === 'https://accounts.google.com' &&
    metadata.authorization_endpoint === 'https://accounts.google.com/o/oauth2/v2/auth' &&
    metadata.token_endpoint === 'https://oauth2.googleapis.com/token';
  if (
    !url ||
    (url.protocol !== 'https:' &&
      !(allowLoopbackForTests && url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
    url.username ||
    url.password ||
    /[?#\s\\]/u.test(issuer) ||
    // SDK v2 keeps the key but coerces a malformed RFC 9207 flag to undefined.
    (Object.hasOwn(metadata, 'authorization_response_iss_parameter_supported') &&
      typeof metadata.authorization_response_iss_parameter_supported !== 'boolean') ||
    (selected !== undefined && issuer !== selected && !knownGoogleIssuer)
  )
    throw new McpOAuthSessionError('mcp_oauth_discovery_failed');
}

function issuerOf(info: OAuthServerInfo) {
  // Old vault records serialize authorizationServerUrl as a URL (adding a
  // slash at the root). The original resource declaration retains its spelling.
  return (
    info.authorizationServerMetadata?.issuer ??
    info.resourceMetadata?.authorization_servers?.[0] ??
    info.authorizationServerUrl
  );
}

export interface McpOAuthSessionOptions {
  readonly vault: McpOAuthProviderOptions['vault'];
  readonly scope: McpOAuthProviderOptions['scope'];
  readonly serverUrl: string;
  readonly scopes?: readonly string[];
  /** Actual 401 observation from the pinned MCP peer, never caller input. */
  readonly resourceMetadataUrl?: string;
  readonly clientId?: string;
  readonly clientSecretRef?: string;
  readonly signal: AbortSignal;
  readonly assertFresh: () => void;
  readonly openBrowser: (
    url: URL,
    signal: AbortSignal,
    observe?: McpOAuthLauncherObserver,
  ) => Promise<void>;
  readonly network?: Pick<
    McpOAuthNetworkOptions,
    | 'resolveAddresses'
    | 'allowLoopbackForTests'
    | 'trustedTestCertificate'
    | 'limits'
    | 'networkPolicy'
  >;
  readonly callbackTimeoutMs?: number;
  readonly now?: () => number;
  readonly onRefreshRejected?: (tokenRevision: string) => void;
  readonly desktopLogin?: {
    verify(): Promise<void>;
    progress(stage: 'browser' | 'callback'): void;
  };
  readonly onPhase?: (phase: 'authorizing' | 'refreshing') => Promise<void>;
}

function exactGoogleReadOnlyScope(serverUrl: string, scopes?: readonly string[]) {
  const expected = googleWorkspaceReadOnlyScopes.get(serverUrl);
  return expected && scopes?.length === 1 && scopes[0] === expected ? expected : undefined;
}

/** Google includes the granted scope alongside its code. It is not a new source of authority. */
export function mcpOAuthCodeFieldsAllowed(
  fields: URLSearchParams,
  serverUrl: string,
  scopes?: readonly string[],
) {
  const expected = exactGoogleReadOnlyScope(serverUrl, scopes);
  return [...fields.keys()].every(
    (key) =>
      key === 'code' ||
      key === 'state' ||
      key === 'iss' ||
      (key === 'scope' && !!expected && fields.get(key) === expected),
  );
}

/** One admitted operation's private protocol state. It is not an MCP transport or execution owner. */
export function createMcpOAuthSession(options: McpOAuthSessionOptions) {
  let launcherEvidence: McpOAuthLauncherObservation | undefined;
  let launcherObservationInvalid = false;
  const readLauncherEvidence = () => {
    if (launcherObservationInvalid) throw new Error('mcp_oauth_launcher_evidence_unavailable');
    return decodeMcpOAuthLauncherObservation(launcherEvidence, process.pid);
  };
  const signal = options.signal;
  const now = options.now ?? Date.now;
  const assertFresh = () => {
    signal.throwIfAborted();
    options.assertFresh();
  };
  const timeout = options.callbackTimeoutMs ?? 120000;
  if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 300000)
    throw new McpOAuthSessionError('mcp_oauth_configuration_invalid');
  const fail = (code: string): never => {
    throw new McpOAuthSessionError(code);
  };
  const makeProvider = (redirectUrl: URL, operationSignal = signal, fresh = assertFresh) =>
    createMcpOAuthProvider({
      vault: options.vault,
      scope: options.scope,
      redirectUrl,
      signal: operationSignal,
      assertFresh: fresh,
      now,
      ...(options.scopes ? { scopes: options.scopes } : {}),
      ...(options.clientId ? { clientId: options.clientId } : {}),
      ...(options.clientSecretRef ? { clientSecretRef: options.clientSecretRef } : {}),
    });
  const available = async () => {
    assertFresh();
    const status = await options.vault.statusOwned(options.scope);
    assertFresh();
    if (status !== 'available')
      fail(
        status === 'locked' ? 'mcp_credential_store_locked' : 'mcp_credential_store_unavailable',
      );
  };
  const discover = async (
    provider: ReturnType<typeof makeProvider>,
    network: ReturnType<typeof createMcpOAuthNetwork>,
    fresh = assertFresh,
  ) => {
    fresh();
    const cached = await provider.discoveryState();
    fresh();
    const resourceMetadataUrl = options.resourceMetadataUrl ?? cached?.resourceMetadataUrl;
    let fetchFailure: unknown;
    const discoveryFailure = () => {
      if (
        fetchFailure instanceof McpOAuthNetworkError &&
        ['mcp_oauth_network_policy_unavailable', 'mcp_oauth_proxy_connect_failed'].includes(
          fetchFailure.code,
        )
      )
        return fail(fetchFailure.code);
      return fail('mcp_oauth_discovery_failed');
    };
    const info = await discoverOAuthServerInfo(new URL(options.serverUrl), {
      ...(resourceMetadataUrl ? { resourceMetadataUrl: new URL(resourceMetadataUrl) } : {}),
      async fetchFn(input, init) {
        // The SDK supports a protocol 404 fallback; a host policy/network failure must stay failed.
        if (fetchFailure) throw fetchFailure;
        try {
          return await network.fetch(input, init);
        } catch (error) {
          fetchFailure = error;
          throw error;
        }
      },
    }).catch(() => {
      fresh();
      return discoveryFailure();
    });
    if (fetchFailure) discoveryFailure();
    fresh();
    checkMcpOAuthIssuer(info, options.serverUrl, options.network?.allowLoopbackForTests === true);
    const issuerChanged = cached !== undefined && issuerOf(cached) !== issuerOf(info);
    const resource = await selectResourceURL(
      new URL(options.serverUrl),
      provider,
      info.resourceMetadata,
    ).catch(() => fail('mcp_oauth_discovery_failed'));
    fresh();
    const discoveryState = {
      ...info,
      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
    };
    return {
      ...info,
      resource: resource && info.resourceMetadata ? info.resourceMetadata.resource : resource,
      discoveryState,
      issuerChanged,
    };
  };
  const client = async (
    provider: ReturnType<typeof makeProvider>,
  ): Promise<OAuthClientInformationMixed> => {
    const information = await provider.clientInformation();
    assertFresh();
    if (!information) return fail('mcp_oauth_client_unavailable');
    return information;
  };

  async function login(): Promise<void> {
    launcherEvidence = undefined;
    launcherObservationInvalid = false;
    await available();
    const local = new AbortController();
    const flowSignal = AbortSignal.any([signal, local.signal]);
    const flowFresh = () => {
      flowSignal.throwIfAborted();
      assertFresh();
    };
    const network = createMcpOAuthNetwork({
      ...options.network,
      signal: flowSignal,
      assertFresh: flowFresh,
    });
    let provider: ReturnType<typeof makeProvider> | undefined;
    let listener: FetchListener | undefined;
    let browser: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const {
      promise: callback,
      resolve: accept,
      reject,
    } = Promise.withResolvers<{
      code: string;
      iss?: string;
    }>();
    let claimed = false;
    let authorization: OAuthServerInfo | undefined;
    const desktopResult =
      options.desktopLogin && Promise.withResolvers<PluginAuthorizationOutcome>();
    let outcome: PluginAuthorizationOutcome = 'failed';
    // Register immediately: opener/discovery failure must not leave a rejected callback unobserved.
    void callback.catch(() => {});
    const aborted = () => reject(new McpOAuthSessionError('mcp_oauth_cancelled'));
    flowSignal.addEventListener('abort', aborted, { once: true });
    try {
      flowFresh();
      timer = setTimeout(() => {
        reject(new McpOAuthSessionError('mcp_oauth_timeout'));
        local.abort();
      }, timeout);
      listener = await listenFetch({
        fetch(request) {
          const url = new URL(request.url);
          const headers = {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
          };
          const values = [...url.searchParams.keys()];
          const code = url.searchParams.get('code');
          const state = url.searchParams.get('state');
          const iss = url.searchParams.get('iss') ?? undefined;
          const denied = url.searchParams.get('error') === 'access_denied';
          const denialKeys = ['state', 'iss', 'error', 'error_description'];
          const validDenial =
            denied &&
            values.every((key) => denialKeys.includes(key)) &&
            (url.searchParams.get('error_description')?.length ?? 0) <= 8192;
          const validCode =
            mcpOAuthCodeFieldsAllowed(url.searchParams, options.serverUrl, options.scopes) &&
            code &&
            code.length <= 8192 &&
            ![...code].some((character) => {
              const value = character.charCodeAt(0);
              return value < 32 || value === 127;
            });
          if (
            claimed ||
            !authorization ||
            flowSignal.aborted ||
            request.method !== 'GET' ||
            request.headers.get('host') !== `127.0.0.1:${listener?.port}` ||
            url.pathname !== '/oauth/callback' ||
            url.hash ||
            new Set(values).size !== values.length ||
            (!validDenial && !validCode) ||
            !state ||
            state.length > 256
          )
            return new Response('Invalid authorization callback.', { status: 400, headers });
          try {
            if (!provider?.verifyState(state))
              return new Response('Invalid authorization callback.', { status: 400, headers });
            flowFresh();
          } catch {
            reject(new McpOAuthSessionError('mcp_oauth_scope_changed'));
            if (desktopResult) return pluginAuthorizationPage('stale');
            return new Response('Authorization is no longer available.', { status: 409, headers });
          }
          claimed = true;
          // Only a response carrying this login's state can end its wait. Check
          // the decoded issuer before accepting a code or trusting a denial.
          const metadata = authorization.authorizationServerMetadata;
          try {
            // With no metadata, the SDK has no baseline for an unsolicited iss.
            if (!metadata && iss !== undefined) fail('mcp_oauth_issuer_mismatch');
            validateAuthorizationResponseIssuer({
              iss,
              expectedIssuer: metadata?.issuer,
              issParameterSupported:
                metadata?.authorization_response_iss_parameter_supported === true,
            });
          } catch {
            reject(new McpOAuthSessionError('mcp_oauth_issuer_mismatch'));
            if (desktopResult) return pluginAuthorizationPage('mismatch');
            return new Response('无法验证授权来源。请返回 Kite 重新授权。', {
              status: 400,
              headers,
            });
          }
          if (validDenial) {
            reject(new McpOAuthSessionError('mcp_oauth_cancelled'));
            if (desktopResult) return pluginAuthorizationPage('cancelled');
            return new Response('Authorization cancelled. You may close this page.', { headers });
          }
          // validCode is the only other way through the grammar above.
          // The login deadline owns this wait, including a slow credential store.
          if (desktopResult) listener?.noIdleTimeout(request);
          accept({ code: code!, iss });
          // Let the exchange proceed even if the opener is waiting for this
          // response. Only confirm a plugin sign-in after the vault has saved it.
          if (desktopResult) return desktopResult.promise.then(pluginAuthorizationPage);
          return new Response('Authorization received. You may close this page.', { headers });
        },
      });
      provider = makeProvider(
        new URL(`http://127.0.0.1:${listener.port}/oauth/callback`),
        flowSignal,
        flowFresh,
      );
      await options.onPhase?.('authorizing');
      await options.desktopLogin?.verify();
      flowFresh();
      // A cancelled explicit login must not publish newly discovered/registered material.
      const discovered = await discover(provider, network, flowFresh);
      const scope =
        options.scopes?.join(' ') || discovered.resourceMetadata?.scopes_supported?.join(' ');
      if (discovered.issuerChanged && options.clientId) fail('mcp_oauth_discovery_failed');
      let registeredClient: OAuthClientInformationMixed | undefined;
      let information = discovered.issuerChanged ? undefined : await provider.clientInformation();
      flowFresh();
      if (!information) {
        // Only explicit login may register; the resume/refresh path never falls back to registration.
        await options.desktopLogin?.verify();
        flowFresh();
        information = await registerClient(discovered.authorizationServerUrl, {
          metadata: discovered.authorizationServerMetadata,
          clientMetadata: resolveClientMetadata(provider),
          scope,
          fetchFn: network.fetch,
        }).catch(() => {
          flowFresh();
          return fail('mcp_oauth_registration_failed');
        });
        flowFresh();
        registeredClient = information;
      }
      const { authorizationUrl: url, codeVerifier } = await startAuthorization(
        discovered.authorizationServerUrl,
        {
          metadata: discovered.authorizationServerMetadata,
          clientInformation: information,
          redirectUrl: provider.redirectUrl!,
          scope,
          state: provider.state(),
          resource: discovered.resource,
        },
      );
      flowFresh();
      await provider.saveCodeVerifier(codeVerifier);
      if (
        url.username ||
        url.password ||
        url.hash ||
        (url.protocol !== 'https:' &&
          !(
            options.network?.allowLoopbackForTests &&
            url.protocol === 'http:' &&
            url.hostname === '127.0.0.1'
          ))
      )
        fail('mcp_oauth_authorization_url_invalid');
      flowFresh();
      try {
        await options.desktopLogin?.verify();
        flowFresh();
        authorization = discovered;
        browser = Promise.resolve().then(() =>
          options.openBrowser(new URL(url), flowSignal, (evidence) => {
            launcherEvidence = decodeMcpOAuthLauncherObservation(evidence, process.pid);
            launcherObservationInvalid = launcherEvidence === undefined;
          }),
        );
        await Promise.race([
          browser,
          callback.then(
            () => {},
            (error) => {
              throw error;
            },
          ),
        ]);
      } catch (error) {
        if (flowSignal.aborted) await callback;
        if (error instanceof McpOAuthSessionError) throw error;
        fail('mcp_oauth_browser_unavailable');
      }
      options.desktopLogin?.progress('browser');
      const { code, iss } = await callback;
      flowFresh();
      options.desktopLogin?.progress('callback');
      await options.desktopLogin?.verify();
      flowFresh();
      const tokens = await exchangeAuthorization(discovered.authorizationServerUrl, {
        metadata: discovered.authorizationServerMetadata,
        clientInformation: information,
        authorizationCode: code,
        iss,
        codeVerifier: await provider.codeVerifier(),
        redirectUri: provider.redirectUrl!,
        resource: discovered.resource,
        fetchFn: network.fetch,
      }).catch((error: unknown) => {
        if (!desktopResult || flowSignal.aborted || error instanceof McpOAuthSessionError)
          throw error;
        // An SDK error can include the provider's raw response. Keep it private.
        return fail('mcp_oauth_token_exchange_failed');
      });
      flowFresh();
      await options.desktopLogin?.verify();
      flowFresh();
      const exactScope = exactGoogleReadOnlyScope(options.serverUrl, options.scopes);
      if (exactScope && tokens.scope !== exactScope) fail('mcp_oauth_material_invalid');
      await provider.saveTokens(tokens, {
        discoveryState: discovered.discoveryState,
        ...(registeredClient ? { clientInformation: registeredClient } : {}),
      });
      outcome = 'saved';
    } catch (error) {
      if (error instanceof McpOAuthError && error.code === 'mcp_oauth_publication_unknown')
        outcome = 'unknown';
      else if (signal.aborted) outcome = 'cancelled';
      else if (desktopResult && local.signal.aborted) {
        // Once the code is accepted the deadline can no longer reject callback.
        outcome = 'timeout';
        fail('mcp_oauth_timeout');
      }
      if (error instanceof McpOAuthSessionError) throw error;
      if (error instanceof McpOAuthError) throw new McpOAuthSessionError(error.code);
      if (flowSignal.aborted) await callback;
      fail(signal.aborted ? 'mcp_oauth_cancelled' : 'mcp_oauth_login_failed');
    } finally {
      desktopResult?.resolve(outcome);
      if (timer) clearTimeout(timer);
      flowSignal.removeEventListener('abort', aborted);
      local.abort();
      provider?.cancel();
      const cleanup = await Promise.allSettled([
        (async () => {
          if (!listener) return;
          // Allow the finite callback response to flush before forcing any remaining connections.
          const stopped = listener.stop();
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            const confirmed = await Promise.race([
              stopped.then(() => true),
              new Promise<false>((resolve) => {
                deadline = setTimeout(() => resolve(false), 1000);
              }),
            ]);
            if (!confirmed) await listener.stop(true);
            await stopped;
          } finally {
            if (deadline) clearTimeout(deadline);
          }
        })(),
        network.close(),
        browser?.catch((error: unknown) => {
          if (error instanceof McpOAuthSessionError && error.code.endsWith('_unknown')) throw error;
        }) ?? Promise.resolve(),
      ]);
      if (cleanup.some((value) => value.status === 'rejected')) fail('mcp_oauth_cleanup_unknown');
    }
  }

  async function refresh(): Promise<void> {
    await available();
    const provider = makeProvider(new URL('http://127.0.0.1/oauth/callback'));
    const network = createMcpOAuthNetwork({ ...options.network, signal, assertFresh });
    try {
      const tokens = await provider.readRefreshGrant();
      assertFresh();
      if (!tokens) throw new McpOAuthGrantRejected();
      await options.onPhase?.('refreshing');
      const discovered = await discover(provider, network);
      if (discovered.issuerChanged) throw new McpOAuthGrantRejected();
      const next = await refreshAuthorization(discovered.authorizationServerUrl, {
        metadata: discovered.authorizationServerMetadata,
        clientInformation: await client(provider),
        refreshToken: tokens.refreshToken,
        resource: discovered.resource,
        fetchFn: network.fetch,
      });
      assertFresh();
      const exactScope = exactGoogleReadOnlyScope(options.serverUrl, options.scopes);
      if (
        exactScope &&
        (tokens.scope !== exactScope || (next.scope ?? tokens.scope) !== exactScope)
      )
        fail('mcp_oauth_material_invalid');
      await provider.saveTokens(exactScope ? { ...next, scope: exactScope } : next, {
        discoveryState: discovered.discoveryState,
        refreshOf: tokens.tokenRevision,
      });
    } catch (error) {
      if (error instanceof McpOAuthSessionError) throw error;
      if (error instanceof McpOAuthError) throw new McpOAuthSessionError(error.code);
      if (
        !signal.aborted &&
        error instanceof OAuthError &&
        error.code === OAuthErrorCode.InvalidGrant
      )
        throw new McpOAuthGrantRejected();
      fail(signal.aborted ? 'mcp_oauth_cancelled' : 'mcp_oauth_reauth_required');
    } finally {
      provider.cancel();
      try {
        await network.close();
      } catch {
        fail('mcp_oauth_cleanup_unknown');
      }
    }
  }

  async function credential(): Promise<{
    grantId: string;
    tokenRevision: string;
    expiresAt: number | null;
  } | null> {
    await available();
    const provider = makeProvider(new URL('http://127.0.0.1/oauth/callback'));
    try {
      const state = await provider.getTokenState();
      assertFresh();
      if (!state.present) return null;
      if (state.expiresAt !== null && state.expiresAt <= now() + 5000) {
        try {
          await refresh();
        } catch (error) {
          if (error instanceof McpOAuthGrantRejected && state.tokenRevision)
            options.onRefreshRejected?.(state.tokenRevision);
          throw error;
        }
      }
      const current = await provider.getTokenState();
      const tokens = await provider.tokens();
      assertFresh();
      if (!tokens?.access_token || tokens.token_type.toLowerCase() !== 'bearer')
        return fail('mcp_oauth_reauth_required');
      if (!current.tokenRevision || !current.grantId) return fail('mcp_oauth_reauth_required');
      return {
        grantId: current.grantId,
        tokenRevision: current.tokenRevision,
        expiresAt: current.expiresAt,
      };
    } finally {
      provider.cancel();
    }
  }

  async function clear(): Promise<void> {
    await available();
    assertFresh();
    try {
      await options.vault.removeOwned(options.scope);
      assertFresh();
    } catch {
      fail('mcp_oauth_publication_unknown');
    }
  }

  async function revoke(): Promise<'completed' | 'not_supported'> {
    await available();
    const provider = makeProvider(new URL('http://127.0.0.1/oauth/callback'));
    const network = createMcpOAuthNetwork({ ...options.network, signal, assertFresh });
    let revocationStarted = false;
    let localRemovalStarted = false;
    try {
      const tokens = await provider.tokens();
      const discovered = await discover(provider, network);
      if (discovered.issuerChanged) fail('mcp_oauth_reauth_required');
      const information = await client(provider);
      const metadata = discovered.authorizationServerMetadata;
      const endpoint =
        metadata && 'revocation_endpoint' in metadata ? metadata.revocation_endpoint : undefined;
      if (typeof endpoint !== 'string') return 'not_supported';
      if (!tokens) return fail('mcp_oauth_reauth_required');
      const body = new URLSearchParams({
        token: tokens.refresh_token ?? tokens.access_token,
        token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token',
        client_id: information.client_id,
      });
      if ('client_secret' in information && information.client_secret)
        body.set('client_secret', information.client_secret);
      assertFresh();
      revocationStarted = true;
      const response = await network.fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!response.ok) fail('mcp_oauth_revocation_unknown');
      await response.arrayBuffer();
      assertFresh();
      localRemovalStarted = true;
      await options.vault.removeOwned(options.scope);
      assertFresh();
      return 'completed';
    } catch (error) {
      if (localRemovalStarted) return fail('mcp_oauth_publication_unknown');
      if (revocationStarted) return fail('mcp_oauth_revocation_unknown');
      if (error instanceof McpOAuthSessionError) throw error;
      if (error instanceof McpOAuthError) throw new McpOAuthSessionError(error.code);
      return fail(signal.aborted ? 'mcp_oauth_cancelled' : 'mcp_oauth_revocation_unknown');
    } finally {
      provider.cancel();
      try {
        await network.close();
      } catch {
        fail('mcp_oauth_cleanup_unknown');
      }
    }
  }
  return { login, refresh, credential, clear, revoke, readLauncherEvidence };
}
