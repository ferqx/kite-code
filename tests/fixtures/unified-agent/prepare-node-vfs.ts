// Dedicated one-job test runtime, never put it on the application PATH.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const windows = process.platform === 'win32';
if (windows ? process.arch !== 'x64' : process.platform !== 'darwin' || process.arch !== 'arm64')
  throw Error('unsupported_probe');
const dir = resolve(process.argv[2]!, 'kite-vfs-26');
mkdirSync(dir);
if (windows) {
  const evidence = execFileSync(
    join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
 $os=Get-CimInstance Win32_OperatingSystem
 $feature=try { (Get-WindowsOptionalFeature -Online -FeatureName Client-ProjFS -ErrorAction Stop).State.ToString() } catch { 'unknown' }
 $provider=Test-Path (Join-Path $env:SystemRoot 'System32\\ProjectedFSLib.dll')
 [pscustomobject]@{product=$os.ProductType;build=$os.BuildNumber;projFS=$feature;providerDll=$provider} | ConvertTo-Json -Compress
 `,
    ],
    { encoding: 'utf8', timeout: 60000 },
  );
  const capability = JSON.parse(evidence);
  console.info('Windows optional capabilities', capability);
  if (capability.projFS === 'Enabled' && capability.providerDll === true)
    writeFileSync(process.env.GITHUB_OUTPUT!, 'projfs=enabled\n', { flag: 'a' });
}
const archive = 'node-v26.15.1-darwin-arm64.tar.gz';
const file = windows ? 'node.exe' : archive;
const expected = windows
  ? 'b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e'
  : '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515';
const target = join(dir, file);
const url = 'https://nodejs.org/dist/v26.15.1/' + (windows ? 'win-x64/node.exe' : file);
execFileSync(
  windows ? 'curl.exe' : '/usr/bin/curl',
  ['--proto', '=https', '-fsS', '--max-time', '120', '--retry', '2', '-o', target, url],
  { stdio: 'inherit' },
);
if (createHash('sha256').update(readFileSync(target)).digest('hex') !== expected)
  throw Error('vfs_runtime_identity_invalid');
if (!windows)
  execFileSync(
    '/usr/bin/tar',
    ['-xzf', target, '--strip-components=2', 'node-v26.15.1-darwin-arm64/bin/node'],
    { cwd: dir },
  );
writeFileSync(
  process.env.GITHUB_ENV!,
  'KITE_TEST_NODE_VFS=' + join(dir, windows ? 'node.exe' : 'node') + '\n',
  { flag: 'a' },
);
