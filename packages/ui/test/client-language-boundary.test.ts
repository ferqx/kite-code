import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

for (const [name, entry, target] of [
  ['Web', 'browser.ts', 'browser'],
  ['TUI', 'tui/index.tsx', 'bun'],
] as const) {
  test(name + ' entry does not load desktop locale bundles or preferences', async () => {
    const build = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../src', entry)],
      target,
      external: ['react', 'react-dom', '@kite-ai/client', 'ink'],
      metafile: true,
    });
    expect(build.success).toBe(true);
    const inputs = Object.keys(build.metafile!.inputs).map((file) => file.replaceAll('\\', '/'));
    expect(inputs.length).toBeGreaterThan(0);
    expect(
      inputs.filter((file) => file.includes('packages/i18n/') || file.endsWith('desktop/i18n.tsx')),
    ).toEqual([]);
    for (const output of build.outputs) {
      const body = await output.text();
      expect(body.includes('kite.ui.language')).toBe(false);
      expect(body.includes('trajectoryWindowTitle')).toBe(false);
    }
  }, 30000);
}
