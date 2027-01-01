// No URLs, headers, bodies, or timing history. A request may redirect and
// reuse its id. The last terminal event starts a new quiet interval.
export function pageActivity(now = () => performance.now()) {
  const pages = new Map<number, { pending: Set<number>; since: number; incomplete: boolean }>();
  const owners = new Map<number, number>();
  function forget(id: number) {
    const previous = pages.get(id);
    if (!previous) return;
    for (const request of previous.pending) owners.delete(request);
    pages.delete(id);
  }
  function start(id: number) {
    if (!Number.isSafeInteger(id)) return;
    forget(id);
    pages.set(id, { pending: new Set(), since: now(), incomplete: false });
  }
  function begin(id: number | undefined, request: number) {
    if (id === undefined) return;
    const page = pages.get(id);
    if (!page) return;
    const other = owners.get(request);
    if (
      !Number.isSafeInteger(request) ||
      page.pending.size >= 4096 ||
      (other !== undefined && other !== id)
    ) {
      page.incomplete = true;
      return;
    }
    owners.set(request, id);
    page.pending.add(request);
  }
  function end({ id }: { id: number }) {
    const key = owners.get(id);
    if (key === undefined) return;
    owners.delete(id);
    const page = pages.get(key);
    if (page?.pending.delete(id) && !page.pending.size) page.since = now();
  }
  function idle(id: number) {
    const page = pages.get(id);
    return !!page && !page.incomplete && !page.pending.size && now() - page.since >= 500;
  }
  return { begin, end, idle, start, forget };
}
