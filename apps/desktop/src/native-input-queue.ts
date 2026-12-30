import type { QueuedMessagesProps } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { NativeInputQueueObservation, NativeInputQueueSubmission } from './input-queue-bridge';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeRecommendedModel,
  NativeSelection,
} from './native-bridge';
import { readReferenceHistory, referenceComments } from './reference-history';

function queuePreview(item: NativeInputQueueObservation['entries'][number]) {
  const h = readReferenceHistory(item.text, item.referenceSpan);
  if (!h) return item.text;
  return [
    displayText('activity', h.items.length === 1 ? 'referenceCountOne' : 'referenceCount', [
      h.items.length,
    ]),
    h.body,
    referenceComments(h.items),
  ]
    .filter(Boolean)
    .join(' · ');
}
type GuidanceDelivery = {
  referenceSpan?: readonly [number, number];
  id: string;
  commandId?: string;
  text: string;
  hasAttachments?: boolean;
  targetRunId?: string;
  afterMessageId?: string;
  phase: 'sending' | 'accepted' | 'unknown';
  continuing?: true;
};

/** The renderer holds presentation only. Main owns observations, original requests and receipts. */
export function useNativeInputQueue({
  bridge,
  generation,
  selection,
  historyEpoch,
  available,
  readOnly = false,
  steeringReadOnly = readOnly,
  compressionActive,
  steeringAvailable = true,
  modelSelection,
  onEditText,
  onDeleteResult,
  afterMessageId,
  callerSubmissions,
  savedInputs,
}: {
  bridge: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  historyEpoch: number;
  available: boolean;
  readOnly?: boolean;
  steeringReadOnly?: boolean;
  compressionActive?: boolean;
  steeringAvailable?: boolean;
  modelSelection?: NativeRecommendedModel;
  onDeleteResult?: (message: string) => void;
  onEditText: (text: string, references?: NativeInputQueueSubmission['references']) => boolean;
  afterMessageId?: string;
  callerSubmissions?: readonly NativeCallerMetadata[];
  savedInputs?: ReadonlySet<string>;
}) {
  const storeId = selection?.storeId,
    sessionId = selection?.session.id,
    workspaceId = selection?.session.workspaceId,
    viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const presentationScope = JSON.stringify([
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
  ]);
  const scope = JSON.stringify([presentationScope, historyEpoch]);
  const enabled = available && !!selection?.canReadInputQueue && !selection.session.parentSessionId;
  const latest = useRef({ scope, presentationScope, enabled, onEditText });
  latest.current = { scope, presentationScope, enabled, onEditText };
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{
    scope: string;
    observation?: NativeInputQueueObservation;
    loading: boolean;
    error?: string;
  }>({ scope, loading: false });
  const [operation, setOperation] = useState<{ scope: string; id: string; steering?: true }>();
  const [deferred, setDeferred] = useState<{ scope: string; ids: readonly string[] }>();
  const [guidance, setGuidance] = useState<{
    scope: string;
    items: ReadonlyMap<string, GuidanceDelivery>;
  }>();
  const lock = useRef(false);
  const delivered = useRef(new Set<string>());
  const observationRevision = selection?.viewGeneration;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Observed View changes and explicit retries re-read the actual pending queue.
  useEffect(() => {
    if (!enabled || !storeId || !sessionId || !workspaceId || viewSelection === undefined) return;
    let active = true;
    const readId = crypto.randomUUID();
    setState((previous) => ({
      scope,
      observation: previous.scope === scope ? previous.observation : undefined,
      loading: true,
    }));
    void bridge
      .request({ method: 'input.queue.read', generation, readId, viewSelection, historyEpoch })
      .then((result) => {
        if (!active || latest.current.scope !== scope) return;
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'input.queue.observation' ||
          !('scope' in result) ||
          !('entries' in result) ||
          result.readId !== readId ||
          result.scope.generation !== generation ||
          result.scope.storeId !== storeId ||
          result.scope.sessionId !== sessionId ||
          result.scope.workspaceId !== workspaceId ||
          result.scope.viewSelection !== viewSelection ||
          result.scope.historyEpoch !== historyEpoch ||
          new Set(result.entries.map((item) => item.id)).size !== result.entries.length
        )
          throw Error('input_queue_identity_mismatch');
        setState({ scope, observation: result, loading: false });
      })
      .catch(() => {
        if (active && latest.current.scope === scope)
          setState((previous) => ({
            ...previous,
            scope,
            loading: false,
            error: displayText('activity', 'cannotVerifyQueuedMessagesReload'),
          }));
      });
    return () => {
      active = false;
      void bridge.request({ method: 'input.queue.close', generation, readId }).catch(() => {});
    };
  }, [
    bridge,
    enabled,
    generation,
    scope,
    historyEpoch,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    observationRevision,
    compressionActive,
    refresh,
  ]);

  const current = state.scope === scope ? state : undefined;
  const observation = current?.observation;
  const deferredIds = deferred?.scope === scope ? deferred.ids : [];
  const busy = operation?.scope === scope;
  const unresolved = observation?.submissions ?? [];
  const observedEntries = observation?.entries;
  const observedSteers = useMemo(
    () =>
      (callerSubmissions ?? []).filter(
        (row) =>
          row.scope.storeId === storeId &&
          row.scope.sessionId === sessionId &&
          row.scope.workspaceId === workspaceId &&
          row.request.kind === 'input.steer' &&
          row.request.queuedInputCommandId,
      ),
    [callerSubmissions, storeId, sessionId, workspaceId],
  );
  const { deliveries, aliases, visibleEntries, settled } = useMemo(() => {
    const deliveries = new Map<string, GuidanceDelivery>();
    const aliases = new Map<string, string>();
    const admitted = new Map<string, NativeCallerMetadata>();
    const settled = new Map<string, GuidanceDelivery>();
    for (const row of observedSteers) {
      if (row.phase === 'rejected') continue;
      const id = row.request.queuedInputCommandId!;
      admitted.set(id, row);
      aliases.set(row.request.commandId, id);
    }
    for (const item of observedEntries ?? []) {
      if (!item.guidance) continue;
      const { originalId, targetRunId } = item.guidance;
      aliases.set(item.id, originalId);
      if (!savedInputs?.has(item.id))
        deliveries.set(originalId, {
          ...item,
          id: originalId,
          commandId: item.id,
          targetRunId,
          phase: 'accepted',
        });
    }
    if (guidance?.scope === presentationScope)
      for (const item of guidance.items.values()) {
        const row = item.continuing ? undefined : admitted.get(item.id);
        const observed = deliveries.get(item.id);
        const commandId = item.commandId ?? observed?.commandId ?? row?.request.commandId;
        if (commandId) aliases.set(commandId, item.id);
        if (savedInputs?.has(item.id) || (commandId && savedInputs?.has(commandId))) {
          if (!commandId || row?.request.commandId === commandId) settled.set(item.id, item);
          continue;
        }
        if (
          observedSteers.some(
            (entry) => entry.request.commandId === commandId && entry.phase === 'rejected',
          )
        )
          continue;
        if (
          item.phase === 'unknown' &&
          !commandId &&
          !observed &&
          observedEntries?.some((entry) => entry.id === item.id)
        )
          continue;
        deliveries.set(item.id, {
          ...item,
          commandId,
          phase:
            observed || row?.phase === 'accepted' || row?.phase === 'applied'
              ? 'accepted'
              : item.phase,
        });
      }
    // History identifies the steer command, but a slower queue snapshot
    // still lists the original follow-up. Retire both identities together.
    const savedOriginals = new Set<string>();
    for (const [commandId, originalId] of aliases)
      if (savedInputs?.has(commandId)) savedOriginals.add(originalId);
    return {
      deliveries,
      aliases,
      settled,
      visibleEntries:
        observedEntries?.filter(
          (item) =>
            !item.guidance &&
            !deliveries.has(item.id) &&
            !savedInputs?.has(item.id) &&
            !savedOriginals.has(item.id),
        ) ?? [],
    };
  }, [guidance, observedSteers, observedEntries, presentationScope, savedInputs]);

  useEffect(() => {
    if (!settled.size) return;
    setGuidance((previous) => {
      if (!previous || previous.scope !== presentationScope) return previous;
      const items = new Map(previous.items);
      for (const [id, item] of settled) if (items.get(id) === item) items.delete(id);
      return items.size === previous.items.size ? previous : { ...previous, items };
    });
  }, [presentationScope, settled]);

  function presentGuidance(id: string, next?: GuidanceDelivery) {
    if (latest.current.presentationScope !== presentationScope) return;
    setGuidance((previous) => {
      const items = new Map(previous?.scope === presentationScope ? previous.items : undefined);
      if (next) items.set(id, next);
      else items.delete(id);
      return { scope: presentationScope, items };
    });
  }
  const refreshQueue = () => setRefresh((value) => value + 1);
  async function accept(result: unknown, originalScope: string) {
    if (latest.current.scope !== originalScope) return;
    const submission = result as NativeInputQueueSubmission | undefined;
    // A withdrawal can invalidate the queue read before its own receipt arrives.
    if (!latest.current.enabled && submission?.operation !== 'delete') return;
    if (
      submission?.kind !== 'input.queue.submission' ||
      submission.scope.storeId !== storeId ||
      submission.scope.sessionId !== sessionId ||
      submission.scope.workspaceId !== workspaceId
    )
      throw Error('input_queue_submission_mismatch');
    if (
      submission.phase === 'applied' &&
      submission.operation === 'edit' &&
      submission.text !== undefined
    ) {
      const key = JSON.stringify([storeId, sessionId, submission.commandId]);
      if (!delivered.current.has(key)) {
        if (!latest.current.onEditText(submission.text, submission.references)) return;
        delivered.current.add(key);
      }
      await bridge.request({
        method: 'input.queue.ack',
        generation,
        commandId: submission.commandId,
      });
    }
    if (submission.operation === 'delete') {
      if (submission.phase === 'applied')
        onDeleteResult?.(displayText('activity', 'queuedMessageDeleted'));
      else if (submission.phase === 'rejected')
        onDeleteResult?.(displayText('activity', 'queuedMessageChangedNoActionTaken'));
      else if (submission.phase === 'unknown')
        onDeleteResult?.(displayText('activity', 'queueResultUnconfirmedCheckOriginalAction'));
    }
    if (submission.phase === 'rejected')
      setState((previous) => ({
        ...previous,
        error: displayText('activity', 'queuedMessageChangedNoActionTaken'),
      }));
    refreshQueue();
  }
  async function perform(id: string, action: () => Promise<unknown>, purpose?: 'delete') {
    if (lock.current || !enabled || readOnly) return;
    lock.current = true;
    const originalScope = scope;
    setOperation({ scope, id });
    try {
      await accept(await action(), originalScope);
    } catch {
      // A lost IPC reply can hide a committed mutation. The next read recovers its
      // durable original ID; neither this hook nor Main retries the mutation.
      if (latest.current.scope === originalScope) {
        if (purpose === 'delete')
          onDeleteResult?.(displayText('activity', 'queueResultUnconfirmedCheckOriginalAction'));
        setState((previous) => ({
          ...previous,
          error: displayText('activity', 'queueResultUnconfirmedCheckOriginalAction'),
        }));
        refreshQueue();
      }
    } finally {
      lock.current = false;
      if (latest.current.scope === originalScope) setOperation(undefined);
    }
  }
  const unavailable =
    !enabled ||
    !observation ||
    !!current?.loading ||
    !!current?.error ||
    busy ||
    unresolved.length > 0;
  const blocked = unavailable || readOnly;
  const steerBlocked =
    unavailable ||
    steeringReadOnly ||
    !steeringAvailable ||
    !!callerSubmissions?.some(
      (row) =>
        row.scope.storeId === storeId &&
        row.scope.sessionId === sessionId &&
        row.scope.workspaceId === workspaceId &&
        ['saved', 'submitting', 'unknown'].includes(row.phase) &&
        !(
          row.request.kind === 'input.follow_up' &&
          observedEntries?.some((item) => item.id === row.request.commandId)
        ),
    );
  const queue: QueuedMessagesProps | undefined = observation
    ? {
        items: visibleEntries.map((item) => ({
          ...item,
          text: queuePreview(item),
          steerable: item.steerable && steeringAvailable && !deferredIds.includes(item.id),
          steerDeferred: deferredIds.includes(item.id),
        })),
        disabled: blocked,
        steeringDisabled: steerBlocked,
        steerAfterTask: compressionActive,
        pendingId: busy ? operation?.id : undefined,
        onSteer: async (targetCommandId) => {
          const item = visibleEntries.find((entry) => entry.id === targetCommandId);
          if (
            steerBlocked ||
            deferredIds.includes(targetCommandId) ||
            !item?.steerable ||
            lock.current
          )
            return;
          lock.current = true;
          setOperation({ scope, id: targetCommandId, steering: true });
          const preview: GuidanceDelivery = {
            id: item.id,
            text: item.text,
            referenceSpan: item.referenceSpan,
            hasAttachments: item.hasAttachments,
            targetRunId: item.afterRunId,
            afterMessageId,
            phase: 'sending',
          };
          if (!compressionActive) presentGuidance(item.id, preview);
          try {
            const result = await bridge.request({
              method: 'input.queue.steer',
              generation,
              observationId: observation.observationId,
              targetCommandId,
              ...(modelSelection ? { modelSelection } : {}),
              ...(compressionActive ? { defer: true as const } : {}),
            });
            if (
              result &&
              'kind' in result &&
              (result.kind === 'input.queue.deferred' || result.kind === 'input.queue.continuing')
            ) {
              if (!('targetCommandId' in result) || result.targetCommandId !== targetCommandId)
                throw Error('input_queue_submission_mismatch');
              if (result.kind === 'input.queue.continuing' || !compressionActive) {
                presentGuidance(item.id, {
                  ...preview,
                  targetRunId: undefined,
                  phase: 'accepted',
                  continuing: true,
                });
              } else if (latest.current.scope === scope) {
                setDeferred((previous) => ({
                  scope,
                  ids: [...(previous?.scope === scope ? previous.ids : []), targetCommandId],
                }));
              }
              return;
            }
            if (
              !result ||
              !('request' in result) ||
              result.request.kind !== 'input.steer' ||
              !('queuedInputCommandId' in result.request) ||
              result.request.queuedInputCommandId !== targetCommandId ||
              !('phase' in result) ||
              !('scope' in result) ||
              result.scope.storeId !== storeId ||
              result.scope.sessionId !== sessionId ||
              result.scope.workspaceId !== workspaceId
            )
              throw Error('input_queue_submission_mismatch');
            if (result.phase === 'rejected') presentGuidance(item.id);
            else
              presentGuidance(item.id, {
                ...preview,
                commandId: result.request.commandId,
                phase:
                  result.phase === 'accepted' || result.phase === 'applied'
                    ? 'accepted'
                    : 'unknown',
              });
            if (latest.current.scope === scope && ['unknown', 'rejected'].includes(result.phase))
              setState((previous) => ({
                ...previous,
                error:
                  result.phase === 'unknown'
                    ? displayText('activity', 'steeringDeliveryUnconfirmedCheckTheOriginalRequest')
                    : displayText('activity', 'queuedMessageChangedGuidanceNotSent'),
              }));
          } catch {
            if (!compressionActive) presentGuidance(item.id, { ...preview, phase: 'unknown' });
            if (latest.current.scope === scope)
              setState((previous) => ({
                ...previous,
                error: displayText(
                  'activity',
                  'steeringDeliveryUnconfirmedCheckTheOriginalRequest',
                ),
              }));
          } finally {
            lock.current = false;
            if (latest.current.scope === scope) {
              setOperation(undefined);
              refreshQueue();
            }
          }
        },
        onEdit: (targetCommandId) => {
          if (
            blocked ||
            !observation.entries.some((item) => item.id === targetCommandId && item.editable)
          )
            return;
          return perform(targetCommandId, () =>
            bridge.request({
              method: 'input.queue.withdraw',
              generation,
              observationId: observation.observationId,
              targetCommandId,
              purpose: 'edit',
            }),
          );
        },
        onDelete: (targetCommandId) => {
          if (blocked || !observation.entries.some((item) => item.id === targetCommandId)) return;
          return perform(
            targetCommandId,
            () =>
              bridge.request({
                method: 'input.queue.withdraw',
                generation,
                observationId: observation.observationId,
                targetCommandId,
                purpose: 'delete',
              }),
            'delete',
          );
        },
        onReorder: (commandIds) => {
          if (
            blocked ||
            commandIds.length !== visibleEntries.length ||
            new Set(commandIds).size !== commandIds.length ||
            commandIds.some((id) => !visibleEntries.some((item) => item.id === id))
          )
            return;
          const visibleIds = new Set(commandIds);
          let next = 0;
          const order = observation.entries.map(({ id }) =>
            visibleIds.has(id) ? commandIds[next++]! : id,
          );
          return perform('reorder', () =>
            bridge.request({
              method: 'input.queue.reorder',
              generation,
              observationId: observation.observationId,
              commandIds: order,
            }),
          );
        },
      }
    : undefined;
  return {
    queue,
    entries: observation?.entries,
    guidance: deliveries,
    guidanceAliases: aliases,
    loading: !!current?.loading,
    busy,
    steering: busy && operation.steering === true,
    error: enabled ? current?.error : undefined,
    submissions: enabled && !readOnly ? unresolved : [],
    retry: refreshQueue,
    lookup: (commandId: string) => {
      if (!unresolved.some((item) => item.commandId === commandId)) return;
      return perform(commandId, () =>
        bridge.request({ method: 'input.queue.lookup', generation, commandId }),
      );
    },
  };
}
