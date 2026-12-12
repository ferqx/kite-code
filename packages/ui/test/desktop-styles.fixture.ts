import { readFileSync } from 'node:fs';

// Follow the shipped order. Assertions must fail if a sheet is dropped from the entry.
export function desktopStyles() {
  const entry = new URL('../src/desktop/style.css', import.meta.url);
  return readFileSync(entry, 'utf8').replace(/@import "(\.\/[^"]+\.css)";/g, (_, file: string) =>
    readFileSync(new URL(file, entry), 'utf8'),
  );
}
