import {
  Button,
  ChildAgentCreationLine,
  ChildAgentOperationGroup,
  type Conversation,
  type Message as DesktopMessage,
  ScrollArea,
  ToolActivity,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ComponentProps, Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import type { NativeFileChange } from './file-changes-bridge';
import { nativeAgentGroupSteps, type projectNativeAgentGroups } from './native-agent-groups';
import { NativeGeneratedImage } from './native-generated-image';
import {
  agentFollowUpTitle,
  agentInterruptTitle,
  agentMessageDeliveryLabel,
  type liveToolMessages,
  verifiedNativeAgentControl,
  verifiedNativeAgentUnstartedSpawn,
} from './native-tool-messages';
import type { NativeToolMessageFact } from './tool-messages-bridge';

export type NativeToolRenderer = NonNullable<
  ComponentProps<typeof Conversation>['renderToolActivity']
>;
type Options = {
  tools: readonly NativeToolMessageFact[];
  retainedFact: (message: DesktopMessage) => NativeToolMessageFact | undefined;
  retainsLiveRow?: (message: DesktopMessage) => boolean;
  targets?: readonly NativeFileChange[];
  liveTools: ReturnType<typeof liveToolMessages>;
  agentGroups?: ReturnType<typeof projectNativeAgentGroups>['creationGroups'];
  childDirectoryPending?: boolean;
  agentOperations?: ReturnType<typeof projectNativeAgentGroups>['operationGroups'];
  activeTurn?: string;
  executionUnconfirmed: boolean;
  observationUnavailable: boolean;
  diagnostics: boolean;
  metadataPending?: ReadonlySet<string>;
  renderSearch?: (
    model: DesktopMessage,
    executionId: string,
    live: boolean,
    active: boolean,
  ) => ReactNode;
  readAgentMessageBody?: (fact: NativeToolMessageFact, signal: AbortSignal) => Promise<string>;
  renderOriginal: (message: DesktopMessage, open: boolean) => ReactNode;
  renderShellOutput?: (
    message: DesktopMessage,
    fact: NativeToolMessageFact | undefined,
    active: boolean,
  ) => ReactNode;
  hasOriginal?: (message: DesktopMessage) => boolean;
  hasDeferredText?: (message: DesktopMessage) => boolean;
  agentProps?: (
    message: DesktopMessage,
    fact: NativeToolMessageFact | undefined,
  ) => Pick<ComponentProps<typeof ToolActivity>, 'childAgent' | 'childDetail'> & {
    childDispatchId?: string;
  };
  followUpName?: (target: string) => string | undefined;
  renderImages?: (
    message: DesktopMessage,
    fact: NativeToolMessageFact | undefined,
    readOpen: boolean,
  ) => ReactNode;
  openFileForTarget?: (entry: NativeFileChange) => ((path: string) => void) | undefined;
  fileOpenBlockedForTarget?: (entry: NativeFileChange) => boolean;
  openPlanFile?: (fact: NativeToolMessageFact) => void;
  planFileBlocked?: boolean;
};

function messageIndex<T>(messageId: (row: T) => string) {
  const indexed = new WeakMap<readonly T[], ReadonlyMap<string, T>>();
  const empty = new Map<string, T>();
  return (rows?: readonly T[]) => {
    if (!rows?.length) return empty;
    const existing = indexed.get(rows);
    if (existing) return existing;
    const result = new Map<string, T>();
    for (const row of rows) {
      const id = messageId(row);
      if (!result.has(id)) result.set(id, row);
    }
    indexed.set(rows, result);
    return result;
  };
}

// The selected history supplies the same immutable collections to every tool group.
const indexToolFacts = messageIndex((fact: NativeToolMessageFact) => fact.messageId);
const indexFileTargets = messageIndex((target: NativeFileChange) => target.messageId);
const indexLiveTools = messageIndex((row: Options['liveTools'][number]) => row.message.id);
const indexToolModels = messageIndex((model: DesktopMessage) => model.id);

const unknownAgentDispatch = () =>
  displayText('activity', 'cannotConfirmWhetherThisRequestWasAccepted');
export function AgentMessageDetails({
  fact,
  receipt,
  readBody,
}: {
  fact: NativeToolMessageFact;
  receipt?: string;
  readBody?: (fact: NativeToolMessageFact, signal: AbortSignal) => Promise<string>;
}) {
  const uiText = useTranslation('activity');

  const request = useRef<AbortController | undefined>(undefined);
  const [full, setFull] = useState<string>();
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
  const control = verifiedNativeAgentControl(fact);
  const followUp = fact.definitionId === 'task.follow_up';
  const followUpBody = fact.agentAssignment;
  const preview =
    (fact.mcpSavedText ? { text: undefined, truncated: true } : fact.agentMessageBody) ??
    (followUp && followUpBody !== undefined ? { text: followUpBody, truncated: false } : undefined);
  const bodyLabel = fact.mcpSavedText
    ? uiText('toolResult')
    : !followUp
      ? uiText('originalMessage')
      : control?.kind === 'follow_up'
        ? control.mode === 'steer'
          ? uiText('originalSteeringInstruction')
          : uiText('originalFollowUpInstruction')
        : uiText('originalTaskInstruction');
  return (
    <div aria-busy={reading || undefined}>
      {!fact.mcpSavedText && !followUp && !fact.agentMessageRecipient && !fact.target && (
        <p className="tool-detail-status">{uiText('recipientUnconfirmed')}</p>
      )}
      {fact.agentDispatchAcceptanceUnknown && (
        <p className="tool-detail-status">{unknownAgentDispatch()}</p>
      )}
      {(full ?? preview?.text) !== undefined && (
        <ScrollArea
          className="tool-detail-scroll"
          viewportClassName="tool-detail-viewport"
          viewportProps={{ role: 'region', 'aria-label': bodyLabel, tabIndex: 0 }}
        >
          <pre className="tool-detail">{full ?? preview?.text}</pre>
        </ScrollArea>
      )}
      {full === undefined && preview?.truncated && readBody && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={reading}
          onClick={async () => {
            if (request.current) return;
            const controller = new AbortController();
            request.current = controller;
            setReading(true);
            setFailed(false);
            try {
              const content = await readBody(fact, controller.signal);
              if (!controller.signal.aborted) setFull(content);
            } catch {
              if (!controller.signal.aborted) setFailed(true);
            } finally {
              if (!controller.signal.aborted) setReading(false);
              request.current = undefined;
            }
          }}
        >
          {followUp ? uiText('viewFullInstruction') : uiText('viewFullMessage')}
        </Button>
      )}
      {(failed || !preview || (preview.truncated && !readBody)) && full === undefined && (
        <p className="tool-detail-status" role="status">
          {followUp
            ? uiText('fullInstructionTemporarilyUnavailable')
            : uiText('fullMessageTemporarilyUnavailable')}
        </p>
      )}
      {receipt && <p className="tool-detail">{receipt}</p>}
    </div>
  );
}

export function renderNativeToolGroup(
  group: Parameters<NativeToolRenderer>[0],
  controls: Parameters<NativeToolRenderer>[1],
  options: Options,
  ordinarySegment = false,
): ReactNode {
  const aggregate = !!controls.aggregate;
  const tools = indexToolFacts(options.tools);
  const factsByMessage = new Map<string, NativeToolMessageFact | undefined>();
  const factFor = (model: DesktopMessage) => {
    if (!factsByMessage.has(model.id)) {
      const fact = model.retainedVerifiedReceipt
        ? options.retainedFact(model)
        : (tools.get(model.id) ?? options.retainedFact(model));
      factsByMessage.set(model.id, fact?.messageId === model.id ? fact : undefined);
    }
    return factsByMessage.get(model.id);
  };
  const displayTargets = indexFileTargets(options.targets);
  const liveTools = indexLiveTools(options.liveTools);
  const controlIdentity = (model: DesktopMessage) => {
    const fact = factFor(model);
    if (!fact || !verifiedNativeAgentControl(fact)) return;
    return options.agentProps?.(model, fact)?.childAgent?.identity;
  };
  const statusInTitle = (model: DesktopMessage) => {
    const fact = factFor(model);
    return (
      !!fact &&
      (!!fact.agentDispatchAcceptanceUnknown ||
        (fact.agentMessageAccepted && fact.status === 'succeeded') ||
        !!agentMessageDeliveryLabel(fact) ||
        !!verifiedNativeAgentControl(fact) ||
        !!verifiedNativeAgentUnstartedSpawn(fact))
    );
  };
  const agentProps = (model: DesktopMessage) => {
    const fact = factFor(model);
    if (fact && verifiedNativeAgentUnstartedSpawn(fact)) return undefined;
    const props = options.agentProps?.(model, fact);
    return model.toolName === 'spawn_agent'
      ? { childAgent: props?.childAgent, childDetail: props?.childDetail }
      : undefined;
  };
  const keyOf = (model: DesktopMessage) => model.presentationKey ?? model.id;
  const showOriginal = (model: DesktopMessage) =>
    model.toolName !== 'planning.read' && (model.toolName !== 'planning.write' || !!factFor(model));
  const hasOriginal = (model: DesktopMessage) =>
    showOriginal(model) ? options.hasOriginal?.(model) : false;
  const renderOriginal = (model: DesktopMessage, open: boolean) =>
    showOriginal(model) ? options.renderOriginal(model, open) : null;
  const showDeferredOriginal = (model: DesktopMessage) => {
    const fact = factFor(model);
    return (
      !!options.hasDeferredText?.(model) &&
      (!fact ||
        (verifiedNativeAgentControl(fact)?.kind !== 'interrupt' &&
          !verifiedNativeAgentUnstartedSpawn(fact)))
    );
  };
  const hasDeferredOriginal = (model: DesktopMessage) =>
    showDeferredOriginal(model) ? hasOriginal(model) : false;
  const renderDeferredOriginal = (model: DesktopMessage, open: boolean) =>
    showDeferredOriginal(model) ? renderOriginal(model, open) : null;
  const interruptOutcome = (
    model: DesktopMessage,
    fact: NativeToolMessageFact,
    control: Extract<NonNullable<NativeToolMessageFact['agentControl']>, { kind: 'interrupt' }>,
  ): { label: string; detail?: string } | undefined => {
    if (control.outcome !== 'cancel_requested') return;
    const child = options.agentProps?.(model, fact);
    if (child?.childDispatchId !== control.dispatchId) return;
    switch (child.childAgent?.workStatus) {
      case 'cancelled':
        return { label: displayText('activity', 'stopped') };
      case 'succeeded':
        return { label: displayText('activity', 'originalTaskCompleted') };
      case 'failed':
        return {
          label: displayText('activity', 'originalTaskFailed'),
          detail: displayText('activity', 'stopWasNotConfirmedBeforeTheOriginal'),
        };
      case 'outcome_unknown':
        return {
          label: displayText('activity', 'outcomeUnknown'),
          detail: displayText('activity', 'cannotConfirmWhetherThisSubtaskStopped'),
        };
      default:
        return undefined;
    }
  };
  const agentReceipt = (model: DesktopMessage) => {
    const fact = factFor(model);
    if (fact?.definitionVersion !== '1') return;
    if (verifiedNativeAgentUnstartedSpawn(fact)?.reason === 'nested_message')
      return () => (
        <p className="tool-detail-status">
          {displayText('activity', 'theTaskInstructionWasNestedInAn')}
        </p>
      );
    const control = verifiedNativeAgentControl(fact);
    if (control?.kind === 'interrupt') {
      if (control.outcome === 'idle') return;
      const settled = interruptOutcome(model, fact, control);
      const detail = settled
        ? settled.detail
        : displayText('activity', 'originalTaskStopNotConfirmedYet');
      return detail ? () => <p className="tool-detail-status">{detail}</p> : undefined;
    }
    if (
      (fact.definitionId === 'task.message' &&
        (fact.agentMessageAccepted || fact.agentMessageBody)) ||
      (fact.definitionId === 'task.follow_up' &&
        (control?.kind === 'follow_up' ||
          fact.agentMessageBody ||
          fact.agentAssignment !== undefined ||
          fact.agentDispatchAcceptanceUnknown))
    )
      return () => (
        <AgentMessageDetails
          key={JSON.stringify([fact.executionId, fact.resultRevision])}
          fact={fact}
          receipt={
            control ||
            fact.agentDispatchAcceptanceUnknown ||
            (fact.agentMessageAccepted && fact.status === 'succeeded')
              ? undefined
              : model.text
          }
          readBody={options.readAgentMessageBody}
        />
      );
    if (fact.agentDispatchAcceptanceUnknown)
      return () => <p className="tool-detail-status">{unknownAgentDispatch()}</p>;
    return undefined;
  };
  const childOperation = (model: DesktopMessage) =>
    model.toolName === 'spawn_agent' || model.toolName === 'follow_up_agent';
  const pauseChildMotion = options.executionUnconfirmed || options.observationUnavailable;
  const waitingForSpawn = (model: DesktopMessage) =>
    model.toolName === 'spawn_agent' &&
    !model.approval &&
    (!model.settled ||
      (model.status === undefined && model.executionUnconfirmed) ||
      (model.status === 'completed' && !factFor(model)) ||
      (model.turnId !== undefined &&
        model.turnId === options.activeTurn &&
        factFor(model)?.status === 'succeeded'));
  const savedChildWork = (model: DesktopMessage) => {
    if (model.toolName !== 'spawn_agent' || model.approval) return;
    const fact = factFor(model);
    const props = options.agentProps?.(model, fact);
    const agent = props?.childAgent;
    const icon = fact?.agentSpawnIcon;
    const identity = agent?.identity ?? icon?.identity;
    const iconSlot = identity === icon?.identity ? icon?.slot : undefined;
    if (agent && agent.workStatus !== 'planned' && (!fact || fact.status === 'succeeded'))
      return {
        key: keyOf(model),
        dispatchId: props?.childDispatchId ?? fact?.agentSpawnDispatchId,
        identity,
        iconSlot,
        name: agent.name,
        knownName: true,
        executionUnconfirmed: model.executionUnconfirmed,
        status: agent.workStatus,
        onOpen: props?.childDetail?.onOpen,
      };
    if (model.status !== 'completed') return;
    if (fact?.definitionVersion !== '1' || fact.status !== 'succeeded') return;
    if (fact.definitionId !== 'task.spawn') return;
    const started = fact.agentSpawnState === 'running';
    const liveStart = started && model.turnId !== undefined && model.turnId === options.activeTurn;
    const name = agent?.name ?? fact.agentSpawnName;
    if (waitingForSpawn(model) && (!liveStart || !name)) return;
    return {
      key: keyOf(model),
      dispatchId: props?.childDispatchId ?? fact.agentSpawnDispatchId,
      identity,
      iconSlot,
      identityPending: options.childDirectoryPending,
      name: name ?? displayText('activity', 'subagent'),
      knownName: name !== undefined,
      executionUnconfirmed: model.executionUnconfirmed,
      status:
        liveStart && (!agent?.workStatus || agent.workStatus === 'planned')
          ? ('running' as const)
          : agent?.workStatus,
      fallbackLabel: started ? displayText('activity', 'started') : undefined,
      onOpen: props?.childDetail?.onOpen,
    };
  };
  const agentTool = (model: DesktopMessage) => {
    const child = savedChildWork(model);
    if (child)
      return <ChildAgentCreationLine creations={[child]} motionPaused={pauseChildMotion} />;
    if (waitingForSpawn(model)) return null;
    const followUp = model.toolName === 'follow_up_agent';
    const fact = factFor(model);
    const control = fact && verifiedNativeAgentControl(fact);
    const accepted = control?.kind === 'follow_up' ? control : undefined;
    const observed = followUp ? options.agentProps?.(model, fact) : undefined;
    const recipient = model.target ?? accepted?.target;
    const name =
      accepted?.name ??
      observed?.childAgent?.name ??
      (recipient ? options.followUpName?.(recipient) : undefined);
    const row = followUp && name ? { ...model, title: agentFollowUpTitle(name) } : model;
    const props = followUp
      ? {
          childDetail:
            model.status === 'completed' && accepted?.mode !== 'steer'
              ? observed?.childDetail
              : undefined,
        }
      : agentProps(model);
    const key = keyOf(model);
    return (
      <ToolActivity
        {...props}
        inTrace={controls.inTrace}
        childIconIdentity={followUp ? undefined : controlIdentity(model)}
        aggregate={false}
        messages={[row]}
        expanded={controls.expandedItems[key]}
        onToggle={(open) => controls.onToggleItem(key, open)}
        activityId={key}
        restoredExpanded={controls.restoredExpanded}
        receiptDetails={agentReceipt}
        statusInTitle={
          followUp ? !!fact?.agentDispatchAcceptanceUnknown && !name : statusInTitle(model)
        }
        hasChildren={() => hasDeferredOriginal(model)}
        renderChildren={(_id, open) => renderDeferredOriginal(model, open)}
      />
    );
  };
  const operationGroup = options.agentOperations?.get(keyOf(group[0]!));
  if (!ordinarySegment && operationGroup) {
    const { id, members, pending } = operationGroup;
    const detailKey = (row: DesktopMessage) =>
      childOperation(row) ? keyOf(row) : `activity:${keyOf(row)}`;
    return (
      <ChildAgentOperationGroup
        label={displayText('activity', 'subagentActions', [members.length])}
        identities={members.flatMap((row) => {
          const identity = controlIdentity(row) ?? savedChildWork(row)?.identity;
          return identity ? [identity] : [];
        })}
        pending={pending}
        members={members}
        expanded={
          controls.expandedItems[id] ??
          members.some((row) => controls.expandedItems[detailKey(row)])
        }
        onToggle={(open) => controls.onToggleItem(id, open)}
        restoredExpanded={controls.restoredExpanded.has(id)}
        renderDetails={() =>
          members.map((row) => {
            const key = detailKey(row);
            return (
              <Fragment key={key}>
                {renderNativeToolGroup(
                  [row],
                  {
                    ...controls,
                    aggregate: false,
                    inTrace: true,
                    directTraceDetails: false,
                    traceSummaryTitle: undefined,
                    parentDisclosureOpen: true,
                    activityId: key,
                    expanded: controls.expandedItems[key],
                    onToggle: (open) => controls.onToggleItem(key, open),
                  },
                  options,
                )}
              </Fragment>
            );
          })
        }
      />
    );
  }
  const creationGroup = options.agentGroups?.get(keyOf(group[0]!));
  if (!ordinarySegment && creationGroup) {
    const key = creationGroup.id;
    const steps = nativeAgentGroupSteps(creationGroup).map((step) => {
      if (step.kind === 'wait') return step;
      const child = savedChildWork(step.row);
      return {
        ...step,
        creation: child?.knownName && {
          ...child,
          status:
            step.kind === 'child' && (step.status !== 'planned' || child.status !== 'running')
              ? step.status
              : child.status,
        },
      };
    });
    const creations = steps.flatMap((step) =>
      step.kind !== 'wait' && step.creation ? [step.creation] : [],
    );
    if (!creations.length && creationGroup.members.every(waitingForSpawn)) return null;
    return (
      <ChildAgentCreationLine
        creations={creations}
        motionPaused={pauseChildMotion}
        group={{
          count: creationGroup.expected,
          created: creationGroup.succeeded,
          pending: creationGroup.pending,
          members: creationGroup.members,
          creationsSettled: creationGroup.creationsSettled,
        }}
        expanded={controls.expandedItems[key]}
        onToggle={(open) => controls.onToggleItem(key, open)}
        restoredExpanded={controls.restoredExpanded.has(key)}
        renderDetails={() =>
          steps.map((step) => {
            if (step.kind !== 'wait' && step.creation)
              return (
                <ChildAgentCreationLine
                  key={step.key}
                  creations={[step.creation]}
                  motionPaused={pauseChildMotion}
                />
              );
            if (step.kind !== 'wait')
              return <Fragment key={step.key}>{agentTool(step.row)}</Fragment>;
            return (
              <Fragment key={step.key}>
                {renderNativeToolGroup(
                  [{ ...step.row, title: displayText('activity', 'waitForAgent') }],
                  {
                    ...controls,
                    activityId: step.key,
                    aggregate: false,
                    inTrace: true,
                    parentDisclosureOpen: true,
                    expanded: controls.expandedItems[step.key],
                    onToggle: (open) => controls.onToggleItem(step.key, open),
                  },
                  options,
                  true,
                )}
              </Fragment>
            );
          })
        }
      />
    );
  }
  // Spawn and follow-up own standalone rows. Establish surrounding segment
  // owners before a child arrives so ongoing rows keep their reading identity.
  if (!ordinarySegment && controls.inTrace) {
    if (group.length === 1 && childOperation(group[0]!)) return agentTool(group[0]!);
  } else if (!ordinarySegment) {
    const rows: ReactNode[] = [];
    let ordinary: (typeof group)[number][] = [];
    let childBoundary: (typeof group)[number] | undefined;
    let segmentIndex = 0;
    const flush = () => {
      if (!ordinary.length) return;
      const segment = ordinary;
      ordinary = [];
      // Receipts may change the first item. The block and child boundaries own segments.
      const key =
        segmentIndex++ === 0
          ? controls.activityId
          : `activity:${childBoundary!.presentationKey ?? childBoundary!.id}`;
      rows.push(
        <Fragment key={key}>
          {renderNativeToolGroup(
            segment,
            {
              ...controls,
              activityId: key,
              expanded:
                controls.expandedItems[key] ??
                (key === controls.activityId ? controls.expanded : undefined),
              onToggle: (open) => controls.onToggleItem(key, open),
            },
            options,
            true,
          )}
        </Fragment>,
      );
    };
    for (const model of group) {
      if (!childOperation(model)) {
        ordinary.push(model);
        continue;
      }
      flush();
      rows.push(<Fragment key={keyOf(model)}>{agentTool(model)}</Fragment>);
      childBoundary = model;
    }
    flush();
    return <>{rows}</>;
  }
  const unverified = new Set(
    group
      .filter(
        (model) =>
          !factFor(model) &&
          !displayTargets.has(model.id) &&
          !liveTools.has(model.id) &&
          !options.retainsLiveRow?.(model),
      )
      .map((model) => model.id),
  );
  const liveNotices =
    controls.inTrace && !options.diagnostics
      ? []
      : group.map((model) => {
          const live = liveTools.get(model.id);
          const status =
            !live || options.executionUnconfirmed
              ? undefined
              : live.execution.cancelRequestedAt !== null
                ? controls.inTrace
                  ? undefined
                  : displayText('activity', 'stopRequestedWaitingForTheResult')
                : options.diagnostics && options.observationUnavailable
                  ? displayText('activity', 'lastConfirmedState')
                  : undefined;
          return status ? (
            <p key={model.id} role="status">
              {status}
            </p>
          ) : null;
        });
  // Each receipt owns its verification and reader independently. An unknown
  // sibling must not withdraw another tool's verified file actions or output.
  const originalTool = (
    model: (typeof group)[number],
    expanded: boolean | undefined,
    onToggle: (open: boolean) => void,
  ) => {
    const pending = options.metadataPending?.has(model.id);
    return (
      <ToolActivity
        aggregate={false}
        inTrace={controls.inTrace}
        directTraceDetails={controls.directTraceDetails}
        traceSummaryTitle={model.toolName === 'edit_file' ? undefined : controls.traceSummaryTitle}
        parentDisclosureOpen={controls.parentDisclosureOpen}
        unverified
        metadataPending={pending}
        messages={[
          {
            ...model,
            toolName: undefined,
            title: model.title ?? displayText('activity', 'toolResult'),
            text: '',
          },
        ]}
        expanded={expanded}
        onToggle={onToggle}
        activityId={
          !aggregate && group.length === 1
            ? controls.activityId
            : (model.presentationKey ?? model.id)
        }
        restoredExpanded={controls.restoredExpanded}
        hasChildren={() => !!pending || hasOriginal(model)}
        renderChildren={(_id, open) =>
          pending ? (
            <p className="tool-detail-status" aria-busy="true">
              {displayText('activity', 'readingToolResults')}
            </p>
          ) : (
            renderOriginal(model, open)
          )
        }
      />
    );
  };
  if (!aggregate && group.length === 1 && unverified.has(group[0]!.id))
    return <>{originalTool(group[0]!, controls.expanded, controls.onToggle)}</>;
  const renderToolImages = (model: DesktopMessage, readOpen = true) =>
    options.renderImages?.(model, factFor(model), readOpen);
  const hasMcpResultAttachments = (model: DesktopMessage) => {
    const fact = factFor(model);
    return (
      !!options.renderImages &&
      !unverified.has(model.id) &&
      fact?.status === 'succeeded' &&
      !!fact.images?.length &&
      /^(?:mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}|mcp\.resources\.read|mcp\.prompts\.get)$/.test(
        fact.definitionId,
      )
    );
  };
  if (group.length === 1 && group[0]?.toolName === 'generate_image') {
    const model = group[0];
    const fact = factFor(model);
    const dimensions = fact?.images?.[0]?.dimensions;
    if (
      fact?.definitionId === 'image.generate' &&
      fact.definitionVersion === '1' &&
      fact.status === 'succeeded'
    ) {
      const image = dimensions && renderToolImages(model);
      return dimensions && image ? (
        <NativeGeneratedImage key={keyOf(model)} phase="complete" dimensions={dimensions}>
          {image}
        </NativeGeneratedImage>
      ) : (
        <p className="tool-detail-status" role="status">
          {displayText('activity', 'imageGeneratedButPreviewUnavailableCheckThe')}
        </p>
      );
    }
    const live = liveTools.get(model.id)?.execution;
    if (
      ((live?.definitionId === 'image.generate' && live.definitionVersion === '1') ||
        options.retainsLiveRow?.(model)) &&
      (!model.settled || model.status === 'completed')
    ) {
      const phase = model.toolStopping
        ? 'stopping'
        : options.executionUnconfirmed || options.observationUnavailable
          ? 'unconfirmed'
          : !live || model.status === 'completed'
            ? 'finishing'
            : model.executionUnconfirmed
              ? 'unconfirmed'
              : model.imageGenerationObservedAt === undefined
                ? 'waiting'
                : 'running';
      return (
        <NativeGeneratedImage
          key={keyOf(model)}
          phase={phase}
          observedAt={model.imageGenerationObservedAt}
        />
      );
    }
  }
  const models = group.map((model) => {
    if (unverified.has(model.id))
      return { ...model, title: model.title ?? displayText('activity', 'toolResult'), text: '' };
    const fact = factFor(model);
    const control = fact && verifiedNativeAgentControl(fact);
    if (fact && control?.kind === 'interrupt') {
      const settled = interruptOutcome(model, fact, control);
      if (settled) return { ...model, title: agentInterruptTitle(control, settled.label) };
    }
    if (fact?.definitionId === 'files.view_images' && fact.definitionVersion === '1')
      return {
        ...model,
        toolName: 'view_images',
        toolImageCount: fact.status === 'succeeded' ? (fact.images?.length ?? 0) : 0,
      };
    const target = displayTargets.get(model.id);
    return target?.path && target.operation
      ? {
          ...model,
          toolName: { read: 'read_file', write: 'write_file', edit: 'edit_file' }[target.operation],
          target: target.path,
          arguments: { path: target.path },
          status: 'completed' as const,
          settled: true,
        }
      : model;
  });
  const originals = indexToolModels(group);
  return (
    <>
      <ToolActivity
        {...controls}
        {...(!aggregate && group[0] ? agentProps(group[0]) : {})}
        childIconIdentity={group.length === 1 ? controlIdentity(group[0]!) : undefined}
        aggregate={aggregate}
        unverified={unverified.size > 0}
        messages={models}
        statusInTitle={!aggregate && group.length === 1 && statusInTitle(group[0]!)}
        receiptDetails={(model) => {
          const receipt = agentReceipt(model);
          if (receipt) return receipt;
          const fact = factFor(model);
          if (!options.renderSearch) return;
          const live = liveTools.get(model.id)?.execution,
            owner = fact ?? live;
          if (owner?.definitionId !== 'web.search' || owner.definitionVersion !== '1') return;
          const id = fact?.executionId ?? live?.id;
          if (!id) return;
          return (active) =>
            options.renderSearch!(
              model,
              id,
              !!live &&
                live.id === id &&
                live.status === 'running' &&
                !options.executionUnconfirmed,
              active,
            );
        }}
        renderItem={
          aggregate
            ? (model) =>
                unverified.has(model.id)
                  ? originalTool(
                      originals.get(model.id)!,
                      controls.expandedItems[model.presentationKey ?? model.id],
                      (open) => controls.onToggleItem(model.presentationKey ?? model.id, open),
                    )
                  : hasMcpResultAttachments(model)
                    ? undefined // the aggregate owns this item's disclosure and its scoped reader
                    : agentTool(model)
            : undefined
        }
        hasChildren={(row) => {
          const model = originals.get(row.id);
          if (!model) return false;
          const fact = factFor(model);
          if (fact?.planWriteFile) return false;
          if (fact?.mcpSavedText && options.readAgentMessageBody) return true;
          if (fact?.shellOutputError || options.renderShellOutput?.(model, fact, false))
            return true;
          return !model.agentWait && !model.shell && !model.webFetchBatch
            ? hasDeferredOriginal(model)
            : false;
        }}
        renderChildren={(_id, open, messageId) => {
          const model = messageId === undefined ? undefined : originals.get(messageId);
          if (model && factFor(model)?.planWriteFile) return null;
          const fact = model && factFor(model);
          if (fact?.mcpSavedText && options.readAgentMessageBody)
            return (
              <AgentMessageDetails
                key={fact.executionId + ':' + fact.resultRevision}
                fact={fact}
                readBody={options.readAgentMessageBody}
              />
            );
          // Pause reads on close, but keep the same output until the disclosure unmounts.
          const shellOutput = model && options.renderShellOutput?.(model, fact, open);
          if (shellOutput) return shellOutput;
          if (model && fact?.shellOutputError)
            return (
              <p key={messageId} role="status">
                {displayText('activity', 'couldNotReadSavedOutput')}
              </p>
            );
          return model && !model.agentWait && !model.shell && !model.webFetchBatch
            ? renderDeferredOriginal(model, open)
            : null;
        }}
        renderImages={renderToolImages}
        hasResultAttachments={hasMcpResultAttachments}
        openFileForMessage={(model) => {
          const fact = factFor(model);
          if ((fact?.planReadFile || fact?.planWriteFile) && options.openPlanFile)
            return () => options.openPlanFile?.(fact);
          const target = displayTargets.get(model.id);
          return target && options.openFileForTarget?.(target);
        }}
        fileOpenBlockedForMessage={(model) => {
          const fact = factFor(model);
          if (fact?.planReadFile || fact?.planWriteFile) return !!options.planFileBlocked;
          const target = displayTargets.get(model.id);
          return !!target && !!options.fileOpenBlockedForTarget?.(target);
        }}
      />
      {group.map((model) => {
        const fact = factFor(model);
        return hasMcpResultAttachments(model) ||
          (fact?.definitionId === 'files.view_images' && fact.definitionVersion === '1')
          ? null
          : renderToolImages(model);
      })}
      {liveNotices}
    </>
  );
}
