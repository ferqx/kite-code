import type { Message } from '@kite-ai/client';
import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import { imageRequestOutcomeUnknown } from './native-image-failure';
import type { NativeRunFact, NativeToolExecution } from './tool-messages-bridge';

const reasons = ['connection_failed', 'provider_unavailable', 'stream_incomplete'];
const failures = {
  connection_refused: {
    description: '模型服务拒绝了连接，当前地址没有可用的服务响应。',
    suggestion: '请确认服务已启动，并检查服务地址和代理设置后再试。',
  },
  connection_timeout: {
    description: '连接模型服务超时，未能及时取得响应。',
    suggestion: '请检查网络和代理是否可用，确认模型服务可以访问后再试。',
  },
  name_resolution_failed: {
    description: '无法解析模型服务的地址，因此未能建立连接。',
    suggestion: '请检查服务地址是否正确，以及网络、域名解析和代理设置。',
  },
  connection_interrupted: {
    description: '与模型服务的连接在传输过程中中断，未收到完整回复。',
    suggestion: '请检查网络或代理连接是否稳定，稍后再试。已有消息和执行结果已保留。',
  },
  rate_limited: {
    description: '模型服务限制了请求频率，暂时拒绝继续响应。',
    suggestion: '请稍后再试；如果反复发生，请检查所用服务的请求额度或并发限制。',
  },
  request_timeout: {
    description: '模型服务处理或传输回复超时，未能完成请求。',
    suggestion: '请稍后再试；如果持续超时，请检查服务状态和网络连接。',
  },
  service_unavailable: {
    description: '模型服务暂时不可用，或处理请求时发生故障。',
    suggestion: '请稍后再试；如果持续失败，请检查模型服务的运行状态。',
  },
  stream_incomplete: {
    description: '模型服务的回复提前结束，未收到完整结果。',
    suggestion: '请检查服务状态及网络或代理连接，稍后再试。已有消息和执行结果已保留。',
  },
  empty_response: {
    description: '模型结束了请求，但没有返回可显示的回复。',
    suggestion: '可以重新发送，或切换模型后再试。',
  },
  connection_failed: {
    description: '无法与模型服务建立连接，重连后仍未恢复。',
    suggestion: '请检查网络、代理和模型服务地址，确认服务可以访问后再试。',
  },
};
function modelFailureDetail(execution: NativeToolExecution | undefined) {
  const result = execution?.result;
  const failure =
    result && typeof result === 'object' && !Array.isArray(result) ? result.modelFailure : null;
  return failure && typeof failure === 'object' && !Array.isArray(failure) ? failure.detail : null;
}

function readableFailure(execution: NativeToolExecution) {
  const result = execution.result;
  const message = providerFailureText(execution);
  if (message) return { description: `模型服务返回 ${message}` };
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

/** One process row per actual retry chain; no new attempt or failure inferred from elapsed time. */
export function nativeModelConnections(
  modeled: DesktopMessage[],
  messages: readonly Message[],
  executions: readonly NativeToolExecution[],
  runs: ReadonlyMap<string, NativeRunFact>,
  storeId: string,
  sessionId: string,
  identity: (runId: string) => string,
) {
  const models = executions.filter(
    (execution) =>
      execution.kind === 'model' &&
      execution.parentExecutionId == null &&
      execution.originStoreId === storeId &&
      execution.sessionId === sessionId &&
      execution.runId &&
      runs.has(execution.runId),
  );
  const roots = new Map<string, string>();
  const chains = new Map<
    string,
    { execution: NativeToolExecution; retry: NonNullable<NativeToolExecution['modelRetry']> }
  >();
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
      !reasons.includes(retry.reason) ||
      retry.previousExecutionId === execution.id ||
      (previous && (previous.runId !== execution.runId || previous.status !== 'failed'))
    )
      continue;
    const root =
      retry.attempt === 2
        ? retry.previousExecutionId
        : previous?.modelRetry?.attempt === retry.attempt - 1
          ? roots.get(previous.id)
          : undefined;
    // A clipped prefix can take away the original identity of the row.
    if (!root) continue;
    roots.set(execution.id, root);
    chains.set(root, { execution, retry });
  }
  if (!chains.size) return;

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
  const receiving = new Set<string>(),
    receivingNonEmpty = new Set<string>();
  const retryLeaves = new Map(
    [...chains.values()].map(({ execution }) => [execution.id, execution.runId]),
  );
  for (const message of messages) {
    let latestSource = -1;
    for (const id of message.sourceIds ?? []) {
      latestSource = Math.max(latestSource, lastExecution.get(id) ?? -1);
      if (
        !message.originMessage &&
        message.sessionId === sessionId &&
        retryLeaves.has(id) &&
        retryLeaves.get(id) === message.runId
      ) {
        if (message.firstOutput || message.content) receiving.add(id);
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
    const execution = originalPositions.get(message.id) ?? -1;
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
  for (const [root, { execution, retry }] of chains) {
    const run = runs.get(execution.runId!)!;
    const emptyResponse = [byId.get(root), byId.get(retry.previousExecutionId), execution].some(
      (attempt) => modelFailureDetail(attempt) === 'empty_response',
    );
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
      ((emptyResponse ? receivingNonEmpty : receiving).has(execution.id) &&
        !retryable(execution) &&
        !(imageOutcomeUnknown && execution.status === 'failed'));
    const cancelled = run.status === 'cancelled' || execution.status === 'cancelled';
    const canRetry = maxRetries === null || attempt < maxRetries;
    const exhausted =
      !run.isActive &&
      run.status === 'failed' &&
      run.reason === 'model_reconnect_exhausted' &&
      latestByRun.get(run.id)?.id === execution.id;
    const finishing = run.isActive && run.status === 'running' && !canRetry && retryable(execution);
    const stopping =
      run.isActive &&
      run.status === 'cancelling' &&
      !connected &&
      latestByRun.get(run.id)?.id === execution.id;
    const pending =
      run.isActive &&
      run.status === 'running' &&
      !connected &&
      latestByRun.get(run.id)?.id === execution.id &&
      ((retryable(execution) && canRetry) ||
        ['planned', 'dispatching', 'running'].includes(execution.status));
    const row: DesktopMessage = {
      id: `native-model-connection:${identity(run.id)}:${root}`,
      turnId,
      role: 'system',
      systemKind: 'model_connection',
      title: emptyResponse
        ? connected
          ? '模型已返回回复'
          : exhausted
            ? '回复重试失败'
            : pending
              ? '模型未返回回复，正在重试'
              : stopping
                ? '正在停止回复重试'
                : cancelled
                  ? '回复重试已停止'
                  : '回复重试未完成'
        : connected
          ? '已重新连接模型服务'
          : exhausted
            ? '重连失败'
            : pending
              ? '正在重新连接模型服务'
              : stopping
                ? '正在停止重新连接'
                : cancelled
                  ? '重新连接已停止'
                  : '重新连接未完成',
      text: `第 ${maxRetries === null ? attempt : `${attempt}/${maxRetries}`} 次${emptyResponse ? '重试' : '重连'}`,
      ...(exhausted ? { modelConnectionFailure: readableFailure(execution) } : {}),
      settled: !pending && !stopping && !finishing,
      status: connected
        ? 'completed'
        : pending || stopping
          ? 'running'
          : finishing
            ? 'waiting'
            : cancelled
              ? 'cancelled'
              : 'failed',
    };
    // Keep the row before its retry output or subsequent work, after the original
    // attempt's partial text. The surrounding Turn owns collapse and reading state.
    const rootIndex = firstExecution.get(root);
    const firstFollowing = rootIndex === undefined ? firstRetry.get(root)! : rootIndex + 1;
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
    } else if (last) {
      // Subsequent chains without a following source belong after this same
      // Turn's latest injected row, even when other Turns share its gap.
      after.set(last.row, row);
      lastRowByTurn.set(turnId, { row, position: last.position });
    } else {
      unanchored.push(row);
      lastRowByTurn.set(turnId, { row, position: modeled.length * 2 });
    }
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
