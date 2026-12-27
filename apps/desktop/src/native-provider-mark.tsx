import { hasTranslation, resources } from '@kite-ai/i18n';
import { SettingsActionIcon } from '@kite-ai/ui/desktop';
import type { NativeProvider } from './native-bridge';
import {
  compatibleProviderBrands as brands,
  compatibleProviderPresets,
} from './native-provider-presets';

export type ProviderBrand = NativeProvider | (typeof brands)[number][0];

export function providerMarkName(
  provider: NativeProvider,
  baseURL?: string,
  presetId?: string,
): ProviderBrand {
  if (provider !== 'compatible') return provider;
  const base = baseURL?.replace(/\/+$/, '');
  if (base && /^https:\/\/[\w-]+\.openai\.azure\.com\/openai\/v1$/.test(base)) return 'azure';
  if (base && /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[\w-]+\/ai\/v1$/.test(base))
    return 'cloudflare';
  if (base && /^https:\/\/bedrock-runtime\.[\w-]+\.amazonaws\.com\/openai\/v1$/.test(base))
    return 'bedrock';
  const id =
    presetId ?? (base && compatibleProviderPresets.find((item) => item.baseURL === base)?.id);
  return brands.find(([brand]) => id?.startsWith(`${brand}-`))?.[0] ?? provider;
}

// Brand presentation is derived locally. It never identifies a route or changes credentials.
export function ProviderMark({
  provider,
  baseURL,
  presetId,
}: {
  provider?: NativeProvider;
  baseURL?: string;
  presetId?: string;
}) {
  return providerSymbol(provider ? providerMarkName(provider, baseURL, presetId) : 'models');
}

function providerSymbol(name: ProviderBrand | 'models') {
  return (
    <span className={`provider-symbol provider-symbol-${name}`} aria-hidden="true">
      {name === 'codex' ? (
        <SettingsActionIcon name="codex" />
      ) : name === 'compatible' || name === 'models' ? (
        <SettingsActionIcon name={name} />
      ) : name === 'llamacpp' || name === 'sglang' ? (
        <SettingsActionIcon name="compatible" />
      ) : null}
    </span>
  );
}

// The model catalogue exposes display labels, not connection settings. Only match known
// labels for decoration. Keep the original provider string for grouping and selection.
function labelKey(label: string) {
  return label
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s*([/(])\s*/g, '$1');
}

const modelBrands = new Map<string, ProviderBrand>();
function registerLabel(label: string, brand: ProviderBrand) {
  modelBrands.set(labelKey(label), brand);
  if (hasTranslation('providerNames', label)) {
    for (const locale of Object.values(resources))
      modelBrands.set(labelKey(locale.providerNames[label]), brand);
  }
}
for (const id of ['openai', 'deepseek', 'ollama', 'codex', 'compatible'] as const)
  registerLabel(id, id);
registerLabel('ChatGPT', 'openai');
registerLabel('ChatGPT / Codex', 'codex');
registerLabel('OpenAI-compatible', 'compatible');
for (const { settings } of Object.values(resources)) {
  registerLabel(settings.chatgptCodexLocal, 'codex');
  registerLabel(settings.customProvider, 'compatible');
}
for (const [id, label] of brands) {
  registerLabel(id, id);
  registerLabel(label, id);
}
for (const preset of compatibleProviderPresets)
  registerLabel(preset.label, providerMarkName('compatible', undefined, preset.id));

export function renderModelProviderIcon(label: string) {
  const name = modelBrands.get(labelKey(label));
  return name ? providerSymbol(name) : null;
}
