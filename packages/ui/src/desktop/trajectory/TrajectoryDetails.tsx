import { ArrowRight01Icon, Search01Icon, Wrench01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  parseDecimal64,
  type TrajectoryDisplay,
  type TrajectoryEvent,
  type TrajectoryEvidenceRef,
} from '@kite-ai/trajectory';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../components/ui/accordion';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../components/ui/code-block';
import { Input } from '../components/ui/input';
import { ScrollArea } from '../components/ui/scroll-area';
import { Spinner } from '../components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { currentLanguage, displayText, useTranslation } from '../i18n';
import { MessageContent } from '../MessageContent';
import { highlightMarkdownCode } from '../markdown-highlight';
import { Button } from '../ui';
import { TrajectoryExecutionTiming, TrajectoryRequestMetrics } from './DetailMetrics';
import { ExecutionDiagnostic } from './ExecutionDiagnostic';
import { manualApprovalStatus } from './operations';
import { TrajectoryAttachments, TrajectoryMessageImages } from './TrajectoryAttachments';
import {
  type TrajectoryDetailDisclosure,
  TrajectoryDetailHeading,
} from './TrajectoryDetailHeading';
import { TrajectoryInteraction } from './TrajectoryInteraction';
import { TrajectoryContextSelection, TrajectoryDelegation } from './TrajectoryOperationContent';
import type { TrajectoryEvidenceView, TrajectoryMaterialTarget } from './TrajectoryPanel';
import { TrajectoryFileChange, TrajectoryJobOutput, TrajectoryResult } from './TrajectoryResult';
import type { TrajectoryTreeNode } from './tree';
import type { TrajectoryDetailTab } from './view-state';
import type { WorkbenchRow } from './workbench';
import {
  trajectoryCompressionMetadata,
  trajectoryDetailTabs,
  trajectoryMaterialTargets,
  trajectoryModelRequestGroups,
  trajectoryRequestUserMessages,
  trajectorySelectedMember,
  trajectorySelectedObservation,
} from './workbench-details';

export const trajectoryPhaseLabels: Record<string, string> = {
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
/** Display labels use only verified lightweight metadata; no body summaries are inferred. */
export function trajectoryTypeBadge(row: WorkbenchRow): { label: string; tone: string } {
  if (row.virtualPart)
    return {
      label: {
        system: displayText('content', 'system'),
        input: displayText('content', 'input'),
        thinking: displayText('content', 'reasoning'),
        reply: displayText('content', 'output'),
      }[row.virtualPart.kind],
      tone: { system: 'neutral', input: 'user', thinking: 'model', reply: 'assistant' }[
        row.virtualPart.kind
      ],
    };
  if (row.category === 'compression')
    return {
      label:
        row.kind === 'model'
          ? displayText('content', 'autoCompaction')
          : displayText('content', 'compaction'),
      tone: 'compression',
    };
  if (row.category === 'approval')
    return { label: displayText('content', 'approval'), tone: 'approval' };
  if (row.kind === 'message')
    return row.step?.messageRole === 'user'
      ? { label: displayText('content', 'user'), tone: 'user' }
      : row.step?.messageRole === 'assistant'
        ? { label: displayText('content', 'assistant'), tone: 'assistant' }
        : { label: displayText('content', 'message'), tone: 'user' };
  if (row.kind === 'model') return { label: displayText('content', 'decision'), tone: 'model' };
  if (row.kind === 'run' && row.turnPromptId) return { label: 'Turn', tone: 'model' };
  if (row.operation?.type === 'shell') return { label: 'Shell', tone: 'tool' };
  if (row.operation?.type === 'child')
    return { label: displayText('content', 'subagent'), tone: 'tool' };
  if (row.kind === 'tool') return { label: displayText('content', 'tool'), tone: 'tool' };
  if (row.kind === 'job' || row.kind === 'child')
    return { label: displayText('content', 'subtask'), tone: 'tool' };
  return {
    label:
      (
        {
          session: displayText('content', 'trajectoryDetailsChat'),
          run: displayText('content', 'turn'),
          interaction: displayText('content', 'interaction'),
          context: displayText('content', 'context'),
          recovery: displayText('content', 'recovery'),
          artifact: displayText('content', 'artifact'),
          verification: displayText('content', 'verification'),
          command: displayText('content', 'command'),
          unknown: displayText('content', 'record'),
        } as Record<string, string>
      )[row.kind] ?? displayText('content', 'record'),
    tone: 'neutral',
  };
}
const tabLabels: Record<Exclude<TrajectoryDetailTab, 'raw'>, string> = {
  get overview() {
    return displayText('content', 'overview');
  },
  get preview() {
    return displayText('content', 'preview');
  },
  get parameters() {
    return displayText('content', 'parameters');
  },
  get result() {
    return displayText('content', 'result');
  },
  get system_prompt() {
    return displayText('content', 'systemPrompt');
  },
  get tools() {
    return displayText('content', 'tool');
  },
  get content() {
    return displayText('content', 'content');
  },
  get thinking() {
    return displayText('content', 'reasoning');
  },
  get request_info() {
    return displayText('content', 'requestInfo');
  },
};
function readableDuration(milliseconds: number): string {
  return milliseconds < 1000
    ? displayText('content', 'ms', { 0: String(Math.round(milliseconds)) })
    : displayText('content', 's', { 0: String(Number((milliseconds / 1000).toFixed(2))) });
}
const materialLabels: Record<string, string> = {
  get model_input() {
    return displayText('content', 'savedRequest');
  },
  get model_output() {
    return displayText('content', 'publicOutput');
  },
  get tool_input() {
    return displayText('content', 'executionRequestJSON');
  },
  get tool_result() {
    return displayText('content', 'toolResult');
  },
  get job_output() {
    return displayText('content', 'backgroundOutput');
  },
  get message() {
    return displayText('content', 'messageBody');
  },
  get context() {
    return displayText('content', 'contextAndRetention');
  },
  get interaction() {
    return displayText('content', 'originalRequestAndDecision');
  },
  get artifact() {
    return displayText('content', 'originalArtifact');
  },
  get file_change() {
    return displayText('content', 'originalChanges');
  },
  get verification() {
    return displayText('content', 'originalFindings');
  },
};
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function json(value: unknown) {
  return JSON.stringify(value, null, 2);
}
function savedModelName(data: unknown): string | undefined {
  const adapter = record(record(record(data)?.metadata)?.adapter);
  const provider = record(adapter?.provider);
  return adapter?.availability === 'available' &&
    provider?.availability === 'available' &&
    typeof provider.modelId === 'string'
    ? provider.modelId || undefined
    : undefined;
}
function ThoughtPreview({ text }: { text: string }) {
  const localize = useTranslation('content');

  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const long = text.length > 1000 || text.split('\n').length > 12;
  return (
    <div className="trajectory-thought-preview" data-expanded={!long || expanded}>
      <div id={id} className="trajectory-thought-body">
        <MessageContent text={text} streaming={false} />
      </div>
      {long && (
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? localize('hideReasoning') : localize('showAllReasoning')}
        </Button>
      )}
    </div>
  );
}
function TrajectoryJson({ text, title = 'JSON' }: { text: string; title?: string }) {
  const localize = useTranslation('content');

  const [expanded, setExpanded] = useState(true);
  const highlighted = useMemo(() => highlightMarkdownCode(text, 'json'), [text]);
  return (
    <CodeBlock size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <Button
            size="xs"
            variant="ghost"
            aria-label={expanded ? localize('collapseJSON') : localize('expandJSON')}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? localize('collapse') : localize('expand')}
          </Button>
          <CodeBlockCopyButton value={text} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {expanded && (
        <CodeBlockContent
          wrap
          codeClassName="language-json"
          aria-label={localize('originalPublicJSON')}
        >
          {highlighted}
        </CodeBlockContent>
      )}
    </CodeBlock>
  );
}

function ModelRequestPreview({
  data,
  fallback,
  approvalCheck = false,
}: {
  data: unknown;
  fallback?: string;
  approvalCheck?: boolean;
}) {
  const localize = useTranslation('content');

  const groups = trajectoryModelRequestGroups(data);
  if (!groups)
    return fallback !== undefined ? (
      <pre>{fallback}</pre>
    ) : (
      <TrajectoryJson text={json(data) ?? ''} />
    );
  const modelName = savedModelName(data);
  const message = (value: Record<string, unknown>, index: number) => (
    <section key={index}>
      <h4>
        {approvalCheck && value.role === 'user'
          ? localize('reviewContent')
          : ((
              {
                system: localize('systemInstructions'),
                user: localize('userContext'),
                assistant: 'Agent',
                tool: localize('toolResults'),
              } as Record<string, string>
            )[String(value.role)] ?? String(value.role))}{' '}
        · {index + 1}
      </h4>
      {typeof value.content === 'string' ? (
        <MessageContent text={value.content} streaming={false} />
      ) : (
        <TrajectoryJson title={localize('originalMessage')} text={json(value.content) ?? 'null'} />
      )}
      {Array.isArray(value.toolCalls) && value.toolCalls.length > 0 && (
        <details>
          <summary>{localize('toolRequestCount', { count: value.toolCalls.length })}</summary>
          <TrajectoryJson title={localize('savedToolRequests')} text={json(value.toolCalls)} />
        </details>
      )}
      <TrajectoryMessageImages images={value.images} />
    </section>
  );
  if (approvalCheck)
    return (
      <section aria-label={localize('approvalReviewRequest')}>
        {groups.messages.map(message)}
        {groups.system.length > 0 && (
          <details>
            <summary>
              {localize('traceEntryCount', {
                label: localize('reviewRules'),
                count: groups.system.length,
              })}
            </summary>
            {groups.system.map(message)}
          </details>
        )}
        {groups.tools.length > 0 && (
          <details>
            <summary>
              {localize('traceToolCount', {
                label: localize('reviewTools'),
                count: groups.tools.length,
              })}
            </summary>
            <TrajectoryJson title={localize('reviewToolCatalog')} text={json(groups.tools)} />
          </details>
        )}
      </section>
    );
  return (
    <section aria-label={localize('requestPreparation')}>
      <p>
        {localize('requestedModel')}
        {modelName || localize('modelNameMissing')}
      </p>
      <details open>
        <summary>
          {localize('traceEntryCount', {
            label: localize('systemPromptAndInstructions'),
            count: groups.system.length,
          })}
        </summary>
        {groups.system.length ? (
          groups.system.map(message)
        ) : (
          <p>{localize('noSeparateSystemInstructionMessage')}</p>
        )}
      </details>
      <details>
        <summary>
          {localize('traceEntryCount', {
            label: localize('chatsAndToolResults'),
            count: groups.messages.length,
          })}
        </summary>
        {groups.messages.map(message)}
      </details>
      <details>
        <summary>
          {localize('traceToolCount', {
            label: localize('availableTools'),
            count: groups.tools.length,
          })}
        </summary>
        <TrajectoryJson title={localize('originalToolCatalog')} text={json(groups.tools)} />
      </details>
    </section>
  );
}
function ModelOutputPreview({
  data,
  fallback,
  approvalCheck = false,
}: {
  data: unknown;
  fallback?: string;
  approvalCheck?: boolean;
}) {
  const localize = useTranslation('content');

  const output = record(data);
  const reasoning = typeof output?.reasoning === 'string' ? output.reasoning : '';
  const content = typeof output?.content === 'string' ? output.content : (fallback ?? '');
  const toolCalls = Array.isArray(output?.toolCalls) ? output.toolCalls : [];
  if (approvalCheck && toolCalls.length === 0)
    return (
      <section aria-label={localize('approvalReviewResult')}>
        {content ? (
          <MessageContent text={content} streaming={false} />
        ) : (
          <p>{localize('reviewTextNotSaved')}</p>
        )}
        {reasoning && (
          <details>
            <summary>{localize('savedReviewReasoning')}</summary>
            <MessageContent text={reasoning} streaming={false} />
          </details>
        )}
      </section>
    );
  return (
    <section aria-label={localize('agentOutput')}>
      <section aria-label={localize('agentReasoning')}>
        <h4>{localize('reasoning')}</h4>
        {reasoning ? (
          <ThoughtPreview text={reasoning} />
        ) : (
          <p>{localize('noDisplayableReasoningSaved')}</p>
        )}
      </section>
      {toolCalls.length > 0 && (
        <section aria-label={localize('toolCallsMade')}>
          <h4>
            {localize('trajectoryDetailsToolCallsMade')} {toolCalls.length}
          </h4>
          {toolCalls.map((value, index) => {
            const call = record(value);
            return typeof call?.name === 'string' && typeof call.arguments === 'string' ? (
              <section key={index}>
                <h4>{call.name}</h4>
                <pre>{call.arguments}</pre>
              </section>
            ) : null;
          })}
        </section>
      )}
      <section aria-label={localize('currentAgentOutput')}>
        <h4>{toolCalls.length ? localize('agentNotes') : localize('currentOutput')}</h4>
        {content ? (
          <MessageContent text={content} streaming={false} />
        ) : (
          <p>{localize('replyTextNotSaved')}</p>
        )}
      </section>
    </section>
  );
}
function RequestToolsPreview({ data }: { data: unknown }) {
  const localize = useTranslation('content');

  const [query, setQuery] = useState('');
  const groups = trajectoryModelRequestGroups(data);
  if (!groups) return <p role="status">{localize('noRecognizedToolCatalog')}</p>;
  const search = query.trim().toLocaleLowerCase();
  const matches = groups.tools.map((value) => {
    const tool = record(value);
    return (
      !search ||
      [tool?.id, tool?.description].some(
        (text) => typeof text === 'string' && text.toLocaleLowerCase().includes(search),
      )
    );
  });
  const matchedCount = matches.filter(Boolean).length;
  return (
    <section className="trajectory-request-tools" aria-label={localize('requestToolCatalog')}>
      <header className="trajectory-request-tools-header">
        <span aria-live="polite" aria-atomic="true">
          {search ? `${matchedCount} / ${groups.tools.length}` : groups.tools.length}{' '}
          {localize('tools')}
        </span>
      </header>
      {groups.tools.length > 0 ? (
        <>
          <div className="trajectory-request-tools-search">
            <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
            <Input
              type="search"
              aria-label={localize('searchToolNamesOrDescriptions')}
              placeholder={localize('searchToolNamesOrDescriptions')}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <ul className="trajectory-request-tools-list" aria-label={localize('toolDefinition')}>
            {groups.tools.map((value, index) => {
              const tool = record(value);
              return (
                <li key={index} hidden={!matches[index]}>
                  {typeof tool?.id === 'string' ? (
                    <RequestTool tool={tool} />
                  ) : (
                    <p>{localize('unknownToolDefinitionFormat')}</p>
                  )}
                </li>
              );
            })}
          </ul>
          {matchedCount === 0 && <p role="status">{localize('noMatchingTools')}</p>}
        </>
      ) : (
        <p>{localize('noToolDefinitions')}</p>
      )}
    </section>
  );
}
function RequestTool({ tool }: { tool: Record<string, unknown> }) {
  const localize = useTranslation('content');

  const [expanded, setExpanded] = useState(false);
  const description = typeof tool.description === 'string' ? tool.description : '';
  const summary = description.slice(0, 320).replace(/\s+/gu, ' ').trim();
  return (
    <details
      className="trajectory-request-tool"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <HugeiconsIcon
          className="trajectory-request-tool-chevron"
          icon={ArrowRight01Icon}
          aria-hidden="true"
        />
        <HugeiconsIcon
          className="trajectory-request-tool-icon"
          icon={Wrench01Icon}
          aria-hidden="true"
        />
        <span className="trajectory-request-tool-copy">
          <span className="trajectory-request-tool-name" title={String(tool.id)}>
            {String(tool.id)}
          </span>
          {!expanded && (
            <span className="trajectory-request-tool-description">
              {summary || localize('noSavedDescription')}
            </span>
          )}
        </span>
      </summary>
      {expanded && (
        <div className="trajectory-request-tool-body">
          <h4>{localize('toolDescription')}</h4>
          {description ? (
            <MessageContent text={description} streaming={false} />
          ) : (
            <p>{localize('noSavedDescription')}</p>
          )}
          {record(tool.inputSchema) ? (
            <TrajectoryJson title={localize('parameterSchema')} text={json(tool.inputSchema)} />
          ) : (
            <p>{localize('noRecognizedParameterSchema')}</p>
          )}
        </div>
      )}
    </details>
  );
}
function VirtualPartPreview({
  kind,
  data,
  tab,
  event,
  reference,
  complete,
}: {
  kind: NonNullable<WorkbenchRow['virtualPart']>['kind'];
  data: unknown;
  tab: TrajectoryDetailTab;
  event?: TrajectoryEvent;
  reference?: TrajectoryEvidenceRef;
  complete: boolean;
}) {
  const localize = useTranslation('content');

  if (tab === 'tools') return <RequestToolsPreview data={data} />;
  if (kind === 'system' || kind === 'input') {
    const groups = trajectoryModelRequestGroups(data);
    if (!groups) return <p role="status">{localize('unknownRequestFormatStageUnavailable')}</p>;
    const messageBody = (message: Record<string, unknown>) => (
      <>
        {typeof message.content === 'string' ? (
          /\S/u.test(message.content) ? (
            <MessageContent text={message.content} streaming={false} />
          ) : kind === 'system' ? (
            <p>{localize('emptyMessage')}</p>
          ) : null
        ) : (
          <p role="status">{localize('unknownMessageFormat')}</p>
        )}
        <TrajectoryMessageImages images={message.images} />
        {kind === 'input' && Array.isArray(message.toolCalls) && message.toolCalls.length > 0 && (
          <p>
            {localize('thisMessageContains')} {message.toolCalls.length}{' '}
            {localize('trajectoryDetailsSavedToolRequests')}
          </p>
        )}
      </>
    );
    if (kind === 'system')
      return groups.system.length ? (
        <div className="space-y-3">
          {groups.system.map((message, index) => (
            <div key={index}>{messageBody(message)}</div>
          ))}
        </div>
      ) : (
        <p>{localize('noSystemPrompt')}</p>
      );
    const messages = [...trajectoryRequestUserMessages(data, { event, complete })];
    return (
      <section aria-label={localize('requestContext')}>
        {messages.length ? (
          <Accordion
            type="multiple"
            defaultValue={['message-0']}
            className="trajectory-content-accordion"
          >
            {messages.map((message, index) => (
              <AccordionItem key={index} value={`message-${index}`}>
                <AccordionTrigger>
                  {localize('trajectoryDetailsUserContext')} {index + 1}
                </AccordionTrigger>
                <AccordionContent>{messageBody(message)}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        ) : (
          <p>{localize('noUserContextMessages')}</p>
        )}
      </section>
    );
  }
  const output = record(data);
  const text = kind === 'thinking' ? output?.reasoning : output?.content;
  const generating = event && ['planned', 'dispatching', 'running'].includes(event.phase);
  const prefix =
    output?.complete === false ||
    reference?.availability === 'partial' ||
    reference?.availability === 'truncated';
  return (
    <section
      aria-label={kind === 'thinking' ? localize('agentReasoning') : localize('currentAgentOutput')}
    >
      {kind === 'reply' && prefix && (
        <p className="trajectory-material-notice">
          {generating
            ? localize('generatingPartialOutputSaved')
            : localize('partialOutputSavedFullResultUnknown')}
        </p>
      )}
      {typeof text === 'string' && text ? (
        /\S/u.test(text) ? (
          kind === 'thinking' ? (
            <ThoughtPreview text={text} />
          ) : (
            <Accordion
              type="multiple"
              defaultValue={['reply']}
              className="trajectory-content-accordion"
            >
              <AccordionItem value="reply">
                <AccordionTrigger>
                  {Array.isArray(output?.toolCalls) && output.toolCalls.length > 0
                    ? localize('agentNotes')
                    : localize('agentReply')}
                </AccordionTrigger>
                <AccordionContent>
                  <MessageContent text={text} streaming={false} />
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          )
        ) : (
          <p>{localize('savedTextContainsOnlyWhitespace')}</p>
        )
      ) : (
        <p>
          {kind === 'thinking'
            ? localize('noDisplayableReasoningSaved')
            : prefix
              ? generating
                ? localize('currentPrefixHasNoText')
                : localize('savedPrefixHasNoText')
              : Array.isArray(output?.toolCalls) && output.toolCalls.length > 0
                ? localize('onlyToolCallsNoSeparateText', { 0: String(output.toolCalls.length) })
                : event?.phase === 'completed' && output?.complete === true
                  ? localize('trajectoryDetailsCompletedWithoutText')
                  : localize('textNotSavedCompletenessUnverified')}
        </p>
      )}
    </section>
  );
}
function VirtualPartContent({
  row,
  targets,
  materials,
  onRetry,
  phase,
  tab,
}: {
  row: WorkbenchRow;
  targets: readonly TrajectoryMaterialTarget[];
  materials: readonly TrajectoryEvidenceView[];
  onRetry?: () => void;
  phase?: string;
  tab: TrajectoryDetailTab;
}) {
  const localize = useTranslation('content');

  const part = row.virtualPart!;
  return (
    <>
      {['failed', 'cancelled', 'outcome_unknown'].includes(phase ?? '') && (
        <p role="status">
          {localize('trajectoryDetailsModelRequest')}
          {trajectoryPhaseLabels[phase!]}。
        </p>
      )}
      {targets.length === 0 && (
        <p role="status">
          {part.source === 'model_input'
            ? localize('noReadableRequestArchived')
            : localize('noReadablePublicOutputArchived')}
        </p>
      )}
      {targets.map(({ event, reference }) => (
        <section
          className="trajectory-material"
          aria-label={localize('traceEvidence')}
          key={`${event.eventId}:${reference.evidenceId}:${reference.contentVersion}`}
          title={localize('materialVersion', { 0: String(reference.contentVersion) })}
        >
          <PublicMaterial
            reference={reference}
            partKind={part.kind}
            partTab={tab}
            materialEvent={event}
            onRetry={onRetry}
            view={materials.find(
              (material) =>
                material.eventId === event.eventId &&
                material.evidenceId === reference.evidenceId &&
                material.contentVersion === reference.contentVersion,
            )}
          />
        </section>
      ))}
    </>
  );
}
function PublicMaterial({
  view,
  reference,
  compression = false,
  partKind,
  partTab,
  materialEvent,
  approvalCheck = false,
  delegation = false,
  onRetry,
}: {
  view?: TrajectoryEvidenceView;
  reference: TrajectoryEvidenceRef;
  compression?: boolean;
  partKind?: NonNullable<WorkbenchRow['virtualPart']>['kind'];
  partTab?: TrajectoryDetailTab;
  materialEvent?: TrajectoryEvent;
  approvalCheck?: boolean;
  delegation?: boolean;
  onRetry?: () => void;
}) {
  const localize = useTranslation('content');

  const noticeId = useId();
  if (!view || view.status === 'loading')
    return (
      <p>
        <Spinner aria-label={localize('loadingOriginalMaterial')} size={16} />
      </p>
    );
  if (['missing', 'unavailable', 'redacted', 'empty'].includes(view.status))
    return (
      <div className="trajectory-material-status">
        <p id={noticeId} role="status">
          {view.notice ??
            {
              missing: localize('materialNotSaved'),
              unavailable: localize('materialUnreadable'),
              redacted: localize('materialRedacted'),
              empty: localize('savedContentIsEmpty'),
            }[view.status as 'missing']}
        </p>
        {view.status === 'unavailable' && reference.availability !== 'unavailable' && onRetry && (
          <Button variant="ghost" size="xs" aria-describedby={noticeId} onClick={onRetry}>
            {localize('retryLoading')}
          </Button>
        )}
      </div>
    );
  const data = record(view.data),
    content = typeof data?.content === 'string' ? data.content : view.text;
  const streams =
    data && ['stdout', 'stderr', 'progress'].filter((key) => typeof data[key] === 'string');
  return (
    <>
      {view.notice && (
        <p className="trajectory-material-notice" role="status">
          {view.noticeKind === 'incomplete' ? localize('messageIncomplete') : view.notice}
        </p>
      )}
      {!view.notice && ['partial', 'truncated'].includes(view.status) && (
        <p role="status">
          {view.status === 'partial'
            ? reference.kind === 'context'
              ? localize('savedPublicContextOnlyExcludesFullModel')
              : reference.kind === 'interaction'
                ? localize('savedPublicRequestsAndResponsesOnly')
                : reference.kind === 'verification'
                  ? localize('savedPublicReviewSummaryOnly')
                  : localize('savedPrefixVersionIncomplete')
            : localize('truncatedOnlyRetainedContentIsShown')}
        </p>
      )}
      {view.imageUrl ? (
        <img
          className="trajectory-artifact-image"
          src={view.imageUrl}
          alt={localize('originalImage')}
        />
      ) : reference.kind === 'tool_input' ? (
        <>
          {delegation && <TrajectoryDelegation data={view.data} />}
          <TrajectoryJson
            title={localize('executionRequestJSON')}
            text={view.data !== undefined ? json(view.data) : (view.text ?? '')}
          />
        </>
      ) : partKind ? (
        <VirtualPartPreview
          kind={partKind}
          data={view.data}
          tab={partTab ?? 'preview'}
          event={materialEvent}
          reference={reference}
          complete={view.status === 'available' && reference.availability === 'available'}
        />
      ) : reference.kind === 'model_input' ? (
        <ModelRequestPreview data={view.data} fallback={view.text} approvalCheck={approvalCheck} />
      ) : reference.kind === 'model_output' && !compression ? (
        <ModelOutputPreview data={view.data} fallback={view.text} approvalCheck={approvalCheck} />
      ) : reference.kind === 'interaction' && data ? (
        <TrajectoryInteraction
          data={data}
          cancelled={
            materialEvent?.kind === 'interaction' &&
            (materialEvent.phase === 'cancelled' ||
              materialEvent.attributes.decision === 'cancelled')
          }
        />
      ) : reference.kind === 'context' && compression ? (
        <TrajectoryContextSelection data={view.data} />
      ) : reference.kind === 'file_change' ? (
        <TrajectoryFileChange data={view.data} />
      ) : reference.kind === 'tool_result' ? (
        <TrajectoryResult data={view.data} fallback={content} />
      ) : reference.kind === 'job_output' ? (
        <TrajectoryJobOutput data={view.data} fallback={view.text} />
      ) : streams?.length ? (
        streams.map((key) => (
          <section key={key} className="trajectory-output-stream">
            <h4>{key}</h4>
            <pre>{String(data?.[key])}</pre>
          </section>
        ))
      ) : reference.kind === 'message' && content !== undefined ? (
        /\S/u.test(content) ? (
          <Accordion
            type="multiple"
            defaultValue={['message']}
            className="trajectory-content-accordion"
          >
            <AccordionItem value="message">
              <AccordionTrigger>{localize('messageBody')}</AccordionTrigger>
              <AccordionContent>
                <MessageContent text={content} streaming={false} />
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        ) : content.length > 0 ? (
          <p>{localize('savedTextContainsOnlyWhitespace')}</p>
        ) : ['attachments', 'images', 'files'].some(
            (key) => Array.isArray(data?.[key]) && (data[key] as unknown[]).length > 0,
          ) ? null : (
          <p>{localize('savedMessageIsEmpty')}</p>
        )
      ) : content !== undefined ? (
        <MessageContent text={content} streaming={false} />
      ) : (
        <pre className="trajectory-json">{json(view.data) ?? ''}</pre>
      )}
      {data?.status === 'incomplete' &&
        view.status !== 'partial' &&
        view.noticeKind !== 'incomplete' && <p role="status">{localize('messageIncomplete')}</p>}
      {data?.complete === false &&
        view.status !== 'partial' &&
        view.noticeKind !== 'incomplete' && (
          <p role="status">
            {compression ? localize('partialSummaryIncomplete') : localize('outputIncomplete')}
          </p>
        )}
      {reference.kind === 'message' && <TrajectoryAttachments data={data} />}
      {reference.kind !== 'job_output' && Array.isArray(data?.gaps) && data.gaps.length > 0 && (
        <section>
          <h4>{localize('outputGap')}</h4>
          <pre>{json(data.gaps)}</pre>
        </section>
      )}
      {data?.truncated === true && (
        <p role="status">{localize('outputTruncatedMissingDataCannotBeRetrieved')}</p>
      )}
      {!compression &&
        !partKind &&
        reference.kind !== 'model_output' &&
        reference.kind !== 'message' &&
        view.details?.map((detail) => (
          <details key={detail.label}>
            <summary>{detail.label}</summary>
            <pre>{detail.text}</pre>
          </details>
        ))}
    </>
  );
}
function ModelRetries({
  row,
  current,
  observationId,
  onObservationChange,
  collapsible = false,
}: {
  row: WorkbenchRow;
  current?: TrajectoryEvent;
  observationId?: string | null;
  onObservationChange?: (id: string | null) => void;
  collapsible?: boolean;
}) {
  const localize = useTranslation('content');

  const operation = row.operation;
  const retryReasons: Record<string, string> = {
    provider_unavailable: localize('modelServiceUnavailable'),
    connection_failed: localize('connectionFailed'),
    stream_incomplete: localize('replyInterrupted'),
  };
  const content = operation?.type === 'model' &&
    (operation.attempts.length > 1 ||
      operation.attemptsComplete === false ||
      (operation.reconnectCount ?? 0) > 0) && (
      <section aria-label={localize('modelReconnections')}>
        {operation.attemptsComplete === false && (
          <p role="status">{localize('incompleteLinksOnlyVerifiedAttemptsShown')}</p>
        )}
        <ol>
          {operation.attempts.map((attempt, index) => {
            const last = attempt.events.at(-1);
            const retry = attempt.events.find(
              (event) => event.kind === 'model' && event.attributes.retryReason,
            );
            const reason = retry?.kind === 'model' ? retry.attributes.retryReason : undefined;
            const numbered = attempt.events.find(
              (event) => event.kind === 'model' && event.attributes.retryAttempt !== undefined,
            );
            const number =
              numbered?.kind === 'model'
                ? numbered.attributes.retryAttempt
                : operation.attemptsComplete !== false
                  ? index + 1
                  : undefined;
            return (
              <li key={attempt.nodeId}>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-pressed={last?.eventId === current?.eventId}
                  disabled={!last || !onObservationChange}
                  onClick={() => last && onObservationChange?.(last.eventId)}
                >
                  {number === 1
                    ? localize('initialRequest')
                    : number !== undefined
                      ? localize('reconnect', { 0: String(number - 1) })
                      : localize('trajectoryDetailsSavedRequest', { 0: String(index + 1) })}{' '}
                  ·{' '}
                  {trajectoryPhaseLabels[last?.phase ?? attempt.phase ?? ''] ??
                    localize('statusNotRecorded')}
                </Button>
                {reason && (
                  <p>
                    {localize('reason')}
                    {retryReasons[reason] ?? localize('unclassified')}
                  </p>
                )}
                {attempt.interval.durationMs !== undefined && (
                  <p>
                    {attempt.interval.ongoing
                      ? localize('observedInterval')
                      : localize('recordedInterval')}
                    {readableDuration(attempt.interval.durationMs)}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        <p className="trajectory-material-notice">{localize('selectARequestToViewItsExact')}</p>
      </section>
    );
  if (!content) return null;
  const body = (
    <>
      {content}
      {observationId && (
        <Button size="xs" variant="ghost" onClick={() => onObservationChange?.(null)}>
          {localize('backToLatestRequest')}
        </Button>
      )}
    </>
  );
  return collapsible ? (
    <details className="trajectory-request-retries">
      <summary>
        {localize('retryCount', {
          retries: operation?.reconnectCount ?? Math.max(0, (operation?.attempts.length ?? 1) - 1),
          count: operation?.attempts.length ?? 0,
        })}
      </summary>
      {body}
    </details>
  ) : (
    body
  );
}
export function TrajectoryDetails({
  node,
  active,
  row,
  tab,
  onTabChange,
  materials,
  targets,
  scrollTop,
  onScroll,
  onClose,
  disclosure,
  onRetry,
  observationId,
  relatedRows,
  rowsById,
  onRelated,
  onObservationChange,
  runLabel,
}: {
  node: TrajectoryTreeNode;
  active: boolean;
  row: WorkbenchRow;
  events: readonly TrajectoryEvent[];
  tab: TrajectoryDetailTab;
  onTabChange: (tab: TrajectoryDetailTab) => void;
  materials: readonly TrajectoryEvidenceView[];
  targets: readonly TrajectoryMaterialTarget[];
  scrollTop: number;
  onScroll: (top: number) => void;
  onClose: () => void;
  disclosure?: TrajectoryDetailDisclosure;
  onRetry?: () => void;
  onParent: () => void;
  observationId?: string | null;
  relatedRows: readonly WorkbenchRow[];
  rowsById: ReadonlyMap<string, WorkbenchRow>;
  onRelated: (id: string) => void;
  onObservationChange?: (id: string | null) => void;
  runLabel?: string;
}) {
  const localize = useTranslation('content');

  const viewport = useRef<HTMLDivElement>(null),
    restored = useRef('');
  const scrollKey = `${row.id}:${tab}:${observationId ?? 'latest'}`;
  const expanded = disclosure?.open !== false;
  const ready = targets.every((target) =>
    materials.some(
      (material) =>
        material.eventId === target.event.eventId &&
        material.evidenceId === target.reference.evidenceId &&
        material.contentVersion === target.reference.contentVersion &&
        material.status !== 'loading',
    ),
  );
  useLayoutEffect(() => {
    if (!active || !expanded) {
      restored.current = '';
      return;
    }
    if (ready && viewport.current && restored.current !== scrollKey) {
      viewport.current.scrollTop = scrollTop;
      restored.current = scrollKey;
    }
  }, [scrollKey, scrollTop, active, ready, expanded]);
  const tabs = trajectoryDetailTabs(row);
  const current = trajectorySelectedObservation(row, observationId),
    member = trajectorySelectedMember(row, observationId),
    step = observationId && !current ? undefined : (member?.step ?? row.step ?? node.step),
    operation = row.operation,
    primary = operation?.members.find((item) => item.nodeId === operation.primaryNodeId),
    launch =
      operation?.members.find((item) => item.kind === 'tool' && item.nodeId === row.nodeId) ??
      operation?.members.find((item) => item.kind === 'tool');
  const display: TrajectoryDisplay | undefined = observationId
    ? current && 'display' in current.attributes
      ? current.attributes.display
      : undefined
    : ['shell', 'child'].includes(operation?.type ?? '')
      ? (launch?.step?.display ?? step?.display)
      : step?.display;
  const compression = trajectoryCompressionMetadata(row, observationId, rowsById);
  const isCompression = row.category === 'compression';
  const approvalCheck = row.kind === 'model' && row.category === 'approval';
  const manualApproval =
    observationId && !current
      ? undefined
      : manualApprovalStatus(row, observationId ? current?.sequence : undefined);
  const modelOverview =
    row.kind === 'model' && !isCompression && !approvalCheck && !row.virtualPart;
  const selectedMaterials = trajectoryMaterialTargets(
    row,
    row.virtualPart ? tabs[0]! : 'preview',
    observationId,
    rowsById,
  ).map((target) => ({
    ...target,
    view: materials.find(
      (material) =>
        material.eventId === target.event.eventId &&
        material.evidenceId === target.reference.evidenceId &&
        material.contentVersion === target.reference.contentVersion,
    ),
  }));
  const savedInput = selectedMaterials.find((target) => target.reference.kind === 'model_input');
  const savedOutput = selectedMaterials.find((target) => target.reference.kind === 'model_output');
  const readableData = (view?: TrajectoryEvidenceView) =>
    view && ['available', 'partial', 'truncated'].includes(view.status) ? view.data : undefined;
  const inputData = readableData(savedInput?.view);
  const output = record(readableData(savedOutput?.view));
  const groups = trajectoryModelRequestGroups(inputData);
  const requestContext =
    display?.requestContext ??
    (groups
      ? {
          systemMessages: groups.system.length,
          historyMessages: groups.messages.length,
          tools: groups.tools.length,
        }
      : undefined);
  const actualModelName = display?.modelName ?? savedModelName(inputData);
  const modelNameLabel =
    actualModelName ??
    (!savedInput || savedInput.view?.status === 'empty'
      ? localize('modelNameNotSaved')
      : !savedInput.view || savedInput.view.status === 'loading'
        ? ['missing', 'redacted', 'unavailable'].includes(savedInput.reference.availability)
          ? localize('modelNameUnavailable')
          : localize('loadingModelName')
        : ['available', 'partial', 'truncated'].includes(savedInput.view.status)
          ? localize('modelNameNotSaved')
          : localize('modelNameUnavailable'));
  const compressionStatus = compression?.adopted
    ? localize('compactionApplied')
    : current?.phase === 'failed' || current?.phase === 'cancelled'
      ? localize('compactionNotApplied')
      : current?.phase === 'completed'
        ? localize('candidateSummaryAdoptionUnconfirmed')
        : ['planned', 'dispatching', 'running'].includes(current?.phase ?? '')
          ? localize('generatingSummary')
          : localize('unknownResultAdoptionUnconfirmed');
  const usage = current?.kind === 'model' ? current.attributes.usage : undefined;
  const messageStatus = current?.kind === 'message' ? current.attributes.status : undefined;
  const badge = trajectoryTypeBadge(row);
  const observationLabels: Record<string, string> = {
    read: localize('readOutput'),
    wait: localize('waitForResult'),
    stop: localize('requestStop'),
    events: localize('observeTask'),
    list: localize('queryTask'),
    message: localize('sendMessage'),
    interrupt: localize('requestStop'),
    follow_up: localize('resumeTask'),
  };
  const visibleOperationEvents = observationId
    ? current
      ? row.events.filter(
          (event) => parseDecimal64(event.sequence) <= parseDecimal64(current.sequence),
        )
      : []
    : row.events;
  const eventAtSelection = (events: readonly TrajectoryEvent[] | undefined) =>
    [...(events ?? [])]
      .reverse()
      .find(
        (event) =>
          !observationId ||
          (current && parseDecimal64(event.sequence) <= parseDecimal64(current.sequence)),
      );
  const primaryEvent = eventAtSelection(primary?.events);
  const eventDisplay = (event: TrajectoryEvent | undefined) =>
    event && (event.kind === 'model' || event.kind === 'tool' || event.kind === 'job')
      ? event.attributes.display
      : undefined;
  const primaryDisplay = eventDisplay(primaryEvent);
  const launchEvent = eventAtSelection(launch?.events);
  const launchDisplay = eventDisplay(launchEvent);
  const selectedTargetStatus = eventDisplay(current)?.observedStatus;
  const operationState = observationId ? (selectedTargetStatus ?? primaryEvent?.phase) : row.phase;
  const contextLabel = `${runLabel ?? (step?.runId ? localize('originalTurn') : localize('currentChat'))} · #${current?.sequence ?? row.firstSequence}`;
  return (
    <section className="trajectory-detail" aria-label={localize('selectedNodeDetails')}>
      <TrajectoryDetailHeading
        title={localize('nodeDetails')}
        onClose={onClose}
        disclosure={disclosure}
        context={
          <>
            <span className="trajectory-type-badge" data-tone={badge.tone}>
              {badge.label}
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
        onValueChange={(value) => onTabChange(value as TrajectoryDetailTab)}
        activationMode="manual"
      >
        <TabsList aria-label={localize('nodeDetails')}>
          {tabs.map((value) => (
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
            'aria-label': localize('details'),
            tabIndex: 0,
            onScroll: (e) => {
              if (expanded) onScroll(e.currentTarget.scrollTop);
            },
          }}
        >
          {tabs.map((value) => (
            <TabsContent
              key={value}
              value={value}
              data-detail-tab={value}
              className="trajectory-detail-content"
            >
              {value === 'overview' && (
                <ExecutionDiagnostic
                  event={
                    observationId
                      ? current
                      : (operation?.members.find((item) => item.kind === 'job')?.events.at(-1) ??
                        current)
                  }
                />
              )}
              {row.virtualPart ? (
                <>
                  {['system', 'thinking', 'reply'].includes(row.virtualPart.kind) && (
                    <ModelRetries
                      row={row}
                      current={current}
                      observationId={observationId}
                      onObservationChange={onObservationChange}
                      collapsible
                    />
                  )}
                  {observationId && !current ? (
                    <p role="status">{localize('trajectoryDetailsVersionOutsideCurrentHistory')}</p>
                  ) : (
                    <VirtualPartContent
                      row={row}
                      targets={targets}
                      materials={materials}
                      onRetry={onRetry}
                      phase={current?.phase ?? row.phase}
                      tab={value}
                    />
                  )}
                </>
              ) : value === 'overview' ? (
                <>
                  {!modelOverview && !approvalCheck && display?.summary && (
                    <p className="trajectory-operation-summary">{display.summary}</p>
                  )}
                  {modelOverview && (
                    <TrajectoryRequestMetrics
                      row={row}
                      observationId={observationId}
                      modelName={modelNameLabel}
                    />
                  )}
                  {!modelOverview &&
                    !isCompression &&
                    !['shell', 'child'].includes(operation?.type ?? '') && (
                      <dl className="trajectory-metadata">
                        {!['shell', 'child'].includes(operation?.type ?? '') &&
                          messageStatus !== 'complete' && (
                            <>
                              <dt>
                                {row.kind === 'interaction'
                                  ? localize('interactionState')
                                  : localize('status')}
                              </dt>
                              <dd>
                                {trajectoryPhaseLabels[
                                  modelOverview && row.requestPhase
                                    ? row.requestPhase
                                    : (current?.phase ?? (observationId ? '' : (row.phase ?? '')))
                                ] ??
                                  (observationId
                                    ? localize('versionOutsideCurrentHistory')
                                    : localize('grouping'))}
                              </dd>
                            </>
                          )}
                        {messageStatus === 'incomplete' && (
                          <>
                            <dt>{localize('textIntegrity')}</dt>
                            <dd>{localize('incomplete')}</dd>
                          </>
                        )}
                      </dl>
                    )}
                  {row.kind === 'run' && row.summary && (
                    <section aria-label={localize('turnSummary')}>
                      <dl className="trajectory-metadata">
                        {(
                          [
                            ['model', localize('agentProcessing')],
                            ['tool', localize('toolActions')],
                            ['child', localize('subtask')],
                            ['approval', localize('approval')],
                            ['compression', localize('compaction')],
                            ['userMessages', localize('userMessage')],
                            ['assistantMessages', localize('agentReply')],
                          ] as const
                        ).map(([key, label]) =>
                          row.summary![key] > 0 ? (
                            <div className="trajectory-metadata-pair" key={key}>
                              <dt>{label}</dt>
                              <dd>
                                {row.summary![key]} {localize('times')}
                              </dd>
                            </div>
                          ) : null,
                        )}
                      </dl>
                    </section>
                  )}
                  {operation?.type === 'model' && !approvalCheck && (
                    <section aria-label={localize('modelRequestPreparation')}>
                      <h4>{localize('inputPreparation')}</h4>
                      {requestContext && (
                        <p>
                          {localize('requestContextCounts', {
                            system: requestContext.systemMessages,
                            history: requestContext.historyMessages,
                            tools: requestContext.tools,
                          })}
                        </p>
                      )}
                      <Button size="xs" variant="ghost" onClick={() => onTabChange('preview')}>
                        {localize('viewSystemPromptAndModelInput')}
                      </Button>
                    </section>
                  )}
                  {approvalCheck && (
                    <>
                      {manualApproval && (
                        <dl className="trajectory-metadata">
                          <dt>{localize('humanApproval')}</dt>
                          <dd>{manualApproval.label}</dd>
                        </dl>
                      )}
                      <Button size="xs" variant="ghost" onClick={() => onTabChange('preview')}>
                        {row.operation?.type === 'approval'
                          ? localize('viewApprovalFlow')
                          : localize('viewReviewRequestAndResult')}
                      </Button>
                    </>
                  )}
                  {modelOverview && (
                    <section aria-label={localize('decisionStep')}>
                      <h4>{localize('processDetails')}</h4>
                      {output && (
                        <dl className="trajectory-metadata">
                          <dt>{localize('reasoning')}</dt>
                          <dd>
                            {typeof output.reasoning === 'string' && output.reasoning
                              ? localize('savedPublicReasoning')
                              : localize('trajectoryDetailsNoDisplayableReasoningSaved')}
                          </dd>
                          <dt>{localize('toolRequest')}</dt>
                          <dd>
                            {Array.isArray(output.toolCalls)
                              ? localize('callsSeeToolResults', {
                                  0: String(output.toolCalls.length),
                                })
                              : localize('notRecorded')}
                          </dd>
                          <dt>{localize('currentOutput')}</dt>
                          <dd>
                            {typeof output.content === 'string' && output.content
                              ? Array.isArray(output.toolCalls) && output.toolCalls.length > 0
                                ? localize('savedAgentNotes')
                                : localize('savedText')
                              : localize('noSavedText')}
                          </dd>
                        </dl>
                      )}
                      <Button size="xs" variant="ghost" onClick={() => onTabChange('preview')}>
                        {localize('viewReasoningAndOutput')}
                      </Button>
                    </section>
                  )}
                  <ModelRetries
                    row={row}
                    current={current}
                    observationId={observationId}
                    onObservationChange={onObservationChange}
                  />
                  {operation?.type === 'shell' && (
                    <section aria-label={localize('commandAndObservations')}>
                      <h4>{localize('commandExecution')}</h4>
                      <dl className="trajectory-metadata">
                        <dt>{localize('commandStatus')}</dt>
                        <dd>
                          {trajectoryPhaseLabels[operationState ?? ''] ?? localize('unverified')}
                        </dd>
                        {primaryDisplay?.exitCode !== undefined && (
                          <>
                            <dt>{localize('exitCode')}</dt>
                            <dd>{primaryDisplay.exitCode}</dd>
                          </>
                        )}
                        {primaryDisplay?.cancelRequested && (
                          <>
                            <dt>{localize('stopRequest')}</dt>
                            <dd>{localize('requested')}</dd>
                          </>
                        )}
                      </dl>
                    </section>
                  )}
                  {operation?.type === 'child' && (
                    <section aria-label={localize('subagentWorkAndReturn')}>
                      <h4>{localize('subagentWork')}</h4>
                      <dl className="trajectory-metadata">
                        <dt>{localize('delegationAcceptance')}</dt>
                        <dd>
                          {launchDisplay?.accepted === true
                            ? localize('accepted')
                            : launchDisplay?.accepted === false
                              ? localize('notAccepted')
                              : launchEvent?.phase === 'failed'
                                ? localize('delegationFailed')
                                : localize('unknown')}
                        </dd>
                        <dt>{localize('workStatus')}</dt>
                        <dd>
                          {trajectoryPhaseLabels[operationState ?? ''] ?? localize('unverified')}
                        </dd>
                        <dt>{localize('resultDelivery')}</dt>
                        <dd>
                          {(() => {
                            const delivered = [...visibleOperationEvents]
                              .reverse()
                              .find((event) => event.kind === 'job' && event.attributes.delivery);
                            return delivered?.kind === 'job'
                              ? (
                                  {
                                    pending: localize('awaitingDelivery'),
                                    consumed: localize('receivedByParent'),
                                    suppressed: localize('notDelivered'),
                                  } as const
                                )[delivered.attributes.delivery!]
                              : localize('notSeparatelyRecorded');
                          })()}
                        </dd>
                      </dl>
                    </section>
                  )}
                  {operation && operation.observations.length > 0 && (
                    <details>
                      <summary>
                        {localize('relatedReadsAndObservations')} {operation.observations.length}{' '}
                        {localize('times')}
                      </summary>
                      <ol>
                        {operation.observations.map((observed) => {
                          const last = observed.events.at(-1),
                            label = observed.step?.display?.operation;
                          return (
                            <li key={observed.nodeId}>
                              <Button
                                size="xs"
                                variant="ghost"
                                aria-pressed={last?.eventId === current?.eventId}
                                disabled={!last || !onObservationChange}
                                onClick={() => last && onObservationChange?.(last.eventId)}
                              >
                                {(label && observationLabels[label]) || observed.label} ·{' '}
                                {trajectoryPhaseLabels[last?.phase ?? observed.phase ?? ''] ??
                                  localize('statusNotRecorded')}
                              </Button>
                              {observed.step?.display?.timedOut && (
                                <p>{localize('waitTimedOut')}</p>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    </details>
                  )}
                  {observationId && operation && (
                    <Button size="xs" variant="ghost" onClick={() => onObservationChange?.(null)}>
                      {localize('returnCurrentResults')}
                    </Button>
                  )}
                  {relatedRows.length > 0 && (
                    <section>
                      <h4>{localize('relatedRecords')}</h4>
                      {relatedRows.map((related) => (
                        <Button
                          key={related.id}
                          size="xs"
                          variant="ghost"
                          onClick={() => onRelated(related.nodeId)}
                        >
                          {related.label} · #{related.firstSequence}
                        </Button>
                      ))}
                    </section>
                  )}
                  {node.relationNotice && <p role="status">{node.relationNotice}</p>}
                  {step?.compressionId && (
                    <section className="trajectory-compression">
                      <p>{compressionStatus}</p>
                      {compression?.adopted && compression.accounting ? (
                        <>
                          <p>
                            {localize('contextSizeLocalEstimate')}{' '}
                            <strong>
                              {compression.accounting.beforeTokens} →{' '}
                              {compression.accounting.afterTokens} Token
                            </strong>
                          </p>
                          <p>
                            {compression.accounting.beforeTokens >=
                            compression.accounting.afterTokens
                              ? localize('decrease')
                              : localize('increase')}{' '}
                            {Math.abs(
                              compression.accounting.beforeTokens -
                                compression.accounting.afterTokens,
                            )}{' '}
                            Token
                            {compression.accounting.beforeTokens > 0 &&
                              ` · ${(Math.abs(1 - compression.accounting.afterTokens / compression.accounting.beforeTokens) * 100).toFixed(1)}%`}
                          </p>
                        </>
                      ) : (
                        <p>
                          {compression?.adopted
                            ? localize('noComparableBeforeAfterSizes')
                            : localize('notAppliedActualSizeUnknown')}
                        </p>
                      )}
                      {(compression?.accounting ||
                        compression?.triggerTokens !== undefined ||
                        compression?.thresholdTokens !== undefined) && (
                        <details>
                          <summary>{localize('compactionDetails')}</summary>
                          <dl className="trajectory-metadata">
                            {compression.accounting && (
                              <>
                                <dt>{localize('countingMethod')}</dt>
                                <dd>{localize('sameLocalEstimateBeforeAndAfterCompaction')}</dd>
                              </>
                            )}
                            {compression.triggerTokens !== undefined && (
                              <>
                                <dt>{localize('usageAtTrigger')}</dt>
                                <dd>{compression.triggerTokens} Token</dd>
                                <dt>{localize('triggerCountingMethod')}</dt>
                                <dd>
                                  {compression.triggerBasis === 'reported_baseline'
                                    ? localize('measuredBaselinePlusEstimate')
                                    : localize('localEstimate')}
                                </dd>
                              </>
                            )}
                            {compression.measuredInputTokens !== undefined && (
                              <>
                                <dt>{localize('measuredTriggerBaseline')}</dt>
                                <dd>{compression.measuredInputTokens} Token</dd>
                              </>
                            )}
                            {compression.estimatedInputTokens !== undefined && (
                              <>
                                <dt>{localize('estimatedTriggerPortion')}</dt>
                                <dd>{compression.estimatedInputTokens} Token</dd>
                              </>
                            )}
                            {compression.thresholdTokens !== undefined && (
                              <>
                                <dt>{localize('triggerThreshold')}</dt>
                                <dd>{compression.thresholdTokens} Token</dd>
                              </>
                            )}
                          </dl>
                        </details>
                      )}
                    </section>
                  )}
                  {usage && !modelOverview && (
                    <section aria-label={localize('modelUsage')}>
                      <h4>
                        {isCompression
                          ? localize('compactionUsage')
                          : approvalCheck
                            ? localize('reviewUsage')
                            : localize('modelUsage')}
                      </h4>
                      <p>
                        {localize('input')} {usage.inputTokens ?? localize('notRecorded')}{' '}
                        {localize('trajectoryDetailsOutput')}{' '}
                        {usage.outputTokens ?? localize('notRecorded')} {localize('cache')}{' '}
                        {usage.cachedInputTokens ?? localize('notRecorded')} Token
                      </p>
                    </section>
                  )}
                  {current?.occurredAt != null && (
                    <details>
                      <summary>{localize('recordInfo')}</summary>
                      <dl className="trajectory-metadata">
                        <dt>{localize('recordedAt')}</dt>
                        <dd>{new Date(current.occurredAt).toLocaleString(currentLanguage())}</dd>
                      </dl>
                    </details>
                  )}
                  {['model', 'tool', 'job'].includes(row.kind) && (
                    <TrajectoryExecutionTiming
                      row={row}
                      observationId={observationId}
                      kind={
                        modelOverview || approvalCheck || isCompression ? 'request' : 'execution'
                      }
                    />
                  )}
                </>
              ) : (
                <>
                  {value === 'preview' && isCompression && (
                    <p className="trajectory-preview-status">
                      {compression?.adopted ? localize('appliedSummary') : compressionStatus}
                    </p>
                  )}
                  {targets.length === 0 && (
                    <p role="status">
                      {node.step?.identityConfidence === 'legacy_local'
                        ? localize('noReadableLegacyMaterial')
                        : value === 'parameters'
                          ? localize('requestJSONNotArchived')
                          : value === 'result'
                            ? localize('toolResultNotSavedHere')
                            : localize('noPublicMaterialSaved')}
                    </p>
                  )}
                  {targets.map(({ event, reference }) => {
                    const deferredReceipt =
                      !observationId &&
                      reference.kind === 'tool_result' &&
                      ((operation?.type === 'shell' &&
                        value === 'result' &&
                        (targets.some((target) => target.reference.kind === 'job_output') ||
                          targets.filter((target) => target.reference.kind === 'tool_result').at(-1)
                            ?.event.eventId !== event.eventId)) ||
                        (operation?.type === 'child' &&
                          value === 'preview' &&
                          event.kind === 'tool' &&
                          targets.some(
                            (target) =>
                              target.reference.kind === 'tool_result' &&
                              target.event.kind === 'job' &&
                              ['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(
                                target.event.phase,
                              ),
                          )));
                    const material = (
                      <section
                        className="trajectory-material"
                        aria-label={localize('traceEvidence')}
                        key={`${event.eventId}:${reference.evidenceId}:${reference.contentVersion}`}
                        title={localize('materialVersion', { 0: String(reference.contentVersion) })}
                      >
                        {tab !== 'content' && reference.kind !== 'tool_input' && (
                          <h4>
                            {approvalCheck && reference.kind === 'model_input'
                              ? localize('reviewRequest')
                              : approvalCheck && reference.kind === 'model_output'
                                ? localize('reviewResult')
                                : approvalCheck && reference.kind === 'interaction'
                                  ? localize('humanApproval')
                                  : isCompression && reference.kind === 'model_output'
                                    ? localize('compactionSummary')
                                    : (materialLabels[reference.kind] ?? reference.kind)}
                          </h4>
                        )}
                        <PublicMaterial
                          compression={isCompression}
                          delegation={operation?.type === 'child'}
                          approvalCheck={approvalCheck}
                          reference={reference}
                          materialEvent={event}
                          onRetry={onRetry}
                          view={materials.find(
                            (material) =>
                              material.eventId === event.eventId &&
                              material.evidenceId === reference.evidenceId &&
                              material.contentVersion === reference.contentVersion,
                          )}
                        />
                      </section>
                    );
                    return deferredReceipt ? (
                      <details
                        key={`${event.eventId}:${reference.evidenceId}:${reference.contentVersion}`}
                      >
                        <summary>
                          {operation?.type === 'child'
                            ? localize('delegationReceipt')
                            : localize('launchReceipt')}
                        </summary>
                        {material}
                      </details>
                    ) : (
                      material
                    );
                  })}
                </>
              )}
            </TabsContent>
          ))}
        </ScrollArea>
      </Tabs>
    </section>
  );
}
