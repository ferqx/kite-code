import { type Language, languages } from '@kite-ai/i18n/locale';

export {
  isLanguage as isLocale,
  type Language as Locale,
  resolveLanguage as systemLocale,
} from '@kite-ai/i18n/locale';
export const languageChannel = 'kite:native:ui-language';
export const locales = Object.keys(languages) as Language[];
