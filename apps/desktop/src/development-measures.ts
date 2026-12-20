// React 19 development builds leave per-component measures (including prop
// diffs) on the document timeline even after the corresponding UI is gone.
// Clear only React tracks after delivery, without replacing performance APIs.
export function releaseReactMeasures(
  entries: PerformanceEntry[],
  timeline: Pick<Performance, 'clearMeasures'>,
) {
  const names = new Set<string>();
  for (const entry of entries) {
    if (entry.entryType !== 'measure' || names.has(entry.name)) continue;
    const track = (entry as PerformanceMeasure).detail?.devtools;
    if (track?.track === 'Components ⚛' || track?.trackGroup === 'Scheduler ⚛')
      names.add(entry.name);
  }
  for (const name of names) timeline.clearMeasures(name);
}
