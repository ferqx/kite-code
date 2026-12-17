import { displayText } from '@kite-ai/ui/desktop/messages';
import { mcpSettingsError } from './native-mcp-feedback';
import type { McpLoginPrompt, OfferLoginCancellation } from './native-mcp-login-dialog';
import type { PluginActions } from './native-plugin-actions';
import type {
  NativeInstalledPlugin,
  NativePluginMcpOperation,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
} from './plugin-bridge';

type Receipt = NativePluginMcpSubmission;
type Facts = Extract<NativePluginMcpResult, { kind: 'settings.plugins.mcp' }>;
export const mcpLoginRequired = (code?: string) =>
  code === 'mcp_oauth_login_required' || code === 'mcp_oauth_reauth_required';

export async function waitForMcp<R extends Receipt>(
  receipt: R,
  lookup: (commandId: string) => Promise<R>,
  current: () => boolean,
  onProgress?: (receipt: R) => void,
) {
  const deadline = Date.now() + 3 * 60_000;
  while (receipt.phase === 'pending' || receipt.phase === 'submitting') {
    if (!current()) return;
    if (Date.now() >= deadline) break;
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    if (!current()) return;
    const previous = receipt;
    receipt = await lookup(receipt.commandId);
    if (
      current() &&
      receipt.phase === 'pending' &&
      (previous.phase !== receipt.phase ||
        previous.cancellable !== receipt.cancellable ||
        previous.browserOpened !== receipt.browserOpened ||
        previous.callbackReceived !== receipt.callbackReceived)
    )
      onProgress?.(receipt);
  }
  return current() ? receipt : undefined;
}

function mcpOperationFailure(receipt: Receipt) {
  if (receipt.error === 'mcp_command_not_found')
    return displayText('settings', 'commandMissingInstallRequiredProgram');
  if (receipt.phase === 'failed') return mcpSettingsError(receipt.error);
  if (receipt.phase === 'cancelled') return displayText('settings', 'cancelledYouCanRetry');
  return displayText('settings', 'mcpResultUnknownCheckOriginalAction');
}

/** Only locally composed, safe messages may reach the app panel. */
export class AppConnectionFailure extends Error {}

export function appConnectionError(code?: string, operation?: NativePluginMcpOperation) {
  switch (code) {
    case 'plugin_mcp_session_unavailable':
    case 'plugin_mcp_scope_changed':
    case 'plugin_mcp_observation_changed':
    case 'mcp_observation_changed':
      return displayText('settings', 'appOrChatChangedRetry');
    case 'mcp_oauth_login_required':
      return displayText('settings', 'authorizeInYourDefaultBrowserFirst');
    case 'mcp_oauth_scope_changed':
      return displayText('settings', 'pluginInstallationChangedRefreshAndRetry');
    case 'mcp_oauth_serial_unavailable':
    case 'mcp_operation_pending':
      return displayText('settings', 'operationInProgressRefreshStatusLater');
    case 'mcp_oauth_timeout':
      return displayText('settings', 'authorizationTimedOutRetryInBrowser');
    case 'mcp_oauth_token_exchange_failed':
      return displayText('settings', 'tokenExchangeFailedAuthorizeAgain');
    case 'mcp_oauth_material_invalid':
      return operation === 'login'
        ? displayText('settings', 'unsupportedCredentialsAuthorizationNotSaved')
        : displayText('settings', 'localAuthorizationUnreadableUnsupportedFormat');
    case 'mcp_oauth_credential_unavailable':
      return displayText('settings', 'localAuthorizationUnreadableCheckCredentialStore');
    case 'mcp_oauth_network_policy_unavailable':
    case 'mcp_oauth_proxy_connect_failed':
    case 'mcp_http_network_policy_unavailable':
    case 'mcp_http_proxy_connect_failed':
    case 'mcp_http_proxy_requires_https':
    case 'mcp_oauth_discovery_failed':
      return mcpSettingsError(code);
    case 'mcp_oauth_registration_failed':
    case 'mcp_oauth_login_failed':
      return displayText('settings', 'authorizationFailedCheckNetworkAndService');
    case 'mcp_oauth_reauth_required':
      return displayText('settings', 'authorizationExpiredAuthorizeAgain');
    case 'mcp_http_not_found':
    case 'mcp_http_endpoint_unsupported':
      return displayText('settings', 'serviceUnavailableRetryLater');
    case 'mcp_connection_timeout':
    case 'mcp_http_timeout':
      return displayText('settings', 'connectionTimedOutCheckNetwork');
    case 'mcp_http_dns_unavailable':
    case 'mcp_http_request_failed':
    case 'mcp_http_response_failed':
    case 'mcp_http_redirect_denied':
    case 'mcp_http_destination_denied':
      return displayText('settings', 'serviceUnreachableCheckNetwork');
    case 'mcp_connection_failed':
    case undefined:
      return operation === 'login'
        ? displayText('settings', 'authorizationFailedRetry')
        : displayText('settings', 'connectionFailedCheckServiceOrPermissions');
    case 'mcp_http_server_error':
      return displayText('settings', 'serviceErrorRetryLater');
    case 'mcp_registry_credential_rejected':
    case 'mcp_http_unauthorized':
      return displayText('settings', 'tokenRejectedCheckTokenAndPermissions');
    default:
      return mcpSettingsError(code);
  }
}

export class LoginNeedsReview extends AppConnectionFailure {}

async function waitForDialogLogin(
  actions: PluginActions,
  started: Receipt,
  current: () => boolean,
  offerCancel: OfferLoginCancellation,
) {
  const { commandId } = started;
  const lookup = () => actions.original('lookup', commandId, 'login');
  const requested = Promise.withResolvers<void>();
  let cancelling = false;
  const cancel = () => {
    cancelling = true;
    requested.resolve();
  };
  const update = (receipt: Receipt) =>
    offerCancel(receipt.phase === 'pending' && receipt.cancellable ? cancel : undefined);
  update(started);
  try {
    // Retire the polling branch before cancelling, including any lookup already in flight.
    const result = await Promise.race([
      waitForMcp(started, lookup, () => current() && !cancelling, update),
      requested.promise,
    ]);
    if (!current()) return;
    if (!cancelling) return result;
    const unknown = displayText('settings', 'cancellationUnknownCloseAndCheckOriginal');
    let receipt: Receipt | undefined;
    try {
      receipt = await actions.original('cancel', commandId, 'login');
      receipt = await waitForMcp(receipt, lookup, current);
    } catch {
      // Login may have finished just before cancellation reached Main.
      if (current()) receipt = await lookup().catch(() => undefined);
    }
    if (!current() || receipt?.phase === 'cancelled') return;
    if (receipt?.phase === 'completed')
      throw new LoginNeedsReview(displayText('settings', 'signedInWithoutConnectingCloseAnd'));
    if (receipt?.phase === 'failed') throw new AppConnectionFailure(mcpOperationFailure(receipt));
    throw new LoginNeedsReview(unknown);
  } finally {
    offerCancel();
  }
}

export async function pluginMcpLoginPrompt(
  actions: PluginActions,
  plugin: NativeInstalledPlugin,
  origin: HTMLElement,
  current: () => boolean,
  options?: {
    reauthenticate?: boolean;
    appName?: string;
    appObservation?: Facts;
    onAuthorized?(facts: Facts): void;
    onSubmission?(submission: NativePluginMcpSubmission): void;
  },
): Promise<McpLoginPrompt | undefined> {
  const appName = options?.appName;
  const pending = ({ phase }: NativePluginMcpSubmission) =>
    ['submitting', 'pending', 'outcome_unknown'].includes(phase);
  const loginStateChanged = appName
    ? displayText('settings', 'authorizationChangedRetry')
    : displayText('settings', 'mcpSigninChangedCheckSettings');
  const item = plugin.mcp.find((server) => server.serverId === actions.serverId);
  if (!current() || !item?.available || item.transport !== 'streamable-http') return;
  const read = actions.read;
  const run = async (
    operation: NativePluginMcpOperation,
    observationId: number,
    offerCancel?: OfferLoginCancellation,
  ) => {
    if (!current()) return;
    const started = await actions.submit(operation, observationId);
    if (!current()) return;
    if (operation === 'login' && offerCancel && !appName)
      return waitForDialogLogin(actions, started, current, offerCancel);
    options?.onSubmission?.(started);
    const settled = await waitForMcp(
      started,
      (commandId) => actions.original('lookup', commandId, operation),
      current,
      options?.onSubmission,
    );
    if (settled && settled !== started) options?.onSubmission?.(settled);
    return settled;
  };
  // The app button consumes the current observation immediately. A separate
  // confirmation dialog must re-read its facts after the user's decision.
  const immediate =
    appName && options?.appObservation?.directLogin ? options.appObservation : undefined;
  const facts = immediate ?? (await read());
  let reauthenticate = options?.reauthenticate === true;
  const available = (value: Facts | undefined): value is Facts =>
    !!value?.admitted &&
    value.canWrite &&
    value.reason !== 'mcp_server_not_selected' &&
    !value.submissions.some(
      (row) =>
        pending(row) &&
        !(appName && value.directLogin && row.operation === 'connect' && row.phase === 'pending'),
    );
  if (!available(facts) || !facts.loginAllowed || (facts.credentialPresent && !reauthenticate))
    return;
  const failure = (receipt: NativePluginMcpSubmission, operation: 'login' | 'connect') =>
    appName
      ? pending(receipt)
        ? displayText('settings', 'resultUnknownCheckOriginalAction')
        : receipt.phase === 'cancelled'
          ? displayText('settings', 'cancelledYouCanRetry')
          : appConnectionError(receipt.error, operation)
      : mcpOperationFailure(receipt);
  return {
    id: actions.serverId,
    name: appName ?? item.name,
    origin,
    async login(offerCancel) {
      const latest = immediate ?? (await read());
      if (!current()) return;
      if (
        !available(latest) ||
        ((!latest.credentialPresent || reauthenticate) && !latest.loginAllowed)
      )
        throw new AppConnectionFailure(loginStateChanged);
      if (appName && latest.ready === true) return;
      if (!latest.credentialPresent || reauthenticate) {
        const login = await run('login', latest.observationId, offerCancel);
        if (!login) return;
        if (appName && pending(login)) return;
        if (pending(login))
          throw new LoginNeedsReview(displayText('settings', 'signinUnknownCloseAndCheckOriginal'));
        if (login.phase !== 'completed') throw new AppConnectionFailure(failure(login, 'login'));
        reauthenticate = false;
      }
      const ready = await read();
      if (!current()) return;
      if (immediate) {
        if (
          !ready?.directLogin ||
          (!ready.credentialPresent && !ready.anonymousReady && !ready.ready)
        )
          throw new AppConnectionFailure(
            displayText('settings', 'authorizationUnknownRefreshConnectionStatus'),
          );
        options?.onAuthorized?.(ready);
      }
      if (appName) return;
      if (!ready?.canConnect)
        throw new AppConnectionFailure(displayText('settings', 'signedInMCPUnavailableInThis'));
      const connected = await run('connect', ready.observationId);
      if (connected && connected.phase !== 'completed')
        throw new AppConnectionFailure(failure(connected, 'connect'));
    },
  };
}
