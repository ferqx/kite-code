import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeRendererPages } from '../../../apps/desktop/scripts/build-native-renderer';

/** Check the verified copy inside Kite.app without executing candidate scripts. */
export function verifyMacosRendererPages(
  nativeRoot: string,
  files: readonly { path: string; size: number }[],
) {
  const assets = new Set(files.filter((file) => file.size > 0).map((file) => file.path));
  for (const page of nativeRendererPages) {
    const html = `app/${page}.html`;
    if (!assets.has(html)) throw Error('macos_dmg_renderer_page_missing');
    const entry = page === 'index' ? './renderer.js' : `./${page}-renderer.js`;
    const scripts: string[] = [];
    const styles: string[] = [];
    const preloads: string[] = [];
    new HTMLRewriter()
      .on('script[src]', {
        element(element) {
          scripts.push(element.getAttribute('src') ?? '');
        },
      })
      .on('link', {
        element(element) {
          const rel = element.getAttribute('rel');
          if (rel === 'stylesheet') styles.push(element.getAttribute('href') ?? '');
          if (rel === 'modulepreload') preloads.push(element.getAttribute('href') ?? '');
        },
      })
      .transform(readFileSync(join(nativeRoot, html), 'utf8'));
    if (!scripts.includes(entry) || !styles.length) throw Error('macos_dmg_renderer_entry_missing');
    for (const url of [...scripts, ...styles, ...preloads]) {
      if (!url.startsWith('./') || !assets.has(`app/${url.slice(2)}`))
        throw Error('macos_dmg_renderer_asset_missing');
    }
  }
}
