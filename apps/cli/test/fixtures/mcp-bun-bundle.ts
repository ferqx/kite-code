import { dirname, join } from 'node:path';
import {
  buildNodeSqliteEngine,
  nodeSqliteEngineDirectory,
} from '../../../../packages/agent/scripts/build-node-sqlite';
import { buildTerminalBundle } from '../../../../scripts/release/terminal-bundle';

// These PTY hosts are compiled for Bun and inspect the same bun:sqlite engine
// from the parent. The shipping CLI selects Electron independently.
const [destination] = process.argv.slice(2);
if (!destination) throw new Error('missing_mcp_fixture_destination');
const root = dirname(destination);
if (process.platform === 'darwin') await buildNodeSqliteEngine(root);
await buildTerminalBundle({
  destination,
  ...(process.platform === 'darwin'
    ? { sqliteLibrary: join(root, nodeSqliteEngineDirectory, 'libsqlite3.dylib') }
    : {}),
});
