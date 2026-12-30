import { displayText } from '@kite-ai/ui/desktop/messages';

export type SearchMode = 'auto' | 'provider' | 'disabled';
export type SearchDraft = { mode: SearchMode; providerId?: string; providers: [] };
export type SearchView = {
  revision: string;
  /** The Service supplies choices only when the binding is editable. */
  bindingChoices?: readonly { id: string; name: string }[];
  /** Service-derived status. */
  derivedDeepSeek?: { status: 'configured' | 'unavailable' | 'ambiguous'; label?: string };
  canWrite: boolean;
  draft: SearchDraft;
  route: { available: boolean; label: string };
};
export type SearchProbe = {
  route: string;
  observed: boolean;
  sources: readonly { url: string; title?: string }[];
  errorCode?: string;
};
export type WebSearchSettingsPort = {
  read(): Promise<SearchView>;
  save(revision: string, draft: SearchDraft): Promise<SearchView>;
  test(revision: string): Promise<SearchProbe>;
};
const errors: Record<string, string> = {
  get search_auth_failed() {
    return displayText('settings', 'invalidCredentialsCheckAccount');
  },
  get search_payment_required() {
    return displayText('settings', 'insufficientBalanceOrQuota');
  },
  get search_forbidden() {
    return displayText('settings', 'providerRejectedSearch');
  },
  get search_rate_limited() {
    return displayText('settings', 'webSearchSettingsModelRateLimitedRetryLater');
  },
  get search_not_performed() {
    return displayText('settings', 'providerDidNotSearch');
  },
  get search_timeout() {
    return displayText('settings', 'searchTimedOutResultUnknownNo');
  },
  get search_cancelled() {
    return displayText('settings', 'searchCancelled');
  },
  get search_network_error() {
    return displayText('settings', 'connectionInterruptedResultUnknownNoAutomatic');
  },
  get search_credential_unavailable() {
    return displayText('settings', 'accountHasNoSearchCredentials');
  },
  get search_incomplete() {
    return displayText('settings', 'providerDidNotFinishSearching');
  },
  get web_search_unauthorized() {
    return displayText('settings', 'invalidCredentialsCheckAccount');
  },
  get authentication_failed() {
    return displayText('settings', 'invalidCredentialsCheckAccount');
  },
  get web_search_payment_required() {
    return displayText('settings', 'insufficientBalanceOrQuota');
  },
  get web_search_quota_exceeded() {
    return displayText('settings', 'insufficientBalanceOrQuota');
  },
  get web_search_rate_limited() {
    return displayText('settings', 'webSearchSettingsModelRateLimitedRetryLater');
  },
  get rate_limited() {
    return displayText('settings', 'webSearchSettingsModelRateLimitedRetryLater');
  },
  get web_search_not_performed() {
    return displayText('settings', 'providerDidNotSearch');
  },
  get web_search_timeout() {
    return displayText('settings', 'searchTimedOutResultUnknownNo');
  },
  get web_search_unavailable() {
    return displayText('settings', 'routeUnavailable');
  },
  get configuration_changed() {
    return displayText('settings', 'settingsChangedReload');
  },
  get web_search_forbidden() {
    return displayText('settings', 'permissionDoesNotAllowSearch');
  },
  get web_search_cancelled() {
    return displayText('settings', 'searchCancelled');
  },
};
export function webSearchProblem(error: unknown, fallback: string): string {
  const code =
    typeof error === 'string'
      ? error
      : ((error as { code?: string })?.code ?? (error as Error)?.message);
  return errors[code] ?? fallback;
}
