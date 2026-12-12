import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Bundle relative imports at their source. The isolated Node driver uses Desktop's Playwright. */
export async function buildNativeDriver(outdir: string, fixture: `${string}.fixture.ts`) {
  const playwright = pathToFileURL(Bun.resolveSync('playwright', import.meta.dir)).href;
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, fixture)],
    target: 'node',
    format: 'esm',
    packages: 'external',
    outdir,
    naming: 'driver.js',
    plugins: [
      {
        name: 'desktop-fixture-playwright',
        setup(build) {
          build.onResolve({ filter: /^playwright$/ }, () => ({ path: playwright, external: true }));
        },
      },
    ],
  });
  if (!result.success) throw new AggregateError(result.logs, `Driver build failed for ${fixture}`);
  return join(outdir, 'driver.js');
}
