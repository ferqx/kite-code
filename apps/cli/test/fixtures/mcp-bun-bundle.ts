import { buildTerminalBundle } from '../../../../scripts/release/terminal-bundle';

// These PTY hosts are compiled for Bun and inspect the same bun:sqlite engine
// from the parent. The shipping CLI selects Electron independently.
const [destination] = process.argv.slice(2);
if (!destination) throw new Error('missing_mcp_fixture_destination');
await buildTerminalBundle({ destination });
