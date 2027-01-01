import { expect, test } from 'bun:test';
import { FakeImage, fixture, image } from './native-browser-capture/fixture';

test('blocked formal PNG never returns pixels or leaves a prior or replacement pointer proof', async () => {
  for (const failure of ['before', 'after']) {
    const f = fixture();
    try {
      await f.page.send('Page.captureScreenshot', { format: 'png' });
      expect(f.page.captureMeta()).toMatchObject({ metadata: { captureId: expect.any(String) } });
      let checks = 0,
        captures = 0;
      const execute = f.contents.executeJavaScriptInIsolatedWorld.bind(f.contents);
      f.contents.executeJavaScriptInIsolatedWorld = async (world, scripts) => {
        if (!scripts[0]?.code.startsWith('/* formal capture privacy */'))
          return execute(world, scripts);
        checks++;
        return failure === 'after' && checks === 1;
      };
      f.contents.screenshot = async () => {
        captures++;
        return image;
      };
      await expect(f.page.send('Page.captureScreenshot', { format: 'png' })).rejects.toThrow(
        'browser_capture_protected',
      );
      expect(captures).toBe(failure === 'before' ? 0 : 1);
      expect(f.page.captureMeta()).toMatchObject({ metadata: null });
      expect(checks).toBe(2);
      f.contents.nativeSurface = true;
      f.contents.captureVisible = async () =>
        new FakeImage(1600, 1200) as unknown as Electron.NativeImage;
      expect(await f.page.capture()).toMatchObject({ frame: { mimeType: 'image/jpeg' } });
      expect(checks).toBe(2);
    } finally {
      f.close();
    }
  }
});
