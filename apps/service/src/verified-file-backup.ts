import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { WorkspaceFiles } from '@kite-ai/agent/files';
import { filePathHazards } from '@kite-ai/agent/permissions';

// Optional evidence for a literal same-directory backup requested in the
// current user message. Never enumerate a directory or infer a destination
// from a tool command, output, model prose, or a naming convention.
const token = String.raw`((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)`;
const before = String.raw`(?<![A-Za-z0-9_./\\:-])`;
const after = String.raw`(?:(?![A-Za-z0-9_./\\:-])|(?=\.(?:\s|$)))`;
const quoted = String.raw`[\x60"“”'「」]?`;
const maxBytes = 16 * 1024 * 1024;

function explicitBackupPath(text: string, target: string) {
  if (text.length > 16384 || !target) return;
  const dir = posix.dirname(target);
  const literalDir =
    dir === '.' ||
    [...text.matchAll(/(?<![A-Za-z0-9_./\\:-])(?:[A-Za-z0-9_.-]+\/)+(?![A-Za-z0-9_./\\:-])/g)].some(
      (match) => match[0] === dir + '/',
    );
  const resolve = (path: string) => {
    if (path.split('/').some((part) => !part || part === '.' || part === '..')) return;
    return path.includes('/') || dir === '.'
      ? path
      : literalDir
        ? posix.join(dir, path)
        : undefined;
  };
  const english = new RegExp(
    String.raw`\b(?:back up|backup)\s+${quoted}${before}${token}${after}${quoted}\s+to\s+${quoted}${before}${token}${after}${quoted}`,
    'giu',
  );
  const chinese = new RegExp(
    String.raw`${before}${token}${after}${quoted}([^。！？；\r\n]{0,64}?)备份(?:到|至|为)\s*${quoted}${before}${token}${after}${quoted}`,
    'gu',
  );
  const directPair = (match: RegExpMatchArray) => {
    const start = match.index!;
    const prefix = text
      .slice(0, start)
      .split(/[。！？；;\r\n]|\.(?:\s|$)/u)
      .at(-1)!;
    const tail = text.slice(start + match[0].length);
    // A negated or alternative destination is not an exact pair.
    return (
      !/(?:不要|不得|禁止|无需|不必|不允许|别|\b(?:do not|don't|never|no need to)\b)/iu.test(
        prefix + match[0],
      ) && !/^\s*[，,]?\s*(?:或(?:者)?|、|or\b|and\/or\b)/iu.test(tail)
    );
  };
  const pairs = [
    ...[...text.matchAll(english)].filter(directPair).map((m) => [m[1]!, m[2]!] as const),
    ...[...text.matchAll(chinese)]
      .filter((m) => directPair(m) && !new RegExp(before + token + after).test(m[2]!))
      .map((m) => [m[1]!, m[3]!] as const),
  ];
  const paths = new Set<string>();
  for (const [source, destination] of pairs) {
    if (resolve(source) !== target) continue;
    const path = resolve(destination);
    if (!path || posix.dirname(path) !== dir || path === target) return;
    paths.add(path);
  }
  if (paths.size !== 1) return;
  const path = [...paths][0]!;
  if (
    [target, path].some((path) => {
      const hazards = filePathHazards(path);
      return hazards.sensitive || hazards.security;
    })
  )
    return;
  return path;
}

type Identity = Awaited<ReturnType<WorkspaceFiles['inspectIdentity']>>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Private exact native byte evidence, not permission to write. */
export async function verifiedFileBackup(
  files: WorkspaceFiles,
  target: string,
  identity: Identity,
  command: unknown,
  signal: AbortSignal,
) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) return;
  const { kind, content } = command as { kind?: string; content?: unknown };
  if (
    kind !== 'run.start' ||
    typeof content !== 'string' ||
    !identity.file ||
    !identity.version ||
    identity.version.size > maxBytes
  )
    return;
  const path = explicitBackupPath(content, target);
  if (!path) return;
  try {
    signal.throwIfAborted();
    const backup = await files.inspectIdentity(path, true);
    if (
      !backup.file ||
      backup.version?.size !== identity.version.size ||
      same(backup.file, identity.file)
    )
      return;
    const source = await files.readBytes(target, { maxBytes, signal });
    const copy = await files.readBytes(path, { maxBytes, signal });
    const sourceNow = await files.inspectIdentity(target, true);
    const backupNow = await files.inspectIdentity(path, true);
    signal.throwIfAborted();
    if (
      !same(sourceNow, identity) ||
      !same(backupNow, backup) ||
      source.baseline.device !== identity.file.device ||
      source.baseline.inode !== identity.file.inode ||
      copy.baseline.device !== backup.file.device ||
      copy.baseline.inode !== backup.file.inode ||
      source.baseline.size !== identity.version.size ||
      copy.baseline.size !== source.baseline.size ||
      copy.baseline.hash !== source.baseline.hash ||
      !Buffer.from(copy.bytes).equals(Buffer.from(source.bytes))
    )
      return;
    return {
      path,
      bytes: source.baseline.size,
      sourceHash: source.baseline.hash,
      stamp: createHash('sha256')
        .update(JSON.stringify([target, path, identity, backup, source.baseline, copy.baseline]))
        .digest('hex'),
    };
  } catch {
    signal.throwIfAborted();
    return;
  }
}
