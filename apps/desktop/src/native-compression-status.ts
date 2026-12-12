import type { Execution, Run } from '@kite-ai/client';
import type { NativeCompressionSubmission } from './native-bridge';

export function compressionInFlight({ phase, run }: NativeCompressionSubmission): boolean {
  return (
    phase === 'saved' ||
    phase === 'submitting' ||
    phase === 'unknown' ||
    phase === 'accepted' ||
    !!run?.isActive
  );
}

type CompressionActivity = {
  readonly session: { readonly id: string };
  readonly runs: readonly Run[];
  readonly executions: readonly Execution[];
};

type HistoricalShellRead = { runId: string; originStoreId: string };
type CompressionBlocker =
  | 'compression_run_active'
  | 'compression_execution_active'
  | 'compression_execution_outcome_unknown'
  | 'compression_shell_read_unverified';

export function finishedShellReadRun(
  run: Run | undefined,
  sessionId: string,
  read: HistoricalShellRead,
): boolean {
  return (
    !!run &&
    run.id === read.runId &&
    run.sessionId === sessionId &&
    run.originStoreId === read.originStoreId &&
    !run.isActive &&
    ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)
  );
}

/** Missing historical Runs require an exact read in Main before submission. */
export function manualCompressionAdmission(view: CompressionActivity): {
  blocker?: CompressionBlocker;
  historicalShellReads: readonly HistoricalShellRead[];
} {
  const historicalShellReads: HistoricalShellRead[] = [];
  if (view.runs.some((run) => run.isActive))
    return { blocker: 'compression_run_active', historicalShellReads };
  if (view.executions.some(({ status }) => ['planned', 'dispatching', 'running'].includes(status)))
    return { blocker: 'compression_execution_active', historicalShellReads };

  const runs = new Map(view.runs.map((run) => [run.id, run]));
  for (const execution of view.executions) {
    if (execution.status !== 'outcome_unknown') continue;
    if (
      execution.kind !== 'tool' ||
      execution.definitionId !== 'shell.read' ||
      execution.definitionVersion !== '1' ||
      execution.sessionId !== view.session.id ||
      !execution.runId ||
      !execution.originStoreId
    )
      return { blocker: 'compression_execution_outcome_unknown', historicalShellReads };

    const read = { runId: execution.runId, originStoreId: execution.originStoreId };
    const run = runs.get(read.runId);
    if (!run) historicalShellReads.push(read);
    else if (!finishedShellReadRun(run, view.session.id, read))
      return { blocker: 'compression_shell_read_unverified', historicalShellReads };
  }
  return { historicalShellReads };
}

const failureReasons = new Map<string, string>([
  ['input_busy', '当前会话仍有工作，请结束后再压缩'],
  ['session_busy', '当前轮次仍在执行，请等它结束后再压缩'],
  ['recovery_required', '会话有待恢复的执行记录，请先核对原任务'],
  ['session_recovery_required', '会话有待恢复的执行记录，请先核对原任务'],
  ['context_rewound', '会话已切换上下文版本，请核对后再压缩'],
  ['model_unavailable', '当前会话的模型不可用，请检查模型设置'],
  ['compression_run_active', '当前轮次仍在执行，请等它结束后再压缩'],
  ['compression_input_submitting', '上一条输入仍在提交，请等待提交结果'],
  ['compression_waiting_for_answer', '当前轮次正在等你回答问题或确认计划'],
  ['compression_execution_active', '会话里还有排队或正在执行的工具操作'],
  ['compression_execution_outcome_unknown', '会话里还有结果未核实的工具执行，请先核对执行轨迹'],
  ['compression_shell_read_unverified', '无法确认旧 Shell 读取所属的轮次已经结束'],
  ['execution_group_fenced', '会话正在受另一项未结清的操作保护，请先核对该操作的结果'],
  ['input_pending', '会话里还有输入等待执行接收'],
  ['context_view_unavailable', '当前会话读取尚未就绪，请等会话加载后重试'],
  ['compression_permission_unverified', '无法确认当前会话的权限，请刷新会话后重试'],
  ['compression_execution_unverified', '无法确认当前轮次是否结束，请刷新会话后核对'],
  ['native_generation_changed', '桌面连接已重新建立，请在当前会话再次发起压缩'],
  ['native_selection_changed', '所选会话已切换，请在目标会话再次发起压缩'],
  ['context_observation_changed', '这次读取的上下文已经过期，请重新读取'],
  ['context_selection_changed', '所选上下文已变化，请重新核对会话'],
  ['compression_selection_changed', '当前压缩点或所选上下文已变化，请重新核对会话'],
  ['compression_context_changed', '压缩期间有新内容进入了上下文'],
  ['compression_conflict', '这次压缩使用的压缩点已发生变化'],
  ['workspace_identity_unavailable', '工作区路径当前不可确认，请检查工作区是否仍可访问'],
  ['permission_denied', '当前身份没有在此会话中发起压缩的权限'],
  ['child_session_readonly', '子会话为只读，请回到主会话操作'],
  ['group_root_required', '只能从主会话发起手动压缩'],
  ['capability_unavailable', '当前连接的 Kite 服务未提供手动压缩能力'],
  ['compression_unavailable', '当前会话没有可用的压缩配置'],
  ['compression_slot_conflict', '当前会话配置了多个压缩实现'],
  ['compression_no_new_messages', '当前没有可新增压缩的内容'],
  ['compression_not_reducible', '当前上下文可缩减的内容不足'],
  ['compression_insufficient_space', '模型输入窗口不足以生成这次摘要'],
  ['compression_content_unsupported', '当前上下文包含压缩功能无法处理的历史内容'],
  ['compression_summary_invalid', '模型返回的摘要未通过压缩校验'],
  ['compression_configuration_invalid', '当前压缩配置未通过校验'],
  ['image_delivery_pending', '会话中仍有未完成交付的图片，请先继续原任务'],
  ['context_item_too_large', '读取所选上下文时，有一条记录超出了大小限制'],
  ['compression_reset_unsafe', '恢复完整上下文会超出当前模型的输入预算'],
  ['model_response_incomplete', '模型摘要传输中断，未收到完整响应'],
  ['model_connection_failed', '无法连接模型服务生成摘要'],
  ['model_provider_unavailable', '模型服务暂时无法生成摘要'],
  ['model_authentication_failed', '模型服务拒绝了当前连接的凭据'],
  ['model_permission_denied', '当前模型连接没有执行这次摘要请求的权限'],
  ['model_payment_required', '模型服务要求处理计费'],
  ['model_body_storage_full', 'Kite 数据磁盘空间不足'],
  ['worker_unavailable', '读取会话时，本地会话服务暂不可用'],
  ['service_unavailable', 'Kite 服务暂不可用'],
  ['service_draining', 'Kite 服务正在关闭'],
  ['service_shutdown', 'Kite 服务关闭时中断了压缩'],
  ['execution_failed', '执行记录未提供更具体的失败原因'],
]);

function isFailureCode(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(value);
}

export function compressionFailureReason(value: unknown): string | undefined {
  const code = compressionFailureCode(value);
  return code ? (failureReasons.get(code) ?? `错误代码 ${code}`) : undefined;
}

function compressionFailureCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return isFailureCode(value) ? value : undefined;
  const { reason, code, message } = value as {
    reason?: unknown;
    code?: unknown;
    message?: unknown;
  };
  return [reason, code, message].find(isFailureCode);
}

const uncertainReceipts = new Set([
  'network_outcome_unknown',
  'native_request_failed',
  'invalid_response',
  'response_too_large',
  'compression_scope_mismatch',
  'compression_receipt_mismatch',
  'compression_run_unavailable',
]);

export function manualCompressionFailure(value: unknown, rejected = false) {
  const code = compressionFailureCode(value);
  const outcomeUnknown = !rejected && (!code || uncertainReceipts.has(code));
  if (outcomeUnknown)
    return { outcomeUnknown, message: '压缩结果待核对，请从「会话工具」的 Context 查询原结果。' };
  if (code === 'compression_intent_pending' || code === 'compression_intent_already_saved')
    return {
      outcomeUnknown,
      message: '当前会话有一项压缩或重置等待核对，请在「会话工具」的 Context 查询。',
    };
  const reason = compressionFailureReason(value);
  return {
    outcomeUnknown,
    message: reason ? `无法手动压缩。${reason}。` : '手动压缩被拒绝，服务未返回具体原因。',
  };
}
