// Native snapshots encode a depth-first tree, one JSON-escaped name per
// line. Read static descendants, without interpreting page text as markup.
const nodeLine = /^(\s*)- ([^\s]+)(?: ("(?:[^"\\]|\\.)*"))?/;

export function snapshotNames(snapshot: string, roles: ReadonlySet<string>) {
  const names: string[] = [];
  for (const line of snapshot.split('\n')) {
    const match = nodeLine.exec(line);
    if (match?.[3] && roles.has(match[2]!)) names.push(String(JSON.parse(match[3])).trim());
  }
  return names;
}

export function roleText(snapshot: string, role: string, name?: string) {
  const groups: { fallback: string; parts: string[] }[] = [];
  const parents: { depth: number; parts: string[] }[] = [];
  for (const line of snapshot.split('\n')) {
    const match = nodeLine.exec(line);
    if (!match) continue;
    const depth = match[1]!.length;
    while (parents.length && parents.at(-1)!.depth >= depth) parents.pop();
    const label: string = match[3] ? JSON.parse(match[3]) : '';
    if (match[2] === 'statictext' && label) for (const parent of parents) parent.parts.push(label);
    const matches = match[2] === role || (role === 'document' && match[2] === 'rootwebarea');
    if (matches && (name === undefined || label === name)) {
      const parts: string[] = [];
      groups.push({ fallback: label, parts });
      parents.push({ depth, parts });
    }
  }
  return groups.map((group) => group.parts.join(' ') || group.fallback);
}

export function snapshotTextPrefix(value: string, maximumBytes: number) {
  if (Buffer.byteLength(JSON.stringify(value)) <= maximumBytes) return value;
  const characters = Array.from(value);
  let low = 0,
    high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(JSON.stringify(characters.slice(0, middle).join(''))) <= maximumBytes)
      low = middle;
    else high = middle - 1;
  }
  return characters.slice(0, low).join('');
}
