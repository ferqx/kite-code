import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { initializeDesktopBuildEnvironment } from '../../../scripts/development/windows-desktop-environment';
import type { DynamicSqliteEngineManifest } from '../src/sqlite-engine';

const archiveName = 'sqlite-amalgamation-3530400.zip';
const archiveSha256 = '1e71ddf93849c6a6ecf58b827c0692073d2dd7ee40196158068f7b29f422e87d';
const sourceDirectory = 'sqlite-amalgamation-3530400';
const identity = {
  version: '3.53.4',
  sourceId: '2026-07-24 19:02:57 bf7c7f30031888f4e796e429ab3978879485813aaca6f641c7b33e4e09459bcc',
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const libraries = {
  darwin: 'libsqlite3.dylib',
  win32: 'sqlite3.dll',
} as const;

export const nodeSqliteEngineDirectory = 'storage/node-engine';

function nodeSqliteLibrary() {
  const library = libraries[process.platform as keyof typeof libraries];
  if (!library) throw Error('sqlite_engine_platform_unsupported');
  return library;
}

export function nodeSqliteEngineFiles() {
  return ['engine-selection.json', 'engine-manifest.json', nodeSqliteLibrary()] as const;
}

function writeNodeSqliteEngineManifest(root: string) {
  const library = nodeSqliteLibrary();
  const bytes = readFileSync(join(root, library));
  const manifest: DynamicSqliteEngineManifest = {
    version: 1,
    driver: 'sqlite3',
    target: { platform: process.platform, arch: process.arch },
    library,
    size: bytes.length,
    sha256: sha256(bytes),
    sqlite: identity,
  };
  const contents = Buffer.from(JSON.stringify(manifest));
  writeFileSync(join(root, 'engine-manifest.json'), contents);
  writeFileSync(
    join(root, 'engine-selection.json'),
    JSON.stringify({ version: 1, manifestSha256: sha256(contents) }),
  );
}

export async function buildNodeSqliteEngine(outdir: string, signLibrary?: (path: string) => void) {
  const library = nodeSqliteLibrary();
  const cache = resolve(import.meta.dir, '../../../.cache/sqlite-assets');
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, archiveName);
  let archiveBytes: Uint8Array | undefined;
  try {
    archiveBytes = readFileSync(archive);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!archiveBytes || sha256(archiveBytes) !== archiveSha256) {
    const response = await fetch(`https://sqlite.org/2026/${archiveName}`, {
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) throw Error('sqlite_engine_download_failed');
    archiveBytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(archiveBytes) !== archiveSha256) throw Error('sqlite_engine_source_changed');
  }
  const scratch = mkdtempSync(join(cache, 'compile-'));
  try {
    const archiveCopy = join(scratch, archiveName);
    writeFileSync(archiveCopy, archiveBytes);
    const windows = process.platform === 'win32';
    for (const name of ['sqlite3.c', 'sqlite3.h']) {
      const member = `${sourceDirectory}/${name}`;
      const extract = Bun.spawnSync(
        windows ? ['tar.exe', '-xOf', archiveCopy, member] : ['unzip', '-p', archiveCopy, member],
        { cwd: scratch, stderr: 'inherit' },
      );
      if (extract.exitCode !== 0 || !extract.stdout.length)
        throw Error('sqlite_engine_extract_failed');
      writeFileSync(join(scratch, name), extract.stdout);
    }
    renameSync(archiveCopy, archive);
    const options = [
      'SQLITE_THREADSAFE=1',
      'SQLITE_ENABLE_FTS5',
      'SQLITE_ENABLE_COLUMN_METADATA',
      'SQLITE_OMIT_LOAD_EXTENSION',
    ];
    const env = { ...process.env };
    initializeDesktopBuildEnvironment({ env });
    const command = windows
      ? [
          env.KITE_WINDOWS_MSVC!,
          '/nologo',
          '/LD',
          '/MT',
          '/O2',
          '/DSQLITE_API=__declspec(dllexport)',
          ...options.map((flag) => '/D' + flag),
          'sqlite3.c',
          '/link',
          `/OUT:${library}`,
        ]
      : [
          ...(process.platform === 'darwin' && !env.SDKROOT ? ['xcrun', '--sdk', 'macosx'] : []),
          'cc',
          '-O2',
          '-fPIC',
          ...(process.platform === 'darwin'
            ? [
                '-dynamiclib',
                '-arch',
                process.arch === 'x64' ? 'x86_64' : 'arm64',
                '-mmacosx-version-min=13.5',
              ]
            : ['-shared']),
          ...options.map((flag) => '-D' + flag),
          'sqlite3.c',
          '-o',
          library,
          '-lm',
          '-pthread',
        ];
    const build = Bun.spawn(command, { cwd: scratch, env, stdout: 'inherit', stderr: 'inherit' });
    if ((await build.exited) !== 0) throw Error('sqlite_engine_compile_failed');
    const root = resolve(outdir, nodeSqliteEngineDirectory);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const staged = join(root, `.${library}-${process.pid}`);
    try {
      writeFileSync(staged, readFileSync(join(scratch, library)), { flag: 'wx', mode: 0o644 });
      chmodSync(staged, 0o644);
      const target = join(root, library);
      renameSync(staged, target);
      signLibrary?.(target);
      writeNodeSqliteEngineManifest(root);
    } finally {
      rmSync(staged, { force: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
