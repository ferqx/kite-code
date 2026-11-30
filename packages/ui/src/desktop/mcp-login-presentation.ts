import type { Message } from './types';

export const mcpLoginLabels = {
  required: '等待登录',
  preparing: '准备登录',
  approval: '等待授权审批',
  authorizing: '正在授权',
  authenticated: '已登录 · 工具未执行',
  later: '未登录 · 工具未执行',
  denied: '未批准登录',
  failed: '登录失败',
  cancelled: '登录已取消',
  unknown: '授权结果待确认',
} satisfies Record<NonNullable<Message['mcpLogin']>, string>;

const settledLabels: Partial<typeof mcpLoginLabels> = {
  authenticated: 'MCP 登录成功',
  later: 'MCP 登录已跳过',
  denied: '未批准 MCP 登录',
  failed: 'MCP 登录失败',
  cancelled: 'MCP 登录已取消',
  unknown: 'MCP 登录结果待确认',
};

/** Keep the outcome visible after the live status clears, including in a folded trace. */
export function mcpLoginTraceOutcome(steps: readonly Message[]): string | undefined {
  const outcomes = steps.flatMap((step) => {
    if (step.role !== 'tool' || !step.settled || step.executionUnconfirmed || !step.mcpLogin)
      return [];
    const label = settledLabels[step.mcpLogin];
    return label ? [label] : [];
  });
  if (outcomes.length < 2) return outcomes[0];
  return outcomes.includes('MCP 登录失败')
    ? 'MCP 登录失败'
    : new Set(outcomes).size === 1
      ? outcomes[0]
      : 'MCP 登录结果';
}
