import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function copyPluginBrandNotices(outdir: string) {
  const directory = join(outdir, 'plugin-brand-licenses');
  await mkdir(directory, { recursive: true });
  await copyFile(
    new URL('../src/brand/plugin-brand-icons/pandadoc-LICENSE.txt', import.meta.url),
    join(directory, 'pandadoc-LICENSE.txt'),
  );
}
