import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('all CSS plugin brand and artwork URLs refer to packaged local assets', () => {
  const styles = [
    new URL('../src/brand/brand-identities.css', import.meta.url),
    new URL('../assets/cover/artwork.css', import.meta.url),
  ];
  for (const style of styles) {
    const urls = [...readFileSync(style, 'utf8').matchAll(/url\("([^"]+)"\)/g)];
    expect(urls.length).toBeGreaterThan(0);
    for (const [, path] of urls) {
      expect(path).toStartWith('./');
      const asset = new URL(path!, style);
      asset.search = '';
      const bytes = readFileSync(asset);
      expect(bytes.byteLength).toBeGreaterThan(0);
    }
  }
});
