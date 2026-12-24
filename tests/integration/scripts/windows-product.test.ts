import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import {
  minimumWindowsVersion,
  verifyWindowsBaseline,
} from '../../../packages/agent/src/jobs/windows-baseline';
import { matchesRunner } from '../../../scripts/release/platform-runner';
import { verifyWindowsProduct } from '../../../scripts/release/verify-windows-product';

test('desktop probes reject servers, older clients and mismatched desktop versions', () => {
  verifyWindowsProduct('win10', 1, 19045);
  verifyWindowsProduct('win11', 1, 22000);
  verifyWindowsProduct('windows-2025', 3, 26100);
  verifyWindowsProduct('windows-2022', 3, 20348);
  for (const [name, product, build] of [
    ['win10', 1, 19044],
    ['win10', 1, 22000],
    ['win10', 3, 19045],
    ['win11', 3, 26100],
    ['windows-2025', 1, 26100],
    ['windows-2022', 3, 26100],
    ['windows-2025', 3, 20348],
    ['windows-2022', 1, 20348],
    ['win11', 1, 19045],
    ['win11', 1, NaN],
    ['win10', '1', 19045],
    ['unknown', 1, 19045],
  ] as const)
    expect(() => verifyWindowsProduct(name, product, build)).toThrow();
});

test('desktop verification is manual, OS-checked and uses the hosted Auto scenarios', () => {
  const workflow = (name: string) =>
    parse(
      readFileSync(resolve(import.meta.dir, '../../../.github/workflows/' + name + '.yml'), 'utf8'),
    );
  const desktop = workflow('windows-desktop-auto');
  const job = desktop.jobs['desktop-auto'];
  expect(Object.keys(desktop.on)).toEqual(['workflow_dispatch']);
  expect(desktop.on.workflow_dispatch.inputs.desktop.options).toEqual(['win10', 'win11']);
  expect(desktop.permissions).toEqual({ contents: 'read' });
  expect(job.if).toContain('github.event.repository.default_branch');
  expect(job['runs-on']).toEqual([
    'self-hosted',
    'Windows',
    'X64',
    'kite-ephemeral',
    '${{ inputs.desktop }}',
  ]);
  const steps: { name?: string; run?: string }[] = job.steps;
  const gate = steps.findIndex(
    (s) => s.run === 'bun scripts/release/verify-windows-product.ts ${{ inputs.desktop }}',
  );
  expect(gate).toBeGreaterThan(0);
  expect(steps.findIndex((s) => s.run === 'bun install --frozen-lockfile')).toBeGreaterThan(gate);
  const hosted = workflow('platform-capability-probe').jobs['native-probe'].steps;
  for (const name of [
    'Verify Windows version floor, AppContainer identity, descendants and cleanup',
    'Actual Files tools and relocated Node-API companion',
    'Native Auto sandbox and loopback lifecycle',
    'Windows Auto Shell dispatch',
    'Native Files resource ownership and failure semantics',
    'Install isolated framework test inputs without lifecycle scripts',
    'Install pinned pnpm project with private file copies',
    'Real project and framework isolation',
    'Check browser state through real framework updates',
    'Prepare pinned optional Node VFS probe',
    'Verify disk ZIP and dynamic imports inside native isolation',
  ]) {
    const i = steps.findIndex((step) => step.name === name);
    expect(i, name).toBeGreaterThan(gate);
    const reference = hosted.find((step: { name: string }) => step.name === name);
    if (name === 'Windows Auto Shell dispatch') {
      // Only disposable hosted runners install the guard.
      const { env, ...dispatch } = reference;
      expect(env).toEqual({
        KITE_EXPECT_GUARD: "${{ steps.guard.outputs.ready == 'true' && '1' || '0' }}",
      });
      expect(steps[i]).toEqual(dispatch);
    } else expect(steps[i]).toEqual(reference);
  }
});

test('Windows shell preflight requires the declared native floor and a supported host', () => {
  expect(minimumWindowsVersion).toBe('10.0.19045');
  for (const host of ['10.0.19045', '10.0.22000', '10.0.26100'])
    verifyWindowsBaseline(minimumWindowsVersion, host);
  for (const host of [
    '10.0.19044',
    '6.3.26100',
    '10.0.',
    '10.0.19045abc',
    '',
    '10.0.9999999999999999999999999',
  ])
    expect(() => verifyWindowsBaseline(minimumWindowsVersion, host)).toThrow(
      'unsupported_windows_version',
    );
  for (const declared of [undefined, null, 19045, '10.0.19044', '10.0.22000'])
    expect(() => verifyWindowsBaseline(declared, '10.0.26100')).toThrow(
      'windows_shell_asset_invalid',
    );
});

test('each hosted class must agree with the native OS and architecture', () => {
  for (const [label, platform, arch, release, product] of [
    ['windows-2022-x64-github-hosted', 'win32', 'x64', '10.0.20348', '3'],
    ['windows-2025-x64-github-hosted', 'win32', 'x64', '10.0.26100', '3'],
    ['macos-15-arm64-github-hosted', 'darwin', 'arm64', '24.6.0', null],
  ] as const) {
    expect(matchesRunner(label, platform, arch, release, product)).toBeTrue();
    expect(matchesRunner(label, platform, arch, release, '1')).toBeFalse();
    expect(matchesRunner(label, platform, arch, '10.0.19045', product)).toBeFalse();
    expect(matchesRunner(label, platform, 'ia32', release, product)).toBeFalse();
  }
  expect(
    matchesRunner('windows-2022-x64-github-hosted', 'win32', 'x64', '10.0.26100', '3'),
  ).toBeFalse();
});
