import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopUpdate, installerName, selectUpdate } from '../electron/desktop-update';
import { macUpdateHandoff } from '../electron/mac-update';

const zip = installerName('darwin', 'arm64')!;
const bytes = Buffer.from('fixture zip');
const digest = createHash('sha256').update(bytes).digest('hex');
const asset = (name: string) => ({
  name,
  state: 'uploaded',
  size: bytes.length,
  digest: 'sha256:' + digest,
  browser_download_url: 'https://github.com/ferqx/kite-code/releases/download/v0.4.0/' + name,
});
const release = {
  tag_name: 'v0.4.0',
  draft: false,
  prerelease: false,
  assets: [asset('KiteDesktop-arm64.dmg'), asset(zip)],
};
test('Mac selects only the exact release ZIP, never the DMG, a different CPU or a checksum sidecar', () => {
  expect(zip).toBe('KiteDesktop-arm64.zip');
  expect(installerName('darwin', 'x64')).toBeUndefined();
  expect(selectUpdate('0.1.0', zip, release)?.url).toBe(asset(zip).browser_download_url);
  for (const name of ['KiteDesktop-arm64.dmg', 'KiteDesktop-x64.zip', zip + '.sha256']) {
    expect(selectUpdate('0.1.0', zip, { ...release, assets: [asset(name)] })).toBeUndefined();
  }
});
test('signature refusal, draft veto, cache tampering and reactivation must not install stale Mac staging', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kite-zip-'));
  let allow = false,
    downloads = 0;
  const events: string[] = [];
  const update = desktopUpdate({
    current: '0.1.0',
    name: zip,
    directory,
    async request(url) {
      if (url.includes('api.github.com')) return Response.json(release);
      expect(url).toBe(asset(zip).browser_download_url);
      downloads++;
      return new Response(bytes);
    },
    changed() {},
    confirm: async () => true,
    quit() {
      events.push('quit');
    },
    async prepare(path, version, hash) {
      expect([path, version, hash]).toEqual([join(directory, zip), '0.4.0', digest]);
      events.push('prepare');
      if (!allow) throw Error('signature rejected');
      return {
        cancel() {
          events.push('discard');
        },
        async install() {
          events.push('swap');
        },
      };
    },
  });
  const forbidden = async () => {
    throw Error('must use the same helper');
  };
  try {
    await update.check();
    await update.activate();
    expect(update.state().phase).toBe('failed');
    expect(events).toEqual(['prepare']);
    allow = true;
    await update.activate();
    update.cancel();
    await update.launch(forbidden);
    expect(events.splice(0)).toEqual(['prepare', 'prepare', 'quit', 'discard']);
    await update.activate();
    await writeFile(join(directory, zip), 'bad');
    await expect(update.launch(forbidden)).rejects.toThrow('update_invalid');
    expect(events.splice(0)).toEqual(['prepare', 'quit', 'discard']);
    await update.activate();
    await update.launch(forbidden);
    await update.launch(forbidden);
    expect(events).toEqual(['prepare', 'quit', 'swap']);
    expect(downloads).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function helper(mode: string) {
  const child = spawn(
    Bun.which('node')!,
    [
      '-e',
      `
 const mode=process.argv[1];
 if(mode==='bad'){process.stdout.write('BAD\\n');process.exitCode=1}
 else{
  process.stdout.write('KITE_UPDATE_');
  setTimeout(()=>process.stdout.write('PREPARED\\n'),20);
  let data='';
  process.stdin.on('data',c=>data+=c);
  process.stdin.on('end',()=>{
    if(!data){process.exitCode=7;return}
    if(data!=='INSTALL\\n'||mode==='die'){process.exitCode=9;return}
    process.stdout.write('KITE_UPDATE_ACCEPTED\\n');
    setTimeout(()=>{},100);
  });
 }`,
      mode,
    ],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  return { result: macUpdateHandoff(child), exit: once(child, 'exit') };
}
test('Mac handoff requires preparation and acknowledgement, EOF never authorizes a swap', async () => {
  const bad = helper('bad');
  await expect(bad.result).rejects.toThrow();
  await bad.exit;
  const veto = helper('cancel');
  const vetoed = await veto.result;
  vetoed.cancel();
  expect((await veto.exit)[0]).toBe(7);
  await expect(vetoed.install()).rejects.toThrow();
  const interrupted = helper('die');
  const lost = await interrupted.result;
  await expect(lost.install()).rejects.toThrow();
  expect((await interrupted.exit)[0]).toBe(9);
  const normal = helper('ok');
  const ready = await normal.result;
  await ready.install();
  await expect(ready.install()).rejects.toThrow();
  expect((await normal.exit)[0]).toBe(0);
}, 15000);
