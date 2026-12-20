import {
  browserAddress,
  isNativeBrowserHistory,
  nativeBrowserHistoryLimit,
} from '../src/native-browser-bridge';
import { nativeDisplayPreferences } from './model-preference';

/** Manually submitted address-bar entries are local to one desktop profile. */
export function nativeBrowserHistory(directory: string) {
  const storage = nativeDisplayPreferences(
    directory,
    isNativeBrowserHistory,
    1024 * 1024,
    'browser_history',
  );
  const key = 'addresses';
  let entries: string[] | undefined;
  let writeAllowed = false;
  const read = () => {
    if (entries) return entries;
    try {
      const saved = storage.read(key) ?? [];
      writeAllowed = true;
      entries = saved.filter((entry) => {
        try {
          browserAddress(entry);
          return true;
        } catch {
          return false;
        }
      });
      return entries;
    } catch {
      // A storage failure must not prevent manual navigation.
      return [];
    }
  };
  return {
    read,
    remember(input: string, destination: string) {
      const previous = read();
      const value = input.trim();
      if (previous[0] === value) return;
      const next = [
        value,
        ...previous.filter((entry) => browserAddress(entry) !== destination),
      ].slice(0, nativeBrowserHistoryLimit);
      entries = next;
      if (writeAllowed) {
        try {
          storage.remember(key, next);
        } catch {
          // Keep suggestions usable within this process if the profile cannot be written.
        }
      }
    },
  };
}
