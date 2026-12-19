import { Database } from 'bun:sqlite';
import { copyFileSync, cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../tests/fixtures/test-filesystem';

/** The caller must confirm Service exit, plus Main exit when reading its private database. */
export async function withStoppedNativeStore<T>(
  profile: ReturnType<typeof selectProfile>,
  read: (copy: ReturnType<typeof selectProfile>) => T | Promise<T>,
  { desktopPrivate = false }: { desktopPrivate?: boolean } = {},
): Promise<T> {
  const root = temporaryDirectory('kite-native-stopped-store-');
  try {
    const copy = selectProfile({ dataRoot: root, profile: profile.profile });
    privateDirectory(copy.profilePath);
    for (const name of ['profile.json', 'core.db', 'core.db-wal']) {
      const source = join(profile.profilePath, name);
      // A restored Profile gains its optional format marker on the next writer open.
      if (name === 'core.db' || existsSync(source))
        copyFileSync(source, join(copy.profilePath, name));
    }
    const blobs = join(profile.profilePath, 'blobs');
    if (existsSync(blobs)) cpSync(blobs, join(copy.profilePath, 'blobs'), { recursive: true });
    const journal = 'desktop-private/data.sqlite';
    const copyJournal = desktopPrivate && existsSync(join(profile.profilePath, journal));
    if (copyJournal) {
      privateDirectory(join(copy.profilePath, 'desktop-private'));
      copyFileSync(join(profile.profilePath, journal), join(copy.profilePath, journal));
      const wal = `${journal}-wal`;
      if (existsSync(join(profile.profilePath, wal)))
        copyFileSync(join(profile.profilePath, wal), join(copy.profilePath, wal));
    }
    // Bun's SQLite can open the cold WAL database after it reconstructs
    // the sidecars on the copy. Keep the original Profile untouched.
    const connection = new Database(copy.databasePath, { readwrite: true });
    try {
      connection.run('PRAGMA query_only=ON');
      connection.query('SELECT store_id FROM storage_meta WHERE singleton=1').get();
      const privateConnection = copyJournal
        ? new Database(join(copy.profilePath, journal), { readwrite: true })
        : undefined;
      try {
        privateConnection?.run('PRAGMA query_only=ON');
        privateConnection?.query('SELECT name FROM sqlite_schema LIMIT 1').get();
        return await read(copy);
      } finally {
        privateConnection?.close(true);
      }
    } finally {
      connection.close(true);
    }
  } finally {
    removeTemporaryDirectory(root);
  }
}
