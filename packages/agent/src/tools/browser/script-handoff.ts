import type { Json } from '../../extensions';
import type { AgentRuntime } from '../../runtime';
import type { AgentRuntime as AgentRuntimeCore } from '../../runtime/core';

type Runtime = Pick<AgentRuntime, 'getCommand' | 'getExecution'> &
  Partial<
    Pick<AgentRuntime, 'getSession' | 'listMessages'> &
      Pick<AgentRuntimeCore, 'readResumeModelSource'>
  >;

const record = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

// This signal only lets the caller re-observe a retained page. It never
// authorizes input, login or a submission. Don't search pasted text, and
// don't treat an unrelated command followed by "continue" as a new grant.
export function requestsBrowserContinuation(text: string) {
  const value = text.trim();
  if (
    !value ||
    /[\x60]|(?:不要|暂停|停止|先别|暂不|别|不再|不能|不可|勿).{0,8}(?:继续|恢复|接着|操作|浏览器|网页)|\b(?:stop|don['’]t|do not|never|not yet|hold off)\b/i.test(
      value,
    )
  )
    return false;

  // A status report can prefix a request, but is never enough on its own.
  const request = value
    .replace(
      /^我?(?:已经?|刚刚)?(?:(?:完成|通过)了?(?:滑块验证|验证|登录|确认|操作)?|(?:验证|登录|确认|操作|处理)(?:已?完成|好|通过|成功)?|搞定|好)了?[，,。！!\s]+/,
      '',
    )
    .replace(/^(?:i(?:'ve| have)? )?(?:done|verified|logged in|signed in|finished)[,.\s]+/i, '');
  const firstLine = request.split(/[\r\n]/, 1)[0]!;
  return firstLine.split(/[。！!；;]+/).some((line, index) => {
    const command = line.trim().replace(/^(?:现在)?(?:请|可以|麻烦你)\s*/, '');
    const clause = command.split(/[，,]/, 1)[0]!.trim();
    if (index === 0 && (command === clause || request !== value)) {
      if (/^(?:继续|接着|恢复)(?:吧|了|操作|执行|刚才的操作)?$/.test(clause)) return true;
      if (/^(?:please )?(?:resume|continue|proceed)\.?$/i.test(clause)) return true;
    }
    // Targeted instructions can follow conditions. Require a complete
    // object, so "browser task documentation" cannot resume a task.
    const target =
      /^(?:继续|接着|恢复|重新(?:查看|读取|检查|选中)|回到|切回)\s*(?:操作|查看|读取|检查|使用)?(.+)$/.exec(
        clause,
      )?.[1];
    if (target) {
      if (
        /^(?:刚才的?|之前的?|上次的?|原来的?|原有的?|原|该|这个)?(?:网页|页面|标签页?|浏览器|内置浏览器)(?:操作|任务|流程|浏览)?$/.test(
          target,
        )
      )
        return true;
      if (/^(?:刚才|之前|上次|原来)的(?:预约|表单|订单|预订|查询|登录|操作)$/.test(target))
        return true;
    }
    return /^(?:please )?(?:resume|continue|proceed) (?:on |with |in )?(?:the |that |my )?(?:original |retained |previous )?(?:page|tab|browser|booking|reservation|form|order)(?: with (?:fresh|new|updated) (?:observations?|snapshots?))?\.?$/i.test(
      clause,
    );
  });
}

// Only a direct user command that was applied *after* the handoff and was
// visible to this exact model decision may lift the hold. Job results, model
// output, later queued instructions and child-agent messages cannot do so.
export async function continuationSequence(
  host: Runtime | undefined,
  sessionId: string,
  executionId: string,
  afterSeq: string,
  signal = new AbortController().signal,
): Promise<bigint> {
  if (!host?.listMessages || !host.getSession) return 0n;
  signal.throwIfAborted();
  const tool = await host.getExecution(executionId);
  const decision = record(tool?.decisionSource);
  if (
    !tool?.runId ||
    tool.sessionId !== sessionId ||
    tool.definitionId !== 'browser.execute' ||
    decision?.kind !== 'model_decision' ||
    typeof decision.modelExecutionId !== 'string'
  )
    return 0n;
  const model = await host.getExecution(decision.modelExecutionId);
  const indexedSource = record(model?.decisionSource);
  if (
    model?.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.runId !== tool.runId ||
    model.sessionId !== sessionId ||
    model.originStoreId !== tool.originStoreId ||
    model.originCommandId !== tool.originCommandId ||
    indexedSource?.kind !== 'model_request' ||
    !Array.isArray(indexedSource.sourceIds)
  )
    return 0n;
  const session = await host.getSession(sessionId);
  if (!session || session.parentSessionId !== null || session.rootSessionId !== sessionId)
    return 0n;
  // Compact production model provenance retains the source index but moves
  // the full continuation/high-water boundary to its immutable source body.
  // Reopen that exact sealed artifact through the existing authenticated
  // Runtime reader; never infer visibility from the latest Session state.
  const origin = await host.getCommand(tool.originCommandId);
  if (
    !origin ||
    origin.sessionId !== sessionId ||
    origin.originStoreId !== tool.originStoreId ||
    origin.status !== 'applied' ||
    origin.cancelRequestedAt !== null
  )
    return 0n;
  let source = indexedSource;
  if (indexedSource.sourceBody !== undefined) {
    if (!host.readResumeModelSource) return 0n;
    source = await host.readResumeModelSource(model, origin.subjectId, signal);
    if (
      source.kind !== 'model_request' ||
      !Array.isArray(source.sourceIds) ||
      JSON.stringify(source.sourceIds) !== JSON.stringify(indexedSource.sourceIds)
    )
      return 0n;
  }
  const upperSeq = record(source.continuation)?.sourceHistoryUpperSeq;
  if (
    typeof upperSeq !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(upperSeq) ||
    BigInt(upperSeq) <= BigInt(afterSeq)
  )
    return 0n;
  signal.throwIfAborted();
  const messages = await host.listMessages(sessionId, {
    afterSeq,
    upperSeq,
    newestFirst: true,
    limit: 200,
  });
  const message = messages.find(
    (m) =>
      m.sessionId === sessionId &&
      m.runId === tool.runId &&
      m.status === 'complete' &&
      m.role === 'user' &&
      m.originCommandId &&
      m.sourceIds?.length === 1 &&
      m.sourceIds[0] === m.originCommandId &&
      !m.agentMessage &&
      !m.agentResult,
  );
  if (
    !message?.originCommandId ||
    !Array.isArray(source.sourceIds) ||
    !source.sourceIds.includes(message.originCommandId)
  )
    return 0n;
  const command = await host.getCommand(message.originCommandId);
  const request = record(command?.request);
  const receipt = record(command?.receipt);
  if (
    !command ||
    command.sessionId !== sessionId ||
    command.originStoreId !== tool.originStoreId ||
    command.status !== 'applied' ||
    command.cancelRequestedAt !== null ||
    BigInt(command.seq) <= BigInt(afterSeq) ||
    request?.kind !== command.kind ||
    request.content !== message.content ||
    receipt?.runId !== tool.runId ||
    (command.kind === 'run.start'
      ? command.id !== tool.originCommandId
      : !['input.steer', 'input.follow_up'].includes(command.kind) ||
        message.inputKind !== command.kind ||
        receipt.messageId !== message.id ||
        receipt.outcome !== 'input_applied' ||
        (command.kind === 'input.steer' && request.targetRunId !== tool.runId))
  )
    return 0n;
  signal.throwIfAborted();
  return origin.subjectId === command.subjectId && requestsBrowserContinuation(message.content)
    ? BigInt(command.seq)
    : 0n;
}
