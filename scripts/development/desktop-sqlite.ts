import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import {
  buildNodeSqliteEngine,
  nodeSqliteEngineDirectory,
  nodeSqliteEngineFiles,
} from '../../packages/agent/scripts/build-node-sqlite';

function hasDirectory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) throw Error('sqlite_engine_asset_invalid');
  return true;
}

function hasEngineFiles(directory: string): boolean {
  return (
    hasDirectory(directory) &&
    nodeSqliteEngineFiles().every((name) => {
      const stat = lstatSync(join(directory, name), { throwIfNoEntry: false });
      if (!stat) return false;
      if (!stat.isFile()) throw Error('sqlite_engine_asset_invalid');
      return true;
    })
  );
}

/** Fill missing files in the new Service generation without writing to the workspace build. */
export async function prepareDesktopSqliteEngine(
  agentOutput: string,
  cache: string,
): Promise<void> {
  const engine = join(agentOutput, nodeSqliteEngineDirectory);
  if (hasDirectory(dirname(engine)) && hasEngineFiles(engine)) return;

  privateDirectory(cache);
  const builder = new URL('../../packages/agent/scripts/build-node-sqlite.ts', import.meta.url);
  const digest = createHash('sha256').update(readFileSync(builder)).digest('hex').slice(0, 16);
  const cachedEngine = join(cache, `desktop-node-${process.platform}-${process.arch}-${digest}`);
  rmSync(engine, { recursive: true, force: true });
  if (hasEngineFiles(cachedEngine)) {
    cpSync(cachedEngine, engine, { recursive: true });
    return;
  }

  process.stdout.write('[desktop:dev] Building the SQLite engine.\n');
  await buildNodeSqliteEngine(agentOutput);
  const staged = mkdtempSync(join(cache, 'desktop-node-'));
  try {
    cpSync(engine, staged, { recursive: true });
    try {
      renameSync(staged, cachedEngine);
    } catch (error) {
      // Another startup may have published first. Our generation already owns its engine.
      if (!hasDirectory(cachedEngine)) throw error;
    }
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}
