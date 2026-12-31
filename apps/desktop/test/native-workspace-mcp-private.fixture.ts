import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { selectProfile } from '@kite-ai/agent/profile';
import { createClient } from '@kite-ai/client';
import { NativeMcpSettings } from '../electron/mcp-settings';
import { openPrivateData } from '../electron/private-data';
import { acquireDesktopProfileAccess } from '../electron/profile-access';

const { access, connection, scope, row } = JSON.parse(readFileSync(0, 'utf8'));
const profile = selectProfile(access.profile);
async function open() {
  const lease = await acquireDesktopProfileAccess(access);
  const data = openPrivateData(profile.profilePath, lease);
  return {
    data,
    close() {
      data.close();
      lease.close();
    },
  };
}

const seed = await open();
try {
  assert.equal(seed.data.beginMcp({ ...row, phase: 'submitting' }).created, true);
  seed.data.finishMcp(row.request.commandId, 'pending');
} finally {
  seed.close();
}
const cold = await open();
const client = createClient(connection);
try {
  await client.connect();
  assert.deepEqual(cold.data.mcps(), [row]);
  const main = new NativeMcpSettings(
    client,
    () => scope,
    () => {},
    cold.data,
  );
  const directory = await main.workspaceDirectory({
    method: 'settings.workspaceMcp.read',
    generation: scope.generation,
    expectedStoreId: scope.storeId,
    sessionId: scope.sessionId,
    workspaceId: row.workspaceId,
  });
  assert.equal(directory.sources[0]?.state, 'configured');
  assert.ok(directory.sources[1]?.reviewId);
  main.release();
} finally {
  client.disposeNetwork();
  cold.close();
}
const reopened = await open();
try {
  assert.deepEqual(reopened.data.mcps(), [{ ...row, phase: 'completed' }]);
} finally {
  reopened.close();
}
