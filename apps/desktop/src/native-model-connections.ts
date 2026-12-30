import type { Message } from '@kite-ai/client';
import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import { displayText, modelRetryLink } from '@kite-ai/ui/desktop/messages';
import { imageRequestOutcomeUnknown } from './native-image-failure';

import { isRunModel, type NativeRunFact, type NativeToolExecution } from './tool-messages-bridge';

const reasons = ['connection_failed', 'provider_unavailable', 'stream_incomplete'];
const failures = {
  connection_refused: {
    get description() {
      return displayText('settings', 'modelServiceRefusedTheConnectionNo');
    },
    get suggestion() {
      return displayText('settings', 'checkTheServiceIsRunningIts');
    },
  },
  connection_timeout: {
    get description() {
      return displayText('settings', 'connectionToTheModelServiceTimed');
    },
    get suggestion() {
      return displayText('settings', 'checkNetworkProxyAndServiceAvailability');
    },
  },
  name_resolution_failed: {
    get description() {
      return displayText('settings', 'cannotResolveTheModelServiceAddress');
    },
    get suggestion() {
      return displayText('settings', 'checkTheAddressNetworkDNSAnd');
    },
  },
  connection_interrupted: {
    get description() {
      return displayText('settings', 'connectionLostBeforeTheFullReply');
    },
    get suggestion() {
      return displayText('settings', 'checkNetworkOrProxyStabilityAnd');
    },
  },
  rate_limited: {
    get description() {
      return displayText('settings', 'modelServiceRateLimitReached');
    },
    get suggestion() {
      return displayText('settings', 'retryLaterIfThisPersistsCheck');
    },
  },
  request_timeout: {
    get description() {
      return displayText('settings', 'theModelServiceTimedOutProcessing');
    },
    get suggestion() {
      return displayText('settings', 'retryLaterIfTimeoutsContinueCheck');
    },
  },
  service_unavailable: {
    get description() {
      return displayText('settings', 'modelServiceUnavailableOrRequestProcessing');
    },
    get suggestion() {
      return displayText('settings', 'modelConnectionsRetryLaterIfThisPersistsCheck');
    },
  },
  stream_incomplete: {
    get description() {
      return displayText('settings', 'theModelReplyEndedEarlyAnd');
    },
    get suggestion() {
      return displayText('settings', 'checkServiceNetworkAndProxyBefore');
    },
  },
  empty_response: {
    get description() {
      return displayText('settings', 'theModelFinishedWithoutADisplayable');
    },
    get suggestion() {
      return displayText('settings', 'resendOrTryAnotherModel');
    },
  },
  connection_failed: {
    get description() {
      return displayText('settings', 'unableToFinishThisTurnBecause');
    },
    get suggestion() {
      return displayText('settings', 'checkNetworkProxyAndModelService');
    },
  },
};
function modelFailureDetail(execution: NativeToolExecution | undefined) {
  const result = execution?.result;
  const failure =
    result && typeof result === 'object' && !Array.isArray(result) ? result.modelFailure : null;
  return failure && typeof failure === 'object' && !Array.isArray(failure) ? failure.detail : null;
}

function readableFailure(execution: NativeToolExecution): {
  description: string;
  suggestion?: string;
} {
  const result = execution.result;
  const message = providerFailureText(execution);
  if (message)
    return {
      description: displayText('settings', 'modelServiceReturned0', { 0: String(message) }),
    };
  const detail = modelFailureDetail(execution);
  if (typeof detail === 'string' && Object.hasOwn(failures, detail))
    return failures[detail as keyof typeof failures];
  const code = result && typeof result === 'object' && !Array.isArray(result) ? result.code : null;
  return code === 'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable'
    ? failures.service_unavailable
    : code === 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete'
      ? failures.stream_incomplete
      : failures.connection_failed;
}

export function providerFailureText(execution: NativeToolExecution | undefined) {
  if (!execution || !retryable(execution)) return undefined;
  const result = execution.result;
  const failure =
    result && typeof result === 'object' && !Array.isArray(result) ? result.modelFailure : null;
  const message =
    failure && typeof failure === 'object' && !Array.isArray(failure)
      ? failure.providerMessage
      : null;
  return typeof message === 'string' && message.length > 0 && message.length <= 512
    ? message
    : undefined;
}
function retryable(execution: NativeToolExecution) {
  const result = execution.result;
  return (
    execution.status === 'failed' &&
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    result.incomplete === true &&
    reasons.some((reason) => result.code === `MODEL_ATTEMPT_RETRYABLE_FAILURE:${reason}`)
  );
}

function hasModelOutput(message: Message, execution: NativeToolExecution) {
  return (
    message.role === 'assistant' &&
    !message.originMessage &&
    !message.compression &&
    message.sessionId === execution.sessionId &&
    message.runId === execution.runId &&
    message.sourceIds?.includes(execution.id) &&
    (message.firstOutput ||
      message.content ||
      message.toolCalls?.length ||
      (message.outputBody?.executionId === execution.id &&
        (message.outputBody.contentBytes !== '0' ||
          message.outputBody.reasoningBytes !== '0' ||
          message.outputBody.toolCallCount > 0)))
  );
}

export function modelReconnectInProgress(
  latest: NativeToolExecution,
  messages: readonly Message[],
) {
  if (latest.status === 'failed')
    return !!retryable(latest) && modelFailureDetail(latest) !== 'empty_response';

  const retry = latest.modelRetry;
  if (
    !retry?.reason ||
    (retry.maxAttempts !== null && retry.reason !== 'connection_failed') ||
    retry.previousExecutionId === latest.id ||
    !['planned', 'dispatching', 'running'].includes(latest.status)
  )
    return false;
  return !messages.some((message) => hasModelOutput(message, latest));
}

/** Place one reconnect row, empty replies and terminal failures in their original Turn. */
export function nativeModelConnections(
  modeled: DesktopMessage[],
  messages: readonly Message[],
  executions: readonly NativeToolExecution[],
  runs: ReadonlyMap<string, NativeRunFact>,
  storeId: string,
  sessionId: string,
  identity: (runId: string) => string,
  reconnect: {
    current: NativeToolExecution | undefined;
    owner: (runId: string) => string | undefined;
  },
) {
  const models = executions.filter(
    (execution) =>
      execution.originStoreId === storeId &&
      execution.sessionId === sessionId &&
      execution.runId &&
      runs.has(execution.runId) &&
      isRunModel(execution, runs.get(execution.runId)),
  );
  const roots = new Map<string, string>();
  const retries = new Map<
    string,
    {
      execution: NativeToolExecution;
      retry: NonNullable<NativeToolExecution['modelRetry']>;
    }
  >();
  const reconnectByTurn = new Map<
    string,
    { first: NativeToolExecution; latest: NativeToolExecution }
  >();
  let activeReconnect: NativeToolExecution | undefined;
  const latestByRun = new Map<string, NativeToolExecution>();
  const byId = new Map(models.map((execution) => [execution.id, execution]));
  for (const execution of models) {
    latestByRun.set(execution.runId!, execution);
    const retry = execution.modelRetry;
    if (!retry) continue;
    const previous = byId.get(retry.previousExecutionId);
    if (
      !Number.isSafeInteger(retry.attempt) ||
      retry.attempt < 2 ||
      (retry.reason !== undefined && !reasons.includes(retry.reason)) ||
      retry.previousExecutionId === execution.id ||
      ((previous || !retry.reason) && !modelRetryLink(execution, previous))
    )
      continue;
    const root =
      retry.attempt === 2
        ? retry.previousExecutionId
        : previous?.modelRetry?.attempt === retry.attempt - 1
          ? roots.get(previous.id)
          : undefined;
    if (root) roots.set(execution.id, root);
    // Owner loss continues the attempt chain without a Provider failure to display.
    if (!retry.reason) continue;
    const dispatched =
      execution.authorization?.dispatched ??
      (execution.status === 'running' ||
        execution.status === 'succeeded' ||
        !!retryable(execution));
    if (
      retry.maxAttempts === null ||
      (retry.reason === 'connection_failed' &&
        modelFailureDetail(previous) === 'connection_interrupted')
    ) {
      // Moving the row across resumed output would merge previously separate traces.
      // The first dispatch anchors the row. Only the latest owns details and motion.
      const owner = reconnect.owner(execution.runId!);
      if (owner && dispatched) {
        const row = reconnectByTurn.get(owner);
        if (row) row.latest = execution;
        else reconnectByTurn.set(owner, { first: execution, latest: execution });
      }
      if (owner && execution === reconnect.current && execution.cancelRequestedAt === null)
        activeReconnect = dispatched ? execution : previous;
    }
    if (root) retries.set(root, { execution, retry });
  }
  for (const [key, { retry }] of retries) {
    if (modelFailureDetail(byId.get(retry.previousExecutionId)) !== 'empty_response')
      retries.delete(key);
  }
  const terminalFailures = new Map(
    [...runs.values()]
      .filter(
        (run) =>
          !run.isActive && run.status === 'failed' && run.reason === 'model_reconnect_exhausted',
      )
      .map((run) => [run.id, latestByRun.get(run.id)]),
  );
  if (!retries.size && !reconnectByTurn.size && !terminalFailures.size) return;

  const firstExecution = new Map<string, number>(),
    lastExecution = new Map<string, number>(),
    firstRetry = new Map<string, number>();
  for (const [index, execution] of executions.entries()) {
    if (!firstExecution.has(execution.id)) firstExecution.set(execution.id, index);
    lastExecution.set(execution.id, index);
    const root = roots.get(execution.id);
    if (root && execution.id !== root && !firstRetry.has(root)) firstRetry.set(root, index);
  }
  const originalPositions = new Map<string, number>();
  const receivingNonEmpty = new Set<string>();
  const displayAttempts = new Map(
    [...retries.values()].map(({ execution }) => [execution.id, execution.runId]),
  );
  for (const message of messages) {
    // A second interruption after partial output must not reactivate an earlier row.
    if (activeReconnect?.status === 'failed' && hasModelOutput(message, activeReconnect))
      activeReconnect = undefined;
    let latestSource = -1;
    for (const id of message.sourceIds ?? []) {
      latestSource = Math.max(latestSource, lastExecution.get(id) ?? -1);
      if (
        !message.originMessage &&
        message.sessionId === sessionId &&
        displayAttempts.has(id) &&
        displayAttempts.get(id) === message.runId
      ) {
        if (message.content.trim()) receivingNonEmpty.add(id);
      }
    }
    originalPositions.set(message.id, latestSource);
  }
  const sourcesByTurn = new Map<string, { row: number; execution: number }[]>();
  const lastRowByTurn = new Map<string, { row: DesktopMessage; position: number }>();
  for (const [row, message] of modeled.entries()) {
    if (!message.turnId) continue;
    if (message.systemKind !== 'turn_timing' && message.systemKind !== 'turn_terminal')
      lastRowByTurn.set(message.turnId, { row: message, position: row * 2 + 1 });
    const execution = originalPositions.get(message.reasoningSource ?? message.id) ?? -1;
    if (execution < 0) continue;
    let sources = sourcesByTurn.get(message.turnId);
    if (!sources) {
      sources = [];
      sourcesByTurn.set(message.turnId, sources);
    }
    // Record each increase in the greatest execution index seen from the left.
    // This preserves the first display row even when source order differs.
    if (execution > (sources.at(-1)?.execution ?? -1)) sources.push({ row, execution });
  }

  const before = new Map<number, DesktopMessage[]>();
  const after = new Map<DesktopMessage, DesktopMessage>();
  const unanchored: DesktopMessage[] = [];
  const appendToTurn = (row: DesktopMessage, turnId: string) => {
    const last = lastRowByTurn.get(turnId);
    if (last) {
      after.set(last.row, row);
      lastRowByTurn.set(turnId, { row, position: last.position });
    } else {
      unanchored.push(row);
      lastRowByTurn.set(turnId, { row, position: modeled.length * 2 });
    }
  };
  const positioned: { row: DesktopMessage; turnId: string; firstFollowing: number }[] = [];
  for (const [owner, { first, latest }] of reconnectByTurn) {
    const previous = byId.get(latest.modelRetry!.previousExecutionId);
    const turnId = identity(first.runId!);
    const running = latest === activeReconnect;
    positioned.push({
      row: {
        id: `native-model-reconnect:${identity(owner)}`,
        turnId,
        role: 'system',
        systemKind: 'model_connection',
        modelReconnectTurnId: identity(latest.runId!),
        title: displayText('settings', 'reconnecting'),
        ...(previous && retryable(previous)
          ? { modelReconnectCause: readableFailure(previous) }
          : {}),
        text: '',
        settled: !running,
        ...(running && { status: 'running' }),
      },
      turnId,
      firstFollowing: firstExecution.get(first.id)!,
    });
  }
  for (const [key, { execution, retry }] of retries) {
    const run = runs.get(execution.runId!)!;
    const result = execution.result;
    const imageOutcomeUnknown =
      imageRequestOutcomeUnknown(run.reason) ||
      (result !== null &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        imageRequestOutcomeUnknown(result.code));
    const attempt = retry.attempt - 1;
    const maxRetries = retry.maxAttempts === null ? null : retry.maxAttempts - 1;
    const turnId = identity(run.id);
    const connected =
      execution.status === 'succeeded' ||
      (receivingNonEmpty.has(execution.id) &&
        !retryable(execution) &&
        !(imageOutcomeUnknown && execution.status === 'failed'));
    const latest = latestByRun.get(run.id)?.id === execution.id;
    const cancelled = execution.status === 'cancelled' || (latest && run.status === 'cancelled');
    const canRetry = maxRetries === null || attempt < maxRetries;
    const failed = latest && terminalFailures.has(run.id);
    if (failed) terminalFailures.delete(run.id);
    const finishing = run.isActive && run.status === 'running' && !canRetry && retryable(execution);
    const stopping = run.isActive && run.status === 'cancelling' && !connected && !failed && latest;
    const pending =
      run.isActive &&
      run.status === 'running' &&
      !connected &&
      !failed &&
      latest &&
      ((retryable(execution) && canRetry) ||
        ['planned', 'dispatching', 'running'].includes(execution.status));
    const row: DesktopMessage = {
      id: `native-model-connection:${turnId}:${key}`,
      turnId,
      role: 'system',
      systemKind: 'model_connection',
      title: connected
        ? displayText('settings', 'modelReplied')
        : failed
          ? displayText('settings', 'replyRetryFailed')
          : pending
            ? displayText('settings', 'noReplyRetrying')
            : stopping
              ? displayText('settings', 'stoppingRetries')
              : cancelled
                ? displayText('settings', 'retriesStopped')
                : displayText('settings', 'retryIncomplete'),
      text: displayText('settings', 'retry0', {
        0: String(maxRetries === null ? attempt : `${attempt}/${maxRetries}`),
      }),
      ...(failed ? { modelConnectionFailure: readableFailure(execution) } : {}),
      settled: !pending && !stopping && !finishing,
      status: connected
        ? 'completed'
        : pending || stopping
          ? 'running'
          : finishing
            ? 'waiting'
            : !failed && cancelled
              ? 'cancelled'
              : 'failed',
    };
    // Keep the row before its retry output or subsequent work, after the original
    // attempt's partial text. The surrounding Turn owns collapse and reading state.
    const index = firstExecution.get(key);
    const firstFollowing = index === undefined ? firstRetry.get(key)! : index + 1;
    positioned.push({ row, turnId, firstFollowing });
  }
  positioned.sort((left, right) => left.firstFollowing - right.firstFollowing);
  for (const { row, turnId, firstFollowing } of positioned) {
    const sources = sourcesByTurn.get(turnId);
    let low = 0,
      high = sources?.length ?? 0;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (sources![middle]!.execution < firstFollowing) low = middle + 1;
      else high = middle;
    }
    const following = sources?.[low];
    const last = lastRowByTurn.get(turnId);
    if (following) {
      const position = following.row * 2;
      const atAnchor = before.get(following.row);
      if (atAnchor) atAnchor.push(row);
      else before.set(following.row, [row]);
      if (!last || position >= last.position) lastRowByTurn.set(turnId, { row, position });
    } else {
      // Subsequent chains without a following source belong after this same
      // Turn's latest injected row, even when other Turns share its gap.
      appendToTurn(row, turnId);
    }
  }
  for (const [runId, execution] of terminalFailures) {
    const turnId = identity(runId);
    const failure = execution ? readableFailure(execution) : failures.connection_failed;
    appendToTurn(
      {
        id: `failure:${turnId}`,
        turnId,
        role: 'system',
        systemKind: 'turn_failure',
        text: [failure.description, failure.suggestion].filter(Boolean).join(' '),
        failure: {
          summary:
            modelFailureDetail(execution) === 'empty_response'
              ? displayText('settings', 'noModelReply')
              : displayText('settings', 'modelServiceUnreachable'),
          reasonCode: 'model_reconnect_exhausted',
        },
        settled: true,
        status: 'failed',
      },
      turnId,
    );
  }
  const originalRows = modeled.slice();
  modeled.length = 0;
  const emit = (first: DesktopMessage) => {
    modeled.push(first);
    for (let row = after.get(first); row; row = after.get(row)) modeled.push(row);
  };
  for (const [index, row] of originalRows.entries()) {
    for (const connection of before.get(index) ?? []) emit(connection);
    emit(row);
  }
  for (const row of unanchored) emit(row);
}
