import { type TranslationKey, translate } from '@kite-ai/i18n';
import { nativeLocale } from './native-language-host';

export function nativeText(
  key: TranslationKey<'native'>,
  values?: Record<string, string | number>,
) {
  return translate(nativeLocale(), 'native', key, values);
}
