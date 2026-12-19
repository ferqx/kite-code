import { fallbackLanguage, formatMessage, type Language, type MessageValues } from './locale';
import en from './locales/en-US';
import englishPlurals from './locales/en-US/plurals';
import japanese from './locales/ja-JP';
import korean from './locales/ko-KR';
import simplified from './locales/zh-CN';
import traditional from './locales/zh-TW';

export type Resources = typeof en;
export type Namespace = keyof Resources;
export type TranslationKey<N extends Namespace> = keyof Resources[N] & string;
export type Translator<N extends Namespace> = (
  key: TranslationKey<N>,
  values?: MessageValues,
) => string;
export const resources: Record<Language, Resources> = {
  'en-US': en,
  'zh-CN': simplified,
  'zh-TW': traditional,
  'ja-JP': japanese,
  'ko-KR': korean,
};
type MessagePath = { [N in Namespace]: `${N}.${TranslationKey<N>}` }[Namespace];
type Forms = { count: string } & Partial<Record<Intl.LDMLPluralRule, string>>;
export type PluralForms = Partial<Record<MessagePath, Forms>>;
export const plurals: Partial<Record<Language, PluralForms>> = { 'en-US': englishPlurals };

export function createTranslator<L extends string>(
  catalogs: Record<L, Resources>,
  fallback: NoInfer<L>,
  variants: Partial<Record<NoInfer<L>, PluralForms>> = {},
) {
  const rules = new Map<L, Intl.PluralRules>();
  return function translate<N extends Namespace>(
    language: L,
    namespace: N,
    key: TranslationKey<N>,
    values?: MessageValues,
  ): string {
    const locale = catalogs[language]?.[namespace]?.[key] ? language : fallback;
    const template = catalogs[locale][namespace][key];
    const forms = variants[locale]?.[(namespace + '.' + key) as MessagePath];
    if (forms && values) {
      const count = Number(Reflect.get(values, forms.count));
      if (Number.isFinite(count)) {
        const rule = rules.get(locale) ?? new Intl.PluralRules(locale);
        rules.set(locale, rule);
        const form = forms[rule.select(count)];
        if (form) return formatMessage(form, values);
      }
    }
    return formatMessage(String(template), values);
  };
}
export const translate = createTranslator(resources, fallbackLanguage, plurals);
export function translator<N extends Namespace>(language: Language, namespace: N): Translator<N> {
  return (key, values) => translate(language, namespace, key, values);
}
export function hasTranslation<N extends Namespace>(
  namespace: N,
  key: string,
): key is TranslationKey<N> {
  return Object.hasOwn(en[namespace], key);
}
