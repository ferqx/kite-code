import { hasTranslation, translate } from '@kite-ai/i18n';
import { currentLanguage } from '@kite-ai/ui/desktop/messages';
export function providerKeyHelp(id: string, fallback: string) {
  return hasTranslation('providerHelp', id)
    ? translate(currentLanguage(), 'providerHelp', id)
    : fallback;
}
