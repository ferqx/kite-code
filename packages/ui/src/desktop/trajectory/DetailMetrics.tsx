import { parseDecimal64, type TrajectoryEvent } from '@kite-ai/trajectory';
import { currentLanguage, displayText, useTranslation } from '../i18n';
import type { WorkbenchObservedInterval, WorkbenchRow } from './workbench';
import { trajectorySelectedMember, trajectorySelectedObservation } from './workbench-details';

const phaseLabels: Record<string, string> = {
  get planned() {
    return displayText('content', 'planned');
  },
  get dispatching() {
    return displayText('content', 'dispatching');
  },
  get running() {
    return displayText('content', 'running');
  },
  get waiting_interaction() {
    return displayText('content', 'awaitingAnswer');
  },
  get waiting_execution() {
    return displayText('content', 'awaitingExecution');
  },
  get cancelling() {
    return displayText('content', 'cancelling');
  },
  get completed() {
    return displayText('content', 'completed');
  },
  get failed() {
    return displayText('content', 'failed');
  },
  get cancelled() {
    return displayText('content', 'cancelled');
  },
  get outcome_unknown() {
    return displayText('content', 'outcomeUnknown');
  },
  get observed() {
    return displayText('content', 'recorded');
  },
};
const terminal = new Set(['completed', 'failed', 'cancelled', 'outcome_unknown']);
const unknownReasons: Record<string, string> = {
  get missing_time() {
    return displayText('content', 'noValidTimestamp');
  },
  get missing_boundary() {
    return displayText('content', 'planOrEndBoundaryUnavailable');
  },
  get cross_store() {
    return displayText('content', 'differentSourcesCannotBeSubtracted');
  },
  get clock_reversed() {
    return displayText('content', 'clockMovedBackIntervalUnverified');
  },
  get incomplete_history() {
    return displayText('content', 'incompleteProvenance');
  },
  get not_a_call() {
    return displayText('content', 'noSeparateTiming');
  },
};
const hasTime = (event: TrajectoryEvent | undefined) =>
  typeof event?.occurredAt === 'number' &&
  Number.isFinite(event.occurredAt) &&
  event.occurredAt >= 0;

/** Select an original member, never the span that combines requests and reconnection waits. */
export function trajectoryDetailTiming(
  row: WorkbenchRow,
  observationId?: string | null,
): WorkbenchObservedInterval {
  const member = trajectorySelectedMember(row, observationId);
  const selected = trajectorySelectedObservation(row, observationId);
  const unknown = (unknownReason: WorkbenchObservedInterval['unknownReason']) => ({
    basis: 'unknown' as const,
    ongoing: false,
    unknownReason,
  });
  if (!member) return unknown('incomplete_history');
  if (!['model', 'tool', 'job'].includes(member.kind)) return unknown('not_a_call');
  if (!selected) return unknown('incomplete_history');
  // The workbench also detects source-clock resets in other entities. Preserve that verdict.
  if (member.interval.basis === 'unknown') return member.interval;
  const events = member.events.filter(
    (event) => parseDecimal64(event.sequence) <= parseDecimal64(selected.sequence),
  );
  if (!events.length || events.some((event) => event.identityConfidence !== 'verified_origin'))
    return unknown('incomplete_history');
  if (new Set(events.map((event) => event.origin.storeId)).size !== 1)
    return unknown('cross_store');
  const start = events[0]!;
  const end = events.at(-1)!;
  if (start.phase !== 'planned' || start === end || end.eventId !== selected.eventId)
    return unknown('missing_boundary');
  if (!hasTime(start) || !hasTime(end)) return unknown('missing_time');
  let previous = -Infinity;
  for (const event of events) {
    if (!hasTime(event)) continue;
    if (event.occurredAt! < previous) return unknown('clock_reversed');
    previous = event.occurredAt!;
  }
  return {
    basis: terminal.has(end.phase) ? 'planned_to_terminal' : 'observed_progress',
    startEventId: start.eventId,
    endEventId: end.eventId,
    startAt: start.occurredAt!,
    endAt: end.occurredAt!,
    durationMs: end.occurredAt! - start.occurredAt!,
    originStoreId: start.origin.storeId,
    ongoing: !terminal.has(end.phase),
  };
}

const duration = (milliseconds: number) =>
  milliseconds < 1000
    ? displayText('content', 'ms', { 0: String(Math.round(milliseconds)) })
    : displayText('content', 's', { 0: String(Number((milliseconds / 1000).toFixed(2))) });
function RecordedTime({ value }: { value?: number }) {
  const localize = useTranslation('content');

  const date = value === undefined ? undefined : new Date(value);
  return date && Number.isFinite(date.getTime()) ? (
    <time dateTime={date.toISOString()}>{date.toLocaleString(currentLanguage())}</time>
  ) : (
    <>{localize('notRecorded')}</>
  );
}

function Timing({
  row,
  observationId,
  kind,
}: {
  row: WorkbenchRow;
  observationId?: string | null;
  kind: 'request' | 'execution';
}) {
  const localize = useTranslation('content');

  const current = trajectorySelectedObservation(row, observationId);
  const interval = trajectoryDetailTiming(row, observationId);
  return (
    <section
      className="trajectory-detail-timing"
      aria-label={kind === 'request' ? localize('requestTiming') : localize('executionTiming')}
    >
      <dl className="trajectory-timing-line">
        <dt>
          {kind === 'request'
            ? localize('recordedRequestInterval')
            : localize('recordedExecutionInterval')}
        </dt>
        <dd>
          {interval.durationMs === undefined
            ? localize('unverifiable')
            : `${duration(interval.durationMs)}${interval.ongoing ? localize('ongoing') : ''}`}
        </dd>
      </dl>
      <details className="trajectory-timing-records">
        <summary>{localize('timingAndMethodology')}</summary>
        <dl className="trajectory-metadata">
          {interval.startAt !== undefined && (
            <>
              <dt>{localize('startRecord')}</dt>
              <dd>
                <RecordedTime value={interval.startAt} />
              </dd>
            </>
          )}
          <dt>{localize('currentRecord')}</dt>
          <dd>
            <RecordedTime value={hasTime(current) ? current!.occurredAt! : undefined} />
          </dd>
        </dl>
        {interval.basis === 'unknown' ? (
          <p>
            {unknownReasons[interval.unknownReason ?? ''] ??
              localize('timingBoundariesUnverifiedInThisScope')}
          </p>
        ) : (
          <p>
            {localize('intervalFromPlanTo')}
            {interval.ongoing ? localize('currentSavedRecord') : localize('finalRecord')}
            {localize('includesPreparationSchedulingAndRecordingItDoes')}
            {kind === 'request' ? localize('modelGeneration') : localize('underlyingOperation')}
            {localize('duration')}
          </p>
        )}
      </details>
    </section>
  );
}

export function TrajectoryExecutionTiming({
  row,
  observationId,
  kind = 'execution',
}: {
  row: WorkbenchRow;
  observationId?: string | null;
  kind?: 'request' | 'execution';
}) {
  return <Timing row={row} observationId={observationId} kind={kind} />;
}

/** Only the selected event's explicit usage is shown; totals are never reconstructed. */
export function TrajectoryRequestMetrics({
  row,
  observationId,
  modelName,
}: {
  row: WorkbenchRow;
  observationId?: string | null;
  modelName?: string;
}) {
  const localize = useTranslation('content');

  const current = trajectorySelectedObservation(row, observationId);
  const usage = current?.kind === 'model' ? current.attributes.usage : undefined;
  const tokens = [
    ['inputTokens', localize('inputTokens')],
    ['outputTokens', localize('outputTokens')],
    ['cachedInputTokens', localize('cachedTokens')],
    ['totalTokens', localize('totalTokens')],
  ] as const;
  return (
    <section className="trajectory-detail-summary" aria-label={localize('modelRequest')}>
      <dl className="trajectory-request-identity">
        <dt className="sr-only">{localize('model')}</dt>
        <dd className="trajectory-request-model">{modelName ?? localize('modelNameNotSaved')}</dd>
        <dt className="sr-only">{localize('status')}</dt>
        <dd className="trajectory-request-state" data-state={current?.phase ?? 'unknown'}>
          {current
            ? (phaseLabels[current.phase] ?? localize('statusNotRecorded'))
            : localize('versionOutsideCurrentHistory')}
        </dd>
      </dl>
      {tokens.some(([key]) => usage?.[key] !== undefined) && (
        <dl className="trajectory-request-usage">
          {tokens.map(([key, label]) =>
            usage?.[key] !== undefined ? (
              <div key={key} className="trajectory-usage-item">
                <dt>{label}</dt>
                <dd>{usage[key]}</dd>
              </div>
            ) : null,
          )}
        </dl>
      )}
    </section>
  );
}
