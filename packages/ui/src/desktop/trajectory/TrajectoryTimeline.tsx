import { useId, useLayoutEffect, useMemo, useRef } from 'react';
import { NativeButton } from '../components/ui/button';
import { DockSectionHeading } from '../DockSectionHeading';
import { currentLanguage, displayText, useTranslation } from '../i18n';
import type { TrajectoryWorkbench, WorkbenchRow, WorkbenchTimelineDomain } from './workbench';

const lanes = [
  {
    id: 'message',
    get label() {
      return displayText('content', 'inputReply');
    },
  },
  {
    id: 'model',
    get label() {
      return displayText('content', 'reasoning');
    },
  },
  {
    id: 'tool',
    get label() {
      return displayText('content', 'toolSubtask');
    },
  },
  {
    id: 'compression-approval',
    get label() {
      return displayText('content', 'compactionApproval');
    },
  },
] as const;
type LaneId = (typeof lanes)[number]['id'];
interface Mark {
  row: WorkbenchRow;
  left: number;
  width: number;
  track: number;
  duration: boolean;
}
interface Tick {
  left: number;
  label: string;
}
interface TimelineBreak {
  center: number;
  width: number;
  label: string;
}
interface TimelineGroup {
  key: string;
  label: string;
  unknown: boolean;
  ticks: Tick[];
  breaks: TimelineBreak[];
  marks: Map<LaneId | 'auxiliary', Mark[]>;
}

function laneFor(row: WorkbenchRow): LaneId | 'auxiliary' {
  if (row.category === 'compression' || row.category === 'approval') return 'compression-approval';
  if (row.category === 'message' || row.category === 'model' || row.category === 'tool')
    return row.category;
  return 'auxiliary';
}

function elapsed(milliseconds: number): string {
  if (milliseconds === 0) return '0 s';
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  const seconds = milliseconds / 1000;
  return `${Number(seconds.toFixed(seconds < 10 ? 2 : 1))} s`;
}

const minuteTick = () =>
  new Intl.NumberFormat(currentLanguage(), {
    style: 'unit',
    unit: 'minute',
    maximumFractionDigits: 2,
  });
const hourTick = () =>
  new Intl.NumberFormat(currentLanguage(), {
    style: 'unit',
    unit: 'hour',
    maximumFractionDigits: 2,
  });
const durationFormat = (
  Intl as typeof Intl & {
    DurationFormat?: new (
      locale: string,
      options: { style: 'long' },
    ) => { format: (duration: { hours: number; minutes: number }) => string };
  }
).DurationFormat;

function gapLabel(milliseconds: number): string {
  const gapFormat = durationFormat
    ? new durationFormat(currentLanguage(), { style: 'long' })
    : undefined;
  const totalMinutes = Math.round(milliseconds / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const time =
    gapFormat?.format({ hours, minutes }) ??
    [
      hours ? displayText('content', 'h', { 0: String(hours) }) : '',
      minutes ? displayText('content', 'min', { 0: String(minutes) }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  return displayText('content', 'gapAbout', { 0: String(time) });
}

/** Leave room for endpoint markers without shifting their recorded relative order. */
const position = (ratio: number) => 1 + Math.max(0, Math.min(1, ratio)) * 98;

function timeAxis(startAt: number, endAt: number, gaps: WorkbenchTimelineDomain['gaps']) {
  const span = endAt - startAt;
  const active = span - gaps.reduce((total, gap) => total + (gap.endAt - gap.startAt), 0);
  // Reserve bounded space for breaks and keep all observed intervals on one scale.
  const skippedRatio = active > 0 ? Math.min(gaps.length * 0.08, 0.3) : 1;
  const gapWidth = skippedRatio / Math.max(1, gaps.length);
  const scale = active > 0 ? (1 - skippedRatio) / active : 0;
  const segments: { start: number; end: number; left: number; right: number }[] = [];
  const breaks: TimelineBreak[] = [];
  let start = startAt;
  let left = 0;
  for (const gap of gaps) {
    const right = left + (gap.startAt - start) * scale;
    segments.push({ start, end: gap.startAt, left, right });
    breaks.push({
      center: position(right + gapWidth / 2),
      width: position(right + gapWidth) - position(right),
      label: gapLabel(gap.endAt - gap.startAt),
    });
    start = gap.endAt;
    left = right + gapWidth;
  }
  segments.push({ start, end: endAt, left, right: span > 0 ? 1 : 0 });

  const ticks: Tick[] = [];
  for (let index = 0; index < (span > 0 ? 5 : 1); index++) {
    const ratio = index / 4;
    let offset = index === 4 ? span : 0;
    if (index > 0 && index < 4) {
      const segment = segments.find(({ left, right }) => ratio >= left && ratio <= right);
      if (!segment) continue;
      offset = segment.start - startAt + (scale > 0 ? (ratio - segment.left) / scale : 0);
    }
    const label =
      offset >= 3_600_000
        ? hourTick().format(offset / 3_600_000)
        : offset >= 120_000
          ? minuteTick().format(offset / 60_000)
          : elapsed(offset);
    ticks.push({ left: position(ratio), label });
  }
  const at = (time: number) => {
    let lower = 0;
    let upper = segments.length - 1;
    while (lower < upper) {
      const index = (lower + upper) >>> 1;
      if (time <= segments[index]!.end) upper = index;
      else lower = index + 1;
    }
    const segment = segments[lower]!;
    return position(segment.left + (time - segment.start) * scale);
  };
  return { at, ticks, breaks };
}

function group(
  rows: readonly WorkbenchRow[],
  key: string,
  label: string,
  unknown: boolean,
  axis?: ReturnType<typeof timeAxis>,
): TimelineGroup {
  const marks = new Map<LaneId | 'auxiliary', Mark[]>();
  const laneEnds = new Map<LaneId | 'auxiliary', number[]>();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    const lane = laneFor(row);
    const start = row.interval.startAt ?? row.positionAt;
    const duration =
      axis !== undefined &&
      lane !== 'message' &&
      lane !== 'auxiliary' &&
      row.interval.basis !== 'unknown' &&
      row.interval.durationMs !== undefined &&
      start !== undefined &&
      row.interval.endAt !== undefined;
    const left =
      axis && start !== undefined ? axis.at(start) : position(index / Math.max(1, rows.length - 1));
    const width = duration ? axis.at(row.interval.endAt!) - left : 0;
    const ends = laneEnds.get(lane) ?? [];
    let track = ends.findIndex((end) => end + 0.8 < left);
    if (track < 0) track = ends.length;
    ends[track] = left + Math.max(width, 0.8);
    laneEnds.set(lane, ends);
    const entries = marks.get(lane) ?? [];
    entries.push({ row, left, width, track, duration });
    marks.set(lane, entries);
  }
  const ticks: Tick[] = axis?.ticks ?? [];
  if (!axis) {
    const indices = new Set(
      Array.from({ length: Math.min(5, rows.length) }, (_, index) =>
        Math.round((index / Math.max(1, Math.min(4, rows.length - 1))) * (rows.length - 1)),
      ),
    );
    for (const index of indices)
      ticks.push({
        left: position(index / Math.max(1, rows.length - 1)),
        label: `#${rows[index]!.firstSequence}`,
      });
  }
  return { key, label, unknown, ticks, marks, breaks: axis?.breaks ?? [] };
}

/** Four semantic lanes share coordinates only inside the same verified clock domain. */
export function TrajectoryTimeline({
  workbench,
  mode,
  open,
  selectedId,
  onOpenChange,
  onChoose,
  labelFor,
}: {
  workbench: TrajectoryWorkbench;
  mode: 'time' | 'order';
  open: boolean;
  selectedId?: string | null;
  onOpenChange: (open: boolean) => void;
  onChoose: (id: string) => void;
  labelFor?: (row: WorkbenchRow) => string;
}) {
  const localize = useTranslation('content');
  const coordinates = localize('overviewCoordinates');

  const contentId = useId();
  const chart = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => {
    if (mode === 'order') {
      const rows = workbench.rows.filter(
        (row) =>
          row.matched && !row.virtualPart && !(row.kind === 'message' && row.outputSuppressed),
      );
      return rows.length
        ? [group(rows, 'order', localize('eventOrderSpacingDoesNotIndicateDuration'), false)]
        : [];
    }
    return workbench.timelineDomains.map((domain) => {
      const label = domain.unknown
        ? localize('unknownTimeItemsEventOrder', { 0: String(domain.rows.length) })
        : localize('sameSourceRelativeTime', {
            0: domain.originStoreId ?? localize('sourceNotRecorded'),
          });
      return group(
        domain.rows,
        domain.unknown ? 'unknown' : `clock:${domain.originStoreId}`,
        label,
        domain.unknown,
        domain.startAt !== null && domain.endAt !== null
          ? timeAxis(domain.startAt, domain.endAt, domain.gaps)
          : undefined,
      );
    });
  }, [workbench, mode, localize]);
  useLayoutEffect(() => {
    if (!open || !groups.some((group) => group.breaks.length)) return;
    const rulers = chart.current?.querySelectorAll('.trajectory-timeline-ruler-track');
    if (!rulers?.length) return;
    const updateLabels = () => {
      for (const ruler of rulers) {
        const breaks = [...ruler.querySelectorAll('.trajectory-timeline-break')]
          .map((marker) => marker.getBoundingClientRect())
          .filter((bounds) => bounds.width > 0);
        for (const tick of ruler.querySelectorAll('.trajectory-timeline-tick')) {
          const { left, right } = tick.getBoundingClientRect();
          tick.toggleAttribute(
            'data-obscured',
            breaks.some((bounds) => left < bounds.right + 2 && right > bounds.left - 2),
          );
        }
      }
    };
    updateLabels();
    if (typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(updateLabels);
    for (const ruler of rulers) {
      resize.observe(ruler);
      for (const tick of ruler.querySelectorAll('.trajectory-timeline-tick')) resize.observe(tick);
    }
    return () => resize.disconnect();
  }, [groups, open]);
  return (
    <div className="trajectory-timeline">
      <DockSectionHeading
        title={localize('executionOverview')}
        open={open}
        onOpenChange={onOpenChange}
        contentId={contentId}
      />
      <div
        ref={chart}
        id={contentId}
        className="trajectory-timeline-content"
        hidden={!open}
        inert={!open}
      >
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard readers need to scroll the bounded timeline region. */}
        <section tabIndex={0} className="trajectory-timeline-scroll" aria-label={coordinates}>
          {groups.map((entry) => (
            <section
              className="trajectory-timeline-domain"
              key={entry.key}
              data-unknown={entry.unknown || undefined}
              aria-label={entry.label}
            >
              {entry.unknown && (
                <p className="trajectory-timeline-domain-label">{localize('timeNotRecorded')}</p>
              )}
              <div className="trajectory-timeline-ruler">
                <span aria-hidden="true" />
                <div className="trajectory-timeline-ruler-track">
                  {entry.ticks.map((tick, index) => (
                    <span
                      className="trajectory-timeline-tick"
                      data-edge={
                        index === 0 ? 'start' : index === entry.ticks.length - 1 ? 'end' : undefined
                      }
                      key={`${tick.left}:${tick.label}`}
                      style={{ left: `${tick.left}%` }}
                    >
                      {tick.label}
                    </span>
                  ))}
                  {entry.breaks.map((gap) => (
                    <span
                      key={gap.center}
                      className="trajectory-timeline-break"
                      style={{ left: `${gap.center}%`, maxInlineSize: `${gap.width}%` }}
                      role="img"
                      aria-label={gap.label}
                      title={gap.label}
                    />
                  ))}
                </div>
              </div>
              <div className="trajectory-timeline-lanes">
                {entry.breaks.length > 0 && (
                  <div className="trajectory-timeline-break-layer" aria-hidden="true">
                    <div className="trajectory-timeline-break-track">
                      {entry.breaks.map((gap) => (
                        <span
                          key={gap.center}
                          className="trajectory-timeline-break-line"
                          style={{ left: `${gap.center}%` }}
                        />
                      ))}
                    </div>
                  </div>
                )}
                {lanes.map((lane) => (
                  <Lane
                    key={lane.id}
                    id={lane.id}
                    label={lane.label}
                    marks={entry.marks.get(lane.id) ?? []}
                    ticks={entry.ticks}
                    selectedId={selectedId}
                    onChoose={onChoose}
                    labelFor={labelFor}
                  />
                ))}
                {!!entry.marks.get('auxiliary')?.length && (
                  <Lane
                    id="auxiliary"
                    label={localize('supportingEvent')}
                    marks={entry.marks.get('auxiliary')!}
                    ticks={entry.ticks}
                    selectedId={selectedId}
                    onChoose={onChoose}
                    labelFor={labelFor}
                  />
                )}
              </div>
            </section>
          ))}
          {!groups.length && <p>{localize('noRecordsToLocate')}</p>}
        </section>
      </div>
    </div>
  );
}

function Lane({
  id,
  label,
  marks,
  ticks,
  selectedId,
  onChoose,
  labelFor,
}: {
  id: LaneId | 'auxiliary';
  label: string;
  marks: Mark[];
  ticks: Tick[];
  selectedId?: string | null;
  onChoose: (id: string) => void;
  labelFor?: (row: WorkbenchRow) => string;
}) {
  const localize = useTranslation('content');

  let tracks = 1;
  for (const mark of marks) tracks = Math.max(tracks, mark.track + 1);
  return (
    <div
      className={id === 'auxiliary' ? 'trajectory-timeline-auxiliary' : 'trajectory-timeline-lane'}
      data-lane={id}
    >
      <span className="trajectory-timeline-lane-label">{label}</span>
      <div className="trajectory-timeline-track" style={{ height: tracks * 18 + 4 }}>
        {ticks.map((tick) => (
          <span
            key={tick.left}
            className="trajectory-timeline-gridline"
            aria-hidden="true"
            style={{ left: `${tick.left}%` }}
          />
        ))}
        {marks.map(({ row, left, width, track, duration }) => {
          const interval =
            row.interval.unknownReason === 'not_a_call'
              ? row.positionAt === undefined
                ? localize('timeNotRecorded')
                : localize('recordedInstant')
              : row.interval.durationMs === undefined
                ? localize('durationUnknown')
                : `${row.interval.durationMs}ms · ${row.interval.ongoing ? localize('observedProgress') : localize('trajectoryTimelineRecordedInterval')}`;
          return (
            <NativeButton
              key={row.id}
              type="button"
              data-category={row.category}
              data-role={row.step?.messageRole}
              data-trajectory-marker={row.id}
              className={`trajectory-time-point ${duration ? 'trajectory-time-duration' : 'trajectory-time-instant'}${row.id === selectedId ? ' trajectory-timeline-selected' : ''}`}
              style={{
                left: `${left}%`,
                ...(duration ? { width: `${width}%` } : {}),
                top: track * 18 + 5,
              }}
              title={`${labelFor?.(row) ?? row.label} · #${row.firstSequence} · ${interval}`}
              aria-label={localize('locate', {
                0: String(labelFor?.(row) ?? row.label),
                1: String(row.firstSequence),
                2: String(interval),
              })}
              aria-pressed={row.id === selectedId}
              onClick={() => onChoose(row.id)}
            />
          );
        })}
      </div>
    </div>
  );
}
