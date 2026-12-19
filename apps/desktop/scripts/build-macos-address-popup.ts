import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { launcherDeploymentTarget } from '../../../scripts/release/macos-dmg/mach-o';
import { verifyNodeApiHeaders } from './build-windows-access';

/** Builder only. Both desktop backends compile against the same pinned Node-API headers. */
export function buildMacosAddressPopup(outdir: string, signCode?: (file: string) => void) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('macos_address_popup_build_platform_unsupported');
  const relativePath = 'macos-address-popup.node';
  const file = join(outdir, relativePath);
  if (!isAbsolute(outdir) || existsSync(file)) throw Error('macos_address_popup_output_invalid');
  const headers = join(verifyNodeApiHeaders(), 'include');
  execFileSync(
    '/usr/bin/xcrun',
    [
      // Bare xcrun can pair Xcode's linker with a newer Command Line Tools SDK.
      ...(process.env.SDKROOT ? [] : ['--sdk', 'macosx']),
      'clang',
      '-arch',
      process.arch === 'arm64' ? 'arm64' : 'x86_64',
      `-mmacosx-version-min=${launcherDeploymentTarget}`,
      '-fobjc-arc',
      '-fblocks',
      '-O2',
      '-fvisibility=hidden',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-framework',
      'AppKit',
      '-framework',
      'Foundation',
      '-framework',
      'QuartzCore',
      ...['ScreenCaptureKit', 'ApplicationServices', 'CoreMedia', 'CoreImage'].flatMap((name) => [
        '-framework',
        name,
      ]),
      join(import.meta.dir, '../native/macos/computer-pointer.m'),
      join(import.meta.dir, '../native/macos/computer-preview.m'),
      '-I',
      headers,
      join(import.meta.dir, '../native/macos/address-popup.m'),
      '-o',
      file,
    ],
    { cwd: outdir, timeout: 60_000, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  copyFileSync(join(headers, 'LICENSE'), join(outdir, 'macos-address-popup.LICENSE'));
  // Signing changes Mach-O bytes. Main and the candidate inventory must agree.
  signCode?.(file);
  return { relativePath, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') };
}
