/** Locale metadata only. Safe to load in sandboxed preloads without any UI resources. */
export const languages = {
  'zh-CN': '简体中文',
  'en-US': 'English',
  'zh-TW': '繁體中文',
  'ko-KR': '한국어',
  'ja-JP': '日本語',
} as const;
export type Language = keyof typeof languages;
export const fallbackLanguage: Language = 'en-US';
export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(languages, value);
}

export function createLocaleResolver<L extends string>(supported: readonly L[], fallback: L) {
  const matches = supported.map((id) => ({ id, tag: new Intl.Locale(id).maximize() }));
  return (device: string): L => {
    try {
      const tag = new Intl.Locale(device).maximize();
      return (
        matches.find((item) => item.tag.baseName === tag.baseName)?.id ??
        matches.find((item) => item.tag.language === tag.language && item.tag.script === tag.script)
          ?.id ??
        matches.find((item) => item.tag.language === tag.language)?.id ??
        fallback
      );
    } catch {
      return fallback;
    }
  };
}
export const resolveLanguage = createLocaleResolver(
  Object.keys(languages) as Language[],
  fallbackLanguage,
);

// Preserve the two identifiers used by existing native confirmation requests.
export type DialogLanguage = Language | 'zh' | 'en';
export function isDialogLanguage(value: unknown): value is DialogLanguage {
  return value === 'zh' || value === 'en' || isLanguage(value);
}
export function dialogLanguage(language: Language): DialogLanguage {
  return language === 'zh-CN' ? 'zh' : language === 'en-US' ? 'en' : language;
}
export function normalizeDialogLanguage(value: DialogLanguage): Language {
  return value === 'zh' ? 'zh-CN' : value === 'en' ? 'en-US' : value;
}
export type MessageValues = Readonly<Record<string, unknown>> | readonly unknown[];
export function formatMessage(template: string, values?: MessageValues): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(values, name) ? String(Reflect.get(values, name)) : token,
  );
}
