import { useLayoutEffect, useRef } from 'react';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../components/ui/code-block';
import { ScrollArea } from '../components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { currentLanguage, displayText, useTranslation } from '../i18n';
import { Button } from '../ui';
import { TrajectoryExecutionTiming, trajectoryDetailTiming } from './DetailMetrics';
import { trajectoryOutputState } from './output-presence';
import {
  type RequestMaterial,
  type TrajectoryRequestTab,
  trajectoryRequestMaterial,
  trajectoryRequestOptions,
  trajectoryRequestResult,
  trajectoryRequestTabs,
} from './request-details';
import {
  type TrajectoryDetailDisclosure,
  TrajectoryDetailHeading,
} from './TrajectoryDetailHeading';
import type { TrajectoryEvidenceView } from './TrajectoryPanel';
import type { WorkbenchRow } from './workbench';
import {
  type TrajectoryMaterialTarget,
  trajectoryMaterialTargets,
  trajectorySelectedMember,
  trajectorySelectedObservation,
} from './workbench-details';

export type { TrajectoryRequestTab } from './request-details';

const tabLabels = {
  get overview() {
    return displayText('content', 'overview');
  },
  get options() {
    return displayText('content', 'options');
  },
  get usage() {
    return displayText('content', 'usage');
  },
  get timing() {
    return displayText('content', 'timing');
  },
};
const phases: Record<string, string> = {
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
function materialState(material: RequestMaterial): string {
  return {
    not_saved: displayText('content', 'notSaved'),
    unread: displayText('content', 'notLoaded'),
    loading: displayText('content', 'reading'),
    available: displayText('content', 'noDisplayableFieldsSaved'),
    partial: displayText('content', 'partiallySaved'),
    truncated: displayText('content', 'savedContentTruncated'),
    missing: displayText('content', 'trajectoryRequestDetailsMaterialNotSaved'),
    unavailable: displayText('content', 'trajectoryRequestDetailsMaterialUnreadable'),
    redacted: displayText('content', 'trajectoryRequestDetailsMaterialRedacted'),
    empty: displayText('content', 'savedContentEmpty'),
  }[material.status];
}
function Options({ input }: { input: RequestMaterial }) {
  const localize = useTranslation('content');

  const options = trajectoryRequestOptions(input.data);
  if (!options)
    return (
      <p role="status">
        {input.data ? localize('providerAndRequestOptionsUnavailable') : materialState(input)}
      </p>
    );
  const json = JSON.stringify(
    {
      ...(options.family ? { providerFamily: options.family } : {}),
      ...(options.modelName ? { model: options.modelName } : {}),
      ...options.settings,
    },
    null,
    2,
  );
  return (
    <>
      {['partial', 'truncated'].includes(input.status) && (
        <p role="status">{localize('onlySomeOptionsSaved')}</p>
      )}
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>{localize('requestOptionsJSON')}</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton value={json} />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent
          wrap
          codeClassName="language-json"
          aria-label={localize('requestOptionsJSON')}
        >
          {json}
        </CodeBlockContent>
      </CodeBlock>
    </>
  );
}
function Usage({ row, observationId }: { row: WorkbenchRow; observationId?: string | null }) {
  const localize = useTranslation('content');

  const selected = trajectorySelectedObservation(row, observationId);
  const current = selected?.kind === 'model' ? selected : undefined;
  const usage = current?.kind === 'model' ? current.attributes.usage : undefined;
  const fields = [
    ['inputTokens', localize('inputTokens')],
    ['outputTokens', localize('outputTokens')],
    ['cachedInputTokens', localize('cachedTokens')],
    ['totalTokens', localize('totalTokens')],
  ] as const;
  if (!fields.some(([key]) => usage?.[key] !== undefined))
    return (
      <p role="status">
        {current
          ? localize('tokenUsageNotRecorded')
          : localize('trajectoryDetailsVersionOutsideCurrentHistory')}
      </p>
    );
  return (
    <dl className="trajectory-request-usage" aria-label={localize('usageForThisRequest')}>
      {fields.map(([key, label]) =>
        usage?.[key] !== undefined ? (
          <div key={key} className="trajectory-usage-item">
            <dt>{label}</dt>
            <dd>{usage[key]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

function RequestTiming({
  row,
  observationId,
}: {
  row: WorkbenchRow;
  observationId?: string | null;
}) {
  const localize = useTranslation('content');

  const interval = trajectoryDetailTiming(row, observationId);
  const selected = trajectorySelectedObservation(row, observationId);
  const current = selected?.kind === 'model' ? selected : undefined;
  const time = (value?: number | null) => {
    const date = value === undefined || value === null ? undefined : new Date(value);
    return date && Number.isFinite(date.getTime()) ? (
      <time dateTime={date.toISOString()}>{date.toLocaleString(currentLanguage())}</time>
    ) : (
      localize('notRecorded')
    );
  };
  return (
    <section className="trajectory-detail-timing" aria-label={localize('requestTiming')}>
      <dl className="trajectory-metadata">
        <dt>{localize('startRecord')}</dt>
        <dd>{time(interval.startAt)}</dd>
        <dt>
          {current &&
          ['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(current.phase)
            ? localize('finalRecord')
            : localize('currentRecord')}
        </dt>
        <dd>{time(current?.occurredAt)}</dd>
        <dt>{localize('recordedRequestInterval')}</dt>
        <dd>
          {interval.durationMs === undefined
            ? localize('unverifiable')
            : `${interval.durationMs < 1000 ? localize('ms', { 0: String(Math.round(interval.durationMs)) }) : localize('s', { 0: String(Number((interval.durationMs / 1000).toFixed(2))) })}${interval.ongoing ? localize('ongoing') : ''}`}
        </dd>
      </dl>
    </section>
  );
}

export function TrajectoryRequestDetails({
  row,
  runLabel,
  tab,
  targets,
  materials,
  observationId,
  active,
  scrollTop,
  onScroll,
  onClose,
  disclosure,
  onTabChange,
  onObservationChange,
  onRetry,
  onOpenRecord,
  rowsById,
}: {
  row: WorkbenchRow;
  runLabel?: string;
  tab: TrajectoryRequestTab;
  targets: readonly TrajectoryMaterialTarget[];
  materials: readonly TrajectoryEvidenceView[];
  observationId?: string | null;
  active: boolean;
  scrollTop: number;
  onScroll: (top: number) => void;
  onClose: () => void;
  disclosure?: TrajectoryDetailDisclosure;
  onTabChange: (tab: TrajectoryRequestTab) => void;
  onObservationChange: (id: string | null) => void;
  onRetry?: () => void;
  onOpenRecord?: (id: string) => void;
  rowsById?: ReadonlyMap<string, WorkbenchRow>;
}) {
  const localize = useTranslation('content');

  const selected = trajectorySelectedObservation(row, observationId);
  const expanded = disclosure?.open !== false;
  const current = selected?.kind === 'model' ? selected : undefined;
  const member = trajectorySelectedMember(row, observationId);
  const input = trajectoryRequestMaterial(row, 'model_input', targets, materials, observationId);
  const output = trajectoryRequestMaterial(row, 'model_output', targets, materials, observationId);
  const options = trajectoryRequestOptions(input.data);
  const modelName =
    options?.modelName ??
    (current?.kind === 'model' ? current.attributes.display?.modelName : undefined);
  const resultId = trajectoryRequestResult(row, rowsById, observationId, output);
  const system = rowsById?.get(`${row.id}:part:system`);
  const systemId =
    system && trajectoryMaterialTargets(system, 'system_prompt', observationId).length
      ? system.id
      : undefined;
  const calls = Array.isArray(output.data?.toolCalls) ? output.data.toolCalls : undefined;
  const partialOutput =
    ['partial', 'truncated'].includes(output.status) ||
    output.target?.reference.availability !== 'available' ||
    output.data?.complete === false;
  const outputState = member ? trajectoryOutputState(member, output.target) : 'unknown';
  const resultNotice =
    outputState === 'tool_only'
      ? localize('toolCallsOnlyNoSeparateText')
      : outputState === 'generating_empty'
        ? localize('generatingSavedPrefixHasNoTextYet')
        : ['unread', 'loading'].includes(output.status)
          ? localize('resultMaterial', { 0: String(materialState(output)) })
          : output.data?.complete === false && output.data.content === ''
            ? localize('emptySavedPrefixDoesNotMeanThe')
            : output.data?.content === ''
              ? localize('noSeparateTextResult')
              : typeof output.data?.content === 'string'
                ? localize('resultSavedButNoMatchingNodeIn')
                : localize('trajectoryRequestDetailsResult', { 0: String(materialState(output)) });
  const viewport = useRef<HTMLDivElement>(null),
    restored = useRef('');
  const key = `${row.id}:${tab}:${observationId ?? 'latest'}`;
  const ready = targets.every((target) =>
    materials.some(
      (view) =>
        view.eventId === target.event.eventId &&
        view.evidenceId === target.reference.evidenceId &&
        view.contentVersion === target.reference.contentVersion &&
        view.status !== 'loading',
    ),
  );
  useLayoutEffect(() => {
    if (!active || !expanded) {
      restored.current = '';
      return;
    }
    if (ready && viewport.current && restored.current !== key) {
      viewport.current.scrollTop = scrollTop;
      restored.current = key;
    }
  }, [active, ready, key, scrollTop, expanded]);
  const attempts = row.operation?.attempts ?? (row.kind === 'model' ? [row] : []);
  const contextLabel = [
    runLabel ?? localize('currentChat'),
    row.category === 'compression' ? localize('autoCompactionRequest') : null,
    row.requestIndex !== undefined
      ? localize('trajectoryRequestDetailsRequest', { 0: String(row.requestIndex) })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section
      className="trajectory-detail trajectory-request-detail"
      aria-label={localize('modelRequestDetails')}
      hidden={!active}
    >
      <TrajectoryDetailHeading
        title={localize('requestDetails')}
        onClose={onClose}
        disclosure={disclosure}
        context={
          <>
            <span className="trajectory-type-badge" data-tone="model">
              {localize('request')}
            </span>
            <span className="trajectory-detail-context-label" title={contextLabel}>
              {contextLabel}
            </span>
          </>
        }
      />
      <Tabs
        className="trajectory-detail-tabs"
        id={disclosure?.contentId}
        hidden={!expanded}
        value={tab}
        activationMode="manual"
        onValueChange={(value) => onTabChange(value as TrajectoryRequestTab)}
      >
        <TabsList aria-label={localize('requestDetails')}>
          {trajectoryRequestTabs.map((value) => (
            <TabsTrigger key={value} value={value}>
              {tabLabels[value]}
            </TabsTrigger>
          ))}
        </TabsList>
        <ScrollArea
          className="trajectory-detail-scroll"
          nativeScrollbars
          chainScroll
          viewportRef={viewport}
          viewportProps={{
            'aria-label': localize('requestDetailsBody'),
            tabIndex: 0,
            onScroll: (event) => {
              if (expanded) onScroll(event.currentTarget.scrollTop);
            },
          }}
        >
          {(attempts.length > 1 || row.operation?.attemptsComplete === false) && (
            <details className="trajectory-request-retries">
              <summary>
                {localize('requestAttempt')} {attempts.length} {localize('savedRequests')}
              </summary>
              {row.operation?.attemptsComplete === false && (
                <p role="status">{localize('incompleteReconnectionLinksVerifiedRequestsOnly')}</p>
              )}
              <ol>
                {attempts.map((attempt, index) => {
                  const last = attempt.events.at(-1);
                  const numbered = attempt.events.find(
                    (event) =>
                      event.kind === 'model' && event.attributes.retryAttempt !== undefined,
                  );
                  const number =
                    numbered?.kind === 'model'
                      ? numbered.attributes.retryAttempt
                      : row.operation?.attemptsComplete !== false
                        ? index + 1
                        : undefined;
                  return (
                    <li key={attempt.nodeId}>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={!last}
                        aria-pressed={member?.nodeId === attempt.nodeId}
                        onClick={() => last && onObservationChange(last.eventId)}
                      >
                        {number === 1
                          ? localize('initialRequest')
                          : number !== undefined
                            ? localize('reconnect', { 0: String(number - 1) })
                            : localize('trajectoryDetailsSavedRequest', {
                                0: String(index + 1),
                              })}{' '}
                        · {phases[last?.phase ?? ''] ?? localize('statusNotRecorded')}
                      </Button>
                    </li>
                  );
                })}
              </ol>
              {observationId && (
                <Button size="xs" variant="ghost" onClick={() => onObservationChange(null)}>
                  {localize('backToLatestRequest')}
                </Button>
              )}
            </details>
          )}
          {onRetry &&
            [input, output].some(
              ({ status, target }) =>
                status === 'unavailable' &&
                target &&
                ['available', 'partial', 'truncated'].includes(target.reference.availability),
            ) && (
              <Button size="xs" variant="ghost" onClick={onRetry}>
                {localize('retryLoading')}
              </Button>
            )}
          {trajectoryRequestTabs.map((value) => (
            <TabsContent
              key={value}
              value={value}
              className="trajectory-detail-content"
              data-detail-tab={value}
            >
              {value === 'overview' && (
                <section aria-label={localize('requestOverview')}>
                  <dl className="trajectory-metadata">
                    <dt>{localize('status')}</dt>
                    <dd>
                      {current
                        ? (phases[current.phase] ?? localize('statusNotRecorded'))
                        : localize('versionOutsideCurrentHistory')}
                    </dd>
                    <dt>{localize('providerType')}</dt>
                    <dd>
                      {options?.family ??
                        (input.data ? localize('providerInfoUnavailable') : materialState(input))}
                    </dd>
                    <dt>{localize('model')}</dt>
                    <dd>
                      {modelName ??
                        (input.data ? localize('modelNameNotSaved') : materialState(input))}
                    </dd>
                    <dt>{localize('toolRequest')}</dt>
                    <dd>
                      {calls
                        ? `${calls.length}${partialOutput ? localize('trajectoryRequestDetailsPartiallySaved') : ''}`
                        : materialState(output)}
                    </dd>
                  </dl>
                  {onOpenRecord && resultId ? (
                    <Button size="xs" variant="ghost" onClick={() => onOpenRecord(resultId)}>
                      {localize('viewRequestResult')}
                    </Button>
                  ) : (
                    <p className="trajectory-material-notice">{resultNotice}</p>
                  )}
                  {onOpenRecord && systemId && (
                    <Button size="xs" variant="ghost" onClick={() => onOpenRecord(systemId)}>
                      {localize('viewRequestSystemPrompt')}
                    </Button>
                  )}
                </section>
              )}
              {(value === 'overview' || value === 'options') && (
                <section
                  className="trajectory-request-options"
                  aria-label={localize('requestOptions')}
                >
                  {value === 'overview' && <h4>{localize('options')}</h4>}
                  <Options input={input} />
                </section>
              )}
              {(value === 'overview' || value === 'usage') && (
                <section aria-label={localize('requestUsage')}>
                  {value === 'overview' && <h4>{localize('usage')}</h4>}
                  <Usage row={row} observationId={observationId} />
                </section>
              )}
              {(value === 'overview' || value === 'timing') && (
                <section>
                  {value === 'overview' && <h4>{localize('timing')}</h4>}
                  {value === 'timing' ? (
                    <RequestTiming row={row} observationId={observationId} />
                  ) : (
                    <TrajectoryExecutionTiming
                      row={row}
                      observationId={observationId}
                      kind="request"
                    />
                  )}
                </section>
              )}
            </TabsContent>
          ))}
        </ScrollArea>
      </Tabs>
    </section>
  );
}
