import assert from 'node:assert/strict';

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProfileBackup, restoreProfileBackup } from '@kite-ai/agent/maintenance';
import { openSqliteStore, preflightSqliteStore } from '@kite-ai/agent/sqlite';
import {
  initializeDefaultSqliteEngine,
  initializeSqliteEngine,
} from '@kite-ai/agent/sqlite-engine';
import { privateDirectory } from '../../../../../tests/fixtures/test-filesystem';

const [root, manifestSha256, data] = process.argv.slice(2);
assert(root && manifestSha256 && data);
initializeSqliteEngine({ root, manifestSha256 });
assert.equal(initializeDefaultSqliteEngine().qualification, 'selected');
const profile = { dataRoot: data, profile: 'patched' };
const a = await openSqliteStore(profile),
  b = await openSqliteStore(profile);
try {
  const storeId = (await a.getMetadata()).storeId;
  assert.equal((await b.getMetadata()).storeId, storeId);
  await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      (i % 2 ? a : b).createWorkspace({
        expectedStoreId: storeId,
        id: `w-${i}`,
        name: `workspace-${i}`,
        rootUri: pathToFileURL(join(data, `w-${i}`)).href,
      }),
    ),
  );
  assert.equal((await a.listWorkspaces({ limit: 100 })).length, 24);
  assert.equal((await b.listWorkspaces({ limit: 100 })).length, 24);
} finally {
  await b.close();
  await a.close();
}
assert.equal((await preflightSqliteStore(profile)).status, 'compatible');
const source = await openSqliteStore({ ...profile, mode: 'readonly' });
const oldId = (await source.getMetadata()).storeId;
await source.close();
const backupRoot = join(data, 'backups');
privateDirectory(backupRoot);
const backup = await createProfileBackup({ profile, destinationRoot: backupRoot });
assert.equal(backup.manifest.engine.version, '3.53.4');
assert.equal(
  backup.manifest.engine.sourceId,
  '2026-07-24 19:02:57 bf7c7f30031888f4e796e429ab3978879485813aaca6f641c7b33e4e09459bcc',
);
await restoreProfileBackup({
  profile,
  backup,
  expectedStoreId: oldId,
  intent: 'replace_with_selected_backup',
});
const restored = await openSqliteStore({ ...profile, mode: 'readonly' });
try {
  assert.notEqual((await restored.getMetadata()).storeId, oldId);
  assert.equal((await restored.listWorkspaces({ limit: 100 })).length, 24);
} finally {
  await restored.close();
}
console.log(
  JSON.stringify({
    publicStores: 2,
    walWrites: 24,
    backupEngine: backup.manifest.engine,
    restored: true,
    readonlyCold: true,
  }),
);
