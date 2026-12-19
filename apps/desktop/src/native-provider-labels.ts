import { hasTranslation, translate } from '@kite-ai/i18n';
import { currentLanguage } from '@kite-ai/ui/desktop/messages';
export function providerDisplayLabel(label: string) {
  return hasTranslation('providerNames', label)
    ? translate(currentLanguage(), 'providerNames', label)
    : label;
}
