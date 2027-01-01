import { nodeLine } from '../../browser-snapshot-names';

export { snapshotNames } from '../../browser-snapshot-names';

// Only the checked AX tree crosses the script boundary. Root at a unique
// semantic row, keeping relative indentation and every original ref intact.
export function scopedSnapshotLines(lines: string[], role: string, name?: string) {
  const matches: number[] = [];
  for (const [i, line] of lines.entries()) {
    const node = nodeLine.exec(line);
    if (!node || node[2] !== role) continue;
    if (name === undefined || (node[3] && JSON.parse(node[3]) === name)) matches.push(i);
  }
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'not_found';
  const start = matches[0]!;
  const indent = lines[start]!.search(/\S/);
  // Beyond the maximum represented depth the original parent is unknown.
  if (indent >= 96) return 'incomplete';
  let end = start + 1;
  while (end < lines.length && lines[end]!.search(/\S/) > indent) end++;
  return lines.slice(start, end).map((line) => line.slice(indent));
}

export function snapshotDelta(previous: string[], current: string[]) {
  let start = 0,
    end = 0;
  while (start < previous.length && start < current.length && previous[start] === current[start])
    start++;
  while (
    end < previous.length - start &&
    end < current.length - start &&
    previous.at(-end - 1) === current.at(-end - 1)
  )
    end++;
  const diff = {
    start,
    removed: previous.slice(start, previous.length - end),
    added: current.slice(start, current.length - end),
  };
  return Buffer.byteLength(JSON.stringify(diff)) <= 8192 ? diff : null;
}

export function roleText(snapshot: string, role: string, name?: string, exact = true) {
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
    if (matches && (name === undefined || (exact ? label === name : label.includes(name)))) {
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
