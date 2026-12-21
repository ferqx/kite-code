import { createHash } from 'node:crypto';
import { type AgentClient, ClientError, type Command } from '@kite-ai/client';
import type { NativeCompressionSubmission } from '../src/native-bridge';
import { compressionInFlight } from '../src/native-compression-status';
import type { NativeModelChoice } from '../src/native-model-picker';
import { currentOperationStatuses, operationRunStatus } from '../src/operation-status';

type Entry = {
  state: NativeCompressionSubmission;
  focus?: string;
  hadFocus: boolean;
  promise?: Promise<Command>;
};

type Submission = NativeModelChoice & {
  sessionId: string;
  rootSessionId: string;
  storeId: string;
  selectionId: string;
  compressionId: string | null;
  kind: 'compress' | 'reset';
  focus?: string;
  commandId?: string;
};

/** Window intents only. The Service owns compression, Model dispatch and publication. */
export class NativeCompression {
  private readonly entries = new Map<string, Entry>();
  private readonly client: AgentClient;
  private lastLookupId?: string;
  private readonly notify: () => void;
  constructor(client: AgentClient, notify: () => void) {
    this.client = client;
    this.notify = notify;
  }
  get submissions() {
    return [...this.entries.values()].map((entry) => structuredClone(entry.state));
  }
  /** Historical receipts remain exactly addressable; only live work and the selected conversation
   * belong in the frequently published desktop frame. */
  submissionsFor(scope: { sessionId: string; storeId: string } | undefined) {
    return currentOperationStatuses(
      [...this.entries.values()].map(({ state }) => state),
      compressionInFlight,
      (state) =>
        scope?.sessionId === state.sessionId && scope.storeId === state.intent.expectedStoreId,
      (state) => state.intent.commandId === this.lastLookupId,
    ).map((state) => structuredClone(state));
  }
  submit(input: Submission, verify: () => Promise<void>): Promise<Command> {
    const focus = input.focus;
    if (focus !== undefined && (typeof focus !== 'string' || Buffer.byteLength(focus) > 1048576))
      throw new ClientError('invalid_compression_focus');
    const digest = createHash('sha256')
      .update(focus ?? '')
      .digest('hex');
    const scoped = [...this.entries.values()].filter(
      ({ state }) =>
        state.intent.expectedStoreId === input.storeId && state.sessionId === input.sessionId,
    );
    const sameIntent = ({ state, focus: originalFocus, hadFocus }: Entry) =>
      state.intent.expectedStoreId === input.storeId &&
      state.sessionId === input.sessionId &&
      state.rootSessionId === input.rootSessionId &&
      state.kind === input.kind &&
      state.intent.expectedContextSelectionId === input.selectionId &&
      state.intent.expectedCompressionId === input.compressionId &&
      (compressionInFlight(state)
        ? originalFocus === focus
        : hadFocus === (focus !== undefined) &&
          state.intent.focusHash === digest &&
          state.intent.focusBytes === Buffer.byteLength(focus ?? ''));
    const byId = input.commandId ? this.entries.get(input.commandId) : undefined;
    if (
      byId &&
      (!sameIntent(byId) ||
        byId.state.intent.modelId !== input.modelId ||
        byId.state.intent.reasoningEffort !== input.reasoningEffort)
    )
      throw new ClientError('compression_intent_already_saved');
    if (input.kind === 'reset') {
      const saved = scoped.find(sameIntent);
      if (saved?.promise && (!input.commandId || byId === saved)) return saved.promise;
      if (saved) throw new ClientError('compression_intent_already_saved');
    } else if (byId && !compressionInFlight(byId.state) && byId.state.command) {
      return Promise.resolve(byId.state.command);
    }
    const pending = scoped.find(({ state }) => compressionInFlight(state));
    if (pending) {
      if (input.kind !== 'compress' || !sameIntent(pending))
        throw new ClientError('compression_intent_pending');
      const canRetryKnownRun =
        input.commandId !== pending.state.intent.commandId &&
        pending.state.command !== undefined &&
        (pending.state.phase === 'accepted' || pending.state.phase === 'applied');
      return this.resume(pending, verify).then((original) => {
        const run = pending.state.run;
        // The Run end can reach the composer ahead of this receipt's background observation.
        if (
          canRetryKnownRun &&
          run &&
          !run.isActive &&
          ['failed', 'cancelled', 'interrupted'].includes(run.status)
        )
          return this.submit(input, verify);
        return original;
      });
    }
    if (byId) throw new ClientError('compression_intent_already_saved');
    const state: NativeCompressionSubmission = {
      kind: input.kind,
      sessionId: input.sessionId,
      rootSessionId: input.rootSessionId,
      phase: 'saved',
      intent: {
        expectedStoreId: input.storeId,
        commandId: input.commandId ?? crypto.randomUUID(),
        expectedContextSelectionId: input.selectionId,
        expectedCompressionId: input.compressionId,
        focusBytes: Buffer.byteLength(focus ?? ''),
        focusHash: digest,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
      },
    };
    const entry = { state, focus, hadFocus: focus !== undefined };
    this.entries.set(state.intent.commandId, entry);
    return this.send(entry, verify);
  }
  private async resume(entry: Entry, verify: () => Promise<void>) {
    if (entry.promise) return entry.promise;
    let command: Command;
    try {
      command = await this.lookup(entry.state.intent.commandId, false);
    } catch (error) {
      if (
        entry.state.phase !== 'unknown' ||
        entry.state.command ||
        this.client.serverInfo?.storeId !== entry.state.intent.expectedStoreId ||
        !(
          error instanceof ClientError &&
          error.status === 404 &&
          error.code === 'command_not_found'
        )
      )
        throw error;
      // Only an explicit repeat can submit again, using the original ID and request bytes.
      return this.send(entry, verify, true);
    }
    if (command.status === 'accepted' && command.dispatchFailure)
      return this.send(entry, verify, true);
    return command;
  }
  private send(entry: Entry, verify: () => Promise<void>, retry = false): Promise<Command> {
    if (entry.promise) return entry.promise;
    const { state, focus } = entry;
    entry.promise = (async () => {
      let dispatched = false;
      let receiptReceived = false;
      try {
        await verify();
        entry.state = { ...state, phase: 'submitting', error: undefined };
        this.notify();
        dispatched = true;
        const base = {
          expectedStoreId: state.intent.expectedStoreId,
          commandId: state.intent.commandId,
          expectedContextSelectionId: state.intent.expectedContextSelectionId,
        };
        const command =
          state.kind === 'compress'
            ? await this.client.compressContext(state.sessionId, {
                ...base,
                ...(focus === undefined ? {} : { focus }),
                ...(state.intent.modelId === undefined ? {} : { modelId: state.intent.modelId }),
                ...(state.intent.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: state.intent.reasoningEffort }),
              })
            : await this.client.resetCompressionContext(state.sessionId, {
                ...base,
                expectedCompressionId: state.intent.expectedCompressionId,
              });
        receiptReceived = true;
        return await this.apply(entry, command);
      } catch (error) {
        const value = error as { code?: string; status?: number };
        const refused =
          !dispatched ||
          ((!receiptReceived || state.kind === 'reset') &&
            value.status !== undefined &&
            value.status >= 400 &&
            value.status < 500);
        if (state.kind === 'compress' && refused) {
          if (retry) entry.state = state;
          else this.entries.delete(state.intent.commandId);
          throw error;
        }
        entry.state = {
          ...state,
          phase: refused ? 'failed' : 'unknown',
          error:
            value.code && /^[a-z][a-z0-9_]{0,80}$/.test(value.code)
              ? value.code
              : 'network_outcome_unknown',
        };
        throw error;
      } finally {
        entry.promise = undefined;
        this.notify();
      }
    })();
    this.notify();
    return entry.promise;
  }
  private async apply(entry: Entry, command: Command) {
    const state = entry.state;
    if (
      command.id !== state.intent.commandId ||
      command.originStoreId !== state.intent.expectedStoreId ||
      command.sessionId !== state.sessionId ||
      command.kind !==
        (state.kind === 'compress' ? 'context.compress' : 'context.compression.reset')
    )
      throw new ClientError('compression_receipt_mismatch');
    const receipt = command.receipt;
    const runId =
      receipt &&
      typeof receipt === 'object' &&
      !Array.isArray(receipt) &&
      typeof receipt.runId === 'string'
        ? receipt.runId
        : undefined;
    let run: NativeCompressionSubmission['run'];
    if (runId) {
      const view = await this.client.getView(state.sessionId);
      if (
        view.storeId !== state.intent.expectedStoreId ||
        view.session.id !== state.sessionId ||
        (view.session.rootSessionId ?? view.session.id) !== state.rootSessionId
      )
        throw new ClientError('compression_scope_mismatch');
      // View contains current/recent work; absence there cannot erase an original receipt.
      const original = await this.client.getRun(runId);
      if (
        original.id !== runId ||
        original.originStoreId !== state.intent.expectedStoreId ||
        original.sessionId !== state.sessionId ||
        original.originCommandId !== state.intent.commandId
      )
        throw new ClientError('compression_run_unavailable');
      run = operationRunStatus(original);
    }
    const next: NativeCompressionSubmission = {
      ...state,
      command: structuredClone(command),
      ...(run ? { run: structuredClone(run) } : {}),
      phase:
        command.status === 'rejected'
          ? 'failed'
          : command.status === 'applied'
            ? 'applied'
            : command.status === 'accepted'
              ? 'accepted'
              : 'unknown',
      error: undefined,
    };
    // Once the original command/Run is known terminal, an older read cannot
    // reopen the original dispatch or resurrect its retired raw request.
    if (state.command && !compressionInFlight(state) && compressionInFlight(next))
      throw new ClientError('compression_receipt_mismatch');
    entry.state = next;
    if (!compressionInFlight(entry.state)) entry.focus = undefined;
    return command;
  }
  async observeRejection(storeId: string, sessionId: string, commandId: string): Promise<void> {
    const entry = this.entries.get(commandId);
    if (entry?.state.intent.expectedStoreId !== storeId || entry?.state.sessionId !== sessionId)
      return;
    await this.observeEntry(entry);
  }
  async observeRunFinished(storeId: string, sessionId: string, runId: string): Promise<void> {
    await Promise.all(
      [...this.entries.values()]
        .filter(
          ({ state }) =>
            state.kind === 'compress' &&
            state.intent.expectedStoreId === storeId &&
            state.sessionId === sessionId &&
            (!state.run || state.run.id === runId) &&
            compressionInFlight(state),
        )
        .map((entry) => this.observeEntry(entry)),
    );
  }
  private async observeEntry(entry: Entry) {
    // A terminal event can arrive while the original POST response is still in flight.
    await entry.promise?.catch(() => {});
    if (entry.state.kind === 'compress' && compressionInFlight(entry.state))
      await this.lookup(entry.state.intent.commandId, false);
  }
  lookup(commandId: string, explicitlyRead = true) {
    const entry = this.entries.get(commandId);
    if (!entry) throw new ClientError('compression_intent_not_saved');
    if (entry.promise) return entry.promise;
    entry.promise = this.client
      .getCommand(commandId)
      .then(async (command) => {
        const result = await this.apply(entry, command);
        if (explicitlyRead) this.lastLookupId = commandId;
        return result;
      })
      .finally(() => {
        entry.promise = undefined;
        this.notify();
      });
    return entry.promise;
  }
}
