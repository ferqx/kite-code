import { hasTranslation, translate } from '@kite-ai/i18n';
import { currentLanguage } from '@kite-ai/ui/desktop/messages';
export function catalogueText(value: string): string;
export function catalogueText(value: string | undefined): string | undefined;
export function catalogueText(value: string | undefined) {
  return value && hasTranslation('plugins', value)
    ? translate(currentLanguage(), 'plugins', value)
    : value;
}
