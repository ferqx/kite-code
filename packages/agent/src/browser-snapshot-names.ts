// Native snapshots encode a depth-first tree, one JSON-escaped name per
// line. Read static descendants, without interpreting page text as markup.
export const nodeLine = /^(\s*)- ([^\s]+)(?: ("(?:[^"\\]|\\.)*"))?/;

export function snapshotNames(snapshot: string, roles: ReadonlySet<string>) {
  const names: string[] = [];
  for (const line of snapshot.split('\n')) {
    const match = nodeLine.exec(line);
    if (match?.[3] && roles.has(match[2]!)) names.push(String(JSON.parse(match[3])).trim());
  }
  return names;
}
