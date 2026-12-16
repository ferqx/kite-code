import type { UserMcpSettingsView } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';
import type { NativeUserMcpOperation, NativeUserMcpSubmission } from './mcp-bridge';

type Source = UserMcpSettingsView['sources'][number];
const authenticationFailures = new Set([
  'mcp_oauth_login_required',
  'mcp_oauth_reauth_required',
  'mcp_oauth_timeout',
  'mcp_oauth_issuer_mismatch',
  'mcp_oauth_browser_unavailable',
]);
const messages: Record<string, string> = {
  get mcp_certificate_cancelled() {
    return displayText('settings', 'mcpTrustCancelled');
  },
  get mcp_certificate_changed() {
    return displayText('settings', 'mcpCertificateInvalid');
  },
  get mcp_certificate_invalid() {
    return displayText('settings', 'mcpCertificateInvalid');
  },
  get approval_denied() {
    return displayText('settings', 'requestDenied');
  },
  get mcp_name_required() {
    return displayText('settings', 'useLettersDigitsDotsHyphensOr');
  },
  get mcp_http_url_invalid() {
    return displayText('settings', 'enterHTTPURLWithoutCredentialsOr');
  },
  get mcp_absolute_command_required() {
    return displayText('settings', 'enterCommandOrPathPassNpm');
  },
  get mcp_command_not_found() {
    return displayText('settings', 'commandMissingInstallOrUseFull');
  },
  get mcp_command_launcher_unsupported() {
    return displayText('settings', 'useExecutableLikeNodeAndPass');
  },
  get mcp_working_directory_invalid() {
    return displayText('settings', 'useExistingFolderWithAbsolutePath');
  },
  get mcp_environment_invalid() {
    return displayText('settings', 'invalidVariableOrForbiddenRuntimeSetting');
  },
  get mcp_environment_duplicate() {
    return displayText('settings', 'duplicateVariableCheckPassthroughListToo');
  },
  get mcp_environment_variable_missing() {
    return displayText('settings', 'setMissingSystemVariableAndRestart');
  },
  get mcp_environment_variable_invalid() {
    return displayText('settings', 'checkEnvironmentValueLengthAndFormat');
  },
  get mcp_headers_invalid() {
    return displayText('settings', 'invalidOrReservedHeader');
  },
  get mcp_headers_duplicate() {
    return displayText('settings', 'duplicateHeaderCheckVariablesAndBearer');
  },
  get mcp_secret_requires_environment() {
    return displayText('settings', 'useVariablesForTokensKeysAnd');
  },
  get mcp_form_value_invalid() {
    return displayText('settings', 'invalidCharactersInSettings');
  },
  get mcp_arguments_invalid() {
    return displayText('settings', 'enterEachArgumentSeparately');
  },
  get mcp_configuration_limit() {
    return displayText('settings', 'mcpSettingsTooLargeReduceArguments');
  },
  get mcp_connection_failed() {
    return displayText('settings', 'mcpConnectionFailedCheckServiceStatus');
  },
  get mcp_connection_timeout() {
    return displayText('settings', 'mcpTimeoutCheckArgumentsDependenciesAnd');
  },
  get mcp_ready_timeout() {
    return displayText('settings', 'mcpStartupTimeoutCheckDependenciesAnd');
  },
  get mcp_scope_unavailable() {
    return displayText('settings', 'appUnavailableRetryLater');
  },
  get mcp_observation_changed() {
    return displayText('settings', 'settingsChangedRefreshAndRetry');
  },
  get mcp_operation_pending() {
    return displayText('settings', 'checkPendingResultsFirst');
  },
  get mcp_storage_unavailable() {
    return displayText('settings', 'cannotSaveReopenAppAndRetry');
  },
  get mcp_tools_unavailable() {
    return displayText('settings', 'toolLoadFailedRetryOrReconnect');
  },
  get mcp_source_changed() {
    return displayText('settings', 'settingsChangedRefreshAndRetry');
  },
  get mcp_source_stale() {
    return displayText('settings', 'settingsChangedRefreshAndRetry');
  },
  get mcp_source_conflict() {
    return displayText('settings', 'settingsChangedReconnectToApply');
  },
  get mcp_source_unavailable() {
    return displayText('settings', 'settingsUnreadableRefreshList');
  },
  get mcp_source_invalid() {
    return displayText('settings', 'invalidMCPFormatCorrectAndRefresh');
  },
  get mcp_source_exists() {
    return displayText('settings', 'nameTakenChooseAnother');
  },
  get mcp_intent_consumed() {
    return displayText('settings', 'alreadySubmittedCheckOriginalResult');
  },
  get mcp_server_disabled() {
    return displayText('settings', 'enableServiceFirst');
  },
  get mcp_stdio_asset_unavailable() {
    return displayText('settings', 'localMCPUnavailableCheckAppInstallation');
  },
  get plugin_mcp_stdio_preparation_failed() {
    return displayText('settings', 'launchFilesOrDataUnavailableCheck');
  },
  get mcp_registry_dependencies_failed() {
    return displayText('settings', 'dependencySetupFailedCheckMirrorAnd');
  },
  get mcp_registry_entry_invalid() {
    return displayText('settings', 'startupValidationFailedCheckPluginSource');
  },
  get mcp_registry_python_unavailable() {
    return displayText('settings', 'noVerifiedDownloadInstallPythonAnd');
  },
  get mcp_registry_python_required() {
    return displayText('settings', 'pythonRequiredConfirmSetupInPlugin');
  },
  get mcp_registry_python_download_failed() {
    return displayText('settings', 'pythonDownloadFailedCheckNetwork');
  },
  get mcp_registry_python_verification_failed() {
    return displayText('settings', 'pythonVerificationFailedRepeatSetup');
  },
  get mcp_registry_python_prepare_failed() {
    return displayText('settings', 'pythonSetupFailedCheckFreeSpace');
  },
  get mcp_registry_python_cancel_failed() {
    return displayText('settings', 'mcpFeedbackCancellationUnconfirmedCheckOriginalAction');
  },
  get mcp_registry_python_busy() {
    return displayText('settings', 'pythonSetupInProgressRefreshWhen');
  },
  get mcp_registry_python_scope_changed() {
    return displayText('settings', 'pluginOrChatChangedVerifyPython');
  },
  get mcp_registry_python_outcome_unknown() {
    return displayText('settings', 'setupUnconfirmedCheckOriginalAction');
  },
  get mcp_connection_exists() {
    return displayText('settings', 'reconnectOrCleanUpPreviousConnection');
  },
  get mcp_connection_stop_unknown() {
    return displayText('settings', 'disconnectionUnconfirmedCheckOriginalResult');
  },
  get mcp_http_not_found() {
    return displayText('settings', 'mcpEndpointMissingHTTP404Check');
  },
  get mcp_http_endpoint_unsupported() {
    return displayText('settings', 'useTheMCPEndpointProvidedBy');
  },
  get mcp_http_forbidden() {
    return displayText('settings', 'accessDeniedHTTP403CheckAccount');
  },
  get mcp_http_timeout() {
    return displayText('settings', 'connectionTimedOutCheckNetworkAnd');
  },
  get mcp_http_dns_unavailable() {
    return displayText('settings', 'dnsFailedCheckHostnameAndDNS');
  },
  get mcp_http_request_failed() {
    return displayText('settings', 'mcpUnreachableCheckNetworkAndService');
  },
  get mcp_http_response_failed() {
    return displayText('settings', 'incompleteReplyCheckServiceStatus');
  },
  get mcp_http_server_error() {
    return displayText('settings', 'mcpInternalErrorRetryOrContact');
  },
  get mcp_http_rate_limited() {
    return displayText('settings', 'rateLimitedRetryLater');
  },
  get mcp_http_redirect_denied() {
    return displayText('settings', 'redirectDetectedEnterFinalMCPURL');
  },
  get mcp_http_destination_denied() {
    return displayText('settings', 'addressBlockedByNetworkPolicyCheck');
  },
  get mcp_http_configuration_invalid() {
    return displayText('settings', 'invalidHTTPSettingsCheckMCPURL');
  },
  get mcp_oauth_login_required() {
    return displayText('settings', 'signInBeforeConnecting');
  },
  get mcp_oauth_reauth_required() {
    return displayText('settings', 'signinExpiredSignInAgain');
  },
  get mcp_oauth_network_policy_unavailable() {
    return displayText('settings', 'checkUserNetworkSettingsAndSystem');
  },
  get mcp_oauth_proxy_connect_failed() {
    return displayText('settings', 'authorizationUnreachableCheckProxyOrService');
  },
  get mcp_http_network_policy_unavailable() {
    return displayText('settings', 'checkUserNetworkSettingsAndSystem');
  },
  get mcp_http_proxy_connect_failed() {
    return displayText('settings', 'mcpUnreachableCheckProxyOrService');
  },
  get mcp_http_proxy_requires_https() {
    return displayText('settings', 'systemProxyRequiresHTTPSForThis');
  },
  get mcp_oauth_discovery_failed() {
    return displayText('settings', 'authorizationSettingsUnavailableCheckNetworkAnd');
  },
  get mcp_oauth_timeout() {
    return displayText('settings', 'signinTimedOutSignInAgain');
  },
  get mcp_oauth_issuer_mismatch() {
    return displayText('settings', 'sourceUnverifiedAuthorizeAgainInBrowser');
  },
  get mcp_oauth_browser_unavailable() {
    return displayText('settings', 'cannotOpenBrowserCheckDefaultBrowser');
  },
  get mcp_credential_store_locked() {
    return displayText('settings', 'unlockCredentialStoreAndRetry');
  },
  get mcp_credential_store_unavailable() {
    return displayText('settings', 'credentialStoreUnavailableRestoreAndRetry');
  },
  get mcp_credential_binding_expired() {
    return displayText('settings', 'credentialsExpiredRenewBeforeConnecting');
  },
  get mcp_registry_credential_required() {
    return displayText('settings', 'saveCredentialsInPluginDetailsBefore');
  },
  get mcp_registry_credential_rejected() {
    return displayText('settings', 'credentialsRejectedCheckAndUpdate');
  },
  get mcp_registry_credential_changed() {
    return displayText('settings', 'credentialsChangedReconnect');
  },
  get mcp_registry_credential_scope_changed() {
    return displayText('settings', 'serviceOrChatChangedReopenDetails');
  },
  get mcp_registry_credential_observation_changed() {
    return displayText('settings', 'credentialsChangedCheckStatusAndRetry');
  },
  get mcp_registry_credential_busy() {
    return displayText('settings', 'credentialChangePendingCheckLater');
  },
  get mcp_registry_credential_outcome_unknown() {
    return displayText('settings', 'credentialActionUnconfirmedCheckRefreshedStatus');
  },
  get registry_credential_result_unavailable() {
    return displayText('settings', 'credentialActionUnconfirmedCheckRefreshedStatus');
  },
};

export function mcpSettingsError(
  code?: string,
  operation?: NativeUserMcpOperation,
  source?: Source,
): string {
  const connection = operation?.kind === 'connect' || operation?.kind === 'reconnect';
  if (code === 'mcp_connection_timeout' && source?.transport === 'http')
    return messages.mcp_http_timeout!;
  if (code === 'mcp_http_unauthorized')
    return source?.authentication.loginAllowed
      ? messages.mcp_oauth_login_required!
      : displayText('settings', 'unauthorizedHTTP401CheckCredentialsAnd');
  if (code && messages[code]) return messages[code];
  if (connection)
    return source?.transport === 'stdio'
      ? displayText('settings', 'localMCPStartupFailedCheckCommand')
      : displayText('settings', 'connectionFailedCheckMCPURLService');
  if (operation?.kind === 'login' || operation?.kind === 'authRefresh')
    return displayText('settings', 'signinIncompleteRetryInBrowser');
  if (operation?.kind === 'add' || operation?.kind === 'enabled' || operation?.kind === 'remove')
    return displayText('settings', 'mcpSaveFailedCheckSettings');
  if (operation?.kind === 'refresh')
    return displayText('settings', 'toolRefreshFailedRetryOrReconnect');
  if (operation?.kind === 'disconnect')
    return displayText('settings', 'cleanupFailedCheckUnknownResultsBefore');
  return displayText('settings', 'operationFailedCheckSettingsAndRetry');
}

export type McpFeedbackNotice = {
  key: string;
  row: NativeUserMcpSubmission;
  failures: NativeUserMcpSubmission[];
};

const sourceKey = (row: NativeUserMcpSubmission) =>
  JSON.stringify([
    row.storeId,
    row.association,
    row.legacy
      ? row.commandId
      : row.operation.kind === 'add'
        ? ['add', row.operation.name]
        : row.operation.serverId,
  ]);

/** Fold confirmed failures only. Every unconfirmed original retains its independent recovery action. */
export function mcpFeedbackNotices(
  rows: readonly NativeUserMcpSubmission[],
  sources: readonly Source[],
  dismissed: readonly string[],
): McpFeedbackNotice[] {
  const latest = new Map(
    rows
      .filter((row) => ['completed', 'cancelled', 'failed'].includes(row.phase))
      .map((row) => [sourceKey(row), row]),
  );
  const failures = new Map<string, NativeUserMcpSubmission[]>();
  for (const row of rows)
    if (row.phase === 'failed' && !dismissed.includes(row.commandId)) {
      const key = sourceKey(row);
      failures.set(key, [...(failures.get(key) ?? []), row]);
    }
  const notices: McpFeedbackNotice[] = [];
  for (const row of rows) {
    if (dismissed.includes(row.commandId) || row.phase === 'completed' || row.phase === 'cancelled')
      continue;
    if (
      (row.phase === 'pending' || row.phase === 'submitting') &&
      row.association === 'current' &&
      !row.legacy
    )
      continue;
    if (row.phase === 'failed') {
      const key = sourceKey(row);
      if (latest.get(key)?.commandId !== row.commandId) continue;
      const serverId = 'serverId' in row.operation ? row.operation.serverId : undefined;
      const source = sources.find((source) => source.id === serverId);
      if (
        source &&
        ((authenticationFailures.has(row.error ?? '') &&
          source.authentication.status === 'present') ||
          (['connect', 'reconnect'].includes(row.operation.kind) &&
            source.connection.state === 'ready'))
      )
        continue;
      notices.push({ key: `failure/${key}`, row, failures: failures.get(key) ?? [row] });
    } else notices.push({ key: row.commandId, row, failures: [] });
  }
  return notices;
}
