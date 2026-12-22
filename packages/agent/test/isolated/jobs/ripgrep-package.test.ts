import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  officeCliReleaseAsset,
  packagedOfficeCliRelease,
} from '../../../src/jobs/officecli-runtime';
import { readOfficeCliRelease } from '../../../src/jobs/prepare-officecli';
import { prepareShellTools } from '../../../src/jobs/prepare-shell-tools';
import { ripgrepAsset, ripgrepReleaseAsset } from '../../../src/jobs/ripgrep';

const packagedTest = process.platform === 'linux' ? test.skip : test;

packagedTest(
  'built package supplies platform Shell tools outside the repository with no ambient PATH',
  async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-packaged-rg-')));
    const target = join(root, 'agent');
    try {
      cpSync(resolve(import.meta.dir, '../../../dist'), target, { recursive: true });
      const source = JSON.parse(
        readFileSync(resolve(import.meta.dir, '../../../package.json'), 'utf8'),
      );
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({
          name: source.name,
          type: 'module',
          exports: Object.fromEntries(
            Object.entries(source.exports).map(([key, value]) => [
              key,
              (value as string).replace('./src/', './').replace(/\.ts$/, '.js'),
            ]),
          ),
        }),
      );
      writeFileSync(join(root, 'source.txt'), 'packaged-search-needle\n');
      const code = `const {bundledOfficeCliAsset,withBundledRipgrep,ripgrepAsset}=await import(${JSON.stringify(pathToFileURL(join(target, 'jobs/shell.js')).href)});
const executable=ripgrepAsset();const {env}=withBundledRipgrep({PATH:'',SystemRoot:process.env.SystemRoot??'',PATHEXT:'.EXE'});
const selected=Bun.which('rg',{PATH:env.PATH});if(selected!==executable)throw Error('packaged_rg_lookup_mismatch');
const argv=[selected,'--no-config','-n','packaged-search-needle','source.txt'];
const result=Bun.spawnSync(argv,{env,cwd:${JSON.stringify(root)}});if(result.exitCode!==0)throw Error(result.stderr.toString());
const rg=Bun.spawnSync([selected,'--no-config','--version'],{env,cwd:${JSON.stringify(root)}});
if(rg.exitCode!==0)throw Error(rg.stderr.toString());
const rgVersion=rg.stdout.toString().split(' ')[1];
const officecli=bundledOfficeCliAsset();
if((Bun.which('officecli',{PATH:env.PATH})??undefined)!==officecli)throw Error('packaged_officecli_lookup_mismatch');
const office=officecli && Bun.spawnSync([officecli,'--version'],{env,cwd:${JSON.stringify(root)}});
if(office && office.exitCode!==0)throw Error(office.stderr.toString());
console.log(JSON.stringify({executable,rgVersion,officecli,officeCliVersion:office?.stdout.toString().trim(),path:env.PATH,output:result.stdout.toString()}));`;
      const child = Bun.spawn([process.execPath, '-e', code], {
        cwd: root,
        env: { SystemRoot: process.env.SystemRoot ?? '', PATH: '' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(exit, stderr).toBe(0);
      const result = JSON.parse(stdout);
      expect(result.executable).toBe(
        join(target, 'platform/process/tools', process.platform === 'win32' ? 'rg.exe' : 'rg'),
      );
      expect(result.path).toBe(join(target, 'platform/process/tools'));
      expect(result.output).toBe('1:packaged-search-needle\n');
      expect(result.rgVersion).toBe('15.2.0');
      const rg = ripgrepReleaseAsset();
      const office = packagedOfficeCliRelease();
      const tools = join(target, 'platform/process/tools');
      expect(result.officecli).toBe(office && join(tools, office.executable));
      expect(result.officeCliVersion).toBe(office?.version);
      const manifest = JSON.parse(readFileSync(join(tools, 'manifest.json'), 'utf8'));
      expect(manifest).toMatchObject({
        platform: process.platform,
        arch: process.arch,
        rg: {
          version: result.rgVersion,
          asset: rg.name,
          upstreamSha256: rg.archiveSha256,
          sha256: rg.sha256,
        },
      });
      expect(manifest.officecli).toEqual(
        office && {
          version: office.version,
          asset: office.name,
          upstreamSha256: office.sha256,
          sha256: office.sha256,
        },
      );
      expect(readdirSync(tools).filter((file) => file.startsWith('officecli'))).toEqual(
        office ? [office.executable] : [],
      );
      const officeAssets = join(target, 'skills/office');
      const skillDirectories = ['docx', 'pdf', 'pptx', 'xlsx'];
      const notices = ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt'];
      expect(readdirSync(officeAssets).sort()).toEqual([...notices, ...skillDirectories]);
      for (const format of skillDirectories)
        expect(readFileSync(join(officeAssets, format, 'SKILL.md'), 'utf8')).not.toBe('');
      for (const name of notices) {
        expect(readFileSync(join(officeAssets, name), 'utf8')).not.toBe('');
      }
      for (const name of ['LICENSE-MIT.txt', 'LICENSE-PCRE2.txt', 'LICENSE-SLJIT.txt', 'UNLICENSE'])
        expect(
          readFileSync(join(target, 'platform/process/tools', name), 'utf8').length,
        ).toBeGreaterThan(300);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);

packagedTest(
  'restores missing Shell metadata and corrupt rg while reusing a verified OfficeCLI',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'kite-repair-shell-tools-'));
    try {
      const office = packagedOfficeCliRelease();
      const executable = join(directory, office?.executable ?? 'officecli');
      if (office)
        copyFileSync(
          resolve(import.meta.dir, '../../../dist/platform/process/tools', office.executable),
          executable,
        );
      else writeFileSync(executable, 'stale');
      const installedAt = new Date('2020-01-01T00:00:00Z');
      utimesSync(executable, installedAt, installedAt);
      const sourceRg = ripgrepAsset();
      const rg = join(directory, basename(sourceRg));
      const rgBytes = readFileSync(sourceRg);
      const corrupted = Buffer.from(rgBytes);
      corrupted[0] = corrupted[0]! ^ 1;
      writeFileSync(rg, corrupted, { mode: 0o755 });

      await prepareShellTools(directory);

      if (office) expect(statSync(executable).mtimeMs).toBe(installedAt.getTime());
      else expect(readdirSync(directory)).not.toContain('officecli');
      expect(readFileSync(rg).equals(rgBytes)).toBe(true);
      const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
      expect(manifest).toMatchObject({
        platform: process.platform,
        arch: process.arch,
        rg: { sha256: createHash('sha256').update(rgBytes).digest('hex') },
      });
      if (office)
        expect(manifest.officecli).toMatchObject({
          version: office.version,
          upstreamSha256: office.sha256,
          sha256: office.sha256,
        });
      else expect(manifest).not.toHaveProperty('officecli');
      expect(readFileSync(join(directory, 'UNLICENSE'), 'utf8')).toContain(
        'released into the public domain',
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'linux')(
  'replaces a corrupt OfficeCLI cache only after the fixed download verifies',
  async () => {
    const cache = mkdtempSync(join(tmpdir(), 'kite-officecli-repair-cache-'));
    const release = officeCliReleaseAsset();
    const bytes = readFileSync(
      resolve(import.meta.dir, '../../../dist/platform/process/tools', release.executable),
    );
    const path = join(cache, release.sha256);
    const invalid = Buffer.from(bytes);
    invalid[0] = invalid[0]! ^ 1;
    const fetchRelease = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(invalid))
      .mockResolvedValueOnce(new Response(bytes));
    try {
      writeFileSync(path, invalid);
      await expect(readOfficeCliRelease(release, cache)).rejects.toThrow(
        'officecli_checksum_mismatch',
      );
      expect(readFileSync(path).equals(invalid)).toBe(true);

      expect(Buffer.from(await readOfficeCliRelease(release, cache)).equals(bytes)).toBe(true);
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(Buffer.from(await readOfficeCliRelease(release, cache)).equals(bytes)).toBe(true);
      expect(fetchRelease.mock.calls.map(([url]) => url)).toEqual([release.url, release.url]);
      expect(readdirSync(cache)).toEqual([release.sha256]);
    } finally {
      fetchRelease.mockRestore();
      rmSync(cache, { recursive: true, force: true });
    }
  },
  20000,
);

test.each([
  ['win32', 'x64', 'officecli-win-x64.exe'],
  ['darwin', 'arm64', 'officecli-mac-arm64'],
  ['darwin', 'x64', 'officecli-mac-x64'],
] as const)('selects the OfficeCLI release for %s %s', (platform, arch, name) => {
  const asset = officeCliReleaseAsset(platform, arch);
  expect(asset.name).toBe(name);
  expect(asset.url).toEndWith(`/v${asset.version}/${name}`);
  expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/u);
});

test.each(['x64', 'arm64'] as const)('does not supply OfficeCLI for Linux %s', (arch) => {
  expect(() => officeCliReleaseAsset('linux', arch)).toThrow(
    'officecli_target_unsupported:linux-' + arch,
  );
});

test.each([
  ['win32', 'x64', 'x86_64-pc-windows-msvc', 'zip', 'rg.exe'],
  ['darwin', 'arm64', 'aarch64-apple-darwin', 'tar.gz', 'rg'],
  ['darwin', 'x64', 'x86_64-apple-darwin', 'tar.gz', 'rg'],
] as const)('selects the ripgrep release for %s %s', (platform, arch, target, format, executable) => {
  const asset = ripgrepReleaseAsset(platform, arch);
  expect(asset).toMatchObject({ target, format, executable });
  expect(asset.name).toBe(`ripgrep-${asset.version}-${target}.${format}`);
});

test.each(['x64', 'arm64'] as const)('does not supply ripgrep for Linux %s', (arch) => {
  expect(() => ripgrepReleaseAsset('linux', arch)).toThrow(
    `ripgrep_platform_unsupported:linux-${arch}`,
  );
});
