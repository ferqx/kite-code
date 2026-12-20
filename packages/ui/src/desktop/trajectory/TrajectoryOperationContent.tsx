import { parseDecimal64 } from '@kite-ai/trajectory';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../components/ui/accordion';
import { useTranslation } from '../i18n';

import { MessageContent } from '../MessageContent';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const sequence = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    parseDecimal64(value);
    return value;
  } catch {
    return undefined;
  }
};

/** A readable view of the original delegated prompt, never a reconstructed child task. */
export function TrajectoryDelegation({ data }: { data: unknown }) {
  const localize = useTranslation('content');

  const input = record(data);
  if (typeof input?.prompt !== 'string') return null;
  return (
    <Accordion type="multiple" defaultValue={['task']} className="trajectory-content-accordion">
      <AccordionItem value="task">
        <AccordionTrigger>{localize('delegatedTask')}</AccordionTrigger>
        <AccordionContent>
          <dl className="trajectory-metadata">
            {typeof input.taskName === 'string' && (
              <>
                <dt>{localize('taskName')}</dt>
                <dd>{input.taskName}</dd>
              </>
            )}
            {typeof input.preset === 'string' && (
              <>
                <dt>{localize('presetRole')}</dt>
                <dd>{input.preset}</dd>
              </>
            )}
          </dl>
          {input.prompt.length ? (
            <MessageContent text={input.prompt} streaming={false} />
          ) : (
            <p>{localize('savedDelegationIsEmpty')}</p>
          )}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

/** Sequence numbers belong to the saved message selection, not trajectory event cursors. */
export function TrajectoryContextSelection({ data }: { data: unknown }) {
  const localize = useTranslation('content');

  const body = record(data),
    selection = record(body?.selection),
    compression = record(body?.compression);
  const covered = sequence(compression?.coveredThroughSeq),
    published = sequence(compression?.publishedSeq);
  const boundary = sequence(selection?.boundarySeq),
    tail = sequence(selection?.tailFromSeq);
  const ranges = Array.isArray(selection?.ranges) ? selection.ranges : [];
  const savedRanges = ranges.flatMap((value) => {
    const range = record(value),
      after = sequence(range?.afterSeq),
      through = sequence(range?.throughSeq);
    return after !== undefined && through !== undefined && BigInt(after) <= BigInt(through)
      ? [{ after, through }]
      : [];
  });
  return (
    <Accordion
      type="multiple"
      defaultValue={['selection']}
      className="trajectory-content-accordion"
    >
      <AccordionItem value="selection">
        <AccordionTrigger>
          {covered !== undefined || published !== undefined
            ? localize('coverageAndPublication')
            : localize('retainedMessagesAfterCompaction')}
        </AccordionTrigger>
        <AccordionContent>
          {covered !== undefined || published !== undefined ? (
            <dl className="trajectory-metadata">
              {covered !== undefined && (
                <>
                  <dt>{localize('coverageUpperBound')}</dt>
                  <dd>
                    {localize('messageContextIndex')} {covered}
                  </dd>
                </>
              )}
              {published !== undefined && (
                <>
                  <dt>{localize('summaryPublication')}</dt>
                  <dd>
                    {published === '0'
                      ? localize('notPublished')
                      : localize('trajectoryOperationContentMessageContextIndex', {
                          0: String(published),
                        })}
                  </dd>
                </>
              )}
            </dl>
          ) : null}
          {boundary !== undefined || tail !== undefined || savedRanges.length ? (
            <>
              <dl className="trajectory-metadata">
                {boundary !== undefined && (
                  <>
                    <dt>{localize('compactionBoundaryMessage')}</dt>
                    <dd>
                      {localize('messageIndex')} {boundary}
                    </dd>
                  </>
                )}
                {tail !== undefined && (
                  <>
                    <dt>{localize('retainedTail')}</dt>
                    <dd>
                      {localize('fromMessage')} {tail} {localize('start')}
                    </dd>
                  </>
                )}
              </dl>
              {savedRanges.length > 0 && (
                <ul>
                  {savedRanges.map((range, index) => (
                    <li key={index}>
                      {localize('messageIndexAbove')} {range.after}
                      {localize('through')} {range.through}
                      {localize('inclusive')}
                    </li>
                  ))}
                </ul>
              )}
              {savedRanges.length !== ranges.length && (
                <p role="status">{localize('someMessageRangesUnrecognized')}</p>
              )}
            </>
          ) : covered === undefined && published === undefined ? (
            <p>{localize('noRecognizedRangeSeeSavedSummary')}</p>
          ) : null}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
