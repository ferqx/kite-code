import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopUpdate, installerName, selectUpdate } from '../electron/desktop-update';

import { updateCommand, updateTarget } from '../electron/desktop-update-install';

const name = 'KiteDesktopSetup.exe';
const bytes = 'mock installer';
const asset = {
  name,
  state: 'uploaded',
  size: bytes.length,
  digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  browser_download_url: 'https://github.com/ferqx/kite-code/releases/download/v1.10.0/' + name,
};
const release = { draft: false, prerelease: false, tag_name: 'v1.10.0', assets: [asset] };
test('updates installed bundles with an explicit restart handoff, never a shell-open', () => {
  const id = 'a'.repeat(64);
  const root = 'C:\\Kite Test\\resources\\app-update\\releases\\' + id;
  const setup = 'C:\\Kite Updates\\KiteDesktopSetup.exe';
  const windows = updateTarget('win32', root)!;
  expect(updateCommand(windows, setup, '1.10.0', id, 42)).toEqual({
    file: setup,
    args: ['--update-and-restart', '42', '1.10.0', root],
  });
  expect(updateTarget('win32', 'C:\\build\\native')).toBeUndefined();
  const app = '/Applications/Kite.app';
  const mac = updateTarget('darwin', app + '/Contents/Resources/native')!;
  const zip = '/Users/test/Kite Updates/KiteDesktop-arm64.zip';
  expect(updateCommand(mac, zip, '1.10.0', id, 42)).toEqual({
    file: app + '/Contents/MacOS/KiteUpdate',
    args: ['42', '1.10.0', zip, id],
  });
  expect(
    updateTarget('darwin', '/Volumes/Kite/Kite.app/Contents/Resources/native'),
  ).toBeUndefined();
  expect(updateTarget('darwin', '/tmp/build/native')).toBeUndefined();
});

test('selects only newer stable releases with exact platform, origin and digest', () => {
  expect(installerName('win32', 'x64')).toBe(name);
  expect(installerName('darwin', 'arm64')).toBe('KiteDesktop-arm64.zip');
  expect(installerName('linux', 'x64')).toBeUndefined();
  expect(selectUpdate('1.9.9', name, release)?.version).toBe('1.10.0');
  for (const current of ['1.10.0', '2.0.0', 'invalid'])
    expect(selectUpdate(current, name, release)).toBeUndefined();
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v2.0.0-beta' },
    { assets: [] },
    ...[
      { digest: null },
      { browser_download_url: 'https://example.com/' },
      { size: 0 },
      { state: 'new' },
    ].map((change) => ({ assets: [{ ...asset, ...change }] })),
  ])
    expect(selectUpdate('0.1.0', name, { ...release, ...patch })).toBeUndefined();
});

test('offline, corrupt, retry, cache, cancellation, draft veto, tamper and single launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kite-update-'));
  const phases: string[] = [];
  const progress: [string, number, number][] = [];
  let offline = true,
    body = 'x'.repeat(bytes.length),
    consent = false,
    confirmations = 0,
    quits = 0,
    downloads = 0;
  const options: Parameters<typeof desktopUpdate>[0] = {
    current: '1.9.0',
    name,
    directory,
    async request(url) {
      if (offline) throw Error('offline');
      if (url === 'https://api.github.com/repos/ferqx/kite-code/releases/latest')
        return Response.json(release);
      expect(url).toBe(asset.browser_download_url);
      downloads++;
      return new Response(body);
    },
    changed(state) {
      phases.push(state.phase);
      if ('bytes' in state) progress.push([state.phase, state.bytes, state.total]);
    },
    async confirm(version) {
      expect(version).toBe('1.10.0');
      confirmations++;
      return consent;
    },
    quit: () => {
      quits++;
    },
  };
  const update = desktopUpdate(options);
  try {
    await update.check();
    expect(phases).toEqual([]);
    offline = false;
    await Promise.all([update.check(), update.check()]);
    expect(update.state()).toEqual({ phase: 'available', version: '1.10.0' });
    expect(downloads).toBe(0);
    expect(confirmations).toBe(0);
    await update.activate();
    expect(confirmations).toBe(1);
    expect(downloads).toBe(0);
    expect(quits).toBe(0);
    expect(phases).toEqual(['available']);
    expect(await readdir(directory)).toEqual([]);
    consent = true;
    await Promise.all([update.activate(), update.activate()]);
    expect(confirmations).toBe(2);
    expect(downloads).toBe(1);
    expect(quits).toBe(0);
    expect(progress).toEqual([
      ['downloading', 0, bytes.length],
      ['downloading', bytes.length, bytes.length],
      ['verifying', 0, bytes.length],
      ['verifying', bytes.length, bytes.length],
    ]);
    expect(phases.at(-1)).toBe('failed');
    expect(await readdir(directory)).toEqual([]);
    body = bytes;
    consent = false;
    await update.check();
    await update.activate();
    expect(confirmations).toBe(3);
    expect(downloads).toBe(1);
    expect(update.state().phase).toBe('failed');
    consent = true;
    await update.activate();
    expect(downloads).toBe(2);
    expect(quits).toBe(1);
    expect(phases.slice(-2)).toEqual(['verifying', 'quitting']);
    update.cancel();
    expect(update.state().phase).toBe('ready');
    consent = false;
    await update.activate();
    expect(quits).toBe(1);
    const reopened = desktopUpdate(options);
    await reopened.check();
    await reopened.activate();
    expect(downloads).toBe(2);
    expect(quits).toBe(1);
    consent = true;
    const opened: string[] = [];
    const open = async (path: string, version: string, hash: string) => {
      expect(version).toBe('1.10.0');
      expect(hash).toBe(asset.digest.slice(7));
      opened.push(path);
    };
    await update.launch(open);
    expect(opened).toEqual([]);
    await writeFile(join(directory, name), 'x'.repeat(bytes.length));
    await update.activate();
    expect(update.state().phase).toBe('failed');
    expect(quits).toBe(1);
    await update.activate();
    expect(downloads).toBe(3);
    expect(quits).toBe(2);
    update.cancel();
    await Promise.all([update.activate(), update.activate()]);
    expect(downloads).toBe(3);
    expect(quits).toBe(3);
    expect(progress.slice(-2)).toEqual([
      ['opening', 0, bytes.length],
      ['opening', bytes.length, bytes.length],
    ]);
    await update.launch(open);
    await update.launch(open);
    expect(opened).toEqual([join(directory, name)]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
