import { translate } from '@kite-ai/i18n';
import { dialogLanguage, isLanguage } from '@kite-ai/i18n/locale';
import type { WebContents } from 'electron';
import { isLocale, type Locale, languageChannel, systemLocale } from './native-locale';

let current: Locale = 'zh-CN';
let preference: Locale | 'system' = 'system';
const saveChannel = languageChannel + ':save';
const readChannel = languageChannel + ':read';
type SaveResult = boolean | 'unknown';
type Verification = { root: WebContents; id: string; value: Locale | 'system' };
let verification: Verification | undefined;
const roots = new Map<WebContents, string>();
let pending:
  | {
      root: WebContents;
      id: string;
      value: Locale | 'system';
      finish(saved: SaveResult): void;
    }
  | undefined;

function savePreference(value: unknown): Promise<SaveResult> | boolean {
  if (pending || (!isLocale(value) && value !== 'system')) return false;
  const root = Array.from(roots).find(
    ([page, url]) => !page.isDestroyed() && page.mainFrame.url.split('#')[0] === url,
  )?.[0];
  if (!root || root.isDestroyed()) return false;
  const id = crypto.randomUUID();
  const deadline = Date.now() + 5000;
  // A new choice supersedes any unconfirmed read from an earlier attempt.
  verification = undefined;
  return new Promise<SaveResult>((resolve) => {
    let timer = setTimeout(() => {
      // A delayed receipt is not proof of failure. Read storage without writing again.
      if (pending?.id !== id) return;
      verification = { root, id, value };
      timer = setTimeout(() => finish('unknown'), 2000);
      try {
        root.send(readChannel, id);
      } catch {
        finish('unknown');
      }
    }, 5000);
    function finish(saved: SaveResult) {
      if (pending?.id !== id) return;
      clearTimeout(timer);
      if (saved !== 'unknown') verification = undefined;
      pending = undefined;
      resolve(saved);
    }
    pending = { root, id, value, finish };
    try {
      root.send(saveChannel, id, value, deadline);
    } catch {
      finish(false);
    }
  });
}
const changed = new Set<() => void>();
export function nativeLocale() {
  // Isolated Office previews receive their initial locale via the trusted document shell.
  if (typeof document !== 'undefined' && isLanguage(document.documentElement.lang))
    return document.documentElement.lang;
  return current;
}
export function nativeDialogLanguage() {
  return dialogLanguage(current);
}
export function initializeNativeLanguage(device: string) {
  current = systemLocale(device);
}

/** Bound to one trusted surface. Only Root can confirm a persisted preference. */
export function bindNativeLanguage(
  contents: WebContents,
  url: string,
  kind: 'root' | 'settings' | 'viewer' | 'trajectory',
  update?: () => void,
) {
  const notify = () => {
    if (contents.isDestroyed() || contents.mainFrame.url.split('#')[0] !== url) return;
    if (kind === 'settings' || kind === 'trajectory') {
      const title = translate(
        current,
        'native',
        kind === 'settings' ? 'settingsWindowTitle' : 'trajectoryWindowTitle',
      );
      contents.send(languageChannel, preference, current, title);
    } else contents.send(languageChannel, preference, current);
    update?.();
  };
  changed.add(notify);
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !contents.isDestroyed() &&
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    contents.mainFrame.url.split('#')[0] === url;
  if (kind === 'settings') {
    contents.ipc.handle(
      saveChannel,
      (event, value: unknown) => trusted(event) && savePreference(value),
    );
  }
  if (kind === 'root') {
    roots.set(contents, url);
    contents.ipc.on(readChannel, (event, id: unknown, stored: unknown, locale: unknown) => {
      if (
        !trusted(event) ||
        !verification ||
        verification.id !== id ||
        verification.root !== contents
      )
        return;
      const request = verification;
      verification = undefined;
      if (
        (stored !== 'system' && !isLocale(stored)) ||
        !isLocale(locale) ||
        (stored !== 'system' && stored !== locale)
      ) {
        pending?.finish('unknown');
        return;
      }
      preference = stored;
      current = locale;
      pending?.finish(request.value === stored);
      for (const send of changed) send();
    });
    contents.ipc.on(saveChannel, (event, id: unknown, locale: unknown) => {
      if (
        !trusted(event) ||
        verification ||
        !pending ||
        pending.root !== contents ||
        pending.id !== id
      )
        return;
      if (!isLocale(locale) || (pending.value !== 'system' && pending.value !== locale)) {
        pending.finish(false);
        return;
      }
      preference = pending.value;
      current = locale;
      pending.finish(true);
      for (const send of changed) send();
    });
  }
  contents.once('destroyed', () => {
    changed.delete(notify);
    roots.delete(contents);
    if (verification?.root === contents) verification = undefined;
    if (pending?.root === contents) pending.finish(false);
  });
  contents.ipc.on(languageChannel, (event, value: unknown, locale: unknown) => {
    if (!trusted(event)) return;
    if (value === undefined) {
      notify();
      return;
    }
    if (
      kind !== 'root' ||
      (!isLocale(value) && value !== 'system') ||
      !isLocale(locale) ||
      (value !== 'system' && value !== locale)
    )
      return;
    if (preference === value && current === locale) return;
    preference = value;
    current = locale;
    for (const send of changed) send();
  });
}
