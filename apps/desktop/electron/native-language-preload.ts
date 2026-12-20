import { contextBridge, ipcRenderer } from 'electron';
import { isLocale, languageChannel, systemLocale } from './native-locale';

export function connectNativeLanguage(kind: 'root' | 'settings' | 'viewer' | 'trajectory') {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  const key = 'kite.ui.language';
  const saveChannel = languageChannel + ':save';
  const readChannel = languageChannel + ':read';
  if (kind === 'settings') {
    contextBridge.exposeInMainWorld('kiteSaveLanguage', async (value: unknown) => {
      if (value !== 'system' && !isLocale(value)) return false;
      const saved = await ipcRenderer.invoke(saveChannel, value);
      return saved === 'unknown' ? 'unknown' : saved === true;
    });
  }
  if (kind === 'root') {
    ipcRenderer.on(readChannel, (_event, id: unknown) => {
      if (typeof id !== 'string') return;
      try {
        const stored = window.localStorage.getItem(key);
        const value = isLocale(stored) ? stored : 'system';
        ipcRenderer.send(
          readChannel,
          id,
          value,
          value === 'system' ? systemLocale(navigator.language) : value,
        );
      } catch {
        ipcRenderer.send(readChannel, id);
      }
    });
    ipcRenderer.on(saveChannel, (_event, id: unknown, value: unknown, deadline: unknown) => {
      if (
        typeof id !== 'string' ||
        (value !== 'system' && !isLocale(value)) ||
        typeof deadline !== 'number'
      )
        return;
      let locale: ReturnType<typeof systemLocale> | undefined;
      try {
        if (Date.now() >= deadline) throw Error('expired');
        window.localStorage.setItem(key, value);
        if (window.localStorage.getItem(key) === value)
          locale = value === 'system' ? systemLocale(navigator.language) : value;
      } catch {
        /* The host retains its last confirmed preference. */
      }
      ipcRenderer.send(saveChannel, id, locale);
    });
  }
  let applying = false;
  function publish() {
    if (applying) return;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(key);
    } catch {
      return;
    }
    const value = isLocale(saved) ? saved : 'system';
    ipcRenderer.send(
      languageChannel,
      value,
      value === 'system' ? systemLocale(navigator.language) : value,
    );
  }
  ipcRenderer.on(
    languageChannel,
    (_event, preference: unknown, locale: unknown, title: unknown) => {
      if (!isLocale(locale) || (!isLocale(preference) && preference !== 'system')) return;
      applying = true;
      try {
        if ((kind === 'settings' || kind === 'trajectory') && typeof title === 'string')
          document.title = 'Kite · ' + title;
        const value = kind === 'root' || kind === 'settings' ? preference : locale;
        const changed = window.localStorage.getItem(key) !== value;
        if (changed) window.localStorage.setItem(key, value);
        // The owner already wrote the value; refresh its UI only after host confirmation.
        if (changed || kind === 'root') window.dispatchEvent(new Event('kite:languagechange'));
      } finally {
        applying = false;
      }
    },
  );
  if (kind === 'root') window.addEventListener('kite:languagechange', publish);
  if (kind === 'root') window.addEventListener('languagechange', publish);
  window.addEventListener(
    'DOMContentLoaded',
    () => (kind === 'root' ? publish() : ipcRenderer.send(languageChannel)),
    { once: true },
  );
}
