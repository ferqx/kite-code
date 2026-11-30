import type { Message } from './types';

const mcpLoginLabels = {
  required: '等待登录',
  preparing: '准备登录',
  approval: '等待授权审批',
  authorizing: '正在授权',
  authenticated: '已登录',
  later: '未登录',
  denied: '未批准登录',
  failed: '登录失败',
  cancelled: '登录已取消',
  unknown: '授权结果待确认',
} satisfies Record<NonNullable<Message['mcpLogin']>, string>;

const originalCallUnknown = '原调用结果待确认';

export function mcpLoginToolLabel(message: Message): string | undefined {
  const login = message.mcpLogin;
  if (!login) return;
  const label =
    login === 'failed' && message.mcpLoginFailure
      ? `登录失败 · ${message.mcpLoginFailure}`
      : mcpLoginLabels[login];
  if (!message.settled) return label;
  if (message.status === 'unknown') return `${label} · ${originalCallUnknown}`;
  if (message.status === 'failed' && (login === 'authenticated' || login === 'later'))
    return `${label} · 工具未执行`;
  return label;
}

const settledLabels: Partial<typeof mcpLoginLabels> = {
  authenticated: 'MCP 登录成功',
  later: 'MCP 登录已跳过',
  denied: '未批准 MCP 登录',
  failed: 'MCP 登录失败',
  cancelled: 'MCP 登录已取消',
  unknown: 'MCP 登录结果待确认',
};

/** A pending interaction keeps priority while the original call's uncertainty stays visible. */
export function mcpLoginTraceOutcome(
  steps: readonly Message[],
  interaction?: string,
): string | undefined {
  const outcomes = new Set<string>();
  let unconfirmedCall = false;
  for (const step of steps) {
    if (step.role !== 'tool' || !step.settled || step.executionUnconfirmed || !step.mcpLogin)
      continue;
    const label = settledLabels[step.mcpLogin];
    if (!label) continue;
    outcomes.add(label);
    unconfirmedCall ||= step.status === 'unknown';
  }
  const label =
    interaction ??
    (outcomes.size < 2
      ? outcomes.values().next().value
      : outcomes.has('MCP 登录失败')
        ? 'MCP 登录失败'
        : 'MCP 登录结果');
  return label && unconfirmedCall ? `${label} · ${originalCallUnknown}` : label;
}
