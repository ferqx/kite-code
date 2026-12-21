import { displayText } from '@kite-ai/ui/desktop/messages';
import type { NativeProviderOperation, NativeProviderSubmission } from './native-bridge';
import type { Connection, Provider } from './native-provider-directory';

export type SentProviderChange = {
  storeId: string;
  observationId: number;
  operation: NativeProviderOperation;
};
// Closing settings cancels readers and timers, not an already sent intent. Retain
// only its non-secret correlation facts so reopening the same view can query Main.
export const sentProviderChanges = new WeakMap<object, Map<string, SentProviderChange>>();
export function matchesProviderChange(sent: SentProviderChange, entry: NativeProviderSubmission) {
  const operation = (value: NativeProviderOperation) =>
    JSON.stringify([
      value.kind,
      value.provider,
      value.connectionId,
      value.name,
      value.baseURL,
      value.protocol,
      value.modelNames,
      value.removeModelNames,
      value.modelChanges?.map((row) => [
        row.modelId,
        row.newName,
        row.alias === undefined ? [] : [row.alias],
        row.enabled,
        row.contextWindowTokens === undefined ? 'unchanged' : row.contextWindowTokens,
      ]),
      value.effortChoices === undefined ? 'unchanged' : value.effortChoices,
      value.initialModelSettings?.map(({ name, alias, enabled, contextWindowTokens }) => [
        name,
        alias,
        enabled,
        contextWindowTokens,
      ]),
      value.credential,
    ]);
  return (
    entry.kind === 'settings.providers.submission' &&
    typeof entry.commandId === 'string' &&
    entry.commandId.length > 0 &&
    ['submitting', 'unknown', 'applied', 'failed'].includes(entry.phase) &&
    entry.storeId === sent.storeId &&
    entry.observationId === sent.observationId &&
    operation(entry.operation) === operation(sent.operation)
  );
}
// These Main errors occur before creating an intent or attempting its mutation.
// An unavailable/invalid response is deliberately not evidence of non-dispatch.
export function rejectedBeforeProviderDispatch(code: string) {
  return [
    'configuration_observation_changed',
    'configuration_mutation_pending',
    'configuration_intent_consumed',
    'configuration_intent_limit',
    'provider_settings_override',
    'invalid_request',
    'native_settings_not_dispatched',
    'invalid_provider_name',
    'invalid_provider_endpoint',
    'invalid_model_protocol',
    'model_protocol_unsupported',
    'provider_protocol_locked',
    'provider_default_model_in_use',
    'provider_model_role_in_use',
    'provider_scheduled_model_in_use',
    'provider_credential_required',
  ].includes(code);
}
export function removalBlockedMessage(code: string, model = false) {
  if (code === 'provider_default_model_in_use')
    return model
      ? displayText('settings', 'chooseAnotherDefaultModelBeforeDeleting')
      : displayText('settings', 'changeTheDefaultModelInYour');
  if (code === 'provider_model_role_in_use')
    return model
      ? displayText('settings', 'changeOrClearTheFastModel')
      : displayText('settings', 'fastModelUsesThisConnectionChange');
  if (code === 'provider_scheduled_model_in_use')
    return model
      ? displayText('settings', 'scheduledTasksUseThisModelSwitch')
      : displayText('settings', 'scheduledTasksUseThisConnectionSwitch');
  if (code === 'configuration_observation_changed')
    return model
      ? displayText('settings', 'settingsChangedConfirmDeletionAgain')
      : displayText('settings', 'settingsChangedConfirmDeletionAgain');
  return undefined;
}
export function connectionFingerprint(provider: Provider, connection?: Connection) {
  // The observation ID also binds credentials that are intentionally absent from these public facts.
  // This snapshot additionally guards changed facts when an observation ID is reused by a fixture.
  return JSON.stringify({
    provider: provider.id,
    requiresCredential: provider.requiresCredential,
    ...(connection
      ? {
          id: connection.id,
          name: connection.name ?? '',
          baseURL: connection.baseURL,
          protocol: connection.protocol ?? 'chat-completions',
          hasCredential: connection.hasCredential,
          modelNames: connection.modelNames,
          modelIds: connection.modelIds ?? [],
          defaultModelIds: connection.defaultModelIds ?? [],
          roleModelIds: connection.roleModelIds ?? [],
        }
      : {}),
  });
}
export function safeError(cause: unknown) {
  const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
  return /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code : 'configuration_unavailable';
}
export function validEndpoint(value: string) {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
export function modelIds(text: string) {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}
export function directoryError(code: string) {
  switch (code) {
    case 'credential_unavailable':
    case 'credential_revoked':
      return displayText('settings', 'savedCredentialUnavailableReconnect');
    case 'provider_discovery_auth_failed':
      return displayText('settings', 'accessDeniedCheckAPIKeyAnd');
    case 'provider_discovery_endpoint_mismatch':
      return displayText('settings', 'urlChangedEnterItsNewAPI');
    case 'provider_discovery_empty':
      return displayText('settings', 'emptyModelListEnterIDsManually');
    case 'configuration_read_set_conflict':
    case 'configuration_observation_changed':
      return displayText('settings', 'settingsChangedReopenSettingsAndRetry');
    default:
      return displayText('settings', 'cannotFetchModelsRetryOrEnter');
  }
}
