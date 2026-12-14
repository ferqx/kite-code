import {
  BookOpen01Icon,
  BotIcon,
  BubbleChatIcon,
  Edit02Icon,
  File01Icon,
  Folder01Icon,
  GitBranchIcon,
  Globe02Icon,
  Image02Icon,
  Search01Icon,
  Shield01Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UserQuestion01Icon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { browserControlIcon } from './browser-control-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { cn } from './lib/utils';
import { mcpLoginToolLabel } from './mcp-login-presentation';
import { statusLabel } from './status';
import type { Message } from './types';
import { webFetchBatchDisplay } from './web-fetch-batch-display';

const TOOL_LABELS: Record<string, string> = {
  ask_user: '询问用户',
  browser_execute: '浏览器操作',
  edit_file: '编辑',
  list_mcp_resources: '列出 MCP 资源',
  list_mcp_tools: '列出 MCP 工具',
  load_skill: '加载技能',
  mcp_tool: '运行 MCP 工具',
  'planning.write': '写入方案',
  read_file: '读取文件',
  view_images: '查看图像',
  generate_image: '生成图片',
  visualize: '可视化设计',
  read_mcp_resource: '读取 MCP 资源',
  read_skill_resource: '读取技能资料',
  request_plan_review: '请求计划审阅',
  shell_execute: '运行',
  skill: '使用 Skill',
  task: '运行子 Agent 任务',
  tool_search: '搜索工具',
  update_plan: '更新计划',
  web_fetch: '读取网页',
  web_search: '网页搜索',
  write_file: '写入',
  write_plan: '编写计划',
};

function confirmedToolFailure(message: Message): boolean {
  return (
    message.status === 'failed' &&
    !executionUnconfirmed(message) &&
    message.dispatchCommitted !== false &&
    message.approval?.state !== 'rejected' &&
    message.approval?.state !== 'cancelled' &&
    !message.decisionRefresh &&
    !message.fileEditBatchRejectedMember &&
    !message.mcpLogin &&
    !message.ask?.cancelled
  );
}

export function toolFailureTitle(message: Message): string | undefined {
  if (isShellMessage(message)) {
    const commandFailure = shellCommandFailureTitle(message);
    if (commandFailure) return commandFailure;
    if (confirmedToolFailure(message))
      return {
        execute: undefined,
        launch: undefined,
        read: '命令输出读取失败',
        wait: '等待命令失败',
        stop: '命令停止请求失败',
      }[shellOperation(message)];
    return undefined;
  }
  if (!confirmedToolFailure(message)) return undefined;
  if (message.toolName === 'edit_file') return '编辑失败';
  if (message.toolName === 'read_file') return message.failureTitle ?? '文件读取失败';
  if (message.toolName === 'planning.write') return message.failureTitle ?? '计划保存失败';
  return message.failureTitle;
}

export function toolTitle(message: Message): string {
  if (message.toolName === 'edit_file') {
    if (confirmedToolFailure(message)) return '编辑失败';
    if (
      message.status === 'completed' &&
      (message.dispatchCommitted !== false || message.fileEditBatchAppliedMember)
    )
      return '已编辑';
  }
  const failure = isShellMessage(message)
    ? confirmedToolFailure(message)
      ? message.failureTitle
      : undefined
    : toolFailureTitle(message);
  if (failure) return failure;
  const label = toolActionTitle(message);
  if (
    message.toolName === 'web_search' &&
    message.approval?.state !== 'rejected' &&
    !message.toolStopping &&
    message.dispatchCommitted !== false &&
    !message.decisionRefresh &&
    !executionUnconfirmed(message)
  ) {
    if (message.status === 'completed') return '搜索了';
    if (message.status === 'running' && message.dispatchCommitted === true) return '正在搜索';
  }
  if (
    !message.toolName ||
    !TOOL_LABELS[message.toolName] ||
    !['completed', 'failed'].includes(message.status ?? '') ||
    (message.status === 'failed' &&
      (message.toolName === 'load_skill' || message.toolName === 'read_skill_resource')) ||
    message.dispatchCommitted === false ||
    message.approval?.state === 'rejected' ||
    message.decisionRefresh
  )
    return label;
  if (message.toolName === 'web_fetch' && message.status === 'completed')
    return toolTarget(message) ? '已查询' : '已查询网页';
  if (completedBrowserTool(message))
    return toolTarget(message) ? '已完成浏览器操作' : usedBrowserLabel;
  return /^(读取|写入|修改|查找|列出|加载|运行|查看|搜索|使用|请求|更新|编写|创建|继续|调用|询问)/.test(
    label,
  )
    ? `已${label}`
    : label;
}

function toolActionTitle(message: Message): string {
  if (
    message.toolName &&
    [
      'read_file',
      'edit_file',
      'write_file',
      'planning.write',
      'shell_execute',
      'web_fetch',
    ].includes(message.toolName)
  )
    return TOOL_LABELS[message.toolName]!;
  const title = message.title?.trim();
  if (title && title !== message.toolName) return title;
  return (
    (message.toolName && TOOL_LABELS[message.toolName]) || title || message.toolName || '工具执行'
  );
}

type ShellSnapshot = {
  readonly shellId?: string;
  readonly mode?: 'finite' | 'service';
  readonly status?: 'running' | 'exited';
  readonly cursor?: number;
};

export function shellSnapshot(message: Message): ShellSnapshot | undefined {
  const shellTool =
    message.toolName === 'shell_execute' ||
    message.title === 'shell_read' ||
    message.title === 'shell_stop';
  if (!shellTool) return undefined;
  const fromArguments = message.arguments ?? {};
  let parsed: Record<string, unknown> | undefined;
  for (const candidate of [message.toolResult?.stdout, message.text]) {
    if (!candidate?.trim().startsWith('{')) continue;
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
        break;
      }
    } catch {
      // Ordinary shell output is not required to be JSON.
    }
  }
  const shellId =
    typeof parsed?.shellId === 'string'
      ? parsed.shellId
      : typeof parsed?.shell_id === 'string'
        ? parsed.shell_id
        : typeof fromArguments.shell_id === 'string'
          ? fromArguments.shell_id
          : undefined;
  const mode =
    parsed?.mode === 'service' || fromArguments.mode === 'service'
      ? ('service' as const)
      : parsed?.mode === 'finite' || fromArguments.mode === 'finite'
        ? ('finite' as const)
        : undefined;
  const status =
    parsed?.status === 'running' || parsed?.status === 'exited' ? parsed.status : undefined;
  const cursor = typeof parsed?.cursor === 'number' ? parsed.cursor : undefined;
  if (!shellId && !mode && !status) return undefined;
  return { shellId, mode, status, cursor };
}

export function shellSnapshotLabel(snapshot: ShellSnapshot): string {
  const kind = snapshot.mode === 'service' ? '长期服务' : '后台 Shell';
  const state =
    snapshot.status === 'running' ? '运行中' : snapshot.status === 'exited' ? '已退出' : '已受管';
  return `${kind} · ${state}`;
}

export function isShellMessage(message: Message): boolean {
  return (
    !!message.shell ||
    [
      'shell_execute',
      'shell.execute',
      'shell.launch',
      'shell.read',
      'shell.wait',
      'shell.stop',
    ].includes(message.toolName ?? '')
  );
}

function shellOperation(message: Message): NonNullable<Message['shell']>['operation'] {
  return (
    message.shell?.operation ??
    ({ 'shell.launch': 'launch', 'shell.read': 'read', 'shell.wait': 'wait', 'shell.stop': 'stop' }[
      message.toolName ?? ''
    ] as 'launch' | 'read' | 'wait' | 'stop' | undefined) ??
    'execute'
  );
}

export function shellCommand(message: Message): string | undefined {
  if (message.shell) return message.shell.command;
  if (typeof message.arguments?.command === 'string') return message.arguments.command;
  return shellOperation(message) === 'execute' || shellOperation(message) === 'launch'
    ? message.target
    : undefined;
}

export function shellCommandFailureTitle(message: Message): string | undefined {
  const operation = shellOperation(message);
  const jobStatus = message.shell?.jobStatus;
  if (
    executionUnconfirmed(message) ||
    message.approval?.state === 'cancelled' ||
    (operation !== 'execute' && operation !== 'launch') ||
    message.dispatchCommitted === false ||
    message.approval?.state === 'rejected' ||
    message.decisionRefresh ||
    (message.status !== 'failed' && message.status !== 'completed') ||
    jobStatus === 'outcome_unknown' ||
    ['planned', 'dispatching', 'running'].includes(jobStatus ?? '')
  )
    return;
  if (
    operation === 'execute' &&
    message.status === 'failed' &&
    (message.shell?.timedOut || message.toolResult?.terminationReason === 'timed_out')
  )
    return '命令执行超时';
  if (jobStatus === 'failed' || (operation === 'execute' && message.status === 'failed'))
    return '命令执行失败';
  return message.status === 'failed' ? '命令启动失败' : undefined;
}

export function shellTitle(message: Message): string {
  const failureTitle = toolFailureTitle(message);
  if (failureTitle) return failureTitle;
  const operation = shellOperation(message);
  const action = {
    execute: '运行命令',
    launch: '启动命令',
    read: '读取输出',
    wait: '等待命令',
    stop: '停止命令',
  }[operation];
  if (
    message.dispatchCommitted === false ||
    message.approval?.state === 'rejected' ||
    message.toolResult?.terminationReason === 'timed_out' ||
    message.shell?.timedOut ||
    message.shell?.jobStatus === 'outcome_unknown' ||
    (operation === 'execute' &&
      ['planned', 'dispatching', 'running'].includes(message.shell?.jobStatus ?? ''))
  )
    return action;
  if (
    message.status === 'completed' &&
    message.shell &&
    !message.shell.jobStatus &&
    !(operation === 'launch' && message.shell.accepted) &&
    !(operation === 'stop' && message.shell.cancelRequested)
  )
    return action;
  if (message.status === 'completed')
    return {
      execute: '已运行',
      launch: '已请求运行',
      read: '已读取输出',
      wait: '已等待命令',
      stop: '已请求停止',
    }[operation];
  return action;
}

export const usedBrowserLabel = '已使用浏览器';

function confirmedToolSuccess(message: Message) {
  return (
    message.status === 'completed' &&
    message.dispatchCommitted !== false &&
    message.approval?.state !== 'rejected' &&
    !message.decisionRefresh &&
    !message.executionUnconfirmed
  );
}

export function completedBrowserTool(message: Message) {
  return message.toolName === 'browser_execute' && confirmedToolSuccess(message);
}

/** Loading computer-use is setup for the browser action. Keep each receipt in the open trace. */
export function completedBrowserTrace(tools: readonly Message[]) {
  return (
    tools.some(completedBrowserTool) &&
    tools.every((item) => {
      if (!confirmedToolSuccess(item)) return false;
      if (item.toolName === 'browser_execute') return true;
      if (item.toolName === 'load_skill') return toolTarget(item) === 'computer-use';
      return (
        item.toolName === 'read_skill_resource' && toolTarget(item)?.startsWith('computer-use · ')
      );
    })
  );
}

export function toolTarget(message: Message): string | undefined {
  if (message.toolName === 'follow_up_agent') return undefined;
  if (isShellMessage(message)) {
    const operation = shellOperation(message);
    const command = shellCommand(message) ?? message.shell?.commandPreview;
    return operation === 'execute' || operation === 'launch'
      ? command
      : (message.target ?? command ?? message.shell?.shellId);
  }
  if (message.toolName === 'web_fetch') {
    if (message.target && /^请求 [2-5] 页$/.test(message.target)) return message.target;
    const urls = message.arguments?.urls;
    let address = message.arguments?.url;
    if (
      Array.isArray(urls) &&
      !Object.hasOwn(message.arguments!, 'url') &&
      urls.length >= 1 &&
      urls.length <= 5 &&
      urls.every((url) => typeof url === 'string' && url.length > 0)
    ) {
      if (urls.length > 1) return `请求 ${urls.length} 页`;
      address = urls[0];
    }
    const raw = message.target === '请求 1 页' ? address : (message.target ?? address);
    if (typeof raw !== 'string') return undefined;
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol)) return undefined;
      return url.host + (url.pathname === '/' ? '' : url.pathname);
    } catch {
      return undefined;
    }
  }
  if (message.target !== undefined) return message.target;
  const argument = (name: string) =>
    typeof message.arguments?.[name] === 'string' ? message.arguments[name] : undefined;
  if (message.changedFile) return message.changedFile;
  switch (message.toolName) {
    case 'load_skill':
      return argument('skill_id');
    case 'read_skill_resource':
      return [argument('skill_id'), argument('path')].filter(Boolean).join(' · ') || undefined;
    case 'browser_execute': {
      const purpose = argument('description')?.replace(/\s+/gu, ' ').trim();
      if (!purpose) return undefined;
      return [...purpose].length > 40 ? `${[...purpose].slice(0, 40).join('')}…` : purpose;
    }
    case 'read_file':
    case 'view_images':
    case 'edit_file':
    case 'write_file':
      return argument('path');
    case 'write_plan':
    case 'update_plan':
    case 'request_plan_review':
      return argument('title') ?? argument('plan_id');
    case 'ask_user':
      return argument('title') ?? argument('question');
    case 'tool_search':
      return argument('query');
    case 'list_mcp_resources':
      return argument('server');
    case 'list_mcp_tools':
    case 'mcp.tools.search':
      return argument('provider');
    case 'read_mcp_resource': {
      const server = argument('server');
      const uri = argument('uri');
      return [server, uri].filter(Boolean).join(' · ') || undefined;
    }
    case 'mcp_tool':
      return argument('tool') ?? argument('name') ?? argument('server');
    case 'skill':
      return argument('skill_id') ?? argument('path') ?? argument('activation_id');
    case 'task':
      return [
        argument('name') ?? argument('subagent_type'),
        argument('task_id') && `task_id ${argument('task_id')}`,
      ]
        .filter(Boolean)
        .join(' · ');
    default:
      return undefined;
  }
}

/** A verified human denial never reached the adapter; unknown or independently useful
 * result material is not classified as the bare denial receipt. */
export function confirmedUserRejection(message: Message): boolean {
  const plainDenial = (text?: string) => !text?.trim() || text.trim() === 'approval_denied';
  return (
    message.settled === true &&
    !message.executionUnconfirmed &&
    !message.decisionRefresh &&
    (message.status === 'failed' || message.status === 'rejected') &&
    message.dispatchCommitted === false &&
    message.approval?.source === 'user' &&
    message.approval.state === 'rejected' &&
    !!message.approval.interactionId &&
    !message.shell?.jobStatus &&
    !message.toolProgress &&
    message.toolResult?.exitCode === undefined &&
    message.toolResult?.terminationReason === undefined &&
    plainDenial(message.text) &&
    plainDenial(message.approval.reason) &&
    plainDenial(message.toolResult?.stderr) &&
    plainDenial(message.toolResult?.stdout)
  );
}

function hasToolIssue(message: Message): boolean {
  if (confirmedUserRejection(message)) return false;
  return (
    ['failed', 'rejected', 'unknown'].includes(message.status ?? '') ||
    ['rejected', 'unavailable', 'awaiting_user'].includes(message.approval?.state ?? '')
  );
}

export function needsResultDetails(message: Message): boolean {
  return (
    hasToolIssue(message) ||
    (message.status === 'cancelled' && message.toolName !== 'browser_execute') ||
    (message.status === 'not_executed' && !message.fileEditBatchRejectedMember) ||
    message.fileMissing === true
  );
}

/** Keep complete error material behind the item's own disclosure without repeating shared text. */
export function toolDetailText(message: Message): string {
  const parts: string[] = [];
  for (const value of [
    needsResultDetails(message) &&
    !(message.approval?.source === 'auto' && message.approval.state === 'approved')
      ? message.approval?.reason
      : undefined,
    message.toolResult?.stderr,
    message.toolResult?.stdout,
    message.text,
  ]) {
    if (
      !value?.trim() ||
      value.trim() === message.decisionRefresh ||
      parts.some((part) => part.includes(value))
    )
      continue;
    for (let index = parts.length - 1; index >= 0; index--)
      if (value.includes(parts[index]!)) parts.splice(index, 1);
    parts.push(value);
  }
  const content = parts.join('\n');
  // Only replace the model-facing wrapper of a confirmed, undispatched refusal.
  const review = message.approval;
  if (
    message.toolSummaryCategory === 'mcp' &&
    message.settled &&
    !message.executionUnconfirmed &&
    message.status === 'failed' &&
    message.dispatchCommitted === false
  ) {
    if (
      !review &&
      content ===
        'An identical MCP request was previously rejected. No new evidence was supplied. This tool was not executed. Do not resubmit the unchanged request.'
    )
      return '相同请求此前未通过审核。没有新的授权或依据，本次未重复送审，也未执行。';
    if (
      review?.source === 'auto' &&
      review.state === 'unavailable' &&
      !message.toolResult?.stderr &&
      !message.toolResult?.stdout
    ) {
      if (
        message.text.startsWith(
          'Automatic approval timed out without a decision. This operation was not executed',
        )
      )
        return '自动审核超时，本次调用未执行。可以稍后重试。';
      if (
        message.text.startsWith('Automatic approval could not complete: ') &&
        message.text.includes(
          'This operation was not executed. No approval or rejection decision was made.',
        )
      ) {
        const reason = message.text.includes('verified conversation')
          ? '未能准备审核所需的对话记录'
          : message.text.includes('payment issue')
            ? '审核模型账户需要检查付款状态'
            : message.text.includes('exceeded the')
              ? '审核内容超出模型限制'
              : message.text.includes('invalid decision')
                ? '审核模型返回的结果无效'
                : '自动审核未完成';
        return `${reason}，本次调用未执行。请稍后重试。`;
      }
    }
  }
  if (
    message.toolSummaryCategory === 'mcp' &&
    message.settled &&
    !message.executionUnconfirmed &&
    message.status === 'failed' &&
    message.dispatchCommitted === false &&
    review?.source === 'auto' &&
    review.state === 'rejected' &&
    review.reason &&
    content ===
      `Automatic approval did not authorize this tool; it was not executed. Reason: ${review.reason}\nContinue only the originally authorized work. Do not bypass this refusal through another tool or path.`
  )
    return `自动审核未通过，本次工具调用未执行。\n${review.reason}`;
  if (message.toolName === 'read_skill_resource' && message.status === 'failed') {
    const explanation = new Map([
      ['skill_resource_not_declared', '技能未声明此资料。请使用技能提供的资料路径。'],
      ['skill_resource_missing', '已安装的插件版本中缺少这份资料。'],
      ['skill_resource_changed', '资料内容与已安装的插件版本不一致。'],
      ['skill_resource_snapshot_unavailable', '无法核验已安装的插件版本，暂时无法读取共享资料。'],
      ['skill_resource_denied', '此资料路径超出了技能允许的读取范围。'],
    ]).get(content.trim());
    if (explanation) return `${explanation}\n${content}`;
  }
  return message.toolName === 'web_fetch' && content.trim() === 'web_timeout'
    ? `网页读取超时，网络请求或页面解析未在本次时限内完成。\n${content}`
    : content;
}

export function toolIcon(message: Message) {
  if (isShellMessage(message)) return TerminalIcon;
  switch (message.toolName) {
    case 'generate_image':
    case 'visualize':
    case 'view_images':
      return Image02Icon;
    case 'read_file':
    case 'read_mcp_resource':
    case 'mcp.resources.read':
    case 'load_skill':
    case 'read_skill_resource':
      return BookOpen01Icon;
    case 'tool_search':
    case 'list_mcp_tools':
    case 'mcp.tools.search':
      return Search01Icon;
    case 'edit_file':
    case 'write_file':
      return Edit02Icon;
    case 'browser_execute':
      return browserControlIcon;
    case 'web_search':
    case 'web_fetch':
      return Globe02Icon;
    case 'follow_up_agent':
      return BubbleChatIcon;
    case 'task':
    case 'spawn_agent':
    case 'send_agent_message':
    case 'wait_agent_events':
    case 'list_agents':
    case 'interrupt_agent':
      return BotIcon;
    case 'ask_user':
      return UserQuestion01Icon;
    case 'list_mcp_resources':
    case 'mcp.resources.list':
      return Folder01Icon;
    case 'git.worktree':
      return GitBranchIcon;
    case 'write_plan':
    case 'update_plan':
    case 'request_plan_review':
    case 'planning.read':
    case 'planning.write':
    case 'planning.review':
    case 'planning.update':
      return File01Icon;
    default:
      return Wrench01Icon;
  }
}

function activityAction(message: Message, trace = false): string {
  if (trace && isShellMessage(message))
    return {
      execute: '运行命令',
      launch: '启动后台 Shell',
      read: '查看命令输出',
      wait: '等待命令',
      stop: '请求停止命令',
    }[shellOperation(message)];
  if (trace && message.fileCreated) return '创建文件';
  switch (message.toolName) {
    case 'view_images':
      return '查看图像';
    case 'write_file':
      if (trace) return '写入文件';
      return '编辑文件';
    case 'edit_file':
      return '编辑文件';
    case 'planning.write':
      return TOOL_LABELS['planning.write']!;
    case 'read_file':
      return '读取文件';
    case 'shell_execute':
    case 'shell.launch':
      return '运行命令';
    case 'shell.read':
    case 'shell.wait':
      return '查看命令输出';
    case 'shell.stop':
      return '请求停止命令';
    case 'web_fetch':
      return '读取网页';
    case 'mcp_tool':
      return '调用 MCP 工具';
    case 'read_mcp_resource':
      return '读取资源';
    case 'list_mcp_resources':
      return '查看资源';
    case 'list_mcp_tools':
    case 'tool_search':
      return '查找工具';
    case 'skill':
      return '使用技能';
    case 'task':
      return '运行子 Agent 任务';
    case 'spawn_agent':
      return '创建子 Agent';
    case 'follow_up_agent':
      return '继续子 Agent 任务';
    case 'send_agent_message':
      return '发送 Agent 消息';
    case 'wait_agent_events':
    case 'list_agents':
      return '查看 Agent 进展';
    case 'interrupt_agent':
      return '请求中断 Agent';
    case 'ask_user':
      return '询问用户';
    case 'write_plan':
    case 'update_plan':
      return '更新计划';
    case 'request_plan_review':
      return '请求计划审阅';
    default:
      return (trace && (message.title || message.toolName)) || '使用工具';
  }
}

export function activityLabel(messages: readonly Message[]): string {
  return [...new Set(messages.map((message) => activityAction(message)))].join('');
}

export function toolTraceLabel(message: Message): string {
  const failure = toolFailureTitle(message);
  if (failure) return failure;
  if (message.fileCreated) return '已创建文件';
  if (isShellMessage(message)) return shellTitle(message);
  return toolTextFailed(message) ? toolActionTitle(message) : toolTitle(message);
}

export function toolTraceTitle(message: Message): string {
  const batch = webFetchBatchDisplay(message);
  const target = toolTarget(message);
  const multiplePages = isMultiPageFetch(message, target, batch?.pages.length);
  if (multiplePages && batch?.succeeded) return batch.label;
  if (multiplePages) return `${batch?.label ?? toolFailureTitle(message) ?? '读取网页'} 多个页面`;
  const label =
    batch?.succeeded && !target ? '已查询网页' : (batch?.label ?? toolTraceLabel(message));
  return [label, target?.replace(/\s+/g, ' ').trim().slice(0, 512)].filter(Boolean).join(' ');
}

export function isMultiPageFetch(message: Message, target: string | undefined, pageCount?: number) {
  return (
    message.toolName === 'web_fetch' &&
    (pageCount !== undefined ? pageCount > 1 : /^请求 [2-5] 页$/u.test(target ?? ''))
  );
}

export function toolTextFailed(message: Message): boolean {
  return traceStatus(message) === 'error' || message.shell?.jobStatus === 'failed';
}

/** Only verified operations on the summary allowlist contribute a phrase. */
export function completedToolSummary(message: Message): string | undefined {
  if (message.dispatchCommitted === false || message.approval?.state === 'rejected') return;
  if (isShellMessage(message)) {
    const shell = message.shell;
    if (shell?.operation !== 'execute' && shell?.operation !== 'launch') return;
    if (shell.timedOut || message.toolResult?.terminationReason === 'timed_out') return;
    if (
      (message.status === 'completed' && shell.jobStatus === 'succeeded') ||
      ((message.status === 'completed' || message.status === 'failed') &&
        shell.jobStatus === 'failed' &&
        Number.isSafeInteger(shell.exitCode) &&
        shell.exitCode !== 0)
    )
      return '运行了命令';
    return;
  }
  if (message.status !== 'completed') return;
  if (message.toolSummaryCategory === 'mcp' || message.toolName === 'mcp_tool')
    return '调用了 MCP 工具';
  if (message.toolSummaryCategory === 'skill' || message.toolName === 'load_skill')
    return '加载了技能';
  switch (message.toolName) {
    case 'read_file':
      return message.fileMissing ? '检查了文件' : '读取了文件';
    case 'write_file':
      return message.fileCreated ? '创建了文件' : '写入了文件';
    case 'edit_file':
      return '编辑了文件';
    case 'view_images':
    case 'reinspect_images':
      if ((message.toolImageCount ?? 0) > 0) return '查看了图片';
      return message.imageSourcesListed ? '查看了图片来源' : undefined;
    case 'web_fetch':
      return '读取了网页';
    case 'web_search':
      return '搜索了网页';
    case 'ask_user':
      return '询问了用户';
    default:
      return undefined;
  }
}

export function completedToolActions(messages: readonly Message[]): string {
  const actions = new Set<string>();
  for (const message of messages) {
    const action = completedToolSummary(message);
    if (action) actions.add(action);
  }
  return [...actions].join('');
}

/** New adapters emit checking; saved UI snapshots may still carry reviewing. */
export function automaticChecking(message: Message): boolean {
  return message.approval?.state === 'checking' || message.approval?.state === 'reviewing';
}

function stoppedDuringAutoCheck(message: Message): boolean {
  return (
    message.settled &&
    message.status === 'cancelled' &&
    message.approval?.source === 'auto' &&
    automaticChecking(message) &&
    (message.dispatchCommitted === false || (!message.toolProgress && !message.toolResult))
  );
}

export function executionUnconfirmed(message: Message): boolean {
  return (
    !!message.executionUnconfirmed &&
    !message.settled &&
    [
      'creating',
      'queued',
      'running',
      'waiting',
      'auto_checking',
      'auto_reviewing',
      'recovery_required',
    ].includes(message.status ?? '')
  );
}

export function approvalLabel(message: Message): string | undefined {
  if (executionUnconfirmed(message)) return undefined;
  const approval = message.approval;
  if (!approval) return;
  switch (approval.state) {
    case 'submitted':
      return '审批答复已提交';
    case 'submission_unconfirmed':
      return undefined;
    case 'unavailable':
      return '自动审批结果未知';
    case 'cancelled':
      return approval.source === 'auto' ? '自动审批已停止' : '审批已取消';
    case 'checking':
    case 'reviewing':
      return message.settled ? '自动审批已停止' : '正在自动审批';
    case 'awaiting_user':
      return message.settled ? undefined : '等待人工审批';
    case 'rejected':
      return approval.source === 'auto' ? '自动审批未通过' : '人工审批已拒绝';
    case 'approved':
      return approval.source === 'auto'
        ? '已自动批准'
        : approval.optionKind === 'scope' && approval.presentation
          ? `已人工批准 · ${approval.presentation.label}`
          : '已人工批准';
  }
}

export function ToolApproval({
  message,
  label,
  insideSummary = false,
  summaryFocused = false,
}: {
  message: Message;
  label: string;
  insideSummary?: boolean;
  summaryFocused?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (message.toolSummaryCategory === 'mcp' && !message.settled && automaticChecking(message))
    return (
      <span className="tool-approval" role="status" aria-label={label}>
        审核中
      </span>
    );
  if (confirmedUserRejection(message)) return <span className="tool-approval">{label}</span>;
  const approved = message.approval?.state === 'approved';
  const autoRejected = message.approval?.source === 'auto' && message.approval.state === 'rejected';
  const icon = approved ? ShieldCheckIcon : autoRejected ? ShieldAlertIcon : Shield01Icon;
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open || summaryFocused} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'tool-approval tool-approval-icon',
              approved && 'tool-approval-approved',
              autoRejected && 'tool-approval-rejected',
            )}
            role="img"
            aria-label={label}
            tabIndex={insideSummary ? undefined : 0}
          >
            <HugeiconsIcon icon={icon} aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent className="tool-approval-tooltip" side="top" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function createdChildTask(message: Message): boolean {
  if (message.toolName !== 'task' || message.status !== 'completed') return false;
  const output = message.toolResult?.stdout;
  if (!output) return false;
  try {
    const result: unknown = JSON.parse(output);
    return (
      !!result &&
      typeof result === 'object' &&
      'task_id' in result &&
      typeof result.task_id === 'string' &&
      result.task_id.length > 0
    );
  } catch {
    return false;
  }
}

export function executionLabel(message: Message, diagnostics: boolean) {
  if (message.fileEditBatchRejectedMember) return '';
  if (executionUnconfirmed(message)) return diagnostics ? '执行状态待核实' : '';
  const login = mcpLoginToolLabel(message);
  if (login) return login;
  if (message.fileMissing && message.toolName === 'read_file' && message.status === 'completed')
    return '文件不存在';
  if (message.status === undefined && !diagnostics) return '';
  // Confirmed approval failures already explain why the tool never started.
  // Independent unknown effects and timeouts must retain their result labels.
  if (
    !message.decisionRefresh &&
    message.status !== 'unknown' &&
    message.toolResult?.terminationReason !== 'timed_out' &&
    (stoppedDuringAutoCheck(message) ||
      (message.dispatchCommitted === false &&
        (message.approval?.state === 'rejected' || message.approval?.state === 'cancelled')))
  )
    return '';
  if (message.status === 'not_executed')
    return message.decisionRefresh === 'context_refresh_required'
      ? '上下文已更新，此次未执行'
      : message.decisionRefresh === 'capability_refresh_required'
        ? '工具信息已更新，此次未执行'
        : '未执行';
  if (createdChildTask(message)) return '已创建';
  if (automaticChecking(message) && !message.settled) return '';
  if (message.approval?.state === 'awaiting_user' && !message.settled) return '';
  if (message.toolResult?.terminationReason === 'timed_out') return '执行超时';
  return message.status === 'completed'
    ? '成功'
    : message.status === 'queued'
      ? '等待执行'
      : message.status === 'running'
        ? '执行中'
        : message.status
          ? statusLabel(message.status)
          : '结果未知';
}

// Trace only decorates facts already present in the host projection. Inactive
// streams, cancellation and unknown results never imply an execution failure.
export function traceStatus(message: Message): 'running' | 'error' | 'pending' | undefined {
  if (executionUnconfirmed(message) || confirmedUserRejection(message)) return undefined;
  if (
    message.mcpLogin === 'required' ||
    message.mcpLogin === 'approval' ||
    message.mcpLogin === 'authenticated' ||
    message.mcpLogin === 'later' ||
    message.mcpLogin === 'denied' ||
    message.mcpLogin === 'failed' ||
    message.mcpLogin === 'cancelled'
  )
    return undefined;
  if (!message.settled && (message.status === 'running' || automaticChecking(message)))
    return 'running';
  if (message.status === 'failed' || message.status === 'rejected') return 'error';
  if (!message.settled && message.status === 'queued') return 'pending';
  return undefined;
}

export function shellResultLabel(message: Message, diagnostics: boolean): string {
  if (executionUnconfirmed(message)) return diagnostics ? '执行状态待核实' : '';
  if (
    message.status !== 'unknown' &&
    message.shell?.operation === 'execute' &&
    message.shell.timedOut
  )
    return '执行超时';
  const original = executionLabel(message, diagnostics);
  const exitCode = message.shell?.exitCode ?? message.toolResult?.exitCode;
  // A nonzero command can still return useful diagnostic output. Keep the
  // failed receipt and its detail; describe the process fact, not task failure.
  if (
    (original === '失败' ||
      (original === '成功' &&
        message.shell?.operation === 'launch' &&
        message.shell.accepted === true)) &&
    Number.isSafeInteger(exitCode) &&
    exitCode !== 0 &&
    message.shell?.jobStatus === 'failed'
  )
    return '已执行 · 非零退出';
  if (
    !original ||
    message.status === 'unknown' ||
    message.status === 'failed' ||
    message.status === 'rejected'
  )
    return original;
  const shell = message.shell;
  if (!shell) {
    const snapshot = shellSnapshot(message);
    return snapshot?.status === 'running'
      ? '执行中'
      : snapshot?.status === 'exited'
        ? '已退出'
        : original;
  }
  if (message.status === 'cancelled')
    return shell.jobStatus === 'cancelled' ? '已停止' : '操作已取消';
  if (
    shell.operation === 'wait' &&
    shell.timedOut &&
    ['planned', 'dispatching', 'running'].includes(shell.jobStatus ?? '')
  )
    return shell.jobStatus === 'planned' ? '等待超时 · 等待执行' : '等待超时 · 命令仍在运行';
  if (
    shell.cancelRequested &&
    ['planned', 'dispatching', 'running'].includes(shell.jobStatus ?? '')
  )
    return '已请求停止，等待结束';
  if (shell.operation === 'execute' && shell.timedOut) return '执行超时';
  if (shell.jobStatus)
    return {
      planned: '等待执行',
      dispatching: '执行中',
      running: '执行中',
      succeeded: '成功',
      failed: '失败',
      cancelled: '已停止',
      outcome_unknown: '结果未知',
    }[shell.jobStatus];
  if (message.status === 'completed')
    return {
      execute: '命令结果未提供',
      launch: shell.accepted ? '已受理' : '启动结果未提供',
      read: '读取结果未提供',
      wait: '等待结果未提供',
      stop: shell.cancelRequested ? '已请求停止' : '停止结果未提供',
    }[shell.operation];
  return original;
}

export function describeShellOutput(message: Message) {
  const result = message.toolResult;
  const shell = message.shell;
  const command = shellCommand(message);
  const preview = !command ? shell?.commandPreview : undefined;
  const stdout = shell?.stdout ?? result?.stdout ?? message.toolProgress?.stdout;
  const stderr = shell?.stderr ?? result?.stderr ?? message.toolProgress?.stderr;
  const streams = shell?.output ?? [stdout, stderr].filter(Boolean).join('\n');
  const lineCount = (text: string | undefined) =>
    text ? text.replace(/\r?\n$/, '').split('\n').length : 0;
  const truncated =
    shell?.truncated ||
    (result?.totalLines !== undefined && result.totalLines > lineCount(stdout) + lineCount(stderr));
  const stoppedBeforeExecution = stoppedDuringAutoCheck(message);
  const showFailure =
    needsResultDetails(message) ||
    shell?.jobStatus === 'failed' ||
    shell?.jobStatus === 'outcome_unknown';
  const failure = stoppedBeforeExecution
    ? '任务在自动审批期间停止，命令未开始执行。'
    : showFailure
      ? toolDetailText({
          ...message,
          toolResult: undefined,
          text: shell?.failureReason ?? message.text,
        })
      : '';
  let output: string;
  if (shell?.output !== undefined) output = shell.output;
  else if (streams) output = streams;
  else if (showFailure || stoppedBeforeExecution) output = '';
  else if (shell) {
    if (shell.jobStatus === 'succeeded' && shell.outputComplete === true)
      output = shell.operation === 'read' ? '本次没有新增输出。' : '命令执行成功，无输出。';
    else if (!shell.jobStatus && message.text && !(shell.operation === 'launch' && shell.accepted))
      output = message.text;
    else output = shell.outputComplete === false ? '本次记录未包含完整输出。' : '';
  } else output = message.status === 'completed' ? '命令执行成功，无输出。' : message.text;
  const outputText =
    output ||
    (shell?.output === undefined &&
    !failure &&
    !command &&
    !preview &&
    !message.settled &&
    (message.status === 'running' || message.status === 'queued') &&
    !executionUnconfirmed(message)
      ? '等待输出…'
      : '');
  return {
    command,
    preview,
    failure,
    outputText,
    partialOutput:
      shell?.output === undefined && !truncated && shell?.outputComplete === false && !!streams,
  };
}

export function describeTextOutput(message: Message) {
  return {
    text: message.toolResult?.stderr || message.toolResult?.stdout || message.text,
    failure: needsResultDetails(message) ? toolDetailText(message) : undefined,
  };
}
