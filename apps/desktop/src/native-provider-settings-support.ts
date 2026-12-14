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
      value.initialModelSettings?.map(({ name, enabled, contextWindowTokens }) => [
        name,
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
      ? '该模型是当前默认模型，请先切换默认模型后再删除。'
      : '请先在配置文件中改用其他默认模型。';
  if (code === 'provider_model_role_in_use')
    return model
      ? '该模型仍被快速模型引用，请先在模型角色中改选或清除后再删除。'
      : '快速模型仍引用此连接，请先在模型角色中改选或清除。';
  if (code === 'provider_scheduled_model_in_use')
    return model
      ? '仍有定时任务使用此模型，请先改用其他模型或等待运行结束。'
      : '仍有定时任务使用此连接，请先改用其他模型或等待运行结束。';
  if (code === 'configuration_observation_changed')
    return model ? '配置已更新，请重新确认删除。' : '配置已更新，请重新确认删除。';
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
    case 'provider_discovery_auth_failed':
      return '服务商拒绝访问模型目录，请检查 API key 和服务地址。';
    case 'provider_discovery_endpoint_mismatch':
      return '服务地址已修改。请填写该地址对应的新 API key，再获取目录。';
    case 'provider_discovery_empty':
      return '服务商返回的模型目录为空，可以手动填写模型 ID。';
    case 'configuration_read_set_conflict':
    case 'configuration_observation_changed':
      return '配置已变化，请重新打开设置后再试。';
    default:
      return '暂时无法获取模型目录，可重试或手动填写模型 ID。';
  }
}
