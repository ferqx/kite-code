import { displayText } from '@kite-ai/ui/desktop/messages';

/** Renderer facts contain account identities, never vault references, secrets or provider-supplied diagnostics. */
export type SearchAdapter = 'deepseek-search' | 'perplexity-search' | 'openai-search';
export type SearchMode = 'auto' | 'provider' | 'disabled';
export type SearchService = {
  id: string;
  name: string;
  adapter: SearchAdapter;
  account: { kind: 'provider'; alias: string } | { kind: 'dedicated'; hasCredential: boolean };
  maxResults?: number;
  modelId?: string;
};
export type SearchDraft = { mode: SearchMode; providerId?: string; providers: SearchService[] };
export type SearchView = {
  revision: string;
  /** The Service owns this filtered list. Older Services do not support binding. */
  bindingChoices?: readonly { id: string; name: string }[];
  /** Service-derived status; older Services do not report it. Never infer it from accounts. */
  derivedDeepSeek?: { status: 'configured' | 'unavailable' | 'ambiguous'; label?: string };
  canWrite: boolean;
  draft: SearchDraft;
  accounts: readonly { alias: string; name: string; adapter: SearchAdapter }[];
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
  save(
    revision: string,
    draft: SearchDraft,
    credentials: readonly { providerId: string; secret: string }[],
  ): Promise<SearchView>;
  test(revision: string): Promise<SearchProbe>;
};
export const searchAdapterNames: Record<SearchAdapter, string> = {
  'deepseek-search': 'DeepSeek Search',
  'perplexity-search': 'Perplexity Search',
  get 'openai-search'() {
    return displayText('settings', 'openaiSearchModel');
  },
};
export function searchDraftIssue(
  draft: SearchDraft,
  hasSecret: (id: string) => boolean,
): string | undefined {
  if (draft.mode === 'provider' && !draft.providerId)
    return displayText('settings', 'selectSearchService');
  if (
    draft.providerId &&
    !draft.providers.some((p) => p.id === draft.providerId) &&
    !(
      draft.mode === 'provider' &&
      !draft.providers.length &&
      /^bind-[0-9a-f]{64}$/.test(draft.providerId)
    )
  )
    return displayText('settings', 'serviceNotFound');
  if (
    draft.providers.length > 16 ||
    new Set(draft.providers.map((p) => p.id)).size !== draft.providers.length
  )
    return displayText('settings', 'invalidServiceList');
  for (const p of draft.providers) {
    if (!p.name.trim()) return displayText('settings', 'enterServiceName');
    if (p.account.kind === 'provider' && !p.account.alias)
      return displayText('settings', 'selectMatchingAccount');
    if (p.account.kind === 'dedicated' && !p.account.hasCredential && !hasSecret(p.id))
      return displayText('settings', 'enterAPIKeyForDedicatedAccount');
    if (
      p.adapter === 'openai-search'
        ? !p.modelId?.trim()
        : !Number.isInteger(p.maxResults) || p.maxResults! < 1 || p.maxResults! > 10
    )
      return p.adapter === 'openai-search'
        ? displayText('settings', 'enterSearchModel')
        : displayText('settings', 'useAnIntegerFrom1To');
  }
  return undefined;
}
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
