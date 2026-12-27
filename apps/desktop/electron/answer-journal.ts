import type {
  AgentClient,
  AnswerInteractionRequest,
  Command,
  Interaction,
  SessionView,
} from '@kite-ai/client';
import type { InteractionAnswerSubmission } from '../src/controller';
import { verifyInteractionAnswerReceipt } from '../src/controller';
import { isOrdinaryNativeApproval } from '../src/native-approval-priority';
import type { NativeAnswerMetadata } from '../src/native-bridge';
import { answerDeliveryTarget, isNativeAskUserQuestion } from '../src/native-input';
import { callerCanonical, callerDigest } from './caller-journal';

export type NativeAnswerIntent = {
  scope: { storeId: string; sessionId: string; workspaceId: string; contextSelectionId: string };
  subjectId: string;
  interaction: Pick<
    Interaction,
    | 'id'
    | 'sessionId'
    | 'executionId'
    | 'runId'
    | 'revision'
    | 'kind'
    | 'attempt'
    | 'definitionId'
    | 'definitionVersion'
    | 'inputDigest'
    | 'policyRevision'
  >;
  observationDigest: string;
  request: AnswerInteractionRequest;
  bodyDigest: string;
  requestDigest: string;
};
export type NativeFullAnswerRecord = {
  intent: NativeAnswerIntent;
  phase: 'submitting' | 'unknown' | 'accepted' | 'failed';
  verifiedRejection?: true;
  planModeExit?: 'pending' | 'resolved';
  receiptVersion?: never;
};
export type NativeCompactAnswerRecord = {
  receiptVersion: 1;
  phase: 'accepted';
  intent: Omit<NativeAnswerIntent, 'request'> & {
    request: Omit<AnswerInteractionRequest, 'answer'> & { answer?: never };
  };
  verifiedRejection?: never;
  planModeExit?: never;
};
export type NativeAnswerRecord = NativeFullAnswerRecord | NativeCompactAnswerRecord;
type PresentedAnswer = NativeAnswerRecord & Pick<NativeAnswerMetadata, 'deliveryTargetRunId'>;
export type NativeAnswerQuery =
  | { commandId: string }
  | { target: { storeId: string; interactionId: string; revision: string } }
  | { observation: { storeId?: string; sessionId?: string } }
  | { pendingPlanExits: true };
/** Production SQL applies this filter before decoding payloads. The same predicate
 * keeps legacy/in-memory implementations scoped if they return an audit list. */
export function matchesAnswerQuery(row: NativeAnswerRecord, query: NativeAnswerQuery): boolean {
  const { intent } = row;
  if ('commandId' in query) return intent.request.commandId === query.commandId;
  if ('target' in query)
    return (
      intent.scope.storeId === query.target.storeId &&
      intent.interaction.id === query.target.interactionId &&
      intent.interaction.revision === query.target.revision
    );
  if ('pendingPlanExits' in query) return row.planModeExit === 'pending';
  return (
    (row.phase !== 'accepted' && !(row.phase === 'failed' && row.verifiedRejection)) ||
    row.planModeExit === 'pending' ||
    (intent.scope.storeId === query.observation.storeId &&
      intent.scope.sessionId === query.observation.sessionId)
  );
}
export interface NativeAnswerData {
  answers(query?: NativeAnswerQuery): NativeAnswerRecord[];
  beginAnswer(record: NativeAnswerRecord): { created: boolean; value: NativeAnswerRecord };
  finishAnswer(
    commandId: string,
    phase: NativeAnswerRecord['phase'],
    verifiedRejection?: boolean,
    planModeExit?: NativeAnswerRecord['planModeExit'],
    compactVerified?: boolean,
  ): NativeAnswerRecord;
}
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const decimal = (value: unknown) =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) &&
  BigInt(value) < 9223372036854775807n;
function closed(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== keys.sort().join(',')
  )
    throw Error('answer_storage_unavailable');
}
export const answerRequestDigest = (interactionId: string, request: AnswerInteractionRequest) =>
  callerDigest({
    kind: 'interaction.answer',
    interactionId,
    expectedRevision: request.expectedRevision,
    answer: request.answer,
  });
export function validateAnswerRecord(raw: NativeFullAnswerRecord): NativeFullAnswerRecord;
export function validateAnswerRecord(raw: unknown): NativeAnswerRecord;
export function validateAnswerRecord(raw: unknown): NativeAnswerRecord {
  const compact = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'receiptVersion');
  const proof = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'verifiedRejection');
  const planExit = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'planModeExit');
  closed(raw, [
    'intent',
    'phase',
    ...(proof ? ['verifiedRejection'] : []),
    ...(planExit ? ['planModeExit'] : []),
    ...(compact ? ['receiptVersion'] : []),
  ]);
  if (proof && (raw.phase !== 'failed' || raw.verifiedRejection !== true))
    throw Error('answer_storage_unavailable');
  closed(raw.intent, [
    'scope',
    'subjectId',
    'interaction',
    'observationDigest',
    'request',
    'bodyDigest',
    'requestDigest',
  ]);
  const intent = raw.intent;
  closed(intent.scope, ['storeId', 'sessionId', 'workspaceId', 'contextSelectionId']);
  closed(intent.interaction, [
    'id',
    'sessionId',
    'executionId',
    'runId',
    'revision',
    'kind',
    'attempt',
    'definitionId',
    'definitionVersion',
    'inputDigest',
    'policyRevision',
  ]);
  closed(intent.request, [
    'expectedStoreId',
    'commandId',
    'expectedRevision',
    ...(compact ? [] : ['answer']),
  ]);
  const target = intent.interaction,
    request = intent.request;
  if (
    !Object.values(intent.scope).every(id) ||
    ![target.id, target.sessionId, target.executionId].every(id) ||
    !(target.runId === null || id(target.runId)) ||
    !decimal(target.revision) ||
    !Number.isSafeInteger(target.attempt) ||
    Number(target.attempt) < 1 ||
    !['approval', 'question', 'plan_review'].includes(String(target.kind)) ||
    ![
      target.definitionId,
      target.definitionVersion,
      target.inputDigest,
      target.policyRevision,
    ].every((value) => typeof value === 'string' && value.length > 0 && value.length <= 4096) ||
    typeof intent.subjectId !== 'string' ||
    !intent.subjectId ||
    intent.subjectId.length > 256 ||
    !hash(intent.observationDigest) ||
    !id(request.commandId) ||
    request.expectedStoreId !== intent.scope.storeId ||
    request.expectedRevision !== target.revision ||
    !['submitting', 'unknown', 'accepted', 'failed'].includes(String(raw.phase))
  )
    throw Error('answer_storage_unavailable');
  if (compact) {
    if (
      raw.receiptVersion !== 1 ||
      raw.phase !== 'accepted' ||
      proof ||
      planExit ||
      !['approval', 'question'].includes(String(target.kind)) ||
      !hash(intent.bodyDigest) ||
      !hash(intent.requestDigest)
    )
      throw Error('answer_storage_unavailable');
    return structuredClone(raw) as NativeCompactAnswerRecord;
  }
  const answer = request.answer;
  if (
    !answer ||
    typeof answer !== 'object' ||
    Array.isArray(answer) ||
    !('kind' in answer) ||
    answer.kind !== target.kind
  )
    throw Error('answer_storage_unavailable');
  if (answer.kind === 'approval') {
    const decision = (answer as Record<string, unknown>).decision;
    closed(answer, ['kind', 'decision', ...(decision === 'approve' ? ['optionId'] : [])]);
    if (
      !['approve', 'deny'].includes(String(decision)) ||
      (decision === 'approve' && !id((answer as Record<string, unknown>).optionId))
    )
      throw Error('answer_storage_unavailable');
  } else if (answer.kind === 'question') closed(answer, ['kind', 'answers']);
  else {
    closed(answer, [
      'kind',
      'decision',
      ...('feedback' in answer ? ['feedback'] : []),
      ...('asUserMessage' in answer ? ['asUserMessage'] : []),
    ]);
    if (
      !['approve', 'deny', 'revise'].includes(
        String((answer as Record<string, unknown>).decision),
      ) ||
      ('feedback' in answer && typeof answer.feedback !== 'string') ||
      ('asUserMessage' in answer &&
        (answer.asUserMessage !== true ||
          !('feedback' in answer) ||
          typeof answer.feedback !== 'string' ||
          !answer.feedback.trim() ||
          (answer as Record<string, unknown>).decision === 'deny'))
    )
      throw Error('answer_storage_unavailable');
  }
  if (
    planExit &&
    (raw.phase !== 'accepted' ||
      (raw.planModeExit !== 'pending' && raw.planModeExit !== 'resolved') ||
      target.kind !== 'plan_review' ||
      target.definitionId !== 'planning.review' ||
      target.sessionId !== intent.scope.sessionId ||
      !('decision' in answer) ||
      answer.decision !== 'approve')
  )
    throw Error('answer_storage_unavailable');
  const json = JSON.stringify(raw);
  const stack: unknown[] = [answer];
  const seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'number' && !Number.isFinite(value))
      throw Error('answer_storage_unavailable');
    if (value && typeof value === 'object' && !seen.has(value)) {
      seen.add(value);
      for (const item of Object.values(value)) stack.push(item);
    }
  }
  if (
    Buffer.byteLength(json) > 4 * 1048576 ||
    callerCanonical(JSON.parse(json)) !== callerCanonical(raw) ||
    intent.bodyDigest !== callerDigest(request) ||
    intent.requestDigest !==
      answerRequestDigest(String(target.id), request as unknown as AnswerInteractionRequest)
  )
    throw Error('answer_storage_unavailable');
  return structuredClone(raw) as NativeAnswerRecord;
}
const key = (record: NativeAnswerRecord) =>
  `${record.intent.scope.storeId}/${record.intent.interaction.id}/${record.intent.interaction.revision}`;
export function assertAnswerRecords(records: readonly NativeAnswerRecord[]) {
  const targets = new Set<string>(),
    commands = new Set<string>();
  for (const record of records) {
    if (targets.has(key(record)) || commands.has(record.intent.request.commandId))
      throw Error('answer_intent_conflict');
    targets.add(key(record));
    commands.add(record.intent.request.commandId);
  }
}
/** Local intents are durable evidence only. This class deliberately exposes no cold POST method. */
// Only a matching Service command may turn a rejected answer into durable terminal proof.
/** Compact receipts do not carry an executable request. The retained body digest
 * proves equality with a later full submission, without retaining its text. */
export function answerIntentIdentity(record: NativeAnswerRecord) {
  const { request, ...intent } = record.intent;
  const { commandId, expectedStoreId, expectedRevision } = request;
  return callerCanonical({ ...intent, request: { commandId, expectedStoreId, expectedRevision } });
}
function compactAnswerRecord(old: NativeAnswerRecord): NativeAnswerRecord {
  if (
    old.receiptVersion ||
    old.phase !== 'accepted' ||
    old.intent.interaction.kind === 'plan_review'
  )
    return old;
  const { answer: _answer, ...request } = old.intent.request;
  return validateAnswerRecord({
    receiptVersion: 1,
    phase: 'accepted',
    intent: { ...old.intent, request },
  });
}
export function advanceAnswerRecord(
  old: NativeAnswerRecord,
  phase: NativeAnswerRecord['phase'],
  verifiedRejection = false,
  planModeExit?: NativeAnswerRecord['planModeExit'],
  compactVerified = false,
): NativeAnswerRecord {
  if (old.phase === 'accepted' && phase === 'accepted' && compactVerified)
    return compactAnswerRecord(old);
  if (old.phase === 'accepted')
    return planModeExit === 'resolved' && old.planModeExit === 'pending'
      ? validateAnswerRecord({ ...old, planModeExit })
      : old;
  if (old.verifiedRejection) return old;
  const updated = validateAnswerRecord({
    ...old,
    phase,
    ...(phase === 'failed' && verifiedRejection ? { verifiedRejection: true } : {}),
    ...(phase === 'accepted' && planModeExit === 'pending' ? { planModeExit } : {}),
  });
  return compactVerified ? compactAnswerRecord(updated) : updated;
}

function pendingPlanModeExit(record: NativeAnswerRecord, command?: Command): 'pending' | undefined {
  const { interaction, request, scope } = record.intent;
  const receipt = command?.receipt;
  if (
    interaction.kind === 'plan_review' &&
    interaction.definitionId === 'planning.review' &&
    interaction.sessionId === scope.sessionId &&
    request.answer?.kind === 'plan_review' &&
    request.answer.decision === 'approve' &&
    receipt &&
    typeof receipt === 'object' &&
    !Array.isArray(receipt) &&
    receipt.cancelled === false
  )
    return 'pending' as const;
  return undefined;
}

export class NativeAnswerJournal {
  private readonly client: AgentClient;
  private readonly data: NativeAnswerData;
  private pendingPlanExits?: Map<string, NativeAnswerRecord>;
  private lastTerminal?: PresentedAnswer;
  private lastLookup?: PresentedAnswer;
  // A rejection event may arrive before the answer POST returns. Correlate
  // only recent IDs, never answer bodies or command-name prefixes.
  private readonly deliveries = new Map<
    string,
    { answerId?: string; rejected?: true } | 'checked'
  >();
  private readonly onDeliveryRejected?: (
    storeId: string,
    sessionId: string,
    answerId: string,
  ) => void;
  constructor(
    client: AgentClient,
    data: NativeAnswerData,
    onDeliveryRejected?: (storeId: string, sessionId: string, answerId: string) => void,
  ) {
    this.client = client;
    this.data = data;
    this.onDeliveryRejected = onDeliveryRejected;
  }
  private rememberDelivery(row: NativeAnswerRecord, command: Command | undefined) {
    const { interaction, scope } = row.intent;
    const receipt = command?.receipt;
    if (
      row.phase !== 'accepted' ||
      row.intent.subjectId !== this.client.serverInfo?.subjectId ||
      interaction.kind !== 'question' ||
      interaction.definitionId !== 'ask_user' ||
      interaction.policyRevision !== 'information-async-question-2' ||
      !receipt ||
      typeof receipt !== 'object' ||
      Array.isArray(receipt) ||
      receipt.outcome !== 'answer_saved' ||
      receipt.cancelled !== false ||
      typeof receipt.deliveryCommandId !== 'string' ||
      !id(receipt.deliveryCommandId)
    )
      return;
    this.observeDelivery(scope.storeId, scope.sessionId, receipt.deliveryCommandId, {
      answerId: row.intent.request.commandId,
    });
  }
  observeDeliveryRejection(storeId: string, sessionId: string, commandId: string) {
    this.observeDelivery(storeId, sessionId, commandId, { rejected: true });
  }
  private observeDelivery(
    storeId: string,
    sessionId: string,
    commandId: string,
    signal: { answerId: string } | { rejected: true },
  ) {
    const info = this.client.serverInfo;
    if (!this.onDeliveryRejected || !info?.subjectId || info.storeId !== storeId) return;
    const key = JSON.stringify([storeId, info.subjectId, sessionId, commandId]);
    const previous = this.deliveries.get(key);
    if (previous === 'checked') return;
    const observed = { ...previous, ...signal };
    const answerId = observed.answerId;
    this.deliveries.set(key, observed.rejected && answerId ? 'checked' : observed);
    if (this.deliveries.size > 128) this.deliveries.delete(this.deliveries.keys().next().value!);
    if (!observed.rejected || !answerId) return;
    // Changes only trigger a read. A saved answer and a verified rejection of
    // its exact delivery are both required before reporting a failure.
    void this.client
      .getCommand(commandId, { signal: AbortSignal.timeout(5000) })
      .then((command) => {
        if (
          command.id === commandId &&
          command.sessionId === sessionId &&
          command.originStoreId === storeId &&
          command.subjectId === info.subjectId &&
          command.status === 'rejected' &&
          (command.kind === 'input.steer' || command.kind === 'input.follow_up') &&
          this.client.serverInfo?.subjectId === info.subjectId &&
          this.client.serverInfo?.storeId === storeId
        )
          this.onDeliveryRejected?.(storeId, sessionId, answerId);
      })
      .catch(() => {});
  }
  records(query?: NativeAnswerQuery) {
    const records = this.data.answers(query);
    assertAnswerRecords(records);
    return query ? records.filter((row) => matchesAnswerQuery(row, query)) : records;
  }
  byCommand(commandId: string) {
    return this.records({ commandId })[0];
  }
  getPlanModeExit(executionId: string) {
    this.pendingPlanExits ??= new Map(
      this.records({ pendingPlanExits: true }).map((row) => [
        row.intent.interaction.executionId,
        row,
      ]),
    );
    return this.pendingPlanExits.get(executionId);
  }
  private rememberPlanModeExit(row: NativeAnswerRecord) {
    if (row.planModeExit === 'pending')
      this.pendingPlanExits?.set(row.intent.interaction.executionId, row);
  }
  metadata(view?: SessionView, cards: readonly Interaction[] = []): NativeAnswerMetadata[] {
    // Only unresolved receipts and exact visible interactions are part of ordinary
    // NativeState. A just-settled receipt remains available for draft consumption;
    // an explicit historical lookup has its own single receipt, not all history.
    const selected = new Map<string, PresentedAnswer>(
      this.records({ observation: {} }).map((row) => [row.intent.request.commandId, row]),
    );
    for (const card of cards) {
      const row = this.saved(card);
      if (row) selected.set(row.intent.request.commandId, row);
    }
    if (
      this.lastTerminal &&
      view?.storeId === this.lastTerminal.intent.scope.storeId &&
      view?.session.id === this.lastTerminal.intent.scope.sessionId
    )
      selected.set(this.lastTerminal.intent.request.commandId, this.lastTerminal);
    if (this.lastLookup) selected.set(this.lastLookup.intent.request.commandId, this.lastLookup);
    return [...selected.values()].map(({ intent, phase, deliveryTargetRunId }) => ({
      ...(deliveryTargetRunId !== undefined ? { deliveryTargetRunId } : {}),
      scope: intent.scope,
      subjectId: intent.subjectId,
      interaction: {
        id: intent.interaction.id,
        revision: intent.interaction.revision,
        kind: intent.interaction.kind,
        sessionId: intent.interaction.sessionId,
        inputDigest: intent.interaction.inputDigest,
      },
      bodyDigest: intent.bodyDigest,
      requestDigest: intent.requestDigest,
      request: {
        expectedStoreId: intent.request.expectedStoreId,
        commandId: intent.request.commandId,
        expectedRevision: intent.request.expectedRevision,
      },
      phase: phase === 'submitting' ? 'unknown' : phase,
      association:
        this.client.serverInfo?.storeId === intent.scope.storeId &&
        this.client.serverInfo?.subjectId === intent.subjectId &&
        view?.storeId === intent.scope.storeId &&
        view.session.id === intent.scope.sessionId &&
        view.session.workspaceId === intent.scope.workspaceId &&
        view.session.contextSelectionId === intent.scope.contextSelectionId
          ? 'current'
          : 'unavailable',
    }));
  }
  saved(interaction: Interaction) {
    return this.records({
      target: {
        storeId: interaction.originStoreId,
        interactionId: interaction.id,
        revision: interaction.revision,
      },
    })[0];
  }
  async prepare(submission: InteractionAnswerSubmission, view: SessionView) {
    const card = submission.interaction,
      request = submission.intent,
      subjectId = this.client.serverInfo?.subjectId;
    if (
      !subjectId ||
      view.storeId !== card.originStoreId ||
      view.session.id !== card.presentationSessionId ||
      this.client.serverInfo?.storeId !== card.originStoreId ||
      request.expectedStoreId !== card.originStoreId ||
      request.expectedRevision !== card.revision ||
      card.state !== 'pending'
    )
      throw Error('answer_scope_unavailable');
    if (request.answer.kind === 'plan_review' && Object.hasOwn(request.answer, 'mode'))
      throw Error('interaction_answer_invalid');
    if (this.saved(card)) throw Error('interaction_answer_already_saved');
    const {
      id,
      sessionId,
      executionId,
      runId,
      revision,
      kind,
      attempt,
      definitionId,
      definitionVersion,
      inputDigest,
      policyRevision,
    } = card;
    const row = validateAnswerRecord({
      intent: {
        scope: {
          storeId: view.storeId,
          sessionId: view.session.id,
          workspaceId: view.session.workspaceId,
          contextSelectionId: view.session.contextSelectionId,
        },
        subjectId,
        interaction: {
          id,
          sessionId,
          executionId,
          runId,
          revision,
          kind,
          attempt,
          definitionId,
          definitionVersion,
          inputDigest,
          policyRevision,
        },
        observationDigest: callerDigest(card),
        request: structuredClone(request),
        bodyDigest: callerDigest(request),
        requestDigest: answerRequestDigest(card.id, request),
      },
      phase: 'submitting',
    });
    if (!this.data.beginAnswer(row).created) throw Error('interaction_answer_already_saved');
  }
  finish(submission: InteractionAnswerSubmission) {
    const row = this.byCommand(submission.intent.commandId);
    if (
      !row ||
      row.intent.bodyDigest !== callerDigest(submission.intent) ||
      row.intent.interaction.id !== submission.interaction.id ||
      row.intent.scope.sessionId !== submission.interaction.presentationSessionId
    )
      throw Error('answer_intent_conflict');
    if (submission.phase === 'accepted' && !submission.receipt)
      throw Error('answer_receipt_unavailable');
    if (submission.receipt && ['accepted', 'failed'].includes(submission.phase)) {
      verifyInteractionAnswerReceipt(submission.interaction, submission.intent, submission.receipt);
      if (
        submission.receipt.subjectId !== row.intent.subjectId ||
        submission.receipt.requestDigest !== row.intent.requestDigest
      )
        throw Error('answer_receipt_unavailable');
    }
    const updated = this.data.finishAnswer(
      submission.intent.commandId,
      submission.phase === 'accepted'
        ? 'accepted'
        : submission.phase === 'failed'
          ? 'failed'
          : 'unknown',
      submission.phase === 'failed' && !!submission.receipt,
      pendingPlanModeExit(row, submission.receipt),
      submission.phase === 'accepted' &&
        !!submission.receipt &&
        (isOrdinaryNativeApproval(submission.interaction) ||
          isNativeAskUserQuestion(submission.interaction)),
    );
    this.rememberPlanModeExit(updated);
    this.rememberDelivery(updated, submission.receipt);
    if (updated.phase === 'accepted' || updated.verifiedRejection)
      this.lastTerminal = {
        ...updated,
        deliveryTargetRunId: answerDeliveryTarget(submission.receipt),
      };
  }
  resolvePlanModeExit(row: NativeAnswerRecord) {
    this.data.finishAnswer(row.intent.request.commandId, 'accepted', false, 'resolved');
    this.pendingPlanExits?.delete(row.intent.interaction.executionId);
  }
  async lookup(commandId: string): Promise<Command> {
    const record = this.byCommand(commandId);
    if (!record) throw Error('answer_intent_missing');
    const intent = record.intent;
    if (
      this.client.serverInfo?.storeId !== intent.scope.storeId ||
      this.client.serverInfo?.subjectId !== intent.subjectId
    )
      throw Error('answer_origin_unavailable');
    try {
      const view = await this.client.getView(intent.scope.sessionId);
      if (
        view.storeId !== intent.scope.storeId ||
        view.session.id !== intent.scope.sessionId ||
        view.session.workspaceId !== intent.scope.workspaceId
      )
        throw Error('answer_origin_unavailable');
      const command = await this.client.getCommand(commandId);
      const phase = verifyInteractionAnswerReceipt(
        { id: intent.interaction.id, presentationSessionId: intent.scope.sessionId },
        intent.request,
        command,
      );
      if (command.subjectId !== intent.subjectId || command.requestDigest !== intent.requestDigest)
        throw Error('answer_receipt_unavailable');
      const updated = this.data.finishAnswer(
        commandId,
        phase,
        phase === 'failed',
        pendingPlanModeExit(record, command),
        phase === 'accepted' &&
          record.intent.interaction.kind === 'question' &&
          record.intent.interaction.definitionId === 'ask_user',
      );
      this.rememberPlanModeExit(updated);
      this.rememberDelivery(updated, command);
      this.lastLookup = { ...updated, deliveryTargetRunId: answerDeliveryTarget(command) };
      return command;
    } catch (error) {
      this.data.finishAnswer(commandId, 'unknown');
      throw error;
    }
  }
}
