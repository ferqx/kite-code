/** Retain unchanged styled prefixes and suffixes. Replaced text inherits the first touched run. */
export function splitParagraph(runs: string[], value: string) {
  const original = Array.from(runs.join(''));
  const next = Array.from(value);
  let start = 0;
  while (start < original.length && original[start] === next[start]) start++;
  let end = 0;
  while (
    end < original.length - start &&
    end < next.length - start &&
    original[original.length - end - 1] === next[next.length - end - 1]
  )
    end++;
  const inserted = next.slice(start, next.length - end).join('');
  let position = 0;
  let replaced = false;
  return runs.map((run, index) => {
    const points = Array.from(run);
    const offset = position;
    position += points.length;
    const here = !replaced && (position > start || index === runs.length - 1);
    if (here) replaced = true;
    return (
      points.slice(0, Math.max(0, start - offset)).join('') +
      (here ? inserted : '') +
      points.slice(Math.max(0, original.length - end - offset)).join('')
    );
  });
}
