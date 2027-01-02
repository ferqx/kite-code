import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { buildMacosMenuIcons } from '../../scripts/build-macos-menu-icons';
import { buildNativeDesktop } from '../../scripts/build-native';

test('native builds retain fixed renderer entries while development uses only Vite renderer assets', async () => {
  const temporary = mkdtempSync(
    join(resolve(import.meta.dir, '../../../..'), '.cache/native-global-dialog-build-'),
  );
  const service = join(temporary, 'service.js');
  writeFileSync(service, 'export {};\n'); // Build input only; no Service or client is executed.
  const bun = realpathSync(process.execPath);
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const assets = {
    kind: 'development' as const,
    serviceEntrypoint: service,
    serviceSha256: hash(service),
    bunExecutable: bun,
    bunSha256: hash(bun),
    buildId: 'dialog-build-fixture',
    apiMajor: 1,
    requiredCapabilities: [],
  };
  try {
    const icons = await buildMacosMenuIcons();
    for (const development of [
      undefined,
      {
        rendererUrl: 'http://127.0.0.1:2042/',
        cspNonce: 'a'.repeat(32),
        control: { port: 2043, token: 'b'.repeat(64) },
      },
    ]) {
      const output = join(temporary, development ? 'development' : 'ordinary');
      await buildNativeDesktop(assets, output, { development });
      const main = readFileSync(join(output, 'main.cjs'), 'utf8');
      // Answer serialization belongs in Main, diagram layout belongs in the renderer.
      expect(main).toContain('serializePlanReviewAnswer');
      expect(main).not.toContain('mermaid.core');
      expect(main).not.toContain('elk.bundled');
      // The UMD factory leaves relative requires that cannot resolve beside main.cjs.
      expect(main.includes('jsonc-parser/lib/umd')).toBeFalse();
      const addressAddon = join(output, 'macos-address-popup.node');
      expect(existsSync(addressAddon)).toBe(process.platform === 'darwin');
      if (process.platform === 'darwin') {
        expect(main).toContain(hash(addressAddon));
        expect(existsSync(join(output, 'macos-address-popup.LICENSE'))).toBe(true);
        const menu = JSON.parse(icons.__KITE_DESKTOP_MACOS_MENU_ICONS__!) as Record<
          string,
          string[]
        >;
        expect(menu.edit).toHaveLength(2);
        for (const [name, images] of Object.entries(menu)) {
          expect(images).toHaveLength(2);
          for (const [index, image] of images.entries()) {
            const png = Buffer.from(image, 'base64');
            expect(png.readUInt32BE(16)).toBe(16 * (index + 1));
            expect(png.readUInt32BE(20)).toBe(16 * (index + 1));
            expect(main.includes(image), name).toBe(true);
          }
        }
      }
      for (const file of [
        'main.cjs',
        'git-worker.cjs',
        'agent-plugin-worker.cjs',
        'preload.cjs',
        'global-dialog-preload.cjs',
        'image-gallery-preload.cjs',
        'preview-menu-preload.cjs',
        'session-search-preload.cjs',
        'settings-preload.cjs',
      ])
        expect(existsSync(join(output, file))).toBe(true);
      const preload = readFileSync(join(output, 'global-dialog-preload.cjs'), 'utf8');
      expect(preload).toContain('kiteGlobalDialog');
      expect(preload).not.toContain('kiteNative');
      expect(existsSync(join(output, 'child-pane-preload.cjs'))).toBe(false);
      expect(existsSync(join(output, 'child-pane.html'))).toBe(false);
      expect(existsSync(join(output, 'child-pane-renderer.js'))).toBe(false);
      expect(JSON.parse(readFileSync(join(output, 'package.json'), 'utf8')).main).toBe('main.cjs');
      if (development) {
        for (const file of [
          'index.html',
          'renderer.js',
          'global-dialog.html',
          'global-dialog-renderer.js',
          'image-gallery.html',
          'image-gallery-renderer.js',
          'preview-menu.html',
          'preview-menu-renderer.js',
          'session-search.html',
          'session-search-renderer.js',
          'settings.html',
          'settings-renderer.js',
          'file-tree-icons',
        ])
          expect(existsSync(join(output, file))).toBe(false);
        continue;
      }
      for (const page of [
        'index',
        'global-dialog',
        'image-gallery',
        'preview-menu',
        'session-search',
        'settings',
        'trajectory',
      ]) {
        const document = readFileSync(join(output, `${page}.html`), 'utf8');
        const scripts = [...document.matchAll(/src="([^"]+\.js)"/g)].map((match) => match[1]!);
        expect(scripts).toContain(page === 'index' ? './renderer.js' : `./${page}-renderer.js`);
        // Rspack can move dependencies into shared chunks. Count all initial scripts.
        if (page === 'preview-menu' || page === 'settings' || page === 'trajectory') {
          const bytes = scripts.reduce(
            (sum, file) => sum + readFileSync(join(output, file)).length,
            0,
          );
          expect(bytes).toBeLessThan(page === 'preview-menu' ? 500_000 : 4_000_000);
        }
        for (const file of [
          ...scripts,
          ...Array.from(document.matchAll(/href="([^"]+\.css)"/g), (match) => match[1]!),
        ]) {
          expect(existsSync(join(output, file))).toBe(true);
        }
      }
      const galleryHtml = readFileSync(join(output, 'image-gallery.html'), 'utf8');
      expect(galleryHtml).toContain('./image-gallery-renderer.js');
      const galleryPreload = readFileSync(join(output, 'image-gallery-preload.cjs'), 'utf8');
      expect(galleryPreload).toContain('kiteImageGalleryViewer');
      expect(galleryPreload).not.toContain('kiteNative');
      expect(galleryPreload).not.toContain('kiteGlobalDialog');
      const gallery = readFileSync(join(output, 'image-gallery-renderer.js'), 'utf8');
      expect(Buffer.byteLength(gallery)).toBeLessThan(500_000);
      expect(gallery).not.toContain('katex');
      expect(gallery).not.toContain('mermaid');
      expect(readFileSync(join(output, 'preview-menu.html'), 'utf8')).toContain(
        './preview-menu-renderer.js',
      );
      const menuPreload = readFileSync(join(output, 'preview-menu-preload.cjs'), 'utf8');
      expect(menuPreload).toContain('kitePreviewMenuOverlay');
      expect(menuPreload).not.toContain('kiteNative');
      const settingsHtml = readFileSync(join(output, 'settings.html'), 'utf8');
      expect(settingsHtml).toContain('./settings-renderer.js');
      const settingsPreload = readFileSync(join(output, 'settings-preload.cjs'), 'utf8');
      expect(settingsPreload).toContain('kiteSettingsOverlay');
      expect(settingsPreload).not.toContain('kiteNative');
      expect(settingsPreload).not.toContain('kiteGlobalDialog');
      expect(settingsPreload).not.toContain('kiteSessionSearchOverlay');
      const searchHtml = readFileSync(join(output, 'session-search.html'), 'utf8');
      expect(searchHtml).toContain('./session-search-renderer.js');
      const searchPreload = readFileSync(join(output, 'session-search-preload.cjs'), 'utf8');
      expect(searchPreload).toContain('kiteSessionSearchOverlay');
      expect(searchPreload).not.toContain('kiteNative');
      expect(searchPreload).not.toContain('kiteGlobalDialog');
      expect(searchPreload).not.toContain('kiteImageGalleryViewer');
      const search = readFileSync(join(output, 'session-search-renderer.js'), 'utf8');
      expect(Buffer.byteLength(search)).toBeLessThan(500_000);
      expect(search).not.toContain('katex');
      expect(search).not.toContain('mermaid');
      const html = readFileSync(join(output, 'global-dialog.html'), 'utf8');
      expect(html).toContain('./global-dialog-renderer.js');
      expect(html).not.toContain('src/native-global-dialog-main.tsx');
      const styleFiles = [...html.matchAll(/href="([^"]+\.css)"/g)].map((match) => match[1]!);
      expect(styleFiles.length).toBeGreaterThan(0);
      const css = styleFiles.map((file) => readFileSync(join(output, file), 'utf8')).join('\n');
      expect(css).toContain('.full-permission-dialog');
      // Electron supports logical edges without duplicating selectors for every RTL language.
      expect(css).toContain('padding-inline:');
      expect(css).not.toContain(':-webkit-any(:lang(ae)');
      // Lightning CSS shortens a transparent background reset to its default position.
      expect(css).toMatch(/html,body,#root\{[^}]*background:(?:transparent|0 0)[;}]/);
      expect(readFileSync(join(output, 'index.html'), 'utf8')).toContain('./renderer.js');
      expect(existsSync(join(output, 'renderer.js'))).toBe(true);
      for (const icon of ['typescript-def.svg', 'folder-gh-workflows-open.svg', 'bun_light.svg']) {
        expect(readFileSync(join(output, 'file-tree-icons', icon), 'utf8')).toContain('<svg');
      }
      expect(readFileSync(join(output, 'file-tree-icons', 'LICENSE'), 'utf8')).toContain(
        'MIT License',
      );
      // Fixed confirmations also avoid the unrelated conversation parser closure.
      const dialog = readFileSync(join(output, 'global-dialog-renderer.js'), 'utf8');
      expect(Buffer.byteLength(dialog)).toBeLessThan(500_000);
      expect(dialog).not.toContain('katex');
      expect(dialog).not.toContain('mermaid');
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 120000);
