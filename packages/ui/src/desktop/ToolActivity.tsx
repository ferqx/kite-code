import {
  ArrowDown01Icon,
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
  Tick02Icon,
  UserQuestion01Icon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Fragment,
  memo,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ChildAgentIcon, useChildAgentAppearance } from './ApprovalHeader';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockTitle,
} from './components/ui/code-block';
import { ScrollArea } from './components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import { DeferredProcessContent, deferredProcessPreheat } from './DeferredProcessContent';
import { useDesktopDiagnostics } from './diagnostics';
import { cn } from './lib/utils';
import { mcpLoginToolLabel } from './mcp-login-presentation';
import { statusLabel } from './status';
import type { Message } from './types';
import { Button } from './ui';
import { useTerminalText } from './useTerminalText';
import { webFetchBatchDisplay, webFetchPageLabel } from './web-fetch-batch-display';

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

function toolFailureTitle(message: Message): string | undefined {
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

function toolTitle(message: Message): string {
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
  if (message.toolName === 'browser_execute' && message.status === 'completed')
    return '已完成浏览器操作';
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

function shellSnapshot(message: Message): ShellSnapshot | undefined {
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

function shellSnapshotLabel(snapshot: ShellSnapshot): string {
  const kind = snapshot.mode === 'service' ? '长期服务' : '后台 Shell';
  const state =
    snapshot.status === 'running' ? '运行中' : snapshot.status === 'exited' ? '已退出' : '已受管';
  return `${kind} · ${state}`;
}

function isShellMessage(message: Message): boolean {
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

function shellCommand(message: Message): string | undefined {
  if (message.shell) return message.shell.command;
  if (typeof message.arguments?.command === 'string') return message.arguments.command;
  return shellOperation(message) === 'execute' || shellOperation(message) === 'launch'
    ? message.target
    : undefined;
}

function shellCommandFailureTitle(message: Message): string | undefined {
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

function shellTitle(message: Message): string {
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

function toolTarget(message: Message): string | undefined {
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
      const description = argument('description');
      const purpose = description?.replace(/\s+/gu, ' ').trim();
      return purpose
        ? [...purpose].length > 40
          ? `${[...purpose].slice(0, 40).join('')}…`
          : purpose
        : '操作浏览器';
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
function confirmedUserRejection(message: Message): boolean {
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

function needsResultDetails(message: Message): boolean {
  return (
    hasToolIssue(message) ||
    (message.status === 'cancelled' && message.toolName !== 'browser_execute') ||
    (message.status === 'not_executed' && !message.fileEditBatchRejectedMember) ||
    message.fileMissing === true
  );
}

/** Keep complete error material behind the item's own disclosure without repeating shared text. */
function toolDetailText(message: Message): string {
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

function activityLabel(messages: readonly Message[]): string {
  return [...new Set(messages.map((message) => activityAction(message)))].join('');
}

function toolTraceLabel(message: Message): string {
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

function isMultiPageFetch(message: Message, target: string | undefined, pageCount?: number) {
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
function automaticChecking(message: Message): boolean {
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

function executionUnconfirmed(message: Message): boolean {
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

function approvalLabel(message: Message): string | undefined {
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

function ToolApproval({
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

function executionLabel(message: Message, diagnostics: boolean) {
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
function traceStatus(message: Message): 'running' | 'error' | 'pending' | undefined {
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

function shellResultLabel(message: Message, diagnostics: boolean): string {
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

function describeShellOutput(message: Message) {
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

function describeTextOutput(message: Message) {
  return {
    text: message.toolResult?.stderr || message.toolResult?.stdout || message.text,
    failure: needsResultDetails(message) ? toolDetailText(message) : undefined,
  };
}

type PreparedToolOutput =
  | { shell: true; output: ReturnType<typeof describeShellOutput> }
  | { shell: false; output: ReturnType<typeof describeTextOutput> };

// Avoid retaining history records or an unbounded collection of derived output strings.
const PREPARED_TOOL_LIMIT = 8;
let preparedToolOutputs = new WeakMap<Message, PreparedToolOutput>();
let preparedToolCount = 0;

function canPreheatTool(message: Message) {
  return (
    message.role === 'tool' &&
    message.settled &&
    !executionUnconfirmed(message) &&
    !message.decisionRefresh &&
    ['completed', 'failed', 'rejected', 'cancelled', 'interrupted', 'not_executed'].includes(
      message.status ?? '',
    ) &&
    !['planned', 'dispatching', 'running', 'outcome_unknown'].includes(
      message.shell?.jobStatus ?? '',
    )
  );
}

function preheatTool(message: Message) {
  if (preparedToolOutputs.has(message)) return;
  if (preparedToolCount === PREPARED_TOOL_LIMIT) {
    preparedToolOutputs = new WeakMap();
    preparedToolCount = 0;
  }
  preparedToolOutputs.set(
    message,
    isShellMessage(message)
      ? { shell: true, output: describeShellOutput(message) }
      : { shell: false, output: describeTextOutput(message) },
  );
  preparedToolCount++;
}

/** Only already supplied terminal display data is prepared. Readers still mount on open. */
export function preheatToolDetails(messages: readonly Message[]) {
  for (const message of messages.slice(0, PREPARED_TOOL_LIMIT)) {
    if (canPreheatTool(message)) preheatTool(message);
  }
}

const ShellOutput = memo(function ShellOutput({
  message,
  originalContent,
  metadataPending,
}: {
  message: Message;
  originalContent?: ReactNode;
  metadataPending?: boolean;
}) {
  const diagnostics = useDesktopDiagnostics();
  const terminal = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { command, preview, failure, outputText, partialOutput } = useMemo(() => {
    const prepared = preparedToolOutputs.get(message);
    return prepared?.shell ? prepared.output : describeShellOutput(message);
  }, [message]);
  const label = metadataPending
    ? ''
    : originalContent && !message.shell?.jobStatus
      ? executionLabel(message, diagnostics)
      : shellResultLabel(message, diagnostics);
  const exitCode = message.shell?.exitCode ?? message.toolResult?.exitCode;
  const resultSummary = [
    label,
    exitCode !== undefined && label !== '成功' ? `退出码 ${exitCode}` : '',
    partialOutput ? '部分输出' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const displayStatus =
    label === '成功'
      ? 'completed'
      : ['失败', '已执行 · 非零退出', '执行超时', '结果未知'].includes(label)
        ? 'failed'
        : executionUnconfirmed(message)
          ? undefined
          : message.status;
  const visible = useTerminalText(
    terminal,
    useMemo(
      () => ({
        command,
        preview,
        outputText,
        originalContent,
        metadataPending,
        failure,
        resultSummary,
        label,
      }),
      [
        command,
        preview,
        outputText,
        originalContent,
        metadataPending,
        failure,
        resultSummary,
        label,
      ],
    ),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: transcript commits change the scroll height.
  useLayoutEffect(() => {
    if (follow.current && viewport.current)
      viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [visible.command, visible.preview, visible.outputText]);
  return (
    <CodeBlock ref={terminal} className="shell-output" data-status={displayStatus}>
      <CodeBlockHeader className="shell-output-header">
        <CodeBlockTitle className="shell-output-title">
          {visible.command || visible.preview ? (
            <span
              className="shell-command-block"
              data-preview={visible.preview ? 'true' : undefined}
            >
              {visible.preview && <span className="shell-command-preview-label">命令摘要 </span>}
              <span className="shell-prompt" aria-hidden="true">
                ${' '}
              </span>
              <code className="shell-command-text">{visible.command ?? visible.preview}</code>
            </span>
          ) : (
            'Shell'
          )}
        </CodeBlockTitle>
        {visible.command && (
          <CodeBlockActions>
            <CodeBlockCopyButton value={visible.command} />
          </CodeBlockActions>
        )}
      </CodeBlockHeader>
      <ScrollArea
        className="shell-output-scroll"
        orientation="both"
        fade="y"
        viewportRef={viewport}
        chainScroll
        viewportClassName="shell-output-viewport"
        viewportProps={{
          role: 'region',
          tabIndex: 0,
          'aria-label': 'Shell 执行输出',
          onScroll: () => {
            const node = viewport.current!;
            follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 24;
          },
        }}
      >
        {visible.metadataPending || visible.originalContent ? (
          <div className="shell-original-record">
            {!visible.metadataPending && visible.originalContent}
          </div>
        ) : (
          <CodeBlockContent tabIndex={-1}>
            <span className="shell-console-output">{visible.outputText}</span>
          </CodeBlockContent>
        )}
      </ScrollArea>
      {!visible.metadataPending &&
        visible.failure &&
        visible.failure !== 'Tool execution cancelled.' && (
          <p className="shell-failure-reason">{visible.failure}</p>
        )}
      {visible.resultSummary && (
        <CodeBlockFooter className="shell-output-footer">
          <span className="shell-result" role="status">
            {visible.label === '成功' && (
              <HugeiconsIcon className="shell-result-icon" icon={Tick02Icon} aria-hidden="true" />
            )}
            {visible.resultSummary}
          </span>
        </CodeBlockFooter>
      )}
    </CodeBlock>
  );
});

const ToolTextDetail = memo(function ToolTextDetail({
  label,
  text,
}: {
  label: string;
  text: string;
}) {
  return (
    <ScrollArea
      className="tool-detail-scroll"
      fade="y"
      chainScroll
      viewportClassName="tool-detail-viewport"
      viewportProps={{ role: 'region', 'aria-label': label, tabIndex: 0 }}
    >
      <pre className="tool-detail">{text}</pre>
    </ScrollArea>
  );
});

export function ToolRow({
  message,
  openFile,
  fileOpenBlocked,
  label,
}: {
  message: Message;
  openFile?: (path: string) => void;
  fileOpenBlocked?: boolean;
  label?: string;
  showReadFailure?: boolean;
}) {
  const diagnostics = useDesktopDiagnostics();
  const target = toolTarget(message);
  const file = ['read_file', 'edit_file', 'write_file', 'planning.read', 'planning.write'].includes(
    message.toolName ?? '',
  );
  const stableFile = message.toolName === 'read_file' || message.toolName === 'planning.write';
  const approval = approvalLabel(message);
  const status = executionLabel(message, diagnostics);
  return (
    <TraceLine
      asChild
      status={traceStatus(message)}
      className={`tool-activity-step ${executionUnconfirmed(message) ? '' : !message.settled && automaticChecking(message) ? 'running' : (message.status ?? '')}`}
    >
      <article
        aria-label={status && status !== '成功' ? status : undefined}
        data-stable-file-tool={stableFile || undefined}
        data-agent-message-send={message.toolName === 'send_agent_message' || undefined}
      >
        <TraceIcon>
          <HugeiconsIcon className="tool-step-icon" icon={toolIcon(message)} />
        </TraceIcon>
        <TraceTitle className="tool-step-content" aria-live={label ? 'polite' : undefined}>
          <span className="tool-step-heading">
            <span className="tool-step-title tool-label">{label ?? toolTitle(message)}</span>
            {message.mcpLogin && status && (
              <span className="tool-step-target" aria-live="polite">
                {status}
              </span>
            )}
            {target && (
              <span className="tool-step-target" title={target}>
                {file && (stableFile || openFile) ? (
                  <Button
                    className="file-link"
                    readOnly={fileOpenBlocked || !openFile}
                    onClick={() => openFile?.(target)}
                  >
                    {target}
                  </Button>
                ) : (
                  target
                )}
              </span>
            )}
          </span>
        </TraceTitle>
        {approval && <ToolApproval message={message} label={approval} />}
      </article>
    </TraceLine>
  );
}

export interface ChildAgentActivity {
  readonly identity?: string;
  readonly name: string;
  readonly workStatus?:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
}

export const childAgentCreatedLabel = '已创建';
const childAgentWorkingLabel = '工作中';

export const childAgentStatusLabels = {
  planned: '排队中',
  dispatching: childAgentWorkingLabel,
  running: childAgentWorkingLabel,
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  outcome_unknown: '结果未知',
} satisfies Record<NonNullable<ChildAgentActivity['workStatus']>, string>;

function askAnswerTitle(title: string): string {
  return title.replace(/(?:[：:]\s*)+$/u, '');
}

/** Some historical receipts have a saved summary and answers but no question metadata. */
function displaySavedAskSummary(summary: string, answers: unknown): string {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return summary;
  const count = Object.keys(answers).length;
  if (count < 2 || count > 3) return summary;
  let start = 0;
  let display = '';
  for (let index = 1; index <= count; index++) {
    const key = `q${index}`;
    if (!Object.hasOwn(answers, key)) return summary;
    const value: unknown = Reflect.get(answers, key);
    const answer =
      typeof value === 'string'
        ? value
        : Array.isArray(value) && value.every((item) => typeof item === 'string')
          ? value.join(', ')
          : undefined;
    if (!answer) return summary;
    const last = index === count;
    const suffix = `: ${answer}${last ? '' : '\n'}`;
    const boundary = last ? summary.length - suffix.length : summary.indexOf(suffix, start);
    if (boundary <= start || !summary.startsWith(suffix, boundary)) return summary;
    const title = summary.slice(start, boundary);
    display += askAnswerTitle(title) + suffix;
    start = boundary + suffix.length;
  }
  return display;
}

export function ToolActivity({
  messages,
  expanded,
  defaultImageOpen = false,
  onToggle,
  openFile,
  openFileForMessage,
  fileOpenBlockedForMessage,
  renderChildren,
  hasChildren,
  receiptDetails,
  renderItem,
  renderImages,
  expandedItems,
  onToggleItem,
  childProcess = false,
  activityId,
  restoredExpanded,
  childDetail,
  childDetailForMessage,
  childAgent,
  childIconIdentity,
  statusInTitle = false,
  unverified,
  metadataPending,
  aggregate = false,
  inTrace = false,
  directTraceDetails = false,
  traceSummaryTitle,
  parentDisclosureOpen = true,
}: {
  /** Stable outer activity, including its first tool before more calls arrive. */
  aggregate?: boolean;
  /** The conversation Trace owns grouping and disclosure defaults. */
  inTrace?: boolean;
  directTraceDetails?: boolean;
  /** Completed action copy for a single row that also owns the outer Trace summary. */
  traceSummaryTitle?: string;
  parentDisclosureOpen?: boolean;
  expandedItems?: Readonly<Record<string, boolean>>;
  onToggleItem?: (id: string, open: boolean) => void;
  messages: readonly Message[];
  expanded?: boolean;
  defaultImageOpen?: boolean;
  onToggle: (open: boolean) => void;
  openFile?: (path: string) => void;
  openFileForMessage?: (message: Message) => ((path: string) => void) | undefined;
  /** Temporary read admission does not change the verified file target's presentation. */
  fileOpenBlockedForMessage?: (message: Message) => boolean;
  /** Confirmed receipt replaces generic raw output; only invoke when the owning tool is expanded. */
  receiptDetails?: (message: Message) => (() => ReactNode) | undefined;
  renderChildren: (toolCallId: string, expanded: boolean, messageId: string) => ReactNode;
  /** An authoritative capability lets the summary discover a detail without projecting it. */
  hasChildren?: (message: Message) => boolean | undefined;
  /** Keep a host's original per-item reader inside the aggregate's disclosure. */
  renderItem?: (message: Message) => ReactNode | undefined;
  /** Verified image receipts use the host's existing scoped image reader. */
  renderImages?: (message: Message, readOpen: boolean) => ReactNode;
  suppressGenericFailure?: boolean;
  childProcess?: boolean;
  activityId?: string;
  restoredExpanded?: ReadonlySet<string>;
  childDetail?: { readonly label: string; readonly onOpen: () => void };
  childDetailForMessage?: (
    message: Message,
  ) => { readonly label: string; readonly onOpen: () => void } | undefined;
  childAgent?: ChildAgentActivity;
  /** A verified child target decorates the tool's own caption and disclosure. */
  childIconIdentity?: string;
  /** A verified receipt caption already states the result. */
  statusInTitle?: boolean;
  /** The host has an original record but has not verified its execution status. */
  unverified?: boolean;
  /** Pending metadata for this item only; never gates verified siblings. */
  metadataPending?: boolean;
}) {
  const diagnostics = useDesktopDiagnostics();
  const panelId = useId();
  const [approvalFocused, setApprovalFocused] = useState(false);
  const message = messages[0]!;
  const messageOpenFile = openFileForMessage ? openFileForMessage(message) : openFile;
  const fileOpenBlocked = fileOpenBlockedForMessage?.(message);
  let ask = message.ask;
  if (!ask && message.toolName === 'ask_user' && message.toolResult?.stdout) {
    try {
      const result: unknown = JSON.parse(message.toolResult.stdout);
      if (
        result &&
        typeof result === 'object' &&
        'answer' in result &&
        typeof result.answer === 'string'
      )
        ask = {
          questions: [],
          summary: displaySavedAskSummary(
            result.answer,
            'answers' in result ? result.answers : undefined,
          ),
        };
    } catch {
      /* A tool failure is not an answered question. */
    }
  }
  const askMultiple = !!ask && ask.questions.length > 1;
  const grouped = aggregate || messages.length > 1;
  const imageOnly = !unverified && messages.every((item) => item.toolName === 'view_images');
  const [imageDefaultOpen, setImageDefaultOpen] = useState(imageOnly && defaultImageOpen);
  // Keep the live default while the displayed receipt settles or joins an activity.
  if (imageOnly && defaultImageOpen && !imageDefaultOpen) setImageDefaultOpen(true);
  const imageCount = messages.reduce(
    (count, item) =>
      count +
      (item.status === 'completed' &&
      Number.isSafeInteger(item.toolImageCount) &&
      item.toolImageCount! > 0
        ? item.toolImageCount!
        : 0),
    0,
  );
  if (grouped) ask = undefined;
  const shell = !grouped && isShellMessage(message);
  const failureTitle = !grouped ? toolFailureTitle(message) : undefined;
  const shellFailureTitle = shell ? shellCommandFailureTitle(message) : undefined;
  const managedShell = !grouped ? shellSnapshot(message) : undefined;
  const read =
    !grouped &&
    ['read_file', 'read_mcp_resource', 'planning.read'].includes(message.toolName ?? '');
  const planWrite = !grouped && message.toolName === 'planning.write';
  const fixedFileLabel = planWrite || (!grouped && message.toolName === 'read_file');
  const waitingForFileDecision =
    !message.settled &&
    (message.approval?.state === 'awaiting_user' || message.approval?.state === 'submitted');
  const followUp = !grouped && message.toolName === 'follow_up_agent';
  const missingFile =
    read &&
    message.toolName === 'read_file' &&
    message.status === 'completed' &&
    message.fileMissing;
  const edit = !grouped && ['edit_file', 'write_file'].includes(message.toolName ?? '');
  const running = messages.some(
    (item) => !executionUnconfirmed(item) && !item.settled && item.status === 'running',
  );
  const issues = messages.filter(
    (item) =>
      !confirmedUserRejection(item) &&
      ['failed', 'rejected', 'unknown'].includes(item.status ?? ''),
  );
  const originalDenied = !grouped && confirmedUserRejection(message);
  const childIssue = childProcess && issues.length > 0;
  const cancellationInTitle =
    statusInTitle &&
    message.status === 'cancelled' &&
    !message.text &&
    !message.toolResult &&
    !message.approval;
  const itemIssue =
    !grouped && (childIssue || (needsResultDetails(message) && !cancellationInTitle));
  const waitFailure = !grouped && message.agentWait && message.status === 'failed';
  const webFetchBatch = !grouped && !unverified ? webFetchBatchDisplay(message) : undefined;
  const requestTarget = grouped ? undefined : toolTarget(message);
  const multiplePages =
    !grouped &&
    !unverified &&
    isMultiPageFetch(message, requestTarget, webFetchBatch?.pages.length);
  const mcpSearch = !grouped && !unverified ? message.mcpSearch : undefined;
  const summaryOnly =
    !grouped &&
    !itemIssue &&
    !webFetchBatch &&
    ((message.toolName === 'web_fetch' && message.status === 'completed') ||
      (message.toolName === 'browser_execute' && !unverified));
  const detailLabel = itemIssue ? '工具异常详情' : '工具详情';
  // A failed original Tool receipt always keeps its own failure presentation.
  const agent = !grouped && !itemIssue && message.status !== 'cancelled' ? childAgent : undefined;
  const open = directTraceDetails || (expanded ?? (!inTrace && imageDefaultOpen));
  const imageThumbnails = () =>
    renderImages && (
      <div className="tool-image-thumbnails">
        {messages.map((item) => (
          <Fragment key={item.presentationKey ?? item.id}>
            {renderImages(item, open && parentDisclosureOpen)}
          </Fragment>
        ))}
      </div>
    );
  const receipt =
    !grouped && !webFetchBatch && !missingFile ? receiptDetails?.(message) : undefined;
  let projectedChildren: ReactNode;
  const getChildren = () => {
    if (projectedChildren === undefined)
      projectedChildren = receipt
        ? open && parentDisclosureOpen
          ? receipt()
          : null
        : agent || grouped || summaryOnly || webFetchBatch || mcpSearch || missingFile
          ? null
          : (renderChildren(message.id.slice(5), !shell || open, message.id) ?? null);
    return projectedChildren;
  };
  const approval = grouped ? undefined : approvalLabel(message);
  const pendingReview = messages.some(
    (item) => !executionUnconfirmed(item) && !item.settled && automaticChecking(item),
  );
  const requestedApplication =
    !grouped && pendingReview ? message.shell?.guiApplicationName : undefined;
  const summaryTraceStatus =
    running || pendingReview
      ? 'running'
      : !grouped &&
          !shellFailureTitle &&
          (inTrace ? toolTextFailed(message) : traceStatus(message) === 'error')
        ? 'error'
        : messages.some((item) => traceStatus(item) === 'pending')
          ? 'pending'
          : undefined;
  const canExpand =
    !originalDenied &&
    !agent &&
    !summaryOnly &&
    (grouped || itemIssue || message.status !== 'not_executed') &&
    ((!read && !planWrite) || itemIssue) &&
    (!edit || itemIssue) &&
    (grouped || shell || itemIssue || !pendingReview) &&
    (grouped ||
      itemIssue ||
      shell ||
      !!ask ||
      message.toolName === 'task' ||
      !!webFetchBatch ||
      (followUp && !!childDetail) ||
      !!mcpSearch ||
      !!receipt ||
      !!message.text ||
      (imageOnly && !!renderImages) ||
      (hasChildren?.(message) ?? Boolean(getChildren())));
  const preheat = deferredProcessPreheat(
    canExpand && !open && parentDisclosureOpen && !unverified && !metadataPending
      ? () => preheatToolDetails(messages)
      : undefined,
  );
  const ownSummaryTitle =
    directTraceDetails ||
    (fixedFileLabel && !waitingForFileDecision) ||
    multiplePages ||
    (!grouped && message.toolName === 'web_fetch' && message.status === 'completed') ||
    (edit && message.status === 'completed')
      ? undefined
      : traceSummaryTitle;
  const showTarget = ask || shell || !ownSummaryTitle || (!canExpand && message.settled);
  const label =
    (webFetchBatch?.succeeded && !multiplePages && !requestTarget
      ? '已查询网页'
      : webFetchBatch?.label) ??
    failureTitle ??
    (multiplePages ? '读取网页' : undefined) ??
    ownSummaryTitle ??
    (imageOnly
      ? imageCount && !issues.length && !running
        ? `已查看 ${imageCount} 张图像`
        : '查看图像'
      : grouped
        ? activityLabel(messages)
        : ask
          ? askMultiple
            ? `询问用户 · ${ask.questions.length} 项`
            : '询问用户'
          : inTrace
            ? toolTraceLabel(message)
            : shell
              ? shellTitle(message)
              : toolTitle(message));
  const target =
    (imageOnly && !failureTitle) || (multiplePages && webFetchBatch?.succeeded)
      ? undefined
      : multiplePages
        ? '多个页面'
        : ask
          ? !askMultiple
            ? ask.questions[0]?.question
            : undefined
          : requestTarget;
  const webFetchTitle = !grouped && message.toolName === 'web_fetch';
  const summaryLabel = webFetchTitle && target ? `${label} ${target}` : label;
  const status = grouped
    ? undefined
    : ask?.cancelled
      ? '已取消回答'
      : unverified && message.status === undefined
        ? diagnostics
          ? '状态待核对'
          : undefined
        : executionLabel(message, diagnostics);
  const showDetailStatus =
    status &&
    !statusInTitle &&
    !(failureTitle && status === '失败') &&
    !message.mcpLogin &&
    status !== '成功' &&
    !(message.toolName === 'web_search' && (status === '等待执行' || status === '执行中'));
  const commandSummary = shell && target ? target.replace(/\s+/g, ' ').trim() : undefined;
  const shortCommand =
    commandSummary && commandSummary.length > 512
      ? `${commandSummary.slice(0, 512)}…`
      : commandSummary;
  const accessibleStatus = shell
    ? shellResultLabel(message, diagnostics)
    : webFetchBatch?.succeeded && webFetchBatch.succeeded < webFetchBatch.pages.length
      ? '部分读取成功'
      : status;
  const childCreated = message.toolName === 'spawn_agent' && message.status === 'completed';
  const createdChildIdentity = childCreated ? agent?.identity : undefined;
  const createdChildColor = useChildAgentAppearance(createdChildIdentity)?.color;
  const childOperationLabel = agent?.workStatus
    ? childAgentStatusLabels[agent.workStatus]
    : childCreated
      ? childAgentCreatedLabel
      : label;
  const showDirectIdentity =
    directTraceDetails &&
    !!traceSummaryTitle &&
    traceSummaryTitle !== (webFetchBatch ? summaryLabel : undefined) &&
    (!shell || (!!target && target !== (shellCommand(message) ?? message.shell?.commandPreview)));
  const heading = agent ? (
    <>
      <TraceIcon className="tool-activity-marker-icon">
        <ChildAgentIcon identity={agent.identity} neutral={!createdChildIdentity} />
      </TraceIcon>
      <TraceTitle className="tool-activity-marker-content">
        <span className="tool-agent-name tool-label" title={agent.name}>
          {agent.name}
        </span>
        {(childCreated || agent.workStatus) && <span aria-hidden="true">·</span>}
        <TraceDescription className="tool-agent-operation">{childOperationLabel}</TraceDescription>
      </TraceTitle>
    </>
  ) : (
    <>
      <TraceIcon className="tool-activity-marker-icon">
        {!grouped && !followUp && !unverified && childIconIdentity ? (
          <ChildAgentIcon identity={childIconIdentity} />
        ) : (
          <HugeiconsIcon
            className="tool-activity-kind-icon"
            icon={imageOnly ? Image02Icon : grouped ? Wrench01Icon : toolIcon(message)}
          />
        )}
      </TraceIcon>
      <TraceTitle
        className="tool-activity-marker-content"
        data-web-fetch={(webFetchTitle && !!target) || undefined}
        title={
          grouped || followUp || message.toolName === 'send_agent_message'
            ? label
            : shell
              ? commandSummary?.slice(0, 2048)
              : undefined
        }
        aria-live={grouped || ownSummaryTitle ? 'polite' : undefined}
        aria-atomic={grouped || ownSummaryTitle ? 'true' : undefined}
      >
        <span className="tool-activity-title tool-label">{label}</span>
        {!grouped && message.mcpLogin && status && (
          <span className="tool-step-target" aria-live="polite">
            {status}
          </span>
        )}
        {showTarget &&
          target &&
          (shell ? (
            <code className="tool-command tool-label">{shortCommand}</code>
          ) : (
            <span className="tool-step-target" title={target}>
              {ask ? `· ${target}` : target}
            </span>
          ))}
        {summaryOnly &&
          message.toolName === 'browser_execute' &&
          message.status === 'cancelled' && <TraceDescription>{status}</TraceDescription>}
      </TraceTitle>
      {requestedApplication && (
        <span className="tool-approval-application" title={`申请的应用 · ${requestedApplication}`}>
          申请的应用 · {requestedApplication}
        </span>
      )}
      {approval && (
        <ToolApproval
          message={message}
          label={approval}
          insideSummary={canExpand || !!childDetail || followUp || multiplePages}
          summaryFocused={approvalFocused}
        />
      )}
      {canExpand && !showDirectIdentity && (
        <TraceIcon className="tool-activity-chevron">
          <HugeiconsIcon icon={ArrowDown01Icon} />
        </TraceIcon>
      )}
    </>
  );
  return (
    <TraceCollapsible asChild open={Boolean(open && canExpand)} onOpenChange={onToggle}>
      <article
        className={`message tool-activity${imageOnly ? ' tool-image-activity' : ''}${grouped ? ' tool-activity-aggregate' : ''}${shell ? ' shell-activity' : ''}${agent ? ' child-agent-activity' : ''}${running || pendingReview ? ' is-running' : ''}`}
        data-agent-message-send={
          (!grouped && message.toolName === 'send_agent_message') || undefined
        }
        data-child-color={createdChildColor}
        data-restored-expanded={restoredExpanded?.has(activityId ?? message.id) || undefined}
        onFocusCapture={(event) =>
          setApprovalFocused(
            (event.target as HTMLElement).matches('button.tool-activity-summary:focus-visible'),
          )
        }
        onBlurCapture={() => setApprovalFocused(false)}
        onPointerDownCapture={() => setApprovalFocused(false)}
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape') setApprovalFocused(false);
        }}
        aria-label={
          agent
            ? `${agent.name} · ${childOperationLabel}`
            : `${summaryLabel}${!grouped && !statusInTitle && !failureTitle && accessibleStatus ? ` · ${accessibleStatus}` : ''}`
        }
      >
        {directTraceDetails && canExpand ? (
          showDirectIdentity ? (
            <TraceLine status={summaryTraceStatus} className="tool-activity-summary">
              {heading}
            </TraceLine>
          ) : null
        ) : agent ? (
          <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
            <Button
              variant="ghost"
              disabled={!childDetail}
              aria-label={`查看子 Agent 详情：${agent.name}`}
              aria-description={childCreated || agent.workStatus ? childOperationLabel : undefined}
              onClick={childDetail?.onOpen}
            >
              {heading}
            </Button>
          </TraceLine>
        ) : childDetail && !followUp ? (
          <div className="tool-activity-heading-row">
            <TraceCollapsibleTrigger asChild aria-controls={panelId}>
              <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
                <Button variant="ghost" {...preheat}>
                  {heading}
                </Button>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <Button
              className="tool-child-detail"
              variant="ghost"
              size="xs"
              aria-label={`查看子 Agent 详情：${childDetail.label}`}
              onClick={childDetail.onOpen}
            >
              查看详情
            </Button>
          </div>
        ) : (read || planWrite) && !itemIssue ? (
          <ToolRow
            message={message}
            openFile={messageOpenFile}
            fileOpenBlocked={fileOpenBlocked}
            label={ownSummaryTitle}
          />
        ) : edit && !itemIssue ? (
          <TraceLine
            asChild
            status={traceStatus(message)}
            className="tool-activity-summary tool-edit-heading"
          >
            <div data-file-edit={message.toolName === 'edit_file' || undefined}>
              <TraceIcon className="tool-activity-marker-icon">
                <HugeiconsIcon className="tool-activity-kind-icon" icon={toolIcon(message)} />
              </TraceIcon>
              <TraceTitle className="tool-activity-marker-content">
                <span className="tool-label">{label}</span>
                {target && (
                  <Button
                    className="file-link"
                    title={target}
                    readOnly={fileOpenBlocked || !messageOpenFile}
                    onClick={() => messageOpenFile?.(target)}
                  >
                    {target}
                  </Button>
                )}
              </TraceTitle>
              {approval && <ToolApproval message={message} label={approval} />}
            </div>
          </TraceLine>
        ) : canExpand || ((multiplePages || followUp) && !directTraceDetails) ? (
          <TraceCollapsibleTrigger asChild aria-controls={panelId}>
            <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
              <Button variant="ghost" readOnly={!canExpand} {...preheat}>
                {heading}
              </Button>
            </TraceLine>
          </TraceCollapsibleTrigger>
        ) : (
          <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
            <div>{heading}</div>
          </TraceLine>
        )}
        {!agent && !summaryOnly && (
          <DeferredProcessContent
            trace
            id={panelId}
            className="tool-activity-content"
            open={Boolean(open && canExpand)}
            render={() => {
              if (imageOnly && !issues.length && message.status !== 'cancelled')
                return imageThumbnails();
              const children = getChildren();
              const prepared = preparedToolOutputs.get(message);
              const textOutput = prepared?.shell === false ? prepared.output : undefined;
              const resultText =
                !receipt &&
                !webFetchBatch &&
                !mcpSearch &&
                !grouped &&
                !waitFailure &&
                (!ask || itemIssue) &&
                !shell &&
                (!edit || itemIssue) &&
                (!read || itemIssue) &&
                (message.toolName !== 'task' || itemIssue) &&
                !(message.status === 'cancelled' && message.text === 'Tool execution cancelled.')
                  ? itemIssue
                    ? missingFile
                      ? undefined
                      : (textOutput?.failure ?? toolDetailText(message))
                    : (textOutput?.text ??
                      (message.toolResult?.stderr || message.toolResult?.stdout || message.text))
                  : undefined;
              return (
                <>
                  {ownSummaryTitle && !ask && !edit && !shell && !webFetchBatch && (
                    <p className="tool-detail-status">{toolTraceTitle(message)}</p>
                  )}
                  {followUp && childDetail && parentDisclosureOpen && (
                    <Button
                      className="tool-child-detail"
                      variant="ghost"
                      size="xs"
                      aria-label={`查看子 Agent 详情：${childDetail.label}`}
                      onClick={childDetail.onOpen}
                    >
                      查看详情
                    </Button>
                  )}
                  {grouped && (
                    <ScrollArea
                      className="tool-activity-scroll"
                      nativeScrollbars
                      fade="y"
                      chainScroll
                      viewportClassName="tool-activity-viewport"
                      viewportProps={{ role: 'region', 'aria-label': '工具执行明细', tabIndex: 0 }}
                    >
                      <Trace className="tool-activity-steps">
                        {messages.map((item) => (
                          <Fragment key={item.presentationKey ?? item.id}>
                            {renderItem?.(item) ??
                              (!needsResultDetails(item) &&
                              ['read_file', 'read_mcp_resource'].includes(item.toolName ?? '') ? (
                                <ToolRow
                                  message={item}
                                  openFile={
                                    openFileForMessage ? openFileForMessage(item) : openFile
                                  }
                                  fileOpenBlocked={fileOpenBlockedForMessage?.(item)}
                                />
                              ) : (
                                <ToolActivity
                                  messages={[item]}
                                  expanded={expandedItems?.[item.presentationKey ?? item.id]}
                                  defaultImageOpen={imageDefaultOpen}
                                  onToggle={(next) =>
                                    onToggleItem?.(item.presentationKey ?? item.id, next)
                                  }
                                  activityId={item.presentationKey ?? item.id}
                                  restoredExpanded={restoredExpanded}
                                  parentDisclosureOpen={open && parentDisclosureOpen}
                                  openFile={openFile}
                                  openFileForMessage={openFileForMessage}
                                  fileOpenBlockedForMessage={fileOpenBlockedForMessage}
                                  childDetail={childDetailForMessage?.(item)}
                                  receiptDetails={receiptDetails}
                                  renderChildren={renderChildren}
                                  hasChildren={hasChildren}
                                  renderImages={imageOnly ? undefined : renderImages}
                                />
                              ))}
                          </Fragment>
                        ))}
                      </Trace>
                    </ScrollArea>
                  )}
                  {shell && (
                    <ShellOutput
                      message={message}
                      metadataPending={metadataPending}
                      originalContent={children || undefined}
                    />
                  )}
                  {!shell && !ask && showDetailStatus && (
                    <p className="tool-detail-status" role="status">
                      {waitFailure ? message.text : status}
                    </p>
                  )}
                  {managedShell && !shell && !executionUnconfirmed(message) && (
                    <span className="managed-shell-summary" role="status">
                      {shellSnapshotLabel(managedShell)}
                      {managedShell.shellId && <code>{managedShell.shellId}</code>}
                      {managedShell.cursor !== undefined && (
                        <span>日志游标 {managedShell.cursor}</span>
                      )}
                    </span>
                  )}
                  {ask && (
                    <div className="tool-ask-answers">
                      {ask.cancelled || message.status === 'cancelled' ? (
                        <span>{ask.cancelled ? '已取消回答' : '已取消'}</span>
                      ) : askMultiple ? (
                        ask.questions.map((question, index) => (
                          <div className="tool-ask-answer" key={question.id}>
                            <span className="tool-ask-prefix">{index + 1}. </span>
                            <span className="tool-ask-text">
                              {askAnswerTitle(question.question)}：
                              {ask.answers?.[question.id] ?? '尚未回答'}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="tool-ask-answer">
                          <span className="tool-ask-prefix">回答：</span>
                          <span className="tool-ask-text">
                            {ask.answers?.[ask.questions[0]?.id ?? ''] ??
                              (ask.summary && displaySavedAskSummary(ask.summary, ask.answers)) ??
                              '尚未回答'}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {webFetchBatch && parentDisclosureOpen && (
                    <ul className="tool-web-fetch-pages" aria-label="逐页读取结果">
                      {webFetchBatch.pages.map((page) => (
                        <li key={page.index}>
                          <span>第 {page.index + 1} 页</span>
                          <span>{webFetchPageLabel(page)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {mcpSearch && parentDisclosureOpen && (
                    <>
                      {mcpSearch.items.length > 0 && (
                        <ul className="tool-mcp-search-results" aria-label="MCP 工具搜索结果">
                          {mcpSearch.items.map((item, index) => (
                            <li key={index}>
                              <span title={`${item.name} · ${item.server}`}>
                                {item.name} <span>· {item.server}</span>
                              </span>
                              {item.description && (
                                <span title={item.description}>{item.description}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {mcpSearch.incomplete ? (
                        <p className="tool-detail-status">部分结果未返回</p>
                      ) : mcpSearch.items.length === 0 ? (
                        <p className="tool-detail-status">没有找到匹配的 MCP 工具</p>
                      ) : null}
                    </>
                  )}
                  {resultText && <ToolTextDetail label={detailLabel} text={resultText} />}
                  {!shell && Boolean(children) && (
                    <div className="tool-activity-children">
                      {unverified || !message.toolName ? (
                        <ScrollArea
                          className="tool-detail-scroll"
                          fade="y"
                          chainScroll
                          viewportClassName="tool-detail-viewport"
                          viewportProps={{
                            role: 'region',
                            'aria-label': '工具原始记录',
                            tabIndex: 0,
                          }}
                        >
                          {children}
                        </ScrollArea>
                      ) : (
                        children
                      )}
                    </div>
                  )}
                  {imageOnly && imageThumbnails()}
                </>
              );
            }}
          />
        )}
      </article>
    </TraceCollapsible>
  );
}
