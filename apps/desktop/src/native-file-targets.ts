import type { Message } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeFileChange } from './file-changes-bridge';
import type { NativeBridge, NativeResult, NativeSelection } from './native-bridge';
import { NativeDisplayCache } from './native-display-cache';
import { historyPublication } from './native-history-publication';
import { nativeReadDeadline } from './native-read-deadline';
import { sameToolHistory } from './native-tool-facts';
import { sameToolReceipt } from './native-tool-messages';

// Receipts are immutable. Avoid JSON exceptions for ordinary command output.
const paths = new WeakMap<Message, boolean>();
function hasPath(message: Message) {
  const cached = paths.get(message);
  if (cached !== undefined) return cached;
  let found = false;
  if (/^\s*\{/.test(message.content)) {
    try {
      found = typeof JSON.parse(message.content)?.path === 'string';
    } catch {
      /* Non-JSON tool output. */
    }
  }
  paths.set(message, found);
  return found;
}
type FileTargetRead = { receipt: Message; entry?: NativeFileChange };
type VerifiedFileTargetRead = { receipt: Message; entry: NativeFileChange };

/** Both retained file consumers read the same exact metadata; bodies remain lazy. */
export function useNativeFileTargets({
  bridge,
  generation,
  selection,
  historyEpoch,
  messages,
  includeRead = false,
  suspended = false,
  historyPending = false,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  historyEpoch: number;
  messages: readonly Message[];
  includeRead?: boolean;
  suspended?: boolean;
  historyPending?: boolean;
}) {
  const storeId = selection?.storeId,
    sessionId = selection?.session.id,
    workspaceId = selection?.session.workspaceId;
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const hasSelection = !!selection;
  const scope = JSON.stringify([
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    historyEpoch,
    includeRead,
  ]);
  const source = useRef(messages);
  if (!sameToolHistory(source.current, messages)) source.current = messages;
  const toolHistory = source.current;
  const receipts = useMemo(
    () =>
      hasSelection
        ? toolHistory.filter((message) => {
            if (
              message.role !== 'tool' ||
              message.status !== 'complete' ||
              message.sourceIds?.length !== 1
            )
              return false;
            if (!includeRead) return true;
            // This is only a request filter. Main verifies the original Files definition and result.
            return hasPath(message);
          })
        : [],
    [hasSelection, toolHistory, includeRead],
  );
  const eligible = useRef(receipts);
  if (
    eligible.current.length !== receipts.length ||
    receipts.some((receipt, index) => !sameToolReceipt(receipt, eligible.current[index]!))
  )
    eligible.current = receipts;
  const candidates = eligible.current;
  const [revision, setRevision] = useState(0);
  const cache = useRef({
    scope,
    bridge,
    read: new Map<string, FileTargetRead>(),
  });
  const [state, setState] = useState<{
    scope: string;
    bridge?: NativeBridge;
    reads: FileTargetRead[];
    loading: boolean;
    error?: string;
  }>({ scope, bridge, reads: [], loading: true });
  const releaseEmpty = useEffectEvent(() => {
    if (state.reads.length || state.error) setState({ scope, bridge, reads: [], loading: false });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: A retry restarts only unresolved receipts in the current scope.
  useEffect(() => {
    if (cache.current.scope !== scope || cache.current.bridge !== bridge)
      cache.current = { scope, bridge, read: new Map() };
    const current = cache.current;
    // A retry of unresolved receipts does not withdraw another tool's confirmed target.
    const ids = new Set(candidates.map((receipt) => receipt.id));
    for (const id of current.read.keys()) if (!ids.has(id)) current.read.delete(id);
    let active = true,
      readId: string | undefined;
    const publish = (loading: boolean, error?: string) =>
      setState({ scope, bridge, reads: [...current.read.values()], loading, error });
    if (
      !bridge ||
      !storeId ||
      !sessionId ||
      !workspaceId ||
      viewSelection === undefined ||
      !candidates.length
    ) {
      // An empty owner is already observable during render. Release any previous
      // response without publishing a loading / complete pair for an empty read.
      releaseEmpty();
      return;
    }
    if (suspended) return;
    publish(true);
    const publication = historyPublication(() => {
      if (active) publish(true);
    });
    void (async () => {
      const pending = candidates.filter((receipt) => {
        const previous = current.read.get(receipt.id);
        return !previous || !sameToolReceipt(receipt, previous.receipt);
      });
      for (let index = 0; index < pending.length; index += 32) {
        const batch = pending.slice(index, index + 32);
        const messageIds = batch.map((receipt) => receipt.id);
        readId = crypto.randomUUID();
        const page: NativeResult = await nativeReadDeadline(
          bridge.request({
            method: includeRead ? 'fileTargets.list' : 'fileChanges.list',
            generation,
            viewSelection,
            historyEpoch,
            readId,
            messageIds,
          }),
        );
        if (!active) return;
        if (
          !page ||
          !('entries' in page) ||
          !('kind' in page) ||
          page.kind !== (includeRead ? 'fileTargets.page' : 'fileChanges.page') ||
          page.readId !== readId ||
          page.scope.generation !== generation ||
          page.scope.storeId !== storeId ||
          page.scope.sessionId !== sessionId ||
          page.scope.viewSelection !== viewSelection ||
          page.scope.historyEpoch !== historyEpoch ||
          page.scope.workspaceId !== workspaceId ||
          page.entries.some((entry) => !messageIds.includes(entry.messageId))
        )
          throw Error('file_change_identity_mismatch');
        for (const receipt of batch)
          current.read.set(receipt.id, {
            receipt,
            entry: page.entries.find((entry) => entry.messageId === receipt.id),
          });
        publication.schedule();
      }
      publication.cancel();
      if (active) publish(false);
    })().catch(() => {
      publication.cancel();
      if (active)
        publish(false, displayText('content', 'someToolRecordsAreUnavailableFileOperations'));
    });
    return () => {
      active = false;
      publication.cancel();
      if (readId)
        void bridge.request({ method: 'fileChanges.close', generation, readId }).catch(() => {});
    };
  }, [
    bridge,
    scope,
    candidates,
    revision,
    generation,
    historyEpoch,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    includeRead,
    suspended,
  ]);
  const sameScope = state.scope === scope && state.bridge === bridge;
  const verified = useMemo(() => {
    const originals = new Map(candidates.map((receipt) => [receipt.id, receipt]));
    const checked = new Set<string>();
    const reads = !sameScope
      ? []
      : state.reads.flatMap(({ receipt, entry }) => {
          const original = originals.get(receipt.id);
          if (!original || !sameToolReceipt(receipt, original)) return [];
          checked.add(receipt.id);
          return entry ? [{ receipt, entry }] : [];
        });
    const pendingRuns = new Set<string>();
    for (const receipt of candidates) {
      if (checked.has(receipt.id)) continue;
      const origin = receipt.originMessage;
      if (origin)
        pendingRuns.add(
          JSON.stringify([
            'sealed-run',
            storeId,
            sessionId,
            origin.storeId,
            origin.sessionId,
            origin.runId,
          ]),
        );
      else if (receipt.runId) pendingRuns.add(receipt.runId);
    }
    return { reads, checked, pendingRuns, entries: reads.map(({ entry }) => entry) };
  }, [sameScope, candidates, state.reads, storeId, sessionId]);
  const displayScope =
    includeRead && hasSelection
      ? JSON.stringify([generation, storeId, sessionId, workspaceId])
      : undefined;
  // A view selection owns open handles, not the spelling of an immutable receipt.
  // biome-ignore lint/correctness/useExhaustiveDependencies: transport replacement invalidates every stored session.
  const displayed = useMemo(
    () => new NativeDisplayCache<VerifiedFileTargetRead[]>(),
    [bridge, generation],
  );
  const displayReads = useMemo(() => {
    const prior = displayScope && displayed.get(displayScope);
    if (!prior) return verified.reads;
    const originals = new Map(messages.map((message) => [message.id, message]));
    const current = new Set(verified.reads.map(({ receipt }) => receipt.id));
    const retained = prior.filter(({ receipt }) => {
      const original = originals.get(receipt.id);
      return (
        !current.has(receipt.id) &&
        (original ? sameToolReceipt(receipt, original) : historyPending) &&
        (historyPending || !verified.checked.has(receipt.id))
      );
    });
    return retained.length ? [...verified.reads, ...retained] : verified.reads;
  }, [displayScope, displayed, verified, messages, historyPending]);
  // A superseded observation withdraws action authority immediately. The same
  // conversation can keep its exact prior target while fresh metadata is pending.
  useLayoutEffect(() => {
    if (displayScope) displayed.set(displayScope, displayReads);
  }, [displayScope, displayed, displayReads]);
  const displayEntries = useMemo(
    () =>
      displayReads === verified.reads ? verified.entries : displayReads.map(({ entry }) => entry),
    [displayReads, verified],
  );
  return {
    entries: verified.entries,
    pendingRuns: verified.pendingRuns,
    displayEntries,
    loading:
      !!candidates.length &&
      !!bridge &&
      !!storeId &&
      !!sessionId &&
      !!workspaceId &&
      viewSelection !== undefined &&
      (!sameScope || state.loading),
    error: candidates.length && sameScope ? state.error : undefined,
    retry: () => setRevision((value) => value + 1),
  };
}
