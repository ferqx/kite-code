import { execFileSync } from 'node:child_process';
import { release } from 'node:os';
import { join } from 'node:path';

export function verifyWindowsProduct(target: string, product: unknown, build: unknown) {
  if (typeof build !== 'number' || !Number.isSafeInteger(build))
    throw Error('windows_build_invalid');
  if (target === 'server' && product === 3 && build >= 19045) return;
  if (target === 'win10' && product === 1 && build === 19045) return;
  if (target === 'win11' && product === 1 && build >= 22000) return;
  throw Error('windows_product_mismatch');
}

if (import.meta.main) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.SystemRoot)
    throw Error('windows_x64_required');
  const raw = execFileSync(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_OperatingSystem -ErrorAction Stop | Select-Object ProductType, BuildNumber | ConvertTo-Json -Compress',
    ],
    { encoding: 'utf8', timeout: 30000 },
  );
  const { ProductType, BuildNumber } = JSON.parse(raw);
  const target = process.argv[2] ?? '';
  const build = Number(BuildNumber);
  console.info('Windows evidence', target, ProductType, build, release());
  if (release() !== '10.0.' + build) throw Error('windows_version_mismatch');
  verifyWindowsProduct(target, ProductType, build);
}
