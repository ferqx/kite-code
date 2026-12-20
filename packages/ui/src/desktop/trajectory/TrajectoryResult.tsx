import { type ToolResultPresentation, toolResultPresentationSchema } from '@kite-ai/trajectory';
import { displayText, useTranslation } from '../i18n';

import { MessageContent } from '../MessageContent';

const metadataLabels: Record<string, string> = {
  get operation() {
    return displayText('content', 'action');
  },
  get kind() {
    return displayText('content', 'resultType');
  },
  get status() {
    return displayText('content', 'originalStatus');
  },
  get accepted() {
    return displayText('content', 'trajectoryResultAccepted');
  },
  get exitCode() {
    return displayText('content', 'exitCode');
  },
  get timedOut() {
    return displayText('content', 'timeout');
  },
  get cancelRequested() {
    return displayText('content', 'cancellationRequested');
  },
  get executionId() {
    return displayText('content', 'originalExecution');
  },
  get shellId() {
    return displayText('content', 'backgroundSession');
  },
  get terminal() {
    return displayText('content', 'confirmedFinalState');
  },
  get nextCursor() {
    return displayText('content', 'nextReadPosition');
  },
  get caughtUp() {
    return displayText('content', 'readThroughCurrent');
  },
  get path() {
    return displayText('content', 'originalPath');
  },
  get startLine() {
    return displayText('content', 'startLine');
  },
  get endLine() {
    return displayText('content', 'endLine');
  },
  get bytes() {
    return displayText('content', 'byteCount');
  },
  get title() {
    return displayText('content', 'title');
  },
  get url() {
    return displayText('content', 'url');
  },
  get characters() {
    return displayText('content', 'savedCharacters');
  },
  get contentType() {
    return displayText('content', 'contentType');
  },
  get version() {
    return displayText('content', 'originalVersion');
  },
  get runId() {
    return displayText('content', 'originalTurn');
  },
  get agentId() {
    return displayText('content', 'subagent');
  },
  get delivery() {
    return displayText('content', 'deliveryStatus');
  },
  get name() {
    return displayText('content', 'name');
  },
  get mutation() {
    return displayText('content', 'actionType');
  },
  get code() {
    return displayText('content', 'originalResultCode');
  },
  get replayed() {
    return displayText('content', 'originalReceipt');
  },
  get cwdChanged() {
    return displayText('content', 'workingDirectoryChanges');
  },
  get truncated() {
    return displayText('content', 'truncated');
  },
  get planId() {
    return displayText('content', 'originalPlan');
  },
  get sequence() {
    return displayText('content', 'snapshotIndex');
  },
  get state() {
    return displayText('content', 'pageState');
  },
};

const planStatuses: Record<string, string> = {
  get pending() {
    return displayText('content', 'pending');
  },
  get running() {
    return displayText('content', 'inProgress');
  },
  get completed() {
    return displayText('content', 'completed');
  },
  get failed() {
    return displayText('content', 'failed');
  },
  get blocked() {
    return displayText('content', 'blocked');
  },
  get compensated() {
    return displayText('content', 'compensated');
  },
  get approved() {
    return displayText('content', 'approved');
  },
  get not_approved() {
    return displayText('content', 'notApproved');
  },
  get cancelled() {
    return displayText('content', 'cancelled');
  },
  get draft() {
    return displayText('content', 'draftLabel');
  },
  get outcome_unknown() {
    return displayText('content', 'outcomeUnknown');
  },
};
function Metadata({
  value,
  labels = {},
  statusLabels,
}: {
  value: object;
  labels?: Record<string, string>;
  statusLabels?: Record<string, string>;
}) {
  const localize = useTranslation('content');

  const statuses: Record<string, string> = {
    queued: localize('queued'),
    planned: localize('planned'),
    dispatching: localize('starting'),
    running: localize('running'),
    succeeded: localize('completed'),
    failed: localize('failed'),
    cancelled: localize('stopped'),
    outcome_unknown: localize('outcomeUnknown'),
    pending: localize('awaitingDelivery'),
    consumed: localize('receivedByParent'),
    suppressed: localize('notDelivered'),
  };
  const operations: Record<string, string> = {
    read: localize('read'),
    write: localize('write'),
    edit: localize('edit'),
    execute: localize('runCommand'),
    launch: localize('startInBackground'),
    wait: localize('waitForResult'),
    stop: localize('requestStop'),
    spawn: localize('createSubagent'),
    follow_up: localize('resumeSubagent'),
    message: localize('sendMessage'),
    events: localize('observeTask'),
    list: localize('queryTask'),
    interrupt: localize('requestStop'),
    load: localize('load'),
    resource: localize('readMaterial'),
    update: localize('update'),
    review: localize('trajectoryResultReview'),
    create: localize('create'),
    remove: localize('remove'),
    open: localize('openPage'),
    snapshot: localize('readSnapshot'),
    click: localize('click'),
    fill: localize('fill'),
    scroll: localize('scroll'),
    press: localize('keyPress'),
    hover: localize('hover'),
    select: localize('trajectoryResultSelect'),
    back: localize('back'),
    forward: localize('forward'),
    reload: localize('reload'),
    close: localize('close'),
    capture: localize('screenshot'),
    image: localize('readImage'),
    view: localize('view'),
    request_human: localize('requestManualAction'),
  };
  return (
    <dl className="trajectory-metadata">
      {Object.entries(value)
        .filter(
          ([key, item]) =>
            item !== undefined &&
            typeof item !== 'object' &&
            !['executionId', 'shellId', 'nextCursor', 'runId', 'agentId', 'planId'].includes(key),
        )
        .map(([key, item]) => (
          <div className="trajectory-metadata-pair" key={key}>
            <dt>{labels[key] ?? metadataLabels[key] ?? key}</dt>
            <dd>
              {typeof item === 'boolean'
                ? item
                  ? localize('yes')
                  : localize('no')
                : key === 'operation' && typeof item === 'string'
                  ? (operations[item] ?? item)
                  : ['status', 'delivery'].includes(key) && typeof item === 'string'
                    ? ((key === 'status' ? statusLabels?.[item] : undefined) ??
                      statuses[item] ??
                      item)
                    : String(item)}
            </dd>
          </div>
        ))}
    </dl>
  );
}
function ReceiptInfo({ value }: { value: object }) {
  const localize = useTranslation('content');

  if (!Object.values(value).some((item) => item !== undefined)) return null;
  return (
    <details className="trajectory-result-receipt">
      <summary>{localize('receiptDetails')}</summary>
      <Metadata value={value} />
    </details>
  );
}
function SavedText({ text, formatted = false }: { text: string; formatted?: boolean }) {
  const localize = useTranslation('content');

  if (text === '') return <p role="status">{localize('savedTextIsEmpty')}</p>;
  return formatted ? <MessageContent text={text} streaming={false} /> : <pre>{text}</pre>;
}
function Presentation({ value }: { value: ToolResultPresentation }) {
  const localize = useTranslation('content');

  if (value.kind === 'shell')
    return (
      <>
        <Metadata
          value={{ status: value.status, exitCode: value.exitCode }}
          labels={{ status: localize('targetCommandStatus') }}
        />
        <ReceiptInfo
          value={{
            operation: value.operation,
            accepted: value.accepted,
            timedOut: value.timedOut,
            cancelRequested: value.cancelRequested,
            terminal: value.terminal,
            caughtUp: value.caughtUp,
          }}
        />
        {value.accepted && !value.terminal && (
          <p role="status">{localize('acceptanceDoesNotImplyBackgroundCompletion')}</p>
        )}
        {value.operation === 'wait' && value.timedOut && (
          <p role="status">{localize('waitTimedOutCommandNotStopped')}</p>
        )}
        {value.cancelRequested && !value.terminal && (
          <p role="status">{localize('stopRequestedCompletionUnconfirmed')}</p>
        )}
        {value.stdout && (
          <section>
            <h4>stdout</h4>
            <pre>{value.stdout}</pre>
          </section>
        )}
        {value.stderr && (
          <section>
            <h4>stderr</h4>
            <pre>{value.stderr}</pre>
          </section>
        )}
        {value.output
          ?.filter(
            (item) =>
              item.stream === 'gap' ||
              item.content.length > 0 ||
              (item.droppedBytes !== undefined && item.droppedBytes !== '0'),
          )
          .filter(
            (item, index, items) =>
              items.findIndex(
                (other) =>
                  other.sequence === item.sequence &&
                  other.throughSequence === item.throughSequence &&
                  other.stream === item.stream &&
                  other.content === item.content &&
                  other.droppedBytes === item.droppedBytes,
              ) === index,
          )
          .map((item, index) => (
            <section key={`${item.sequence}:${item.stream}:${index}`}>
              <h4>
                {item.stream} · #{item.sequence}–{item.throughSequence}
              </h4>
              {item.stream === 'gap' ? (
                <>
                  <p role="status">
                    {localize('missingOutputDropped')}{' '}
                    {item.droppedBytes ?? localize('notRecorded')} {localize('bytes')}
                  </p>
                  {item.content.length > 0 && <pre>{item.content}</pre>}
                </>
              ) : (
                <>
                  {item.content.length > 0 && <pre>{item.content}</pre>}
                  {item.droppedBytes !== undefined && item.droppedBytes !== '0' && (
                    <p role="status">
                      {localize('partialOutputDropped')} {item.droppedBytes} {localize('bytes')}
                    </p>
                  )}
                </>
              )}
            </section>
          ))}
        {(value.stdout !== undefined || value.stderr !== undefined || value.output !== undefined) &&
          !value.stdout &&
          !value.stderr &&
          !value.output?.some(
            (item) =>
              item.stream === 'gap' ||
              item.content.length > 0 ||
              (item.droppedBytes !== undefined && item.droppedBytes !== '0'),
          ) && (
            <p role="status">
              {value.stdout !== undefined ||
              value.stderr !== undefined ||
              value.output !== undefined
                ? localize('savedCommandOutputEmpty')
                : localize('receiptExcludesCommandOutput')}
            </p>
          )}
        {value.truncated && <p role="status">{localize('originalOutputTruncated')}</p>}
        {value.droppedBytes !== undefined && (
          <p>
            {localize('bytesDropped')}
            {value.droppedBytes}
          </p>
        )}
      </>
    );
  if (value.kind === 'file')
    return (
      <>
        <Metadata
          value={{
            operation: value.operation,
            path: value.path,
            startLine: value.startLine,
            endLine: value.endLine,
            bytes: value.bytes,
          }}
        />
        {value.text !== undefined && <SavedText text={value.text} />}
        {value.truncated && <p role="status">{localize('onlyTheOriginalReadRangeOrTruncated')}</p>}
      </>
    );
  if (value.kind === 'browser')
    return (
      <>
        <Metadata
          value={{
            title: value.title,
            url: value.url,
            state: value.state,
          }}
        />
        <ReceiptInfo value={{ operation: value.operation, sequence: value.sequence }} />
        {value.text !== undefined && <SavedText text={value.text} />}
        {value.elements !== undefined ? (
          value.elements.length ? (
            <ul>
              {value.elements.map((element, index) => (
                <li key={`${element.role}:${index}`}>
                  {element.role} · {element.name ?? localize('untitled')}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{localize('noPageElementsListed')}</p>
          )
        ) : value.operation === 'snapshot' ? (
          <p role="status">{localize('pageElementsNotSaved')}</p>
        ) : null}
      </>
    );
  if (value.kind === 'web')
    return (
      <>
        <Metadata value={{ title: value.title, url: value.url }} />
        <ReceiptInfo
          value={{
            contentType: value.contentType,
            characters: value.characters,
            truncated: value.truncated,
          }}
        />
        {value.truncated && <p role="status">{localize('pageTextTruncated')}</p>}
      </>
    );
  if (value.kind === 'task')
    return (
      <>
        <Metadata
          value={{ accepted: value.accepted, status: value.status, delivery: value.delivery }}
          labels={{
            accepted: localize('deliveryAcceptance'),
            status: localize('subtaskStatus'),
            delivery: localize('resultDelivery'),
          }}
        />
        <ReceiptInfo value={{ operation: value.operation }} />
        {value.accepted && (
          <p role="status">{localize('deliveryAcceptedNotTheFinalSubtaskResult')}</p>
        )}
      </>
    );
  if (value.kind === 'worktree')
    return (
      <>
        <Metadata
          value={{
            path: value.path,
            mutation: value.mutation,
            cwdChanged: value.cwdChanged,
            code: value.code,
          }}
          labels={{ path: localize('worktreePath') }}
        />
        <ReceiptInfo value={{ operation: value.operation, replayed: value.replayed }} />
      </>
    );
  if (value.kind === 'plan' || value.kind === 'skill')
    return (
      <>
        <Metadata
          value={
            value.kind === 'plan'
              ? { title: value.title, status: value.status }
              : { name: value.name }
          }
          labels={{ status: localize('planStatus') }}
          statusLabels={value.kind === 'plan' ? planStatuses : undefined}
        />
        <ReceiptInfo value={{ operation: value.operation, version: value.version }} />
        {value.text !== undefined && <SavedText text={value.text} formatted />}
        {value.kind === 'plan' &&
          (value.steps !== undefined ? (
            value.steps.length ? (
              <ol className="trajectory-plan-steps">
                {value.steps.map((step) => (
                  <li key={step.id}>
                    <span>{step.title}</span>
                    {step.status !== undefined && (
                      <small>{planStatuses[step.status] ?? step.status}</small>
                    )}
                    <span className="sr-only">{step.id}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p role="status">{localize('savedStepsAreEmpty')}</p>
            )
          ) : (
            <p role="status">{localize('planStepsNotSaved')}</p>
          ))}
      </>
    );
  if (value.kind === 'question')
    return (
      <>
        <h4>{value.title ?? localize('savedQA')}</h4>
        {value.answers !== undefined ? (
          value.answers.length ? (
            value.answers.map((item, index) => (
              <section key={index}>
                <h4>{item.question}</h4>
                {item.answer === '' ? (
                  <p>{localize('savedAnswerIsEmpty')}</p>
                ) : (
                  <p>{item.answer}</p>
                )}
              </section>
            ))
          ) : (
            <p role="status">{localize('savedAnswerListEmpty')}</p>
          )
        ) : (
          <p role="status">{localize('noAnswersSaved')}</p>
        )}
      </>
    );
  if (value.kind === 'mcp')
    return (
      <>
        <p>{value.isError ? localize('toolReturnedError') : localize('toolReturned')}</p>
        {value.text.map((text, index) => (
          <SavedText key={index} text={text} />
        ))}
        {value.structuredContent !== undefined && (
          <section aria-label={localize('structuredResult')}>
            <h4>{localize('structuredResult')}</h4>
            <pre className="trajectory-json">
              {JSON.stringify(value.structuredContent, null, 2)}
            </pre>
          </section>
        )}
      </>
    );
  return <Metadata value={value} />;
}
function containsExactText(value: ToolResultPresentation | undefined, text: string): boolean {
  if (!value) return false;
  switch (value.kind) {
    case 'shell':
      return (
        value.stdout === text ||
        value.stderr === text ||
        value.output?.some((item) => item.content === text) === true
      );
    case 'file':
    case 'browser':
    case 'plan':
    case 'skill':
      return value.text === text;
    case 'mcp':
      return value.text.includes(text);
    case 'question':
      return value.answers?.some((item) => item.answer === text) === true;
    default:
      return false;
  }
}
/** Only owner-sealed public display data; no live ToolActivity actions or current file reads. */
export function TrajectoryResult({ data, fallback }: { data: unknown; fallback?: string }) {
  const localize = useTranslation('content');

  const body =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  const presentation = toolResultPresentationSchema.safeParse(body?.presentation);
  const value = presentation.success ? presentation.data : undefined;
  const containsBody =
    value &&
    ((value.kind === 'shell' &&
      (value.stdout !== undefined ||
        value.stderr !== undefined ||
        Boolean(value.output?.length))) ||
      (value.kind === 'file' && value.text !== undefined) ||
      (value.kind === 'browser' && value.text !== undefined) ||
      ((value.kind === 'plan' || value.kind === 'skill') && value.text !== undefined) ||
      (value.kind === 'plan' && Boolean(value.steps?.length)) ||
      (value.kind === 'mcp' && (value.text.length > 0 || value.structuredContent !== undefined)) ||
      (value.kind === 'question' && Boolean(value.answers?.length)));
  const exceptionalContent =
    ['failed', 'cancelled', 'outcome_unknown'].includes(String(body?.outcome)) &&
    typeof body?.content === 'string' &&
    (!containsBody || body.content.length > 0) &&
    !containsExactText(value, body.content);
  const shellOutput =
    value?.kind === 'shell' &&
    ['execute', 'read'].includes(value.operation) &&
    value.status !== undefined &&
    !containsBody &&
    typeof body?.content === 'string' &&
    (body.outputFormat === 'model-preview' || !body.content.startsWith('{'));
  return (
    <div className="trajectory-tool-result">
      {typeof body?.outcome === 'string' && (!value || body.outcome !== 'succeeded') && (
        <p className="trajectory-material-notice">
          {value?.kind === 'shell' || value?.kind === 'task'
            ? localize('toolReceipt')
            : localize('executionResult')}
          {(
            {
              succeeded:
                value?.kind === 'shell' || value?.kind === 'task'
                  ? localize('returned')
                  : localize('completed'),
              failed: localize('failed'),
              cancelled: localize('cancelled'),
              outcome_unknown: localize('outcomeUnknown'),
            } as Record<string, string>
          )[body.outcome] ?? body.outcome}
        </p>
      )}
      {presentation.success && <Presentation value={presentation.data} />}
      {shellOutput &&
        (body.content ? (
          <pre>{body.content as string}</pre>
        ) : (
          <p role="status">{localize('savedCommandOutputEmpty')}</p>
        ))}
      {!shellOutput &&
        (exceptionalContent || !containsBody) &&
        (typeof body?.content === 'string' ? (
          value && value.kind !== 'web' && !exceptionalContent ? (
            <details className="trajectory-result-receipt">
              <summary>{localize('toolResponse')}</summary>
              <SavedText text={body.content} formatted />
            </details>
          ) : (
            <SavedText text={body.content} formatted />
          )
        ) : fallback !== undefined ? (
          <SavedText text={fallback} formatted />
        ) : (
          !presentation.success && (
            <pre className="trajectory-json">{JSON.stringify(data, null, 2)}</pre>
          )
        ))}
    </div>
  );
}

/** A retained command checkpoint is a preview, never a reconstruction of current stdout. */
export function TrajectoryJobOutput({ data, fallback }: { data: unknown; fallback?: string }) {
  const localize = useTranslation('content');

  const body =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  if (body?.contentMode !== 'retained_preview' || !Array.isArray(body.items))
    return <pre>{fallback ?? JSON.stringify(data, null, 2)}</pre>;
  const streams: Record<string, string> = {
    stdout: localize('standardOutput'),
    stderr: localize('standardError'),
    progress: localize('executionOutput'),
  };
  const seen = new Set<string>();
  const items = body.items.flatMap((value) => {
    const item =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
    if (!item || typeof item.content !== 'string') return [];
    const key = JSON.stringify([
      item.seq,
      item.throughSeq,
      item.stream,
      item.content,
      item.droppedBytes,
    ]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [item];
  });
  const gaps = Array.isArray(body.gaps) ? body.gaps : [];
  const visibleItems = items.filter(
    (item) =>
      item.stream === 'gap' ||
      String(item.content).length > 0 ||
      (typeof item.droppedBytes === 'string' && item.droppedBytes !== '0'),
  );
  return (
    <section aria-label={localize('originalCommandOutput')}>
      <section aria-label={localize('savedCommandText')}>
        {visibleItems.length ? (
          visibleItems.map((item, index) => (
            <section key={index}>
              <h4>
                {streams[String(item.stream)] ??
                  (item.stream === 'gap' ? localize('outputGap') : localize('output'))}{' '}
                · #{String(item.seq)}
                {item.throughSeq !== undefined && item.throughSeq !== item.seq
                  ? `–${String(item.throughSeq)}`
                  : ''}
              </h4>
              {item.stream === 'gap' ? (
                <>
                  <p role="status">
                    {localize('missingOutputDropped')}{' '}
                    {typeof item.droppedBytes === 'string'
                      ? item.droppedBytes
                      : localize('notRecorded')}{' '}
                    {localize('bytes')}
                  </p>
                  {String(item.content).length > 0 && <pre>{String(item.content)}</pre>}
                </>
              ) : (
                <>
                  {String(item.content).length > 0 && <pre>{String(item.content)}</pre>}
                  {typeof item.droppedBytes === 'string' && item.droppedBytes !== '0' && (
                    <p role="status">
                      {localize('partialOutputDropped')} {item.droppedBytes} {localize('bytes')}
                    </p>
                  )}
                </>
              )}
            </section>
          ))
        ) : (
          <p role="status">
            {body.items.length && !items.length
              ? localize('unknownOutputRecordFormat')
              : items.length
                ? localize('archivedCheckpointOutputEmpty')
                : localize('noOutputTextAtCheckpoint')}
          </p>
        )}
      </section>
      {gaps.length > 0 && (
        <section aria-label={localize('recordedOutputGap')}>
          <h4>{localize('outputGap')}</h4>
          <ul>
            {gaps.map((value, index) => {
              const gap =
                value && typeof value === 'object' && !Array.isArray(value)
                  ? (value as Record<string, unknown>)
                  : undefined;
              return (
                <li key={index}>
                  {gap &&
                  typeof gap.stream === 'string' &&
                  typeof gap.fromSeq === 'string' &&
                  typeof gap.throughSeq === 'string' &&
                  typeof gap.droppedBytes === 'string' ? (
                    <p role="status">
                      {streams[gap.stream] ?? gap.stream} · #{gap.fromSeq}–{gap.throughSeq}{' '}
                      {localize('dropped')} {gap.droppedBytes} {localize('bytes')}
                    </p>
                  ) : (
                    <pre>{JSON.stringify(value, null, 2)}</pre>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}

export function TrajectoryFileChange({ data }: { data: unknown }) {
  const localize = useTranslation('content');

  const value =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  if (
    !value ||
    typeof value.text !== 'string' ||
    !['line_diff', 'file_content'].includes(String(value.format))
  )
    return <pre className="trajectory-json">{JSON.stringify(data, null, 2)}</pre>;
  return (
    <section className="trajectory-file-change">
      <h4>{typeof value.path === 'string' ? value.path : localize('originalChanges')}</h4>
      <p>
        {value.format === 'line_diff'
          ? localize('savedOriginalDiff')
          : localize('savedOriginalFile')}
      </p>
      <pre>
        {value.text.split('\n').map((line, index) => (
          <span
            key={index}
            className={
              value.format === 'line_diff'
                ? line.startsWith('+')
                  ? 'trajectory-diff-added'
                  : line.startsWith('-')
                    ? 'trajectory-diff-removed'
                    : undefined
                : undefined
            }
          >
            {line}
            {'\n'}
          </span>
        ))}
      </pre>
      {value.truncated === true && (
        <p role="status">{localize('diffTruncatedUnsavedContentUnrecoverable')}</p>
      )}
    </section>
  );
}
