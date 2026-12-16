export const snapshotBytes = 8 * 1024 * 1024;
export const documentBytes = 1024 * 1024;
export const fileLimit = 256;
export const skillDepthLimit = 12;

export function safeSegment(segment: string): boolean {
  return (
    !!segment &&
    Buffer.byteLength(segment) <= 200 &&
    !/[<>:"\\|?*\p{C}]|[. ]$/u.test(segment) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(segment) &&
    segment.toLowerCase() !== '.git'
  );
}

export function registerSkillSnapshotPath(
  paths: Map<string, { spelling: string; file: boolean }>,
  path: string,
  isFile: boolean,
): boolean {
  const parts = path.split('/');
  if (Buffer.byteLength(path) > 512 || parts.length > skillDepthLimit || !parts.every(safeSegment))
    return false;
  for (let index = 0; index < parts.length; index++) {
    const spelling = parts.slice(0, index + 1).join('/');
    const key = spelling.normalize('NFC').toLowerCase();
    const file = isFile && index === parts.length - 1;
    const existing = paths.get(key);
    if (existing && (existing.file || file || existing.spelling !== spelling)) return false;
    paths.set(key, { spelling, file });
  }
  return true;
}
