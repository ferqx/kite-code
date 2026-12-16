import { createContext, useContext } from 'react';

// These controls are also rendered by the read-only browser without a desktop runtime.
const defaults = {
  spinnerLoading: '加载中',
  editAndResend: '编辑并重发',
  checkBranchCreation: '查询分支创建结果',
  branchFromHere: '从此处创建分支',
  messageCopied: '已复制消息',
  copyFailedTryAgain: '复制失败，请重试',
  copyUserMessage: '复制本轮用户消息',
  copySubagentReport: '复制子 Agent 报告',
  copyAgentReply: '复制本轮Agent回复',
};
export const SharedLabels = createContext<(key: keyof typeof defaults) => string>(
  (key) => defaults[key],
);
export function useSharedLabels() {
  return useContext(SharedLabels);
}
