import { z } from 'zod';

// Read-only compatibility for the exact presentation of already sealed summaries.
const series = z.object({
  directory: z.string().max(512),
  order: z
    .array(z.tuple([z.string().min(1).max(512), z.number().int().positive().safe()]))
    .min(1)
    .max(64),
  closed: z.boolean(),
  partial: z.boolean(),
});
export const readSeries = z.array(series).max(6);
type Series = z.infer<typeof series>;

function rollup(s: Series) {
  const calls = s.order.reduce((n, [, count]) => n + count, 0);
  const distinct = new Set(s.order.map(([name]) => name)).size;
  return {
    directory: s.directory,
    successfulReadCalls: calls,
    distinctPaths: distinct,
    ...(s.partial ? { partial: true } : {}),
  };
}

// Only certify an interruption when a retained operation between two reads
// proves it. A return is not necessarily a mistake or a task violation.
export function separatedReads(series: Series[]) {
  const last = new Map<string, number>();
  const returns = new Map<
    string,
    { path: string; earlier: number; later: number; after: string }
  >();
  let previous = '';
  for (const s of series) {
    for (const [name, n] of s.order) {
      const path = s.directory + name;
      const prior = last.get(path);
      if (prior && previous && previous !== path) {
        returns.delete(path);
        returns.set(path, { path, earlier: prior, later: n, after: previous });
      }
      last.set(path, n);
      previous = path;
    }
  }
  const result = [];
  // Preserve interrupted batches before isolated lookups of other files.
  const recent = [...returns.values()].reverse();
  recent.sort(
    (a, b) => Number(b.earlier > 1 || b.later > 1) - Number(a.earlier > 1 || a.later > 1),
  );
  for (const item of recent) {
    if (Buffer.byteLength(JSON.stringify([...result, item])) <= 640) result.push(item);
    if (result.length === 3) break;
  }
  return result;
}

/** Derived data only. Omit an oversized breakdown as a whole; never show a
 * truncated sequence as if it proved a total. No task expectations inferred. */
export function verifiedReads(series: Series[], limit = 1200) {
  const rows = [];
  for (const s of [...series].reverse()) {
    const totals = rollup(s);
    if (totals.successfulReadCalls === totals.distinctPaths) continue;
    const detail = { ...totals, orderedNameAndCount: s.order };
    if (Buffer.byteLength(JSON.stringify([...rows, detail])) <= limit) rows.push(detail);
    else if (Buffer.byteLength(JSON.stringify([...rows, totals])) <= limit) rows.push(totals);
  }
  return rows.reverse();
}
