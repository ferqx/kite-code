import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopUpdate } from '../../electron/desktop-update';
import { updateReadiness } from '../../electron/desktop-update-readiness';

test('startup receipt requires both a window and a connected service exactly once', () => {
  const token = 'a'.repeat(32);
  for (const first of ['window', 'service'] as const) {
    const messages: string[] = [];
    const report = updateReadiness(token, (message) => messages.push(message));
    report(first);
    report(first);
    expect(messages).toEqual([]);
    report(first === 'window' ? 'service' : 'window');
    report('service');
    report('window');
    expect(messages).toEqual([`KITE_UPDATE_READY ${token}\n`]);
  }
  for (const token of [undefined, '', '../bad', '0'.repeat(33)]) {
    const report = updateReadiness(token, () => {
      throw Error('unexpected receipt');
    });
    report('window');
    report('service');
  }
});

const name = 'KiteDesktopSetup.exe';
const bytes = 'A'.repeat(262144);
const release = {
  draft: false,
  prerelease: false,
  tag_name: 'v2.0.0',
  assets: [
    {
      name,
      state: 'uploaded',
      size: bytes.length,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
      browser_download_url: `https://github.com/ferqx/kite-code/releases/download/v2.0.0/${name}`,
    },
  ],
};

test('a killed downloader leaves the old package intact and cannot implicitly resume installation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kite-update-crash-'));
  try {
    const path = join(directory, name);
    await writeFile(path, 'previous');
    const code = `
      import {desktopUpdate} from ${JSON.stringify(join(import.meta.dir, '../../electron/desktop-update.ts'))};
      const update=desktopUpdate({
        current:'1.0.0',directory:${JSON.stringify(directory)},name:${JSON.stringify(name)},
        confirm:async()=>true, changed(){},quit(){process.exit(11)},
        async request(url){
          if(url.includes('api.github.com'))return Response.json(${JSON.stringify(release)});
          return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(65536));}}));
        }
      });
      setInterval(()=>{},1000);
      await update.check();
      await update.activate();`;
    const child = Bun.spawn([process.execPath, '-e', code], {
      stdout: 'ignore',
      stderr: 'inherit',
    });
    try {
      for (let attempt = 0; attempt < 200; attempt++) {
        const part = (await readdir(directory)).find((item) => item.endsWith('.part'));
        if (part && (await stat(join(directory, part))).size > 0) break;
        await Bun.sleep(20);
      }
      expect(child.exitCode).toBeNull();
      const part = (await readdir(directory)).find((item) => item.endsWith('.part'));
      expect(part).toBeDefined();
      expect((await stat(join(directory, part!))).size).toBe(65536);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    }
    expect(await readFile(path, 'utf8')).toBe('previous');
    let downloads = 0,
      quits = 0,
      consent = false;
    const update = desktopUpdate({
      current: '1.0.0',
      directory,
      name,
      changed() {},
      confirm: async () => consent,
      quit() {
        quits++;
      },
      async request(url) {
        if (url.includes('api.github.com')) return Response.json(release);
        downloads++;
        return new Response(bytes);
      },
    });
    await update.check();
    await update.activate();
    expect([downloads, quits]).toEqual([0, 0]);
    consent = true;
    await update.activate();
    expect([downloads, quits]).toEqual([1, 1]);
    expect(await readFile(path, 'utf8')).toBe(bytes);
    await writeFile(path, 'damaged after quit');
    let launched = false;
    await expect(
      update.launch(async () => {
        launched = true;
      }),
    ).rejects.toThrow('update_invalid');
    expect(launched).toBe(false);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}, 15000);
