import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isBrowserResult } from '../src/native-browser-bridge';
import { nativeDisplayPreferences } from './model-preference';

// One local, display-only file per execution. No page token, cursor or live URL.
export function browserResults(root: string) {
  const directory = (store: string, session: string) =>
    join(
      root,
      'browser-results-' +
        createHash('sha256')
          .update(JSON.stringify([store, session]))
          .digest('hex'),
    );
  return {
    session(store: string, session: string) {
      return nativeDisplayPreferences(
        directory(store, session),
        isBrowserResult,
        112 * 1024,
        'browser_result',
      );
    },
    deleteSession(store: string, session: string) {
      const dir = directory(store, session);
      try {
        if (!lstatSync(dir).isDirectory()) return;
        for (const file of readdirSync(dir)) {
          if (/^[0-9a-f]{64}\.json$/.test(file)) unlinkSync(join(dir, file));
        }
        rmdirSync(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
  };
}
