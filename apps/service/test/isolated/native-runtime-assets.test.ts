import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  fixtureNativeSqlite,
  fixtureTerminalSqlite,
} from '../../../../tests/fixtures/unified-agent/sqlite-engine-fixture';
import {
  type NativeBundleManifest,
  nativeBundleEntries,
  parseNativeBundleManifest,
  parseNativeRuntimeProtection,
  verifyNativeRuntimeBundle,
  verifyNativeRuntimeProtection,
} from '../../src/native-runtime-assets';
import { packRegistryNpm } from '../../src/registry-runtime-assets';
import {
  parseTerminalRuntimeProtection,
  registryToolPaths,
  type TerminalBundleManifest,
  terminalBundleEntries,
  terminalHostEntrypoints,
} from '../../src/runtime-assets';
import { readRegistryRuntimeAssets } from '../../src/runtime-protection';
import { reviewedSqliteSources, terminalSqliteEngineRoot } from '../../src/sqlite-release-assets';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function fixture(largeAssets = false) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-integrity-'))),
    root = join(parent, 'candidate');
  privateDirectory(root);
  const terminal = join(root, 'terminal');
  privateDirectory(terminal);
  const terminalEntries = terminalBundleEntries(process.platform),
    innerFiles: TerminalBundleManifest['files'][number][] = [];
  for (const path of [
    ...Object.values(terminalEntries),
    ...(largeAssets ? ['node_modules/dependency/large.bin'] : []),
  ]) {
    mkdirSync(dirname(join(terminal, path)), { recursive: true });
    const bytes =
      path === 'node_modules/dependency/large.bin'
        ? Buffer.alloc(2 * 1024 * 1024 + 37, 0x34)
        : Buffer.from(path);
    if (path === 'node_modules/dependency/large.bin') bytes.fill(0x56, bytes.length - 37);
    const mode = path === terminalEntries.runtime ? 493 : 420;
    writeFileSync(join(terminal, path), bytes, { mode });
    innerFiles.push({ path, size: bytes.length, sha256: sha(bytes), mode });
  }
  const inner: TerminalBundleManifest = {
    version: 1,
    apiMajor: 1,
    target: { platform: process.platform, arch: process.arch },
    bunVersion: '1.4.2',
    sqlite: fixtureTerminalSqlite(terminal, innerFiles),
    productVersion: '1.0.0',
    source: { commit: 'a'.repeat(40), dirty: true },
    entries: terminalEntries,
    files: innerFiles,
    links: [],
  };
  const innerBytes = Buffer.from(JSON.stringify(inner));
  writeFileSync(join(terminal, 'terminal-manifest.json'), innerBytes);
  const entries = nativeBundleEntries(process.platform),
    files: NativeBundleManifest['files'][number][] = [];
  for (const path of [
    ...Object.values(entries),
    'electron/version',
    '.use-terminal.lock',
    'electron/framework/actual',
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    const bytes =
        largeAssets && path === 'electron/framework/actual'
          ? Buffer.alloc(3 * 1024 * 1024 + 73, 0x78)
          : Buffer.from(
              path === '.use-terminal.lock'
                ? ''
                : path === 'electron/version'
                  ? '44.3.0'
                  : path === entries.package
                    ? JSON.stringify({ name: 'kite-native', version: '0.1.0', main: 'main.cjs' })
                    : path,
            ),
      mode = path === '.use-terminal.lock' ? 384 : path === entries.electron ? 493 : 420;
    if (largeAssets && path === 'electron/framework/actual') bytes.fill(0x9a, bytes.length - 73);
    writeFileSync(join(root, path), bytes, { mode });
    files.push({ path, size: bytes.length, sha256: sha(bytes), mode });
  }
  symlinkSync('framework', join(root, 'electron/current'));
  const manifest: NativeBundleManifest = {
    version: 1,
    apiMajor: 1,
    target: { platform: process.platform, arch: process.arch },
    electronVersion: '44.3.0',
    sqlite: fixtureNativeSqlite,
    terminalRoot: 'terminal',
    terminalManifestSha256: sha(innerBytes),
    entries,
    files,
    links: [{ path: 'electron/current', target: 'framework' }],
    directories: ['electron/locale-empty'],
  };
  privateDirectory(join(root, 'electron/locale-empty'));
  writeFileSync(join(root, 'native-manifest.json'), JSON.stringify(manifest), { mode: 0o644 });
  return {
    root,
    parent,
    manifest,
    dispose: () => rmSync(parent, { recursive: true, force: true }),
  };
}
test('Node-safe full Native closure relocates with exact inner proof, fixed coordination file and confined Electron framework links', async () => {
  const f = fixture(true);
  try {
    const selected = verifyNativeRuntimeBundle(f.root),
      moved = join(f.parent, 'relocated');
    renameSync(f.root, moved);
    const actual = verifyNativeRuntimeBundle(moved);
    expect(actual.digest).toBe(selected.digest);
    expect(actual.terminal.digest).toBe(f.manifest.terminalManifestSha256);
    const proof = { kind: 'native.candidate' as const, root: moved, manifestSha256: actual.digest };
    expect(
      verifyNativeRuntimeProtection(proof, {
        entrypoint: join(actual.terminal.root, actual.terminal.manifest.entries.service),
        executable: join(actual.terminal.root, actual.terminal.manifest.entries.runtime),
        buildId: `native-${actual.digest}`,
      }).root,
    ).toBe(moved);
    const entries = actual.terminal.manifest.entries;
    if (!('daemon' in entries))
      throw Error('The combined-runtime fixture requires a daemon entry.');
    const daemon = {
      entrypoint: join(actual.terminal.root, entries.daemon),
      executable: join(actual.terminal.root, actual.terminal.manifest.entries.runtime),
      buildId: `native-${actual.digest}`,
    };
    expect(verifyNativeRuntimeProtection(proof, daemon).root).toBe(moved);
    for (const identity of [
      { ...daemon, entrypoint: join(actual.terminal.root, entries.cli) },
      { ...daemon, executable: join(moved, actual.manifest.entries.electron) },
      { ...daemon, buildId: `terminal-${actual.terminal.digest}` },
    ])
      expect(() => verifyNativeRuntimeProtection(proof, identity)).toThrow(
        'native_protection_identity_mismatch',
      );
    expect(() =>
      verifyNativeRuntimeProtection({ ...proof, manifestSha256: '0'.repeat(64) }, daemon),
    ).toThrow('native_protection_identity_mismatch');
    expect(() =>
      verifyNativeRuntimeProtection(proof, {
        entrypoint: join(moved, 'app/main.cjs'),
        executable: process.execPath,
        buildId: `native-${actual.digest}`,
      }),
    ).toThrow('native_protection_identity_mismatch');
    const out = join(f.parent, 'node-reader.mjs'),
      built = await Bun.build({
        entrypoints: [join(import.meta.dir, '../../src/native-runtime-assets.ts')],
        target: 'node',
        format: 'esm',
        packages: 'bundle',
        outdir: f.parent,
        naming: 'node-reader.mjs',
      });
    expect(built.success).toBe(true);
    const before = readdirSync(moved),
      child = Bun.spawn(
        [
          'node',
          '--input-type=module',
          '-e',
          `import {verifyNativeRuntimeBundle} from ${JSON.stringify(out)};
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const root=${JSON.stringify(moved)},value=verifyNativeRuntimeBundle(root),proofs=[];
for(const [layer,path,manifest,code] of [
  ['outer','electron/framework/actual',value.manifest,'native_bundle_identity_mismatch'],
  ['inner','terminal/node_modules/dependency/large.bin',value.terminal.manifest,'native_bundle_unavailable'],
]) {
  const target=join(root,path),original=readFileSync(target),changed=Buffer.from(original);
  const declared=manifest.files.find(file=>file.path===(layer==='outer'?path:'node_modules/dependency/large.bin'));
  const oracle=createHash('sha256').update(original).digest('hex');
  changed[changed.length-1]^=1;
  let rejected;
  try {
    writeFileSync(target,changed);
    try {verifyNativeRuntimeBundle(root);} catch(error) {rejected=error.code;}
  } finally {writeFileSync(target,original);}
  if(rejected!==code)throw Error('same_size_tail_rejection_mismatch');
  const restored=verifyNativeRuntimeBundle(root);
  proofs.push({layer,size:original.length,declared:declared.sha256,oracle,rejected,restoredDigest:restored.digest});
}
process.stderr.write(JSON.stringify(proofs));
console.log(value.digest);`,
        ],
        { env: { PATH: process.env.PATH!, NODE_PATH: '' }, stdout: 'pipe', stderr: 'pipe' },
      );
    expect(await child.exited).toBe(0);
    expect((await new Response(child.stdout).text()).trim()).toBe(actual.digest);
    const chunkProofs = JSON.parse(await new Response(child.stderr).text());
    expect(chunkProofs).toEqual([
      {
        layer: 'outer',
        size: 3 * 1024 * 1024 + 73,
        declared: actual.manifest.files.find((file) => file.path === 'electron/framework/actual')!
          .sha256,
        oracle: sha(readFileSync(join(moved, 'electron/framework/actual'))),
        rejected: 'native_bundle_identity_mismatch',
        restoredDigest: actual.digest,
      },
      {
        layer: 'inner',
        size: 2 * 1024 * 1024 + 37,
        declared: actual.terminal.manifest.files.find(
          (file) => file.path === 'node_modules/dependency/large.bin',
        )!.sha256,
        oracle: sha(readFileSync(join(moved, 'terminal/node_modules/dependency/large.bin'))),
        rejected: 'native_bundle_unavailable',
        restoredDigest: actual.digest,
      },
    ]);
    expect(readdirSync(moved)).toEqual(before);
    expect(readFileSync(join(moved, '.use-terminal.lock')).length).toBe(0);
  } finally {
    f.dispose();
  }
});
test('Native exact inventory refuses extra/missing/empty directories, same-size bytes, modes, hardlinks, escaped links and inner drift', () => {
  const mutations = [
    (root: string) => writeFileSync(join(root, 'app/extra'), 'x'),
    (root: string) => rmSync(join(root, 'app/preload.cjs')),
    (root: string) => mkdirSync(join(root, 'app/empty')),
    (root: string) => {
      const path = join(root, 'app/main.cjs'),
        bytes = readFileSync(path);
      bytes[0] = bytes[0]! ^ 1;
      writeFileSync(path, bytes);
    },
    (root: string) => chmodSync(join(root, 'app/main.cjs'), 0o755),
    (root: string) => {
      rmSync(join(root, 'app/main.cjs'));
      linkSync(join(root, 'app/preload.cjs'), join(root, 'app/main.cjs'));
    },
    (root: string) => {
      rmSync(join(root, 'electron/current'));
      symlinkSync('/tmp', join(root, 'electron/current'));
    },
    (root: string) => writeFileSync(join(root, 'terminal/entrypoints/cli.js'), 'changed'),
    (root: string) => writeFileSync(join(root, '.use-terminal.lock'), 'x'),
    (root: string) => chmodSync(join(root, '.use-terminal.lock'), 0o644),
    (root: string) => rmSync(join(root, 'electron/locale-empty'), { recursive: true }),
    (root: string) => writeFileSync(join(root, 'electron/locale-empty/new'), 'x'),
  ];
  for (const mutate of mutations) {
    const f = fixture();
    try {
      mutate(f.root);
      expect(() => verifyNativeRuntimeBundle(f.root)).toThrow();
    } finally {
      f.dispose();
    }
  }
});
test('Registry paths use the original inner inventory and prepare a checked private npm closure only on demand', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-registry-runtime-manifest-')));
  try {
    const inner = join(root, 'terminal');
    mkdirSync(inner);
    const innerPath = join(inner, 'terminal-manifest.json');
    const outerPath = join(root, 'native-manifest.json');
    const proof = (bytes: Uint8Array) => ({
      kind: 'native.candidate' as const,
      root,
      manifestSha256: sha(bytes),
    });
    const target = { platform: 'darwin', arch: 'x64' };
    const paths = registryToolPaths(target.platform);
    const file = (path: string, mode: 384 | 420 | 493 = 420) => {
      const bytes = Buffer.from(mode === 384 ? '' : path);
      return { path, size: bytes.length, sha256: sha(bytes), mode };
    };
    const entries = terminalBundleEntries(target.platform);
    const engine = file(`${terminalSqliteEngineRoot}/engine-manifest.json`);
    const original = {
      version: 1,
      apiMajor: 1,
      target,
      bunVersion: '1.4.4',
      sqlite: {
        driver: 'bun:sqlite',
        linkage: 'builtin',
        version: '3.51.3',
        sourceId: reviewedSqliteSources['3.51.3'],
        manifestSha256: engine.sha256,
      },
      productVersion: '0.1.0',
      source: { commit: 'a'.repeat(40), dirty: false },
      entries,
      files: [
        ...[...Object.values(entries), ...terminalHostEntrypoints].map((path) =>
          file(path, path === entries.runtime ? 493 : 420),
        ),
        engine,
        file(`${terminalSqliteEngineRoot}/engine-selection.json`),
      ],
      links: [],
    };
    const publish = (manifest: object) => {
      const bytes = Buffer.from(JSON.stringify(manifest));
      writeFileSync(innerPath, bytes);
      const nativeEntries = nativeBundleEntries(target.platform);
      const outer = Buffer.from(
        JSON.stringify({
          version: 1,
          apiMajor: 1,
          target,
          electronVersion: '44.3.0',
          sqlite: fixtureNativeSqlite,
          terminalRoot: 'terminal',
          terminalManifestSha256: sha(bytes),
          entries: nativeEntries,
          files: [
            ...Object.values(nativeEntries).map((path) =>
              file(path, path === nativeEntries.electron ? 493 : 420),
            ),
            file('electron/version'),
            file('.use-terminal.lock', 384),
          ],
          links: [],
          directories: [],
        }),
      );
      writeFileSync(outerPath, outer);
      return proof(outer);
    };
    const profile = join(root, 'profile');
    privateDirectory(profile);
    expect(readRegistryRuntimeAssets(publish(original), profile)).toBeUndefined();
    const versions = { nodeVersion: '24.23.0', npmVersion: '11.21.3', uvVersion: '0.13.12' };
    const archive = packRegistryNpm(
      new Map([
        ['bin/npx-cli.js', Buffer.from('owned npx-cli')],
        ['lib/cli.js', Buffer.from('owned npm cli')],
        [
          'package.json',
          Buffer.from(JSON.stringify({ name: 'npm', version: versions.npmVersion })),
        ],
      ]),
    );
    const updated = {
      ...original,
      files: [
        ...original.files,
        ...Object.values(paths).map((path) => {
          const bytes =
            path === paths.receipt
              ? Buffer.from(JSON.stringify(versions))
              : path === paths.npmArchive
                ? archive
                : Buffer.from(path);
          mkdirSync(dirname(join(inner, path)), { recursive: true });
          writeFileSync(join(inner, path), bytes);
          return {
            path,
            size: bytes.length,
            sha256: sha(bytes),
            mode: [paths.node, paths.uv, paths.uvx].includes(path) ? 493 : 420,
          };
        }),
      ],
    };
    const selected = publish(updated);
    const verified = readRegistryRuntimeAssets(selected, profile)!;
    expect(verified?.node).toMatchObject({
      executable: join(inner, paths.node),
      npxCli: join(profile, 'registry-runtimes', `npm-${sha(archive)}`, 'bin/npx-cli.js'),
      version: '24.23.0',
      npmVersion: '11.21.3',
    });
    expect(verified?.uv).toMatchObject({
      executable: join(inner, paths.uv),
      uvx: join(inner, paths.uvx),
      version: '0.13.12',
    });
    expect(verified?.node.identity).toMatch(/^[a-f0-9]{64}$/u);
    expect(verified?.uv.identity).not.toBe(verified?.node.identity);
    expect(existsSync(join(profile, 'registry-runtimes'))).toBe(false);
    await expect(verified.node.prepare!(AbortSignal.abort())).rejects.toThrow();
    expect(existsSync(join(profile, 'registry-runtimes'))).toBe(false);
    try {
      await verified.node.prepare!(new AbortController().signal);
      expect(readFileSync(verified.node.npxCli, 'utf8')).toBe('owned npx-cli');
    } finally {
      verified.node.release?.();
    }
    writeFileSync(verified.node.npxCli, 'tampered npx!');
    const reopened = readRegistryRuntimeAssets(selected, profile)!;
    try {
      await expect(reopened.node.prepare!(new AbortController().signal)).rejects.toThrow(
        'registry_runtime_asset_changed',
      );
    } finally {
      reopened.node.release?.();
    }
    const incomplete = publish({
      ...updated,
      files: updated.files.filter(({ path }) => path !== paths.npmArchive),
    });
    expect(() => readRegistryRuntimeAssets(incomplete, profile)).toThrow(
      'registry_runtime_asset_changed',
    );
    publish(updated);
    const changed = JSON.stringify({ ...updated, productVersion: '0.1.1' });
    writeFileSync(innerPath, changed);
    expect(() => readRegistryRuntimeAssets(selected, profile)).toThrow(
      'registry_runtime_manifest_changed',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Native and existing terminal protection remain separately closed; manifests reject path/role/version/lock aliases', () => {
  const f = fixture();
  try {
    for (const value of [
      { ...f.manifest, version: 2 },
      { ...f.manifest, terminalRoot: '../terminal' },
      { ...f.manifest, extra: true },
      { ...f.manifest, entries: { ...f.manifest.entries, main: 'app/other.cjs' } },
      { ...f.manifest, files: [...f.manifest.files, f.manifest.files[0]] },
      { ...f.manifest, links: [{ path: 'app/link', target: 'main.cjs' }] },
      { ...f.manifest, links: [{ path: 'electron/link', target: '../../escape' }] },
    ])
      expect(() => parseNativeBundleManifest(value)).toThrow();
    expect(() =>
      parseNativeRuntimeProtection({
        kind: 'native.candidate',
        root: f.root,
        manifestSha256: 'a'.repeat(64),
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      parseTerminalRuntimeProtection({
        kind: 'native.candidate',
        root: f.root,
        manifestSha256: 'a'.repeat(64),
      }),
    ).toThrow();
  } finally {
    f.dispose();
  }
});
