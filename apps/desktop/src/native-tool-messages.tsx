import type { Execution, Message } from '@kite-ai/client';
import {
  type Message as DesktopMessage,
  ToolActivity,
  ToolRow,
  useDesktopDiagnostics,
} from '@kite-ai/ui/desktop';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nativeLiveAgentWaitDispatchIds } from './native-agent-activity';
import type { NativeBridge, NativeResult, NativeSelection } from './native-bridge';
import { NativeDisplayCache, sameNativeDisplayValue } from './native-display-cache';
import type { NativeHistoryWindow } from './native-history';
import { nativeMcpToolLoginLive } from './native-mcp-auth-status';
import { nativeReadDeadline } from './native-read-deadline';
import { desktopShell } from './native-shell-receipt';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from './tool-messages-bridge';
import {
  nativeAgentWaitHasEmptyInput,
  nativeShellApplicationName,
  nativeShellCommandChunkBytes,
  nativeShellJobMatches,
} from './tool-messages-bridge';
import { nativeToolDisplayTarget, nativeToolRequestTarget } from './tool-request-target';

const emptyToolFacts: NativeToolMessageFact[] = [];

export const PLAN_PROGRESS_TOOL = 'planning.update';

const labels: Record<string, readonly [readonly string[], string]> = {
  'files.read': [['2', '3', '4', '5'], '读取文件'],
  'files.write': [['2', '3'], '写入'],
  'files.edit': [['2'], '编辑'],
  'files.view_images': [['1'], '查看图像'],
  'files.reinspect_images': [['1'], '复看图像'],
  'shell.launch': [['1'], '启动后台 Shell'],
  'shell.execute': [['1'], '运行命令'],
  'shell.read': [['1'], '读取后台 Shell'],
  'shell.wait': [['1'], '等待后台 Shell'],
  'shell.stop': [['1'], '请求停止后台 Shell'],
  'git.worktree': [['1'], 'Git 工作树'],
  ask_user: [['1'], '询问用户'],
  web_fetch: [['1'], '读取网页'],
  'web.search': [['1'], '网页搜索'],
  'task.spawn': [['1'], '创建子 Agent'],
  'task.follow_up': [['1'], '向子 Agent 发送消息'],
  'task.message': [['1'], '发送 Agent 消息'],
  'task.events': [['1'], '等待 Agent 事件'],
  'task.list': [['1'], '列出子 Agent'],
  'task.interrupt': [['1'], '停止子 Agent'],
  'planning.read': [['1'], '读取计划'],
  'planning.write': [['1'], '写入方案'],
  'planning.review': [['1'], '请求计划审阅'],
  [PLAN_PROGRESS_TOOL]: [['1'], '更新计划'],
  'mcp.source.register': [['1'], '添加 MCP 服务'],
  'mcp.sources.list': [['1'], '查看 MCP 服务'],
  'mcp.connect': [['1'], '连接 MCP 服务'],
  'mcp.catalogue.refresh': [['1'], '刷新 MCP 工具'],
  'mcp.reconnection': [['1'], '查看 MCP 重连记录'],
  'mcp.tools.search': [['1'], '搜索 MCP 工具'],
  'mcp.resources.list': [['1'], '列出 MCP 资源'],
  'mcp.resources.read': [['1'], '读取 MCP 资源'],
  'mcp.prompts.list': [['1'], '查看 MCP 提示词'],
  'mcp.prompts.get': [['1'], '读取 MCP 提示词'],
  'skills.register.github': [['1'], '注册技能'],
  'skills.install': [['1'], '安装技能'],
  'skills.load': [['1'], '加载技能'],
  'skills.resource': [['1'], '读取技能资料'],
  'browser.execute': [['1'], '浏览器操作'],
  'browser.structured.navigate': [['1'], '打开网页'],
  'browser.structured.observe_pages': [['1'], '批量观察网页'],
  'browser.structured.snapshot': [['1'], '读取网页'],
  'browser.structured.click': [['1'], '点击网页元素'],
  'browser.structured.type': [['1'], '填写网页字段'],
  'browser.structured.fill_form': [['1'], '填写网页表单'],
  'browser.structured.tabs': [['1'], '管理浏览器标签页'],
  'browser.structured.screenshot': [['1'], '截取网页图像'],
  'browser.structured.press': [['1'], '发送浏览器按键'],
  'browser.structured.wait': [['1'], '等待网页状态'],
  'browser.structured.dialog': [['1'], '处理网页对话框'],
  'browser.structured.history': [['1'], '浏览网页历史'],
  'browser.structured.pointer': [['1'], '操作网页图像'],
};
const failureTitles: Readonly<Record<string, string>> = {
  'files.read': '文件读取失败',
  'files.write': '文件写入失败',
  'files.edit': '编辑失败',
  'files.view_images': '图片读取失败',
  'files.reinspect_images': '图片复看失败',
  'git.worktree': '工作树操作失败',
  ask_user: '提问失败',
  web_fetch: '网页读取失败',
  'web.search': '网页搜索失败',
  'task.spawn': '子 Agent 创建失败',
  'task.follow_up': '子 Agent 续派失败',
  'task.message': 'Agent 消息发送失败',
  'task.events': '等待子 Agent 结果失败',
  'task.list': '子 Agent 列表获取失败',
  'task.interrupt': '子 Agent 停止请求失败',
  'planning.read': '计划读取失败',
  'planning.write': '计划保存失败',
  'planning.review': '计划审阅请求失败',
  [PLAN_PROGRESS_TOOL]: '计划进度更新失败',
  'mcp.source.register': 'MCP 服务添加失败',
  'mcp.sources.list': 'MCP 服务列表获取失败',
  'mcp.connect': 'MCP 服务连接失败',
  'mcp.catalogue.refresh': 'MCP 工具目录刷新失败',
  'mcp.reconnection': 'MCP 重连记录读取失败',
  'mcp.tools.search': 'MCP 工具搜索失败',
  'mcp.resources.list': 'MCP 资源列表获取失败',
  'mcp.resources.read': 'MCP 资源读取失败',
  'mcp.prompts.list': 'MCP 提示词列表获取失败',
  'mcp.prompts.get': 'MCP 提示词读取失败',
  'skills.register.github': '技能注册失败',
  'skills.install': '技能安装失败',
  'skills.load': '技能加载失败',
  'skills.resource': '技能资料读取失败',
  'browser.execute': '浏览器操作失败',
  'browser.structured.navigate': '网页打开失败',
  'browser.structured.observe_pages': '批量网页观察失败',
  'browser.structured.snapshot': '网页读取失败',
  'browser.structured.click': '网页元素点击失败',
  'browser.structured.type': '网页字段填写失败',
  'browser.structured.fill_form': '网页表单填写失败',
  'browser.structured.tabs': '浏览器标签页操作失败',
  'browser.structured.screenshot': '网页截图失败',
  'browser.structured.press': '浏览器按键发送失败',
  'browser.structured.wait': '等待网页状态失败',
  'browser.structured.dialog': '网页对话框处理失败',
  'browser.structured.history': '网页历史导航失败',
  'browser.structured.pointer': '网页图像操作失败',
};

const operationFailureTitles: Readonly<Record<string, string>> = {
  'git.worktree:list': '工作树列表获取失败',
  'git.worktree:create': '工作树创建失败',
  'git.worktree:remove': '工作树移除失败',
  'git.worktree:observe': '工作树操作记录读取失败',
  'git.worktree:use': '工作树切换失败',
  'git.worktree:exit': '返回原工作区失败',
  'browser.structured.tabs:list': '标签页列表获取失败',
  'browser.structured.tabs:new': '标签页新建失败',
  'browser.structured.tabs:select': '标签页切换失败',
  'browser.structured.tabs:close': '标签页关闭失败',
  'browser.structured.wait:timeout': '等待网页状态超时',
  'files.reinspect_images:list': '图片来源获取失败',
};

const exploration = new Set(['files.read']);
const standalone = new Set(['task.spawn', 'task.follow_up']);
// Request targets are also used to validate a saved call. Only filter the displayed value.
const hiddenMcpTargets = new Set([
  'mcp.sources.list',
  'mcp.connect',
  'mcp.catalogue.refresh',
  'mcp.reconnection',
  'mcp.resources.list',
  'mcp.resources.read',
  'mcp.prompts.list',
  'mcp.prompts.get',
]);

export function verifiedNativeAgentControl(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion'> &
    Pick<Partial<NativeToolMessageFact>, 'status' | 'agentControl'>,
) {
  const control = fact.agentControl;
  return control &&
    fact.definitionVersion === '1' &&
    fact.definitionId === `task.${control.kind}` &&
    fact.status === 'succeeded'
    ? control
    : undefined;
}

export function verifiedNativeAgentUnstartedSpawn(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion'> &
    Pick<
      Partial<NativeToolMessageFact>,
      'status' | 'agentSpawnInputRejected' | 'agentSpawnCancelledBeforeStart'
    >,
) {
  if (fact.definitionId !== 'task.spawn' || fact.definitionVersion !== '1') return undefined;
  if (fact.status === 'failed') return fact.agentSpawnInputRejected;
  if (fact.status === 'cancelled' && fact.agentSpawnCancelledBeforeStart)
    return { ...fact.agentSpawnCancelledBeforeStart, reason: 'cancelled_before_start' as const };
  return undefined;
}

export function agentInterruptTitle(
  control: Extract<NonNullable<NativeToolMessageFact['agentControl']>, { kind: 'interrupt' }>,
  label = '已请求',
) {
  const agent = control.name ? `『${control.name}』` : '子 Agent';
  return control.outcome === 'idle' ? `${agent}当前空闲` : `停止${agent} · ${label}`;
}

export function agentFollowUpTitle(name?: string) {
  return `向${name ? `【${name}】` : '子 Agent '}发送消息`;
}

function agentControlTitle(control: NonNullable<NativeToolMessageFact['agentControl']>) {
  return control.kind === 'interrupt'
    ? agentInterruptTitle(control)
    : agentFollowUpTitle(control.name);
}

export function agentMessageDeliveryLabel(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion'> &
    Pick<Partial<NativeToolMessageFact>, 'status' | 'target' | 'agentMessageAccepted'>,
): string | undefined {
  if (fact.definitionId !== 'task.message' || fact.definitionVersion !== '1') return undefined;
  if (fact.agentMessageAccepted && fact.status === 'succeeded')
    return fact.target && /^a[1-9][0-9]{0,18}$/u.test(fact.target) ? '已发送' : undefined;
  if (fact.status === 'outcome_unknown') return '投递结果未知';
  if (fact.status === 'cancelled') return '已取消';
  if (fact.status === 'failed') return '失败';
  return undefined;
}

/** Names follow stable IDs; structured presentation still requires a supported version. */
export function desktopToolPresentation(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion'> &
    Pick<
      Partial<NativeToolMessageFact>,
      | 'label'
      | 'mcpConnection'
      | 'status'
      | 'target'
      | 'agentMessageAccepted'
      | 'agentMessageRecipient'
      | 'agentDispatchAcceptanceUnknown'
      | 'agentControl'
      | 'agentSpawnInputRejected'
      | 'agentSpawnCancelledBeforeStart'
    >,
): Pick<
  DesktopMessage,
  'toolName' | 'toolSummaryCategory' | 'webSearchReceipt' | 'title' | 'presentation' | 'shell'
> {
  const label = labels[fact.definitionId];
  const known = label?.[0].includes(fact.definitionVersion);
  const agentControl = verifiedNativeAgentControl(fact);
  const unstartedSpawn = verifiedNativeAgentUnstartedSpawn(fact);
  const unstartedLabel =
    unstartedSpawn?.reason === 'cancelled_before_start' ? '启动前已停止' : '未启动';
  const mcp = /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.test(fact.definitionId);
  const server = mcp && /^MCP · ([A-Za-z0-9][A-Za-z0-9._-]{0,127}) · /u.exec(fact.label ?? '')?.[1];
  const namedMcp = server && !/^mcp-[a-f0-9]{64}$/.test(server);
  const agentMessage = known && fact.definitionId === 'task.message';
  const recipient =
    fact.agentMessageRecipient ?? (fact.target === 'parent' ? '主 Agent' : fact.target);
  const delivery = agentMessageDeliveryLabel(fact);
  return {
    ...(known && fact.definitionId === 'web.search' ? { webSearchReceipt: true as const } : {}),
    // Classification follows the original definition, not a remote display name.
    // It changes only completed Trace summaries, not versioned result rendering.
    ...(mcp
      ? { toolSummaryCategory: 'mcp' as const }
      : known && fact.definitionId === 'skills.load'
        ? { toolSummaryCategory: 'skill' as const }
        : {}),
    toolName: known
      ? ((
          {
            'web.search': 'web_search',
            'files.read': 'read_file',
            'files.write': 'write_file',
            'files.edit': 'edit_file',
            'files.view_images': 'view_images',
            'files.reinspect_images': 'reinspect_images',
            'shell.execute': 'shell_execute',
            'task.spawn': 'spawn_agent',
            'task.follow_up': 'follow_up_agent',
            'task.message': 'send_agent_message',
            'task.events': 'wait_agent_events',
            'task.list': 'list_agents',
            'task.interrupt': 'interrupt_agent',
            'skills.load': 'load_skill',
            'skills.resource': 'read_skill_resource',
            'browser.execute': 'browser_execute',
          } as Record<string, string>
        )[fact.definitionId] ??
        (fact.definitionId.startsWith('browser.structured.')
          ? 'browser_execute'
          : fact.definitionId))
      : undefined,
    title: unstartedSpawn
      ? unstartedSpawn.name
        ? `创建「${unstartedSpawn.name}」· ${unstartedLabel}`
        : `创建子 Agent · ${unstartedLabel}`
      : agentControl
        ? agentControlTitle(agentControl)
        : agentMessage
          ? [
              recipient
                ? `发给${/^a[1-9][0-9]*$/u.test(recipient) ? ' ' : ''}${recipient}`
                : '发送 Agent 消息',
              delivery,
            ]
              .filter(Boolean)
              .join(' · ')
          : known &&
              fact.definitionId === 'mcp.connect' &&
              fact.status === 'succeeded' &&
              fact.mcpConnection?.connected
            ? ['连接 MCP 服务', fact.mcpConnection.name, '已连接'].filter(Boolean).join(' · ')
            : label
              ? fact.agentDispatchAcceptanceUnknown
                ? `${label[1]} · 受理结果未知`
                : label[1]
              : mcp
                ? namedMcp
                  ? `调用 MCP 工具 · ${server}`
                  : '调用 MCP 工具'
                : fact.definitionId.startsWith('mcp.')
                  ? 'MCP 操作'
                  : fact.definitionId,
    ...(known && fact.definitionId.startsWith('shell.')
      ? {
          shell: {
            operation: fact.definitionId.slice('shell.'.length) as NonNullable<
              DesktopMessage['shell']
            >['operation'],
          },
        }
      : {}),
    ...(standalone.has(fact.definitionId)
      ? { presentation: 'standalone' as const }
      : known && exploration.has(fact.definitionId)
        ? { presentation: 'exploration' as const }
        : {}),
  };
}

/** Reading identity only; receipts keep their original IDs for metadata and I/O. */
export function nativeToolPresentationKey(
  storeId: string,
  sessionId: string,
  runId: string,
  executionId: string,
) {
  return JSON.stringify(['native-tool', storeId, sessionId, runId, executionId]);
}

/** Tool identity and readable boundaries own a block before receipt metadata arrives. */
const groupedToolRows = new WeakMap<DesktopMessage, DesktopMessage>();

export function groupNativeToolMessages(messages: readonly DesktopMessage[]): DesktopMessage[] {
  let boundary: string | undefined;
  return messages.map((message) => {
    if (message.role === 'tool' && message.turnId) {
      const presentationGroupId = JSON.stringify(['native-tools', message.turnId, boundary]);
      if (message.presentationGroupId === presentationGroupId) return message;
      const previous = groupedToolRows.get(message);
      if (previous?.presentationGroupId === presentationGroupId) return previous;
      const grouped = { ...message, presentationGroupId };
      groupedToolRows.set(message, grouped);
      return grouped;
    }
    if (
      message.role !== 'thinking' &&
      message.systemKind !== 'turn_timing' &&
      message.systemKind !== 'turn_terminal' &&
      message.presentation !== 'hidden' &&
      !(message.role === 'assistant' && message.settled && !message.text)
    )
      boundary = message.id;
    return message;
  });
}
export const sameToolReceipt = (left: Message, right: Message) =>
  left === right ||
  (left.id === right.id &&
    left.sessionId === right.sessionId &&
    left.seq === right.seq &&
    left.content === right.content &&
    left.deferredText?.sha256 === right.deferredText?.sha256 &&
    left.runId === right.runId &&
    left.status === right.status &&
    left.contentFormat === right.contentFormat &&
    left.toolCallId === right.toolCallId &&
    left.sourceIds?.[0] === right.sourceIds?.[0] &&
    left.sourceIds?.length === right.sourceIds?.length &&
    sameNativeDisplayValue(left.originMessage, right.originMessage));

function shellInputMissing(fact: NativeToolMessageFact | undefined) {
  const input = fact?.definitionVersion === '1' ? fact.shellInput : undefined;
  return (
    !!input &&
    (['execute', 'launch'].includes(input.operation)
      ? input.command === undefined
      : !input.shellId && !input.sessionId)
  );
}
function withoutToolInput(fact: NativeToolMessageFact): NativeToolMessageFact {
  return {
    ...fact,
    target: undefined,
    inputPending: true,
    inputSource: undefined,
    ...(fact.shellInput
      ? {
          shellInput: { operation: fact.shellInput.operation },
          shellResultVerified: undefined,
          shellSession: undefined,
          shellJobExecutionId: undefined,
          shellJobSettlement: undefined,
          shellOutputReceipt: undefined,
          shellOutputLimit: undefined,
          shellDisplay: undefined,
          shellOutputError: undefined,
        }
      : {}),
  };
}
type ToolCall = NonNullable<Message['toolCalls']>[number];
type CallSource = { candidate: Message; calls: ToolCall[]; seq: bigint };
type ModelSources = {
  ordered: { message: Message; seq: bigint }[];
  byCall: Map<string, CallSource[]>;
};

function modelSourceScope(message: Message) {
  const origin = message.originMessage ?? message;
  return JSON.stringify([
    message.sessionId,
    message.originMessage?.storeId,
    origin.sessionId,
    origin.runId,
  ]);
}

/** Index the selected history once. A receipt may only inspect earlier Models from its exact origin. */
function indexModelSources(messages: readonly Message[]) {
  const scopes = new Map<string, ModelSources>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const key = modelSourceScope(message);
    let scope = scopes.get(key);
    if (!scope) {
      scope = { ordered: [], byCall: new Map() };
      scopes.set(key, scope);
    }
    const seq = BigInt(message.seq);
    scope.ordered.push({ message, seq });
    for (const call of message.toolCalls ?? []) {
      let matches = scope.byCall.get(call.id);
      if (!matches) {
        matches = [];
        scope.byCall.set(call.id, matches);
      }
      const last = matches.at(-1);
      if (last?.candidate === message) last.calls.push(call);
      else matches.push({ candidate: message, calls: [call], seq });
    }
  }
  for (const scope of scopes.values())
    scope.ordered.sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  return scopes;
}

function previousModel(ordered: ModelSources['ordered'] | undefined, seq: bigint) {
  if (!ordered) return;
  let low = 0,
    high = ordered.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ordered[middle]!.seq < seq) low = middle + 1;
    else high = middle;
  }
  return ordered[low - 1]?.message;
}

function shellCallCompatible(
  message: Message,
  matches: readonly CallSource[],
  fact: NativeToolMessageFact,
) {
  if (!fact.inputSource || fact.inputSource.toolCallId !== message.toolCallId) return false;
  if (!matches.length) return true;
  if (
    matches.length !== 1 ||
    matches[0]!.calls.length !== 1 ||
    matches[0]!.candidate.status !== 'complete' ||
    matches[0]!.candidate.contentFormat === 'unsupported' ||
    matches[0]!.calls[0]!.name !== fact.definitionId
  )
    return false;
  try {
    const args = JSON.parse(matches[0]!.calls[0]!.arguments);
    return ['execute', 'launch'].includes(fact.shellInput?.operation ?? '')
      ? fact.shellInput?.command !== undefined &&
          args.command === fact.shellInput.command &&
          (Object.hasOwn(args, 'key')
            ? args.key === fact.shellInput.shellId
            : fact.definitionId === 'shell.execute') &&
          (fact.definitionId !== 'shell.execute' ||
            ((args.background === true) === (fact.shellInput.operation === 'launch') &&
              nativeShellApplicationName(args.gui) === fact.shellInput.guiApplicationName)) &&
          nativeToolRequestTarget(args, fact.definitionId, fact.definitionVersion) === fact.target
      : args.shellId === (fact.shellInput?.shellId ?? fact.shellInput?.sessionId);
  } catch {
    return false;
  }
}

/** Track only the Model facts Main needs to resolve this original call, never growing prose. */
function toolInputRevision(
  message: Message,
  matches: readonly CallSource[],
  latest: Message | undefined,
) {
  if (!message.toolCallId) return { call: undefined, omission: undefined };
  return {
    call: JSON.stringify(
      matches.map(({ candidate, calls }) => [
        candidate.id,
        candidate.seq,
        candidate.status,
        candidate.contentFormat,
        calls,
      ]),
    ),
    omission: JSON.stringify(
      latest && [
        latest.id,
        latest.seq,
        latest.status,
        latest.contentFormat,
        latest.sourceIds,
        latest.toolCalls?.length ?? 0,
        latest.outputBody && [
          latest.outputBody.executionId,
          latest.outputBody.complete,
          latest.outputBody.toolCallCount,
          latest.outputBody.readAvailability,
        ],
      ],
    ),
  };
}

/** Preserve the tool input index when the observed assistant tail only changes prose. */
function sameToolHistory(before: readonly Message[], after: readonly Message[]) {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  const index = before.length - 1;
  const old = before[index];
  const next = after[index];
  if (
    old !== next &&
    (!old ||
      !next ||
      old.role !== 'assistant' ||
      next.role !== 'assistant' ||
      old.id !== next.id ||
      old.seq !== next.seq ||
      old.status !== next.status ||
      old.contentFormat !== next.contentFormat ||
      modelSourceScope(old) !== modelSourceScope(next) ||
      !sameNativeDisplayValue(old.sourceIds, next.sourceIds) ||
      !sameNativeDisplayValue(old.toolCalls, next.toolCalls) ||
      !!old.outputBody !== !!next.outputBody ||
      old.outputBody?.executionId !== next.outputBody?.executionId ||
      old.outputBody?.complete !== next.outputBody?.complete ||
      old.outputBody?.toolCallCount !== next.outputBody?.toolCallCount ||
      old.outputBody?.readAvailability !== next.outputBody?.readAvailability)
  )
    return false;
  for (let row = 0; row < index; row++) if (before[row] !== after[row]) return false;
  return true;
}
export function authorizationApproval(
  authorization: Execution['authorization'],
): DesktopMessage['approval'] {
  const human = authorization?.human;
  if (human) {
    const state =
      human.state === 'cancelled'
        ? 'cancelled'
        : human.state === 'pending'
          ? 'awaiting_user'
          : human.decision === 'deny'
            ? 'rejected'
            : human.decision === 'approve'
              ? human.accepted && human.acceptedDecisionRevision === human.revision
                ? 'approved'
                : 'submitted'
              : undefined;
    if (state)
      return {
        source: 'user',
        state,
        interactionId: human.interactionId,
        optionId: human.optionId,
        optionKind: human.optionKind,
        presentation: human.presentation,
        ...(state === 'awaiting_user' && authorization?.check?.reason
          ? { reason: authorization.check!.reason }
          : {}),
      };
  }
  const check = authorization?.check;
  if (!check) return;
  return {
    source: 'auto',
    state: ['planned', 'dispatching', 'running'].includes(check.status)
      ? 'checking'
      : check.status === 'cancelled' && !authorization?.dispatched
        ? 'cancelled'
        : check.decision === 'approve_once'
          ? 'approved'
          : check.decision === 'reject'
            ? 'rejected'
            : 'unavailable',
    reason: check.reason,
  };
}

function mcpPlainTextResult(text: string): string | undefined {
  if (!text.startsWith('[') || text.length > 256 * 1024) return;
  try {
    const blocks: unknown = JSON.parse(text);
    if (!Array.isArray(blocks) || !blocks.length) return;
    if (
      blocks.every(
        (block) =>
          block &&
          typeof block === 'object' &&
          Object.keys(block).every(
            (key) => key === 'type' || key === 'text' || key === 'annotations' || key === '_meta',
          ) &&
          block.type === 'text' &&
          typeof block.text === 'string',
      )
    )
      return blocks.map((block) => block.text).join('\n\n') || undefined;
  } catch {
    // An unsupported result keeps its original representation.
  }
  return undefined;
}

export function desktopToolMessage(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion' | 'status' | 'target'> &
    Pick<
      Partial<NativeToolMessageFact>,
      | 'ask'
      | 'authorization'
      | 'decisionRefresh'
      | 'fileEditBatchAppliedMember'
      | 'fileEditBatchRejectedMember'
      | 'mcpLogin'
      | 'mcpLoginFailure'
      | 'mcpSearch'
      | 'fileMissing'
      | 'fileCreated'
      | 'planWriteFile'
      | 'images'
      | 'reinspectedImages'
      | 'imageSourcesListed'
      | 'agentMessageAccepted'
      | 'agentMessageRecipient'
      | 'agentDispatchAcceptanceUnknown'
      | 'agentControl'
      | 'agentSpawnInputRejected'
      | 'agentSpawnCancelledBeforeStart'
      | 'agentWait'
      | 'webFetchBatch'
      | 'shellInput'
      | 'shellDisplay'
      | 'shellOutputLimit'
      | 'shellOutputReceipt'
      | 'shellResultVerified'
      | 'shellSession'
      | 'shellJobExecutionId'
      | 'shellJobSettlement'
      | 'failureOperation'
      | 'worktreeFailure'
      | 'mcpConnection'
      | 'label'
    >,
  id: string,
  text: string,
): DesktopMessage {
  const shell = desktopShell(fact, text);
  const worktreeIssue = desktopWorktreeFailure(fact);
  const mcpTool = /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/u.test(fact.definitionId);
  const knownDefinition =
    Object.hasOwn(labels, fact.definitionId) &&
    labels[fact.definitionId]?.[0].includes(fact.definitionVersion);
  const failureTitle =
    (knownDefinition &&
      (operationFailureTitles[`${fact.definitionId}:${fact.failureOperation}`] ??
        failureTitles[fact.definitionId])) ||
    (mcpTool ? 'MCP 工具调用失败' : '工具执行失败');
  const agentControl = verifiedNativeAgentControl(fact);
  const wait = fact.agentWait;
  const waitText =
    wait?.reason === 'failed'
      ? {
          invalid_cursor: '事件游标无效，子 Agent 可继续运行。',
          cursor_expired: '事件游标已过期，需要重新观察。',
          invalid_request: '等待参数无效。',
          invalid_work_reference: '无法核实要等待的子 Agent 工作。',
          agent_unavailable: '无法读取所选子 Agent 的状态。',
          permission_denied: '当前权限无法查看子 Agent 事件。',
          operation_cancelled: '本次事件观察已取消，子 Agent 可继续运行。',
          receipt_unverifiable: '暂时无法核实子 Agent 事件。',
        }[wait.code]
      : wait?.historyGap
        ? wait.events
          ? `收到 ${wait.events} 条子 Agent 事件，较早事件已过期`
          : '较早的子 Agent 事件已过期，已从保留位置继续'
        : wait &&
          {
            events: `收到 ${wait.events} 条子 Agent 事件`,
            completed: '所等待的子 Agent 工作已结束',
            input: '收到新输入，已结束等待',
            message: '收到子 Agent 消息，已结束等待',
            timeout: '等待期间暂无新事件',
          }[wait.reason];
  const messageAccepted =
    fact.agentMessageAccepted &&
    fact.definitionId === 'task.message' &&
    fact.definitionVersion === '1' &&
    fact.status === 'succeeded';
  const planRead = fact.definitionId === 'planning.read' && fact.definitionVersion === '1';
  const webFetchBatch =
    fact.definitionId === 'web_fetch' &&
    fact.definitionVersion === '1' &&
    (fact.status === 'succeeded' || fact.status === 'failed')
      ? fact.webFetchBatch
      : undefined;
  const mcpSearchTool = fact.definitionId === 'mcp.tools.search' && fact.definitionVersion === '1';
  const mcpOutput =
    fact.status === 'succeeded' &&
    /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(fact.definitionId)
      ? mcpPlainTextResult(text)
      : undefined;
  return {
    id,
    role: 'tool',
    text:
      planRead ||
      fact.planWriteFile ||
      agentControl ||
      verifiedNativeAgentUnstartedSpawn(fact) ||
      fact.agentDispatchAcceptanceUnknown ||
      messageAccepted ||
      webFetchBatch ||
      (mcpSearchTool && fact.mcpSearch) ||
      fact.fileEditBatchRejectedMember ||
      fact.mcpLogin ||
      (fact.definitionId === 'mcp.connect' && fact.mcpConnection?.connected)
        ? ''
        : (waitText ??
          (shell && (fact.shellResultVerified || /^[\s\uFEFF]*[[{]/u.test(text))
            ? ''
            : (mcpOutput ?? text))),
    ...(waitText ? { agentWait: true as const } : {}),
    ...(fact.mcpLogin ? { mcpLogin: fact.mcpLogin } : {}),
    ...(fact.mcpLoginFailure ? { mcpLoginFailure: fact.mcpLoginFailure } : {}),
    ...(webFetchBatch ? { webFetchBatch } : {}),
    ...(mcpSearchTool && fact.mcpSearch ? { mcpSearch: fact.mcpSearch } : {}),
    settled: !['planned', 'dispatching', 'running'].includes(fact.status),
    ...(fact.fileEditBatchAppliedMember ? { fileEditBatchAppliedMember: true } : {}),
    ...(fact.fileEditBatchRejectedMember ? { fileEditBatchRejectedMember: true } : {}),
    ...desktopToolPresentation(fact),
    ...(fact.status === 'failed' && !shell && !verifiedNativeAgentUnstartedSpawn(fact)
      ? { failureTitle }
      : {}),
    target:
      hiddenMcpTargets.has(fact.definitionId) || agentControl
        ? undefined
        : fact.definitionId === 'task.message' && fact.definitionVersion === '1'
          ? fact.status === 'failed'
            ? (fact.agentMessageRecipient ?? (fact.target === 'parent' ? '主 Agent' : fact.target))
            : undefined
          : (fact.target ??
            (fact.status === 'failed' && mcpTool
              ? fact.label
              : fact.status === 'failed' && !knownDefinition
                ? fact.definitionId
                : undefined)),
    ...(shell ? { shell } : {}),
    ...(worktreeIssue ? { toolResult: { ok: false, stderr: worktreeIssue } } : {}),
    ...(fact.ask ? { ask: fact.ask } : {}),
    ...(fact.fileMissing && fact.status === 'succeeded' ? { fileMissing: true } : {}),
    ...(fact.fileCreated && fact.status === 'succeeded' ? { fileCreated: true } : {}),
    ...(fact.status === 'succeeded' && fact.definitionId === 'files.view_images'
      ? { toolImageCount: fact.images?.length ?? 0 }
      : fact.status === 'succeeded' && fact.definitionId === 'files.reinspect_images'
        ? { toolImageCount: fact.reinspectedImages, imageSourcesListed: fact.imageSourcesListed }
        : {}),
    ...(fact.status === 'failed' && fact.decisionRefresh
      ? { decisionRefresh: fact.decisionRefresh }
      : {}),
    ...(fact.authorization
      ? {
          approval: authorizationApproval(fact.authorization),
          dispatchCommitted: fact.authorization.dispatched,
        }
      : {}),
    status:
      fact.status === 'failed' && (fact.decisionRefresh || fact.fileEditBatchRejectedMember)
        ? 'not_executed'
        : fact.status === 'succeeded'
          ? 'completed'
          : fact.status === 'outcome_unknown' || fact.agentDispatchAcceptanceUnknown
            ? 'unknown'
            : fact.status === 'planned'
              ? 'queued'
              : fact.status === 'dispatching'
                ? 'running'
                : fact.status,
  };
}

export async function readNativeAgentMessageBody(
  bridge: NativeBridge,
  scope: import('./tool-messages-bridge').NativeToolMessageScope,
  fact: NativeToolMessageFact,
  signal: AbortSignal,
): Promise<string> {
  if (
    fact.definitionVersion !== '1' ||
    (fact.definitionId !== 'task.message' && fact.definitionId !== 'task.follow_up')
  )
    throw Error('tool_message_identity_mismatch');
  const readId = crypto.randomUUID();
  const close = () =>
    void bridge
      .request({ method: 'toolMessages.close', generation: scope.generation, readId })
      .catch(() => {});
  signal.throwIfAborted();
  signal.addEventListener('abort', close, { once: true });
  try {
    const page = await bridge.request({
      method: 'toolMessages.list',
      generation: scope.generation,
      viewSelection: scope.viewSelection,
      historyEpoch: scope.historyEpoch,
      messageIds: [fact.messageId],
      includeAgentMessageBody: true,
      readId,
    });
    signal.throwIfAborted();
    if (
      !page ||
      !('kind' in page) ||
      page.kind !== 'toolMessages.page' ||
      !('entries' in page) ||
      page.readId !== readId ||
      page.entries.length !== 1 ||
      Object.entries(scope).some(([key, value]) => page.scope[key as keyof typeof scope] !== value)
    )
      throw Error('tool_message_identity_mismatch');
    const entry = page.entries[0];
    if (
      entry?.messageId !== fact.messageId ||
      entry.executionId !== fact.executionId ||
      entry.resultRevision !== fact.resultRevision ||
      entry.definitionId !== fact.definitionId ||
      entry.definitionVersion !== fact.definitionVersion ||
      typeof entry.agentMessageFullBody !== 'string' ||
      entry.agentMessageFullBody.length > 1398104
    )
      throw Error('tool_message_identity_mismatch');
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(entry.agentMessageFullBody), (char) => char.charCodeAt(0)),
    );
  } finally {
    signal.removeEventListener('abort', close);
  }
}

function desktopWorktreeFailure(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion' | 'status'> &
    Pick<Partial<NativeToolMessageFact>, 'worktreeFailure'>,
): string | undefined {
  const failure = fact.worktreeFailure;
  if (
    !failure ||
    typeof failure.category !== 'string' ||
    fact.definitionId !== 'git.worktree' ||
    fact.definitionVersion !== '1' ||
    !['failed', 'outcome_unknown'].includes(fact.status)
  )
    return;
  const category = {
    process_start:
      'Git 进程启动失败。请检查 Git 安装、可执行路径和系统进程启动限制；进程启动错误本身不能说明用户拒绝授权。',
    permission_denied:
      'Git 工作树权限拒绝（文件系统）。请检查来源仓库、Git 公共目录和目标路径的实际访问权限。',
    git_command: `Git 命令执行失败${failure.exitCode === undefined ? '' : `（退出码 ${failure.exitCode}）`}。Git 进程已启动，请核对仓库、分支和目标目录的状态。`,
    verification: 'Git 工作树操作未通过核验。请保留并核对原操作记录和实际仓库状态。',
    authorization_denied:
      '当前权限策略未批准本次 Git 工作树调用。该记录只确认策略未批准，未记录用户明确拒绝；请核对该调用的授权原因和原请求范围。',
    unclassified: '旧记录未提供失败分类。请核对原操作记录和 Job，保留原始错误。',
  }[failure.category];
  if (!category || !['not_started', 'completed', 'partial', 'unknown'].includes(failure.mutation))
    return;
  const effects =
    fact.status === 'outcome_unknown' || failure.mutation === 'unknown'
      ? '本次变更结果仍未确认；请只核对原操作 key 和 Job，不要重复创建或删除。'
      : failure.mutation === 'partial'
        ? '本次已发生部分变更；请先核对原操作 key、Job、目录和分支，不要重复创建或删除。'
        : failure.mutation === 'completed'
          ? '本次已有完成的变更；请核对原操作 key 和 Job 的结果，不要重复创建或删除。'
          : '本次观察确认尚未开始工作树变更；请先核对原操作记录，修复原因本身不代表可以自动重试。';
  return `${category}${failure.errno ? ` 系统错误：${failure.errno}。` : ''}${failure.cleanupUnconfirmed ? ' 相关进程或输出资源的清理尚未确认。' : ''}\n${effects}`;
}

export function nativeShellInputPresentation(fact: NativeToolMessageFact) {
  return desktopShell({ ...fact, shellDisplay: undefined, shellResultVerified: false }, '');
}
export function NativeToolMessage({ message }: { message: DesktopMessage }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <ToolActivity
      messages={[message]}
      expanded={expanded}
      onToggle={setExpanded}
      renderChildren={() => null}
    />
  );
}
export function liveToolMessages(
  selection:
    | {
        storeId: string;
        session: { id: string };
        runs: readonly NativeRunFact[];
        executions: readonly (NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>)[];
        interactions?: NativeSelection['interactions'];
      }
    | undefined,
  messages: readonly Message[],
  executionUnconfirmed = false,
  inputFacts: readonly NativeToolMessageFact[] = [],
  submittedInteractions: ReadonlySet<string> = new Set(),
  unconfirmedApprovals: ReadonlySet<string> = new Set(),
  observedExecutions?: readonly NativeToolExecution[],
): { message: DesktopMessage; execution: NativeToolExecution & Pick<Execution, 'toolInput'> }[] {
  if (!selection) return [];
  const runIds = new Set(selection.runs.filter((run) => run.isActive).map((run) => run.id));
  const reviewedShellJobs = new Map<string, NativeToolExecution | undefined>();
  for (const job of observedExecutions ?? selection.executions) {
    const parent = job.parentExecutionId;
    if (
      !parent ||
      job.kind !== 'job' ||
      job.definitionId !== 'shell.command' ||
      job.definitionVersion !== '1' ||
      job.originStoreId !== selection.storeId ||
      job.sessionId !== selection.session.id ||
      !job.authorization?.check
    )
      continue;
    reviewedShellJobs.set(parent, reviewedShellJobs.has(parent) ? undefined : job);
  }
  const results = new Set(
    messages
      .filter(
        (message) =>
          message.role === 'tool' &&
          message.status === 'complete' &&
          message.sessionId === selection.session.id &&
          message.sourceIds?.length === 1 &&
          (!message.originMessage || message.originMessage.storeId === selection.storeId),
      )
      .map((message) =>
        JSON.stringify([
          message.sourceIds![0],
          message.originMessage ? message.originMessage.runId : message.runId,
        ]),
      ),
  );
  return selection.executions
    .filter(
      (execution) =>
        execution.kind === 'tool' &&
        execution.definitionId !== PLAN_PROGRESS_TOOL &&
        execution.originStoreId === selection.storeId &&
        execution.sessionId === selection.session.id &&
        !!execution.runId &&
        runIds.has(execution.runId) &&
        !results.has(JSON.stringify([execution.id, execution.runId])),
    )
    .map((execution) => {
      const input = inputFacts.find(
        (fact) =>
          fact.messageId === `native-execution:${execution.id}` &&
          fact.executionId === execution.id &&
          fact.definitionId === execution.definitionId &&
          fact.definitionVersion === execution.definitionVersion &&
          fact.inputSource?.storeId === selection.storeId &&
          fact.inputSource.sessionId === selection.session.id &&
          fact.inputSource.runId === execution.runId,
      );
      const run = selection.runs.find(
        (run) =>
          run.id === execution.runId &&
          run.isActive &&
          run.originStoreId === selection.storeId &&
          run.sessionId === selection.session.id,
      );
      const cards =
        selection.interactions?.filter(
          (card) =>
            card.state === 'pending' &&
            card.originStoreId === selection.storeId &&
            card.sessionId === execution.sessionId &&
            card.presentationSessionId === selection.session.id &&
            card.runId === execution.runId &&
            card.executionId === execution.id &&
            card.definitionId === execution.definitionId &&
            card.definitionVersion === execution.definitionVersion,
        ) ?? [];
      const approval = cards.find((card) => card.kind === 'approval');
      const job = reviewedShellJobs.get(execution.id);
      const shellCheck =
        execution.definitionId === 'shell.execute' &&
        execution.definitionVersion === '1' &&
        !execution.authorization?.check &&
        !execution.authorization?.human &&
        job &&
        nativeShellJobMatches(job, {
          ...execution,
          executionId: execution.id,
          jobExecutionId: job.id,
        })
          ? authorizationApproval(job.authorization)
          : undefined;
      const mcpLogin = !executionUnconfirmed
        ? nativeMcpToolLoginLive(
            execution,
            selection.interactions ?? [],
            selection.executions,
            submittedInteractions,
          )
        : undefined;
      const question =
        execution.definitionId === 'ask_user' && cards.find((card) => card.kind === 'question');
      return {
        execution,
        message: {
          ...desktopToolMessage(
            {
              ...execution,
              ...(input?.label ? { label: input.label } : {}),
              target: execution.definitionId.startsWith('shell.')
                ? undefined
                : nativeToolDisplayTarget(
                    execution.target ??
                      nativeToolRequestTarget(
                        execution.toolInput,
                        execution.definitionId,
                        execution.definitionVersion,
                      ),
                    execution,
                    run,
                  ),
            },
            `native-execution:${execution.id}`,
            '',
          ),
          ...(input?.shellInput
            ? { shell: nativeShellInputPresentation(input), target: input.target }
            : {}),
          ...(shellCheck?.state === 'checking' ? { approval: shellCheck } : {}),
          presentationKey: nativeToolPresentationKey(
            selection.storeId,
            selection.session.id,
            execution.runId!,
            execution.id,
          ),
          executionUnconfirmed,
          ...(execution.definitionId === 'planning.review' &&
          cards.some((card) => card.kind === 'plan_review')
            ? { presentation: 'standalone' as const }
            : {}),
          ...(mcpLogin ? { mcpLogin } : {}),
          toolStopping: !executionUnconfirmed && execution.cancelRequestedAt !== null,
          ...(run
            ? {
                turnId: JSON.stringify([
                  'native-run',
                  selection.storeId,
                  selection.session.id,
                  run.id,
                ]),
              }
            : {}),
          ...(approval
            ? {
                approval: {
                  state: submittedInteractions.has(approval.id)
                    ? ('submitted' as const)
                    : unconfirmedApprovals.has(approval.id)
                      ? ('submission_unconfirmed' as const)
                      : ('awaiting_user' as const),
                  source: 'user' as const,
                  interactionId: approval.id,
                  reason: execution.authorization?.check?.reason ?? undefined,
                },
              }
            : {}),
          ...(question
            ? {
                questionState: submittedInteractions.has(question.id)
                  ? ('submitted' as const)
                  : ('pending' as const),
              }
            : {}),
        },
      };
    });
}

/** Admit whole tool rows independently; a pending sibling never hides a complete one. */
export function completeNativeToolMessages(
  messages: readonly DesktopMessage[],
  facts: readonly NativeToolMessageFact[],
  pendingMessageIds?: ReadonlySet<string>,
): DesktopMessage[] {
  const complete = new Set(
    facts
      .filter((fact) => !fact.inputPending && !pendingMessageIds?.has(fact.messageId))
      .map((fact) => fact.messageId),
  );
  return messages.filter((message) => message.role !== 'tool' || complete.has(message.id));
}

export function nativeLiveToolPresentationReady(
  entry: {
    message: DesktopMessage;
    execution: NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>;
  },
  facts: readonly NativeToolMessageFact[],
): boolean {
  const { message, execution } = entry;
  if (
    message.toolName === 'wait_agent_events' &&
    execution.kind === 'tool' &&
    execution.definitionId === 'task.events' &&
    execution.definitionVersion === '1' &&
    nativeAgentWaitHasEmptyInput(execution.toolInput) &&
    !message.settled &&
    !message.approval &&
    !message.toolStopping
  )
    return nativeLiveAgentWaitDispatchIds(execution) !== undefined;
  if (!message.shell) return execution.inputReady === true || execution.toolInput !== undefined;
  return facts.some(
    (fact) =>
      fact.messageId === entry.message.id &&
      fact.executionId === entry.execution.id &&
      !fact.inputPending &&
      fact.shellInput !== undefined &&
      fact.shellInput.commandNextOffset == null,
  );
}

type CompleteToolPresentation = {
  message: DesktopMessage;
  rendered?: DesktopMessage;
  fact?: NativeToolMessageFact;
  agentWaitDispatchIds?: readonly string[];
};

/** Retain only previously complete, exact-identity rows while replacement metadata loads. */
export class NativeToolPresentation {
  private scope: string | undefined;
  private complete = new Map<string, CompleteToolPresentation>();
  private liveOrder = new Map<string, number>();
  private nextLiveOrder = 0;
  private started = new Map<string, number>();
  private nextStart = 0;
  private readonly cached = new NativeDisplayCache<{
    complete: readonly [string, CompleteToolPresentation][];
    liveOrder: readonly string[];
    started: readonly [string, number][];
  }>();
  private boundary: string | undefined;
  private bridge: unknown;

  /** Previously admitted display facts only, never a fresh read or control capability. */
  retainedFact(message: DesktopMessage): NativeToolMessageFact | undefined {
    const prior = this.complete.get(message.presentationKey ?? message.id);
    return prior?.message.id === message.id ? prior.fact : undefined;
  }

  pendingTurns(
    messages: readonly DesktopMessage[],
    presented: readonly DesktopMessage[],
    pendingMessageIds?: ReadonlySet<string>,
  ) {
    if (!pendingMessageIds?.size) return undefined;
    const admitted = new Set(
      presented.flatMap((row) =>
        !pendingMessageIds.has(row.id) || this.retainedFact(row)
          ? [row.presentationKey ?? row.id]
          : [],
      ),
    );
    return new Set(
      messages.flatMap((row) =>
        row.turnId && pendingMessageIds.has(row.id) && !admitted.has(row.presentationKey ?? row.id)
          ? [row.turnId]
          : [],
      ),
    );
  }

  retainsLiveRow(message: DesktopMessage) {
    return (
      message.executionUnconfirmed === true &&
      message.id.startsWith('native-execution:') &&
      this.complete.get(message.presentationKey ?? message.id)?.message.id === message.id
    );
  }

  retainedAgentWaitDispatchIds(message: DesktopMessage) {
    if (!message.presentationKey) return undefined;
    const retained = this.complete.get(message.presentationKey);
    return message.executionUnconfirmed ||
      ((message.toolStopping || message.status === 'cancelled') &&
        retained?.message.id === message.id)
      ? retained?.agentWaitDispatchIds
      : undefined;
  }

  project(
    scope: string,
    messages: readonly DesktopMessage[],
    facts: readonly NativeToolMessageFact[],
    live: readonly {
      message: DesktopMessage;
      execution: NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>;
    }[],
    boundary?: { bridge: unknown; key: string },
    pendingMessageIds?: ReadonlySet<string>,
    creationKeys?: ReadonlySet<string>,
    { showPendingReceipts = false }: { showPendingReceipts?: boolean } = {},
  ): DesktopMessage[] {
    if (boundary && (boundary.bridge !== this.bridge || boundary.key !== this.boundary)) {
      this.bridge = boundary.bridge;
      this.boundary = boundary.key;
      this.cached.clear();
      this.complete.clear();
      this.scope = undefined;
    }
    if (this.scope !== scope) {
      this.scope = scope;
      const saved = this.cached.get(scope);
      this.complete = new Map(saved?.complete);
      this.liveOrder = new Map(saved?.liveOrder.map((key, index) => [key, index]));
      this.nextLiveOrder = this.liveOrder.size;
      this.started = new Map(saved?.started);
      this.nextStart = 0;
      for (const order of this.started.values()) this.nextStart = Math.max(this.nextStart, order);
    }
    let snapshotDirty = false;
    const remember = (
      key: string,
      value: CompleteToolPresentation,
      previous: CompleteToolPresentation | undefined,
    ) => {
      if (
        previous &&
        previous.fact === value.fact &&
        sameNativeDisplayValue(previous.message, value.message) &&
        sameNativeDisplayValue(previous.rendered, value.rendered) &&
        sameNativeDisplayValue(previous.agentWaitDispatchIds, value.agentWaitDispatchIds)
      )
        return;
      this.complete.set(key, value);
      snapshotDirty = true;
    };
    const factsByMessage = new Map<string, NativeToolMessageFact[]>();
    const complete = new Map<string, NativeToolMessageFact>();
    const pendingExecutions = new Set<string>();
    for (const fact of facts) {
      const group = factsByMessage.get(fact.messageId);
      if (group) group.push(fact);
      else factsByMessage.set(fact.messageId, [fact]);
      if (fact.inputPending) pendingExecutions.add(fact.executionId);
      else if (!complete.has(fact.messageId)) complete.set(fact.messageId, fact);
    }
    const liveById = new Map(live.map((entry) => [entry.message.id, entry]));
    for (const { message, execution } of live) {
      if (execution.status !== 'running' || execution.authorization?.dispatched === false) continue;
      const key = message.presentationKey ?? message.id;
      if (!this.started.has(key)) {
        this.started.set(key, ++this.nextStart);
        snapshotDirty = true;
      }
    }
    const keep = new Set<string>();
    const result = [...messages, ...live.map((entry) => entry.message)].flatMap((message) => {
      if (message.role !== 'tool') return [message];
      const key = message.presentationKey ?? message.id;
      keep.add(key);
      const entry = liveById.get(message.id);
      if (entry && !this.liveOrder.has(key)) {
        this.liveOrder.set(key, this.nextLiveOrder++);
        snapshotDirty = true;
      }
      const previous = this.complete.get(key);
      const ready = entry
        ? nativeLiveToolPresentationReady(entry, factsByMessage.get(message.id) ?? [])
        : complete.has(message.id);
      if (ready) {
        const fact = complete.get(message.id);
        // The Store stops issuing live wait targets when cancellation is requested.
        // A prior confirmation still describes the original stopped Tool in this window.
        const retainedWait = entry
          ? (message.toolStopping || message.executionUnconfirmed) &&
            previous?.message.id === message.id
          : fact?.status === 'cancelled' &&
            fact.definitionId === 'task.events' &&
            fact.definitionVersion === '1' &&
            !fact.agentWaitDispatchIds &&
            (previous?.message.id === message.id ||
              previous?.message.id === `native-execution:${fact.executionId}`);
        const started = this.started.get(key);
        const rendered = started === undefined ? message : { ...message, toolStartOrder: started };
        const previousRendered = previous?.rendered ?? previous?.message;
        const stable =
          !entry &&
          message.settled &&
          fact &&
          fact.status !== 'outcome_unknown' &&
          previous?.fact === fact &&
          previousRendered &&
          sameNativeDisplayValue(previousRendered, rendered)
            ? previousRendered
            : rendered;
        remember(
          key,
          {
            message:
              started === undefined
                ? stable
                : previous && stable === previousRendered
                  ? previous.message
                  : message,
            ...(started !== undefined ? { rendered: stable } : {}),
            fact,
            agentWaitDispatchIds:
              (entry && nativeLiveAgentWaitDispatchIds(entry.execution)) ??
              (retainedWait ? previous?.agentWaitDispatchIds : undefined),
          },
          previous,
        );
        return [stable];
      }
      const prior = previous?.message;
      if (
        entry &&
        prior?.id === message.id &&
        previous?.agentWaitDispatchIds !== undefined &&
        (message.settled || message.executionUnconfirmed)
      ) {
        // View can retire the scoped input before the original receipt is readable.
        const retained = { ...message, executionUnconfirmed: true, toolStopping: false };
        remember(key, { ...previous, message: retained }, previous);
        return [retained];
      }
      if (
        !entry &&
        message.presentationKey &&
        prior?.id.startsWith('native-execution:') &&
        pendingMessageIds?.has(message.id)
      ) {
        // The receipt owns the same execution, but its input may span multiple pages.
        // Keep the previously verified row mounted until the complete receipt takes over.
        return [{ ...prior, executionUnconfirmed: true, toolStopping: false }];
      }
      if (
        !entry &&
        message.settled &&
        prior?.settled &&
        prior.id === message.id &&
        previous?.fact &&
        !factsByMessage.has(message.id)
      ) {
        // An already confirmed receipt keeps its display as well as its fact
        // when the scoped reader temporarily has no replacement.
        const retained = previous.rendered ?? prior;
        return [
          {
            ...retained,
            turnId: message.turnId,
            presentationGroupId: message.presentationGroupId,
            executionUnconfirmed: true,
          },
        ];
      }
      // Creation membership is independently verified by the View or original
      // Model batch. Preserve its slot while the request or receipt is read.
      if (message.turnId && (message.toolName === 'spawn_agent' || creationKeys?.has(key)))
        return entry
          ? [message]
          : [
              {
                ...message,
                toolName: 'spawn_agent',
                presentation: 'standalone' as const,
                title: '创建子 Agent',
                text: '',
                status: undefined,
                executionUnconfirmed: true,
              },
            ];
      const pending =
        factsByMessage.get(message.id)?.some((fact) => fact.inputPending) ||
        (entry && pendingExecutions.has(entry.execution.id));
      if (!entry && !prior && showPendingReceipts && pendingMessageIds?.has(message.id)) {
        // The saved receipt already owns its place and disclosure. Its typed
        // result will replace the pending details under the same presentation key.
        return [{ ...message, text: '', status: undefined, executionUnconfirmed: true }];
      }
      if (pending) {
        if (this.complete.delete(key)) snapshotDirty = true;
        return [];
      }
      if (entry) {
        if (this.complete.delete(key)) snapshotDirty = true;
        return [];
      }
      if (!prior) return [];
      return [
        {
          ...prior,
          id: message.id,
          turnId: message.turnId,
          presentationGroupId: message.presentationGroupId,
          settled: message.settled,
          status: prior.settled ? prior.status : undefined,
          executionUnconfirmed: true,
        },
      ];
    });
    for (const key of this.complete.keys())
      if (!keep.has(key) && this.complete.delete(key)) snapshotDirty = true;
    for (const key of this.liveOrder.keys())
      if (!keep.has(key) && this.liveOrder.delete(key)) snapshotDirty = true;
    for (const key of this.started.keys())
      if (!keep.has(key) && this.started.delete(key)) snapshotDirty = true;
    // Preserve observed live tool order through receipt handoff. Archived
    // tools use their persisted positions, regardless of the page read order.
    const positions: { key: string; indices: number[] }[] = [];
    groupNativeToolMessages(result).forEach((message, index) => {
      if (
        message.role !== 'tool' ||
        !message.presentationGroupId ||
        !this.liveOrder.has(message.presentationKey ?? message.id)
      )
        return;
      if (positions.at(-1)?.key !== message.presentationGroupId)
        positions.push({ key: message.presentationGroupId, indices: [] });
      positions.at(-1)!.indices.push(index);
    });
    for (const { indices } of positions) {
      const tools = indices
        .map((index) => result[index]!)
        .sort(
          (left, right) =>
            this.liveOrder.get(left.presentationKey ?? left.id)! -
            this.liveOrder.get(right.presentationKey ?? right.id)!,
        );
      indices.forEach((index, offset) => {
        result[index] = tools[offset]!;
      });
    }
    // Charge only a changed tool snapshot while its view is active. Returning
    // to a settled view restores that snapshot without remeasuring its neighbour.
    if (snapshotDirty)
      this.cached.set(scope, {
        complete: [...this.complete],
        liveOrder: [...this.liveOrder.keys()],
        started: [...this.started],
      });
    return result;
  }
}
export function NativeLiveToolMessage({
  message,
  execution,
  unavailable,
}: {
  message: DesktopMessage;
  execution: NativeToolExecution;
  unavailable: boolean;
}) {
  const diagnostics = useDesktopDiagnostics();
  return (
    <>
      <ToolRow message={message} />
      {!message.executionUnconfirmed && execution.cancelRequestedAt !== null ? (
        <p role="status">已请求停止，等待执行结果。</p>
      ) : unavailable && diagnostics ? (
        <p role="status">上次确认状态</p>
      ) : null}
    </>
  );
}

function useNativeLiveToolInputs({
  bridge,
  generation,
  selection,
  messages,
  historyEpoch,
  retryRevision,
  suspended,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  messages: readonly Message[];
  historyEpoch: number;
  retryRevision: number;
  suspended: boolean;
}) {
  const scope = JSON.stringify([
    generation,
    selection?.storeId,
    selection?.session.id,
    selection?.viewSelection ?? selection?.viewGeneration,
    historyEpoch,
  ]);
  const targets = liveToolMessages(selection, messages).filter(
    (item) =>
      !!item.message.shell ||
      /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.test(item.execution.definitionId),
  );
  const identity = JSON.stringify(
    targets.map(({ execution }) => [
      execution.id,
      execution.runId,
      execution.originStoreId,
      execution.sessionId,
      execution.definitionId,
      execution.definitionVersion,
      selection?.executions.find((item) => item.id === execution.id)?.toolCallId,
    ]),
  );
  const cache = useRef({
    scope,
    retryRevision,
    failed: false,
    facts: new Map<string, NativeToolMessageFact | undefined>(),
    commandPending: new Set<string>(),
    keys: new Map<string, string>(),
  });
  const [state, setState] = useState<{
    scope: string;
    facts: NativeToolMessageFact[];
    error?: string;
  }>({
    scope,
    facts: [],
  });
  const available = !!selection && !suspended && !selection.permissionUnavailable;
  const latest = useRef({ selection, targets, generation, historyEpoch });
  latest.current = { selection, targets, generation, historyEpoch };
  useEffect(() => {
    const { selection, targets, generation, historyEpoch } = latest.current;
    if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
      cache.current = {
        scope,
        retryRevision,
        failed: false,
        facts: new Map(),
        commandPending: new Set(),
        keys: new Map(),
      };
    const current = cache.current;
    const publish = () =>
      setState({
        scope,
        facts: [...current.facts.values()].flatMap((fact) => (fact ? [fact] : [])),
        error: current.failed ? '部分工具状态尚无法核实，保留原始结果。' : undefined,
      });
    if (!bridge || !selection || !available) return;
    if (identity === '[]') {
      publish();
      return;
    }
    let active = true,
      readId: string | undefined;
    const { storeId, session } = selection;
    const viewSelection = selection.viewSelection ?? selection.viewGeneration;
    const key = (execution: NativeToolExecution) =>
      JSON.stringify([
        execution.id,
        execution.originStoreId,
        execution.sessionId,
        execution.runId,
        execution.definitionId,
        execution.definitionVersion,
        selection.executions.find((item) => item.id === execution.id)?.toolCallId,
      ]);
    // A changed target list cancels this effect and discards its local fragments.
    // Restart incomplete commands at offset zero; complete siblings stay cached.
    const pending = targets.filter(
      (target) =>
        !current.facts.has(target.execution.id) ||
        current.commandPending.has(target.execution.id) ||
        current.keys.get(target.execution.id) !== key(target.execution),
    );
    void (async () => {
      for (let index = 0; index < pending.length; index += 32) {
        let batch = pending.slice(index, index + 32);
        const commands = new Map<string, string>();
        let commandOffsets: Record<string, number> | undefined;
        try {
          do {
            readId = crypto.randomUUID();
            const page: NativeResult = await nativeReadDeadline(
              bridge.request({
                method: 'toolMessages.list',
                generation,
                viewSelection,
                historyEpoch,
                readId,
                messageIds: [],
                executionIds: batch.map((item) => item.execution.id),
                ...(commandOffsets ? { commandOffsets } : {}),
              }),
            );
            if (!active) return;
            if (
              !page ||
              !('kind' in page) ||
              !('entries' in page) ||
              page.kind !== 'toolMessages.page' ||
              page.readId !== readId ||
              page.scope.generation !== generation ||
              page.scope.storeId !== storeId ||
              page.scope.sessionId !== session.id ||
              page.scope.workspaceId !== session.workspaceId ||
              page.scope.viewSelection !== viewSelection ||
              page.scope.historyEpoch !== historyEpoch ||
              new Set(page.entries.map((fact) => fact.executionId)).size !== page.entries.length ||
              page.entries.some(
                (fact) =>
                  !batch.some(
                    ({ execution }) =>
                      fact.executionId === execution.id &&
                      fact.messageId === `native-execution:${execution.id}` &&
                      fact.definitionId === execution.definitionId &&
                      fact.definitionVersion === execution.definitionVersion &&
                      fact.inputSource?.storeId === storeId &&
                      fact.inputSource.sessionId === session.id &&
                      fact.inputSource.runId === execution.runId,
                  ),
              )
            )
              throw Error('tool_message_identity_mismatch');
            const next: Record<string, number> = {};
            for (const item of batch) {
              const id = item.execution.id;
              let fact = page.entries.find((entry) => entry.executionId === id);
              const input = fact?.shellInput;
              if (input?.command !== undefined) {
                const offset = commandOffsets?.[fact!.messageId] ?? 0;
                if (
                  input.commandOffset !== offset ||
                  new TextEncoder().encode(JSON.stringify(input.command)).length >
                    nativeShellCommandChunkBytes + 2 ||
                  (input.commandNextOffset !== null &&
                    (input.commandNextOffset !== offset + input.command.length ||
                      !input.command.length))
                )
                  throw Error('tool_message_command_offset_invalid');
                const command = (commands.get(id) ?? '') + input.command;
                if (command.length > 524288) throw Error('tool_message_command_offset_invalid');
                commands.set(id, command);
                if (input.commandNextOffset !== null) {
                  next[fact!.messageId] = input.commandNextOffset!;
                  fact = {
                    ...fact!,
                    inputPending: true,
                    shellInput: { operation: input.operation, shellId: input.shellId },
                  };
                } else fact = { ...fact!, shellInput: { ...input, command, commandOffset: 0 } };
              } else if (commandOffsets?.[`native-execution:${id}`] !== undefined)
                throw Error('tool_message_command_offset_invalid');
              current.facts.set(id, fact);
              if (Object.hasOwn(next, `native-execution:${id}`)) current.commandPending.add(id);
              else current.commandPending.delete(id);
              current.keys.set(id, key(item.execution));
            }
            publish();
            commandOffsets = next;
            batch = batch.filter((item) =>
              Object.hasOwn(next, `native-execution:${item.execution.id}`),
            );
          } while (batch.length && active);
        } catch {
          if (!active) return;
          current.failed = true;
          for (const item of batch) {
            current.commandPending.delete(item.execution.id);
            if (
              !current.facts.has(item.execution.id) ||
              current.keys.get(item.execution.id) !== key(item.execution)
            )
              current.facts.set(item.execution.id, undefined);
            current.keys.set(item.execution.id, key(item.execution));
          }
          publish();
        }
      }
    })();
    publish();
    return () => {
      active = false;
      if (readId)
        void bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});
    };
  }, [bridge, scope, identity, retryRevision, available]);
  return state.scope === scope
    ? { facts: state.facts, error: state.error }
    : { facts: emptyToolFacts };
}

/** Exact history metadata, including receipts beyond the bounded current View. */
export function useNativeToolMessages({
  bridge,
  generation,
  selection,
  savedSelection = selection,
  historyEpoch,
  messages,
  observationRevision,
  executions = selection?.executions,
  finishedShellJobs,
  window,
  suspended = false,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  savedSelection?: NativeSelection;
  historyEpoch: number;
  messages: readonly Message[];
  observationRevision: number;
  executions?: readonly NativeToolExecution[];
  finishedShellJobs?: readonly (readonly [string, string])[];
  window?: NativeHistoryWindow;
  suspended?: boolean;
}) {
  const storeId = savedSelection?.storeId,
    sessionId = savedSelection?.session.id,
    workspaceId = savedSelection?.session.workspaceId;
  const viewSelection = savedSelection?.viewSelection ?? savedSelection?.viewGeneration;
  const scope = JSON.stringify([generation, storeId, sessionId, viewSelection, historyEpoch]);
  const unavailable =
    suspended ||
    !savedSelection ||
    savedSelection.viewLoading ||
    savedSelection.permissionUnavailable;
  const toolHistory = useRef(messages);
  if (!sameToolHistory(toolHistory.current, messages)) toolHistory.current = messages;
  const toolHistoryRows = toolHistory.current;
  const candidates = useMemo(
    () =>
      toolHistoryRows.filter(
        (message) =>
          message.role === 'tool' &&
          message.status === 'complete' &&
          message.sourceIds?.length === 1 &&
          message.contentFormat !== 'unsupported',
      ),
    [toolHistoryRows],
  );
  const receiptCache = useRef(candidates);
  if (
    receiptCache.current !== candidates &&
    (receiptCache.current.length !== candidates.length ||
      candidates.some((message, index) => !sameToolReceipt(message, receiptCache.current[index]!)))
  )
    receiptCache.current = candidates;
  const eligible = receiptCache.current;
  const windowTools = useMemo(() => {
    if (!window?.tools.length || !storeId || !sessionId)
      return new Map<string, NativeToolMessageFact>();
    const receipts = new Map(window.messages.map((message) => [message.id, message]));
    const verified = new Map(window.tools.map((fact) => [fact.messageId, fact]));
    return new Map(
      eligible.flatMap((message) => {
        const previous = receipts.get(message.id);
        const fact = verified.get(message.id);
        return previous &&
          fact &&
          message.sessionId === sessionId &&
          sameToolReceipt(previous, message)
          ? [[message.id, fact] as const]
          : [];
      }),
    );
  }, [eligible, sessionId, storeId, window]);
  const [retryRevision, setRetryRevision] = useState(0);
  const liveRead = useNativeLiveToolInputs({
    bridge,
    generation,
    selection,
    messages: toolHistoryRows,
    historyEpoch,
    retryRevision,
    suspended,
  });
  const liveInputs = liveRead.facts;
  const cache = useRef({
    scope,
    retryRevision,
    read: new Map<
      string,
      {
        message: Message;
        fact?: NativeToolMessageFact;
        observationRevision: number;
        commandPending?: boolean;
        inputRevision?: string;
        callRevision?: string;
        inputReadFailed?: boolean;
        shellJobRevision?: string;
      }
    >(),
  });
  const [state, setState] = useState<{
    scope: string;
    entries: NativeToolMessageFact[];
    error?: string;
  }>({ scope, entries: [] });
  const hasReceipts = eligible.length > 0;
  const modelSources = useMemo(
    () => (hasReceipts ? indexModelSources(toolHistoryRows) : undefined),
    [hasReceipts, toolHistoryRows],
  );
  const liveByCall = useMemo(() => {
    const index = new Map<string, NativeToolMessageFact>();
    for (const fact of liveInputs) {
      const key = JSON.stringify([fact.executionId, fact.inputSource?.toolCallId]);
      if (fact.shellInput?.command !== undefined && !index.has(key)) index.set(key, fact);
    }
    return index;
  }, [liveInputs]);
  // Published reads can prove the same original Shell command even as its
  // Model call materializes. Reconsider the proof on publication, not on prose.
  // biome-ignore lint/correctness/useExhaustiveDependencies: state publishes changes to the read cache; its fields are not input evidence.
  const revisions = useMemo(
    () =>
      new Map(
        eligible.map((message) => {
          const previous =
            cache.current.scope === scope ? cache.current.read.get(message.id) : undefined;
          const live = liveByCall.size
            ? liveByCall.get(JSON.stringify([message.sourceIds?.[0], message.toolCallId]))
            : undefined;
          const fact = previous?.fact;
          const proof = fact?.inputSource
            ? fact.shellInput?.command !== undefined
              ? fact
              : (live ?? fact)
            : undefined;
          const source = message.toolCallId
            ? modelSources?.get(modelSourceScope(message))
            : undefined;
          const seq = BigInt(message.seq);
          const matches = (source?.byCall.get(message.toolCallId ?? '') ?? []).filter(
            (item) => item.seq < seq,
          );
          return [
            message.id,
            proof && previous && shellCallCompatible(message, matches, proof)
              ? { call: previous.callRevision, omission: previous.inputRevision }
              : toolInputRevision(message, matches, previousModel(source?.ordered, seq)),
          ] as const;
        }),
      ),
    [eligible, scope, modelSources, liveByCall, state],
  );
  const revisionIdentity = useMemo(() => JSON.stringify([...revisions]), [revisions]);
  const revisionCache = useRef({ identity: revisionIdentity, revisions });
  if (revisionCache.current.identity !== revisionIdentity)
    revisionCache.current = { identity: revisionIdentity, revisions };
  const inputRevisions = revisionCache.current.revisions;
  const knownJobIds = new Set<string>();
  if (cache.current.scope === scope && cache.current.retryRevision === retryRevision)
    for (const message of eligible) {
      const receipt = cache.current.read.get(message.id);
      const id = receipt?.fact?.shellJobExecutionId;
      if (id && sameToolReceipt(receipt.message, message)) knownJobIds.add(id);
    }
  const completions = new Map((finishedShellJobs ?? []).filter(([id]) => knownJobIds.has(id)));
  const terminalJobs = (executions ?? []).filter(
    (job) =>
      knownJobIds.has(job.id) &&
      !completions.has(job.id) &&
      job.kind === 'job' &&
      job.definitionId === 'shell.command' &&
      job.definitionVersion === '1' &&
      job.originStoreId === storeId &&
      job.sessionId === sessionId &&
      ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(job.status),
  );
  const jobIdentity = JSON.stringify([
    storeId,
    sessionId,
    terminalJobs.map(({ id, runId, parentExecutionId, status, resultRevision }) => [
      id,
      runId,
      parentExecutionId,
      status,
      resultRevision,
    ]),
    [...completions],
  ]);
  const jobCache = useRef({
    identity: '',
    jobs: new Map<string, NativeToolExecution>(),
    completions: new Map<string, string>(),
  });
  if (jobCache.current.identity !== jobIdentity)
    jobCache.current = {
      identity: jobIdentity,
      jobs: new Map(terminalJobs.map((job) => [job.id, job])),
      completions,
    };
  const observedJobs = jobCache.current;
  useEffect(() => {
    if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
      cache.current = { scope, retryRevision, read: new Map() };
    const current = cache.current;
    let active = true,
      readId: string | undefined;
    const publish = (error?: string) =>
      setState({
        scope,
        entries: [...current.read.values()].flatMap((item) => (item.fact ? [item.fact] : [])),
        error:
          error ??
          ([...current.read.values()].some((item) => item.inputReadFailed)
            ? '部分工具状态尚无法核实，保留原始结果。'
            : undefined),
      });
    if (
      !bridge ||
      !storeId ||
      !sessionId ||
      !workspaceId ||
      viewSelection === undefined ||
      unavailable
    )
      return;
    if (!eligible.length && !current.read.size) {
      setState((previous) =>
        previous.entries.length || previous.error ? { scope, entries: [] } : previous,
      );
      return;
    }
    const shellJobRevision = (message: Message, fact: NativeToolMessageFact | undefined) => {
      if (
        message.originMessage ||
        message.sessionId !== sessionId ||
        !message.runId ||
        !fact?.shellJobExecutionId ||
        fact.status !== 'succeeded' ||
        !fact.shellResultVerified ||
        (fact.shellInput?.operation !== 'launch' && !fact.shellSession)
      )
        return;
      const jobExecutionId = fact.shellJobExecutionId;
      const job = observedJobs.jobs.get(jobExecutionId);
      if (
        nativeShellJobMatches(job, {
          executionId: fact.executionId,
          jobExecutionId,
          originStoreId: storeId,
          sessionId,
          runId: message.runId,
        })
      )
        return JSON.stringify([job.id, job.status, job.resultRevision]);
      // A previously watched Job can leave the bounded View when it finishes.
      // Only its exact completion event merits a read; absence alone proves nothing.
      const completion = observedJobs.completions.get(jobExecutionId);
      return completion ? JSON.stringify([jobExecutionId, 'finished', completion]) : undefined;
    };
    // A terminal Tool receipt is immutable, but the separately owned Job can settle later.
    // A settlement-only read keeps the verified command and does not page it again.
    const settlementOnly = new Map<string, string>();
    const pending = eligible.filter((message) => {
      const previous = current.read.get(message.id);
      const inWindow = windowTools.get(message.id);
      if (
        !previous &&
        inWindow &&
        inWindow.status !== 'outcome_unknown' &&
        !inWindow.shellJobExecutionId &&
        (!inWindow.shellInput?.commandNextOffset || !!message.deferredText)
      ) {
        current.read.set(message.id, {
          message,
          fact: inWindow,
          observationRevision,
          callRevision: inputRevisions.get(message.id)?.call,
          inputRevision: inputRevisions.get(message.id)?.omission,
        });
        return false;
      }
      if (
        !previous ||
        previous.commandPending ||
        (!previous.inputReadFailed &&
          previous.fact &&
          (!previous.fact.definitionId.startsWith('shell.') || previous.fact.shellInput) &&
          (previous.callRevision !== inputRevisions.get(message.id)?.call ||
            (shellInputMissing(previous.fact) &&
              previous.inputRevision !== inputRevisions.get(message.id)?.omission))) ||
        (previous.fact?.status === 'outcome_unknown' &&
          previous.observationRevision !== observationRevision) ||
        !sameToolReceipt(previous.message, message)
      )
        return true;
      const revision = shellJobRevision(message, previous.fact);
      if (!revision || previous.fact?.shellJobSettlement || previous.shellJobRevision === revision)
        return false;
      settlementOnly.set(message.id, revision);
      return true;
    });
    // Mark the new read as pending now; retaining the last error would report
    // loading=false and let background recovery restart this in-flight request.
    publish();
    void (async () => {
      let readError = false;
      const batches: Message[][] = [];
      if (savedSelection?.canReadHistoryPreviews) {
        pending.reverse();
        // Publish the visible tail before requests for older receipts.
        if (pending.length) batches.push(pending.splice(0, 4));
      }
      for (let index = 0; index < pending.length; index += 32)
        batches.push(pending.slice(index, index + 32));
      for (const messages of batches) {
        let batch = messages;
        const assembled = new Map<string, { command: string; fact: NativeToolMessageFact }>();
        let commandOffsets: Record<string, number> | undefined;
        try {
          do {
            readId = crypto.randomUUID();
            const page: NativeResult = await nativeReadDeadline(
              bridge.request({
                method: 'toolMessages.list',
                generation,
                viewSelection,
                historyEpoch,
                readId,
                messageIds: batch.map((message) => message.id),
                ...(commandOffsets ? { commandOffsets } : {}),
              }),
            );
            if (!active) return;
            if (
              !page ||
              !('entries' in page) ||
              !('kind' in page) ||
              page.kind !== 'toolMessages.page' ||
              page.readId !== readId ||
              page.scope.generation !== generation ||
              page.scope.storeId !== storeId ||
              page.scope.sessionId !== sessionId ||
              page.scope.workspaceId !== workspaceId ||
              page.scope.viewSelection !== viewSelection ||
              page.scope.historyEpoch !== historyEpoch ||
              new Set(page.entries.map((entry) => entry.messageId)).size !== page.entries.length ||
              page.entries.some(
                (entry) =>
                  !batch.some(
                    (message) =>
                      message.id === entry.messageId &&
                      message.sourceIds?.[0] === entry.executionId,
                  ),
              )
            )
              throw Error('tool_message_identity_mismatch');
            const next: Record<string, number> = {};
            for (const message of batch) {
              let fact = page.entries.find((entry) => entry.messageId === message.id);
              const settlementRevision = settlementOnly.get(message.id);
              const previous = current.read.get(message.id);
              if (settlementRevision && previous?.fact) {
                const saved = previous.fact;
                current.read.set(message.id, {
                  ...previous,
                  shellJobRevision: settlementRevision,
                  fact:
                    fact?.shellJobSettlement &&
                    fact.shellJobExecutionId === saved.shellJobExecutionId &&
                    fact.executionId === saved.executionId &&
                    fact.resultRevision === saved.resultRevision &&
                    fact.definitionId === saved.definitionId &&
                    fact.definitionVersion === saved.definitionVersion &&
                    fact.status === saved.status
                      ? { ...saved, shellJobSettlement: fact.shellJobSettlement }
                      : saved,
                });
                continue;
              }
              const input = fact?.shellInput;
              let inputReadFailed = false;
              try {
                if (input?.command !== undefined) {
                  const offset = commandOffsets?.[message.id] ?? 0;
                  const previous = assembled.get(message.id);
                  if (
                    input.commandOffset !== offset ||
                    new TextEncoder().encode(JSON.stringify(input.command)).length >
                      nativeShellCommandChunkBytes + 2 ||
                    (input.commandNextOffset !== null &&
                      (input.commandNextOffset !== offset + input.command.length ||
                        !input.command.length)) ||
                    (previous &&
                      (previous.fact.executionId !== fact!.executionId ||
                        previous.fact.status !== fact!.status ||
                        previous.fact.resultRevision !== fact!.resultRevision ||
                        previous.fact.definitionId !== fact!.definitionId ||
                        previous.fact.definitionVersion !== fact!.definitionVersion ||
                        previous.fact.shellInput?.shellId !== input.shellId ||
                        previous.fact.shellInput?.operation !== input.operation))
                  )
                    throw Error('tool_message_command_offset_invalid');
                  const command = (previous?.command ?? '') + input.command;
                  if (command.length > 524288) throw Error('tool_message_command_offset_invalid');
                  if (previous)
                    fact = {
                      ...fact!,
                      shellDisplay: previous.fact.shellDisplay,
                      shellOutputError: previous.fact.shellOutputError,
                      shellJobSettlement:
                        fact!.shellJobSettlement ?? previous.fact.shellJobSettlement,
                    };
                  assembled.set(message.id, { command, fact: fact! });
                  if (input.commandNextOffset !== null) {
                    next[message.id] = input.commandNextOffset!;
                    fact = {
                      ...fact!,
                      inputPending: true,
                      shellInput: { operation: input.operation, shellId: input.shellId },
                    };
                  } else fact = { ...fact!, shellInput: { ...input, command, commandOffset: 0 } };
                } else if (commandOffsets?.[message.id] !== undefined) {
                  throw Error('tool_message_command_offset_invalid');
                }
              } catch {
                readError = true;
                inputReadFailed = true;
                delete next[message.id];
                const previous = current.read.get(message.id);
                fact =
                  previous && sameToolReceipt(previous.message, message)
                    ? previous.fact &&
                      (previous.callRevision !== inputRevisions.get(message.id)?.call
                        ? withoutToolInput(previous.fact)
                        : previous.fact)
                    : fact && {
                        ...fact,
                        ...(input
                          ? { shellInput: { operation: input.operation, shellId: input.shellId } }
                          : {}),
                      };
              }
              current.read.set(message.id, {
                message,
                fact,
                observationRevision,
                commandPending: Object.hasOwn(next, message.id),
                inputRevision: inputRevisions.get(message.id)?.omission,
                callRevision: inputRevisions.get(message.id)?.call,
                inputReadFailed,
                shellJobRevision: shellJobRevision(message, fact),
              });
            }
            publish(readError ? '部分工具状态尚无法核实，保留原始结果。' : undefined);
            commandOffsets = next;
            batch = batch.filter((message) => Object.hasOwn(next, message.id));
          } while (batch.length && active);
        } catch (error) {
          if (!active) return;
          if (
            !commandOffsets &&
            batch.length > 1 &&
            error instanceof Error &&
            ['tool_message_page_too_large', 'native_response_too_large'].includes(error.message)
          ) {
            const middle = Math.ceil(batch.length / 2);
            batches.push(batch.slice(0, middle), batch.slice(middle));
            continue;
          }
          readError ||= batch.some((message) => !settlementOnly.has(message.id));
          // A command continuation cannot invalidate metadata already checked on its first page.
          for (const message of batch) {
            const previous = current.read.get(message.id);
            const settlementRevision = settlementOnly.get(message.id);
            if (settlementRevision && previous) {
              current.read.set(message.id, { ...previous, shellJobRevision: settlementRevision });
              continue;
            }
            current.read.set(message.id, {
              message,
              fact:
                previous && sameToolReceipt(previous.message, message)
                  ? previous.fact &&
                    (previous.callRevision !== inputRevisions.get(message.id)?.call
                      ? withoutToolInput(previous.fact)
                      : previous.fact)
                  : undefined,
              observationRevision,
              commandPending: false,
              inputRevision: inputRevisions.get(message.id)?.omission,
              callRevision: inputRevisions.get(message.id)?.call,
              inputReadFailed: true,
            });
          }
          publish(readError ? '部分工具状态尚无法核实，保留原始结果。' : undefined);
        }
      }
      if (active) publish(readError ? '部分工具状态尚无法核实，保留原始结果。' : undefined);
    })().catch(() => {
      if (active) publish('部分工具状态尚无法核实，保留原始结果。');
    });
    return () => {
      active = false;
      if (readId)
        void bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});
    };
  }, [
    bridge,
    scope,
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    historyEpoch,
    retryRevision,
    unavailable,
    savedSelection?.canReadHistoryPreviews,
    observationRevision,
    eligible,
    inputRevisions,
    observedJobs,
    windowTools,
  ]);
  const error = state.scope === scope ? state.error : undefined;
  const pendingMessageIds = useMemo(() => {
    if (state.scope === scope && state.error) return new Set<string>();
    return new Set(
      eligible
        .filter((message) => {
          if (windowTools.has(message.id)) return false;
          if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
            return true;
          const previous = cache.current.read.get(message.id);
          return (
            !previous || previous.commandPending || !sameToolReceipt(previous.message, message)
          );
        })
        .map((message) => message.id),
    );
  }, [eligible, retryRevision, scope, state, windowTools]);
  return {
    pendingMessageIds,
    entries: useMemo(() => {
      if (state.scope !== scope) return [...liveInputs, ...windowTools.values()];
      const messagesById = new Map(eligible.map((message) => [message.id, message]));
      const facts = new Map(windowTools);
      for (const fact of state.entries) {
        const record = cache.current.read.get(fact.messageId);
        const original = record?.message;
        const current = messagesById.get(fact.messageId);
        if (!original || !current || !sameToolReceipt(original, current)) continue;
        facts.set(
          fact.messageId,
          record.callRevision !== inputRevisions.get(fact.messageId)?.call
            ? withoutToolInput(fact)
            : fact,
        );
      }
      return [...liveInputs, ...facts.values()];
    }, [state, scope, eligible, inputRevisions, liveInputs, windowTools]),
    loading: pendingMessageIds.size > 0,
    error: error ?? liveRead.error,
    retry: () => setRetryRevision((value) => value + 1),
  };
}
