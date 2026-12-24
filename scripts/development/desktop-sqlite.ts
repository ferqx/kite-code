import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { verifySqliteEngineAsset } from '@kite-ai/agent/sqlite-engine';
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
  if (
    !(
      hasDirectory(directory) &&
      nodeSqliteEngineFiles().every((name) => {
        const stat = lstatSync(join(directory, name), { throwIfNoEntry: false });
        if (!stat) return false;
        if (!stat.isFile()) throw Error('sqlite_engine_asset_invalid');
        return true;
      })
    )
  )
    return false;
  try {
    const { manifestSha256 } = JSON.parse(
      readFileSync(join(directory, 'engine-selection.json'), 'utf8'),
    );
    verifySqliteEngineAsset({ root: directory, manifestSha256 });
    return true;
  } catch {
    return false;
  }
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

  if (existsSync(cachedEngine) && !hasEngineFiles(cachedEngine))
    renameSync(cachedEngine, join(cache, 'invalid-' + randomUUID()));
  process.stdout.write('[desktop:dev] Building the SQLite engine.\n');
  await buildNodeSqliteEngine(agentOutput);
  const staged = mkdtempSync(join(cache, 'desktop-node-'));
  try {
    cpSync(engine, staged, { recursive: true });
    try {
      renameSync(staged, cachedEngine);
    } catch (error) {
      // Another startup may have published first. Our generation already owns its engine.
      if (!hasEngineFiles(cachedEngine)) throw error;
    }
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}
