import { expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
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
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import {
  agentBrowserExecutableName,
  agentBrowserNativePackageName,
  agentBrowserVersion,
} from '../../../packages/agent/src/tools/browser/assets';
import { copyTerminalDependencies } from '../../../scripts/release/terminal-dependencies';

function pkg(
  path: string,
  manifest: Record<string, unknown>,
  code = 'module.exports=require("./package.json").version;',
) {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'package.json'), JSON.stringify({ ...manifest, main: 'index.js' }));
  writeFileSync(join(path, 'index.js'), code);
  writeFileSync(join(path, 'LICENSE'), 'fixture license');
  return path;
}
function link(from: string, name: string, to: string) {
  const path = join(from, 'node_modules', name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(to, path, process.platform === 'win32' ? 'junction' : 'dir');
}
function validateTree(path: string, root: string) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const target = join(path, entry.name);
    if (entry.isSymbolicLink())
      expect(realpathSync(target).startsWith(`${realpathSync(root)}${sep}`)).toBe(true);
    else if (entry.isDirectory()) validateTree(target, root);
  }
}
test('finite installed graph preserves multiversion, peer contexts, aliases, cycles, optional platform native files and bins without source links', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-terminal-deps-'));
  try {
    const repository = join(root, 'repository');
    mkdirSync(join(repository, 'node_modules'), { recursive: true });
    const workspace = pkg(join(repository, 'workspace'), {
      name: '@kite-ai/fixture',
      version: '1',
      dependencies: { left: '1', right: '1', platform: '1', 'node:fs': '*', alias: 'npm:shared@1' },
      peerDependencies: { peer: '1' },
      devDependencies: { 'must-not-copy': '1' },
    });
    const pool = join(repository, 'node_modules/.installed');
    const one = pkg(join(pool, 'one'), { name: 'shared', version: '1' }),
      two = pkg(join(pool, 'two'), { name: 'shared', version: '2' }),
      peer = pkg(join(pool, 'peer'), { name: 'peer', version: '1' }),
      peerTwo = pkg(join(pool, 'peer-two'), { name: 'peer', version: '2' });
    const left = pkg(
      join(pool, 'left'),
      {
        name: 'left',
        version: '1',
        dependencies: { shared: '1', right: '1' },
        peerDependencies: { peer: '1' },
      },
      'module.exports={shared:require("shared"),peer:require("peer"),right:require.resolve("right")};',
    );
    const right = pkg(
      join(pool, 'right'),
      {
        name: 'right',
        version: '1',
        dependencies: { shared: '2' },
        peerDependencies: { peer: '1' },
      },
      'module.exports={shared:require("shared"),peer:require("peer")};',
    );
    const native = pkg(join(pool, 'native'), {
      name: 'native',
      version: '1',
      os: [process.platform],
      cpu: [process.arch],
      bin: { 'native-check': 'tool.js' },
    });
    writeFileSync(join(native, 'native.node'), Buffer.from([0, 1, 255, 42]));
    writeFileSync(join(native, 'tool.js'), '#!/usr/bin/env bun\nconsole.log("native-bin");', {
      mode: 0o755,
    });
    const foreign = pkg(join(pool, 'foreign'), {
      name: 'foreign',
      version: '1',
      os: [process.platform === 'win32' ? 'darwin' : 'win32'],
    });
    const platform = pkg(join(pool, 'platform'), {
      name: 'platform',
      version: '1',
      optionalDependencies: { native: '1', foreign: '1', absent: '1' },
      peerDependencies: { 'optional-peer': '1' },
      peerDependenciesMeta: { 'optional-peer': { optional: true } },
    });
    for (const [name, path] of [
      ['left', left],
      ['right', right],
      ['peer', peer],
      ['platform', platform],
    ] as const)
      link(workspace, name, path);
    link(workspace, 'alias', one);
    link(left, 'shared', one);
    link(left, 'right', right);
    link(left, 'peer', peer);
    link(right, 'shared', two);
    link(right, 'peer', peerTwo);
    link(platform, 'native', native);
    link(platform, 'foreign', foreign);
    const cycleA = pkg(join(pool, 'cycle-a'), {
        name: 'cycle-a',
        version: '1',
        dependencies: { 'cycle-b': '1' },
      }),
      cycleB = pkg(join(pool, 'cycle-b'), {
        name: 'cycle-b',
        version: '1',
        dependencies: { 'cycle-a': '1' },
      });
    link(cycleA, 'cycle-b', cycleB);
    link(cycleB, 'cycle-a', cycleA);
    const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
    manifest.dependencies['cycle-a'] = '1';
    writeFileSync(join(workspace, 'package.json'), JSON.stringify(manifest));
    link(workspace, 'cycle-a', cycleA);
    symlinkSync(join(native, 'tool.js'), join(native, 'internal-link.js'));
    const destination = join(root, 'bundle/node_modules'),
      built = pkg(join(destination, '@kite-ai/fixture'), manifest);
    const report = copyTerminalDependencies({
      repositoryRoot: repository,
      destination,
      workspacePackages: [{ name: '@kite-ai/fixture', source: workspace, destination: built }],
    });
    expect(report.packages).toHaveLength(10);
    expect(realpathSync(join(built, 'node_modules/alias'))).toBe(
      realpathSync(
        join(
          destination,
          report.packages.find((p) => p.name === 'shared' && p.version === '1')!.destination,
        ),
      ),
    );
    expect(
      report.packages
        .filter((p) => p.name === 'shared')
        .map((p) => p.version)
        .sort(),
    ).toEqual(['1', '2']);
    expect(
      report.packages.some((p) =>
        ['foreign', 'absent', 'must-not-copy', 'optional-peer'].includes(p.name),
      ),
    ).toBe(false);
    validateTree(destination, destination);
    const nativeCopy = join(
      destination,
      report.packages.find((p) => p.name === 'native')!.destination,
    );
    expect(readFileSync(join(nativeCopy, 'native.node'))).toEqual(Buffer.from([0, 1, 255, 42]));
    expect(readFileSync(join(nativeCopy, 'LICENSE'), 'utf8')).toBe('fixture license');
    expect(lstatSync(join(nativeCopy, 'internal-link.js')).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(nativeCopy, 'tool.js')).mode & 0o111).not.toBe(0);
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        'const m=require("@kite-ai/fixture");console.log(JSON.stringify({left:require(require.resolve("left",{paths:[require.resolve("@kite-ai/fixture")]})),right:require(require.resolve("right",{paths:[require.resolve("@kite-ai/fixture")]}))}));',
      ],
      { cwd: join(root, 'bundle'), env: { PATH: '' }, stdout: 'pipe', stderr: 'pipe' },
    );
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout)).toMatchObject({
      left: { shared: '1', peer: '1' },
      right: { shared: '2', peer: '2' },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!agentBrowserExecutableName())(
  'terminal requires the pinned native package and stages only the selected browser binary',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-terminal-browser-deps-'));
    try {
      const repositoryRoot = join(root, 'source');
      const destination = join(root, 'bundle/node_modules');
      const manifest = {
        name: '@kite-ai/fixture',
        version: '1',
        dependencies: { 'agent-browser': agentBrowserVersion },
      };
      const source = pkg(join(repositoryRoot, 'fixture'), manifest);
      const target = pkg(join(destination, '@kite-ai/fixture'), manifest);
      const nativeName = agentBrowserNativePackageName()!;
      const foreign =
        process.platform === 'win32'
          ? '@agent-browser/cli-darwin-arm64'
          : '@agent-browser/cli-win32-x64-msvc';
      pkg(join(repositoryRoot, 'node_modules', foreign), {
        name: foreign,
        version: agentBrowserVersion,
      });
      const browser = pkg(join(repositoryRoot, 'node_modules/agent-browser'), {
        optionalDependencies: { [nativeName]: agentBrowserVersion, [foreign]: agentBrowserVersion },
        name: 'agent-browser',
        version: agentBrowserVersion,
      });
      const filename = `bin/${agentBrowserExecutableName()}`;
      mkdirSync(join(browser, 'bin'));
      writeFileSync(join(browser, 'bin/.kite-agent-browser-version'), 'stale');
      writeFileSync(join(browser, filename), 'untrusted fallback', { mode: 0o644 });
      writeFileSync(join(browser, 'bin/helper.js'), 'unrelated', { mode: 0o644 });
      const stage = () =>
        copyTerminalDependencies({
          repositoryRoot,
          destination,
          dependencyLayout: 'materialized',
          workspacePackages: [{ name: manifest.name, source, destination: target }],
        });
      expect(stage).toThrow('terminal_dependency_browser_native_unavailable');
      const native = pkg(join(repositoryRoot, 'node_modules', nativeName), {
        name: nativeName,
        version: '0.0.0',
      });
      expect(stage).toThrow('terminal_dependency_browser_native_unavailable');
      pkg(native, { name: nativeName, version: agentBrowserVersion });
      mkdirSync(join(native, 'bin'));
      writeFileSync(
        join(native, 'bin', process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'),
        'native asset',
        { mode: 0o644 },
      );
      const report = stage();
      expect(report.packages.some((row) => row.name.startsWith('@agent-browser/cli-'))).toBe(false);
      const staged = join(
        destination,
        report.packages.find((p) => p.name === 'agent-browser')!.destination,
      );
      expect(readFileSync(join(staged, 'bin/.kite-agent-browser-version'), 'utf8')).toBe(
        agentBrowserVersion,
      );
      expect(readFileSync(join(staged, filename), 'utf8')).toBe('native asset');
      expect(readFileSync(join(staged, 'LICENSE'), 'utf8')).toBe('fixture license');
      if (process.platform === 'win32') return;
      expect(lstatSync(join(staged, filename)).mode & 0o777).toBe(0o755);
      expect(lstatSync(join(staged, 'bin/helper.js')).mode & 0o111).toBe(0);
      expect(lstatSync(join(browser, filename)).mode & 0o111).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('real locked terminal workspace graph copies actual native assets and resolves production npm outside the repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-terminal-real-deps-'));
  try {
    const repositoryRoot = resolve(import.meta.dir, '../../..');
    const destination = join(root, 'node_modules');
    const locations = [
      'packages/trajectory',
      'packages/trace-extension-sdk',
      'packages/plugins',
      'packages/i18n',
      'packages/agent',
      'packages/ai',
      'packages/client',
      'packages/ui',
      'apps/service',
      'apps/cli',
    ];
    const workspacePackages = locations.map((location) => {
      const source = join(repositoryRoot, location);
      const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
      const target = pkg(join(destination, manifest.name), {
        name: manifest.name,
        version: manifest.version,
      });
      return { name: manifest.name as string, source, destination: target };
    });
    const report = copyTerminalDependencies({ repositoryRoot, destination, workspacePackages });
    const native = report.packages.filter((p) => p.name.startsWith('@napi-rs/keyring-'));
    expect(native.length).toBeGreaterThan(0);
    for (const asset of native) {
      const target = join(destination, asset.destination);
      const binary = readdirSync(target).find((name) => name.endsWith('.node'));
      expect(binary).toBeDefined();
      expect(readFileSync(join(target, binary!))).toEqual(
        readFileSync(join(asset.source, binary!)),
      );
    }
    // Lexical declares an installed optional production peer. Root dev dependencies
    // alone do not admit a package; this exact declared edge owns its inclusion.
    const uiRequire = createRequire(join(repositoryRoot, 'packages/ui/package.json'));
    const lexicalManifestPath = uiRequire.resolve('lexical/package.json');
    const lexicalManifest = JSON.parse(readFileSync(lexicalManifestPath, 'utf8'));
    expect(lexicalManifest.version).toBe('0.52.0');
    expect(lexicalManifest.peerDependencies.typescript).toBe('>=5.2');
    expect(lexicalManifest.peerDependenciesMeta.typescript).toEqual({ optional: true });
    const lexicalRequire = createRequire(lexicalManifestPath);
    const typescriptSource = realpathSync(
      dirname(lexicalRequire.resolve('typescript/package.json')),
    );
    const typescriptManifest = JSON.parse(
      readFileSync(join(typescriptSource, 'package.json'), 'utf8'),
    );
    const typescriptCopies = report.packages.filter((p) => p.name === 'typescript');
    expect(typescriptCopies).toHaveLength(1);
    expect(typescriptCopies[0]!.source).toBe(typescriptSource);
    expect(typescriptCopies[0]!.version).toBe(typescriptManifest.version);
    const lexicalCopy = report.packages.find(
      (p) => p.source === realpathSync(dirname(lexicalManifestPath)),
    )!;
    expect(lexicalCopy).toBeDefined();
    expect(
      realpathSync(join(destination, lexicalCopy.destination, 'node_modules/typescript')),
    ).toBe(realpathSync(join(destination, typescriptCopies[0]!.destination)));
    expect(report.packages.some((p) => p.name === 'ink')).toBe(true);
    expect(report.packages.some((p) => p.name === 'react')).toBe(true);
    expect(report.packages.some((p) => p.name === 'punycode')).toBe(true);
    expect(report.packages.find((p) => p.name === 'zod' && p.version === '4.3.6')).toBeDefined();
    validateTree(destination, destination);
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const {createRequire}=require('node:module'); const req=createRequire(${JSON.stringify(join(destination, '@kite-ai/service/package.json'))}); const agent=createRequire(${JSON.stringify(join(destination, '@kite-ai/agent/package.json'))}); const {JSDOM}=agent('jsdom'); const dom=new JSDOM('<p>actual parser npm closure</p>',{url:'https://éxample.test/'}); console.log(JSON.stringify({value:req('zod').z.string().parse('production-npm'),body:dom.window.document.body.textContent,url:dom.window.location.href})); dom.window.close();`,
      ],
      { cwd: root, env: { PATH: '' }, stdout: 'pipe', stderr: 'pipe' },
    );
    const output = await new Response(child.stdout).text();
    const error = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(error).toBe('');
    expect(JSON.parse(output)).toEqual({
      value: 'production-npm',
      body: 'actual parser npm closure',
      url: 'https://xn--xample-9ua.test/',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('generated workspace exports retain peers and external dependencies after an explicitly bundled dependency and source are absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-terminal-bundled-deps-'));
  try {
    const repositoryRoot = join(root, 'repository');
    mkdirSync(join(repositoryRoot, 'node_modules'), { recursive: true });
    const workspace = pkg(join(repositoryRoot, 'workspace'), {
      name: '@kite-ai/fixture',
      version: '1',
      dependencies: { icons: '1', external: '1' },
      peerDependencies: { peer: '1' },
    });
    for (const name of ['external', 'peer']) {
      const dependency = pkg(join(repositoryRoot, 'node_modules', name), {
        name,
        version: '1',
      });
      link(workspace, name, dependency);
    }
    const destination = join(root, 'bundle/node_modules');
    const built = pkg(
      join(destination, '@kite-ai/fixture'),
      {
        name: '@kite-ai/fixture',
        version: '1',
        dependencies: { external: '1' },
        peerDependencies: { peer: '1' },
      },
      'module.exports={icon:"bundled",external:require("external"),peer:require("peer")};',
    );
    const selected = { name: '@kite-ai/fixture', source: workspace, destination: built };
    const report = copyTerminalDependencies({
      repositoryRoot,
      destination,
      workspacePackages: [{ ...selected, bundledDependencies: ['icons'] }],
    });
    expect(report.packages.map((item) => item.name).sort()).toEqual(['external', 'peer']);
    for (const names of [['unknown'], ['peer'], ['icons', 'icons'], ['@kite-ai/fixture']])
      expect(() =>
        copyTerminalDependencies({
          repositoryRoot,
          destination,
          workspacePackages: [{ ...selected, bundledDependencies: names }],
        }),
      ).toThrow('terminal_dependency_bundled_dependency_invalid');
    rmSync(repositoryRoot, { recursive: true });
    const moved = join(root, 'relocated');
    renameSync(join(root, 'bundle'), moved);
    validateTree(moved, moved);
    const child = Bun.spawn(
      [process.execPath, '-e', 'console.log(JSON.stringify(require("@kite-ai/fixture")));'],
      { cwd: moved, env: { PATH: '' }, stdout: 'pipe', stderr: 'pipe' },
    );
    const output = await new Response(child.stdout).text();
    const error = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(error).toBe('');
    expect(JSON.parse(output)).toEqual({ icon: 'bundled', external: '1', peer: '1' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing required, unknown workspace, external package and escaping asset are rejected without installing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-terminal-reject-deps-'));
  try {
    const repositoryRoot = join(root, 'repo');
    mkdirSync(join(repositoryRoot, 'node_modules'), { recursive: true });
    const workspace = pkg(join(repositoryRoot, 'workspace'), {
      name: '@kite-ai/fixture',
      version: '1',
    });
    let attempt = 0;
    const run = (
      dependencies: Record<string, string>,
      optionalDependencies?: Record<string, string>,
    ) => {
      writeFileSync(
        join(workspace, 'package.json'),
        JSON.stringify({
          name: '@kite-ai/fixture',
          version: '1',
          dependencies,
          optionalDependencies,
        }),
      );
      const destination = join(root, `bundle-${attempt++}/node_modules`);
      const built = pkg(join(destination, '@kite-ai/fixture'), {
        name: '@kite-ai/fixture',
        version: '1',
      });
      return copyTerminalDependencies({
        repositoryRoot,
        destination,
        workspacePackages: [{ name: '@kite-ai/fixture', source: workspace, destination: built }],
      });
    };
    expect(() => run({ 'missing-required': '1' })).toThrow('terminal_dependency_missing');
    expect(() => run({ fs: '*' })).toThrow('terminal_dependency_missing');
    expect(() => run({}, { '@kite-ai/unknown': 'workspace:*' })).toThrow(
      'terminal_dependency_workspace_unknown',
    );
    const external = pkg(join(root, 'external'), { name: 'external', version: '1' });
    link(workspace, 'external', external);
    expect(() => run({ external: '1' })).toThrow('terminal_dependency_source_escape');
    const asset = pkg(join(repositoryRoot, 'node_modules/asset'), { name: 'asset', version: '1' });
    link(workspace, 'asset', asset);
    symlinkSync(join(external, 'LICENSE'), join(asset, 'escape'));
    expect(() => run({ asset: '1' })).toThrow('terminal_dependency_asset_escape');
    rmSync(join(asset, 'escape'));
    symlinkSync(asset, join(asset, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => run({ asset: '1' })).toThrow('terminal_dependency_asset_cycle');
    const foreign = pkg(join(repositoryRoot, 'node_modules/foreign'), {
      name: 'foreign',
      version: '1',
      os: [process.platform === 'win32' ? 'darwin' : 'win32'],
    });
    link(workspace, 'foreign', foreign);
    expect(() => run({ foreign: '1' })).toThrow('terminal_dependency_platform_mismatch');
    expect(run({}, { foreign: '1', missing: '1' }).packages).toHaveLength(0);
    expect(existsSync(join(repositoryRoot, 'node_modules/missing'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
