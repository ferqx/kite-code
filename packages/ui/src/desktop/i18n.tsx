import {
  type Namespace,
  type TranslationKey,
  type Translator,
  translate,
  translator,
} from '@kite-ai/i18n';

import {
  isLanguage,
  type Language,
  languages,
  type MessageValues,
  resolveLanguage,
} from '@kite-ai/i18n/locale';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

export { type Language, languages, resolveLanguage } from '@kite-ai/i18n/locale';

type Preference = Language | 'system';
const storageKey = 'kite.ui.language';
const changed = 'kite:languagechange';
function preference(): Preference {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (isLanguage(saved)) return saved;
  } catch {
    /* Storage may be unavailable in embedded windows. */
  }
  return 'system';
}
// All visible rows share one set of window listeners and one locale resolution.
const subscriptions = new WeakMap<Window, { listeners: Set<() => void>; language: Language }>();
function readLanguage(): Language {
  if (typeof window === 'undefined') return 'zh-CN';
  const value = preference();
  return value === 'system' ? resolveLanguage(window.navigator.language) : value;
}
export function currentLanguage(): Language {
  if (typeof window === 'undefined') return 'zh-CN';
  return subscriptions.get(window)?.language ?? readLanguage();
}
function subscribe(listener: () => void) {
  const target = window;
  let store = subscriptions.get(target);
  if (!store) {
    store = { listeners: new Set(), language: currentLanguage() };
    subscriptions.set(target, store);
    target.addEventListener(changed, refresh);
    target.addEventListener('languagechange', refresh);
    target.addEventListener('storage', refresh);
  }
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size) return;
    subscriptions.delete(target);
    target.removeEventListener(changed, refresh);
    target.removeEventListener('languagechange', refresh);
    target.removeEventListener('storage', refresh);
  };
}
function refresh(event: Event) {
  if (
    event.type === 'storage' &&
    (event as StorageEvent).key &&
    (event as StorageEvent).key !== storageKey
  )
    return;
  const store = subscriptions.get(window);
  if (!store) return;
  store.language = readLanguage();
  for (const listener of store.listeners) listener();
}
export function useLanguage(): Language {
  const language = useSyncExternalStore(subscribe, currentLanguage, (): Language => 'zh-CN');
  useLayoutEffect(() => {
    if (document.documentElement.lang !== language) document.documentElement.lang = language;
  }, [language]);
  return language;
}
export function useTranslation<N extends Namespace>(namespace: N): Translator<N> {
  const language = useLanguage();
  return useMemo(() => translator(language, namespace), [language, namespace]);
}
export function displayText<N extends Namespace>(
  namespace: N,
  key: TranslationKey<N>,
  values?: MessageValues,
) {
  return translate(currentLanguage(), namespace, key, values);
}
export function useLanguagePicker() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<'error' | 'unknown'>();
  const requestedPreference = useRef<Preference | undefined>(undefined);

  const t = useTranslation('language');
  const value = useSyncExternalStore(subscribe, preference, (): Preference => 'system');
  useLayoutEffect(() => {
    if (failure === 'unknown' && value === requestedPreference.current) {
      setFailure(undefined);
      return;
    }
  }, [failure, value]);
  return {
    value,
    pending,
    error: failure ? t(failure) : undefined,
    label: t('language'),
    options: [
      { value: 'system', label: t('system') },
      ...Object.entries(languages).map(([id, label]) => ({
        value: id,
        label,
        content: <span lang={id}>{label}</span>,
      })),
    ],
    onValueChange: async (requested: string) => {
      if (requested !== 'system' && !isLanguage(requested)) return;
      const save = (
        window as Window & {
          kiteSaveLanguage?: (language: Preference) => Promise<boolean | 'unknown'>;
        }
      ).kiteSaveLanguage;
      requestedPreference.current = requested;
      setFailure(undefined);
      try {
        if (save) {
          setPending(true);
          const saved = await save(requested);
          if (saved !== true) {
            setFailure(saved === 'unknown' ? 'unknown' : 'error');
          }
          // The native broadcast owns this isolated window's mirror.
          return;
        }
        window.localStorage.setItem(storageKey, requested);
        window.dispatchEvent(new window.Event(changed));
      } catch {
        setFailure('error');
      } finally {
        if (save) setPending(false);
      }
    },
  };
}
