import { expect, test } from 'bun:test';
import { officeCliReleaseAsset } from '../../src/officecli/runtime';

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
