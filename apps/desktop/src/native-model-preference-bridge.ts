import type {
  NativeReasoningEffort,
  NativeRecommendedModel,
  NativeSelection,
} from './native-bridge';

const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'] as const;

export const nativeModelPreferenceChannel = 'kite:native:model-preference';
export type NativeModelPreferenceReply =
  | { ok: true; value: NativeRecommendedModel | null }
  | { ok: false; code: string };
export interface NativeModelPreferenceBridge {
  readRecommendedModel(storeId: string): Promise<NativeRecommendedModel | null>;
  rememberRecommendedModel(storeId: string, choice: NativeRecommendedModel): Promise<void>;
}
export function isNativeRecommendedModel(value: unknown): value is NativeRecommendedModel {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const choice = value as NativeRecommendedModel;
  return (
    typeof choice.modelId === 'string' &&
    /^[A-Za-z0-9_.:/-]{1,128}$/.test(choice.modelId) &&
    Object.keys(choice).every((name) => name === 'modelId' || name === 'reasoningEffort') &&
    (choice.reasoningEffort === undefined || efforts.includes(choice.reasoningEffort))
  );
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Restore only the current Session's latest frozen model choice. */
export function previousSessionEffort(
  selection: Pick<NativeSelection, 'storeId' | 'session' | 'runs'> | undefined,
  modelId: string | undefined,
): NativeReasoningEffort | undefined {
  if (!selection || !modelId) return;
  let latest: NativeSelection['runs'][number] | undefined;
  for (const run of selection.runs ?? []) {
    if (
      run.sessionId === selection.session.id &&
      run.originStoreId === selection.storeId &&
      Number.isSafeInteger(run.createdAt) &&
      (!latest || run.createdAt > latest.createdAt)
    )
      latest = run;
  }
  const manifest = object(latest?.configuration);
  if (manifest?.modelId !== modelId) return;
  const snapshot = object(manifest.snapshot);
  if (snapshot?.version !== 1 || typeof snapshot.digest !== 'string') return;
  const models = object(snapshot.configuration)?.models;
  if (!Array.isArray(models)) return;
  const matches = models.filter((model) => object(model)?.id === modelId);
  if (matches.length !== 1) return;
  const effort = object(object(matches[0])?.options)?.reasoningEffort;
  return efforts.find((value) => value === effort);
}
