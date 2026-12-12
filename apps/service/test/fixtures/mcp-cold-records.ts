import { openSqliteStore } from '@kite-ai/agent/sqlite';

// Inspect a closed candidate with the same packaged SQLite implementation that wrote it.
const [dataRoot, profile, originalId, serverId, key] = process.argv.slice(2);
if (!dataRoot || !profile || !originalId || !serverId || !key) throw Error('missing_fixture_input');
const store = await openSqliteStore({ dataRoot, profile });
try {
  const executions = await store.listExecutions('s');
  const snapshot = {
    storeId: (await store.getMetadata()).storeId,
    originalTool: await store.getExecution(originalId),
    replacementTool: executions.find(
      (row) =>
        row.rootWorkCommandId === 'cold-effect' && row.definitionId.startsWith(`mcp.${serverId}.`),
    ),
    oldRecord: await store.getExtensionRecord({ sessionId: 's', extensionId: 'builtin.mcp', key }),
  };
  process.stdout.write(JSON.stringify(snapshot));
} finally {
  await store.close();
}
