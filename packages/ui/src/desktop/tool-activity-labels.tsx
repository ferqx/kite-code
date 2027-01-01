import {
  AiArtIcon,
  AiChat01Icon,
  AiComputerIcon,
  AiEditingIcon,
  AiElementsIcon,
  AiIdeaIcon,
  AiImage01Icon,
  AiSearch01Icon,
  AiUserIcon,
  AiVisionRecognitionIcon,
  AiWebBrowsingIcon,
  BookOpen01Icon,
  Folder01Icon,
  GitBranchIcon,
  Search01Icon,
  Shield01Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UserQuestion01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { TranslationKey } from '@kite-ai/i18n';
import { useState } from 'react';
import { browserControlIcon } from './browser-control-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { displayText, useTranslation } from './i18n';
import { cn } from './lib/utils';
import { mcpLoginToolLabel } from './mcp-login-presentation';
import { skillIcon } from './skill-icon';
import { statusLabel } from './status';
import { canDisplayToolOutcome } from './tool-receipt-display';
import type { Message } from './types';
import { webFetchBatchDisplay } from './web-fetch-batch-display';

const TOOL_LABELS: Record<string, string> = {
  get ask_user() {
    return displayText('activity', 'askUser');
  },
  get computer_execute() {
    return displayText('activity', 'computerOperation');
  },
  get browser_execute() {
    return displayText('activity', 'browserAction');
  },
  get edit_file() {
    return displayText('activity', 'edit');
  },
  get list_mcp_resources() {
    return displayText('activity', 'listMcpResources');
  },
  get list_mcp_tools() {
    return displayText('activity', 'listMcpTools');
  },
  get search_skills() {
    return displayText('activity', 'skillSearchTitle');
  },
  get load_skill() {
    return displayText('activity', 'loadSkill');
  },
  get mcp_tool() {
    return displayText('activity', 'runMcpTool');
  },
  get 'planning.write'() {
    return displayText('activity', 'writeProposal');
  },
  get read_file() {
    return displayText('activity', 'readFile');
  },
  get view_images() {
    return displayText('activity', 'viewImage');
  },
  get generate_image() {
    return displayText('activity', 'generateImage');
  },
  get visualize() {
    return displayText('activity', 'visualDesign');
  },
  get read_mcp_resource() {
    return displayText('activity', 'readMcpResource');
  },
  get read_skill_resource() {
    return displayText('activity', 'readSkillResources');
  },
  get request_plan_review() {
    return displayText('activity', 'requestPlanReview');
  },
  get shell_execute() {
    return displayText('activity', 'run');
  },
  get skill() {
    return displayText('activity', 'useSkill');
  },
  get task() {
    return displayText('activity', 'runSubagentTask');
  },
  get search_tools() {
    return displayText('activity', 'searchTools');
  },
  get tool_search() {
    return displayText('activity', 'searchTools');
  },
  get update_plan() {
    return displayText('activity', 'updatePlan');
  },
  get web_fetch() {
    return displayText('activity', 'readWebPage');
  },
  get web_search() {
    return displayText('activity', 'webSearch');
  },
  get write_file() {
    return displayText('activity', 'write');
  },
  get write_plan() {
    return displayText('activity', 'writePlan');
  },
};

function confirmedToolFailure(message: Message): boolean {
  return (
    message.status === 'failed' &&
    canDisplayToolOutcome(message) &&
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
        read: displayText('activity', 'couldNotReadCommandOutput'),
        wait: displayText('activity', 'commandWaitFailed'),
        stop: displayText('activity', 'stopRequestFailed'),
      }[shellOperation(message)];
    return undefined;
  }
  if (!confirmedToolFailure(message)) return undefined;
  if (
    message.toolName === 'computer_execute' &&
    (!message.failureTitle ||
      message.failureTitle === displayText('activity', 'toolExecutionFailed'))
  )
    return displayText('activity', 'computerOperationFailed');
  if (
    message.toolName === 'browser_execute' &&
    (!message.failureTitle ||
      message.failureTitle === displayText('activity', 'toolExecutionFailed'))
  )
    return displayText('activity', 'browserActionFailed');
  if (message.toolName === 'edit_file') return displayText('activity', 'editFailed');
  if (message.toolName === 'read_file')
    return message.failureTitle ?? displayText('activity', 'fileReadFailed');
  if (message.failureTitle) return message.failureTitle;
  if (message.toolName === 'mcp_tool' || (message.toolSummaryCategory === 'mcp' && !message.title))
    return displayText('activity', 'mcpToolCallFailed');
  switch (message.toolName) {
    case 'write_file':
      return displayText('activity', 'couldNotWriteFile');
    case 'load_skill':
      return displayText('activity', 'couldNotLoadSkill');
    case 'read_skill_resource':
      return displayText('activity', 'couldNotReadSkillResources');
    case 'ask_user':
      return displayText('activity', 'couldNotAskQuestion');
    case 'view_images':
      return displayText('activity', 'couldNotReadImage');
    case 'generate_image':
      return displayText('activity', 'imageGenerationFailed');
    case 'list_mcp_resources':
      return displayText('activity', 'couldNotListMcpResources');
    case 'read_mcp_resource':
      return displayText('activity', 'couldNotReadMcpResource');
    case 'request_plan_review':
      return displayText('activity', 'couldNotRequestPlanReview');
    case 'write_plan':
      return displayText('activity', 'couldNotSavePlan');
  }
  if (message.toolName === 'planning.write') return displayText('activity', 'couldNotSavePlan');
  return undefined;
}

// Native receipts keep the registered dotted IDs for plan and MCP operations.
const completedActions = new Map<string, TranslationKey<'activity'>>([
  ['planning.read', 'planReadDone'],
  ['planning.write', 'savedPlanTitle'],
  ['planning.review', 'planReviewRequested'],
  ['planning.update', 'planUpdatedDone'],
  ['mcp.tools.search', 'mcpToolsSearched'],
  ['search_tools', 'mcpToolsSearched'],
  ['mcp.sources.list', 'mcpSourcesListed'],
  ['mcp.catalogue.refresh', 'mcpToolsRefreshed'],
  ['mcp.reconnection', 'mcpReconnectHistoryRead'],
  ['mcp.resources.list', 'mcpResourcesListed'],
  ['mcp.resources.read', 'mcpResourceRead'],
  ['mcp.prompts.list', 'mcpPromptsListed'],
  ['mcp.prompts.get', 'mcpPromptRead'],
  ['generate_image', 'imageGeneratedTitle'],
  ['search_skills', 'searchedSkillsTitle'],
  ['load_skill', 'skillLoadedTitle'],
  ['read_file', 'fileReadTitle'],
  ['write_file', 'fileWrittenTitle'],
  ['read_skill_resource', 'skillResourcesReadTitle'],
]);

export function toolTitle(message: Message): string {
  if (message.toolName === 'edit_file') {
    if (confirmedToolFailure(message)) return displayText('activity', 'editFailed');
    if (confirmedToolSuccess(message)) return displayText('activity', 'edited');
  }
  const failure = isShellMessage(message)
    ? confirmedToolFailure(message)
      ? message.failureTitle
      : undefined
    : toolFailureTitle(message);
  if (failure) return failure;
  if (message.toolName === 'search_tools' && message.mcpSearch?.missingSource)
    return displayText('activity', 'mcpToolsSearched');
  const label = toolActionTitle(message);
  if (
    message.toolName === 'web_search' &&
    message.approval?.state !== 'rejected' &&
    !message.toolStopping &&
    message.dispatchCommitted !== false &&
    !message.decisionRefresh &&
    !executionUnconfirmed(message)
  ) {
    if (confirmedToolSuccess(message)) return displayText('activity', 'searched');
    if (message.status === 'running' && message.dispatchCommitted === true)
      return displayText('activity', 'searching');
  }
  if (!message.toolName || !confirmedToolSuccess(message)) return label;
  if (message.toolName === 'read_file' && message.fileMissing)
    return displayText('activity', 'fileNotFound');
  if (message.toolName === 'web_fetch') {
    const batch = webFetchBatchDisplay(message);
    if (batch && batch.pages.length > 1) return batch.label;
  }
  if (message.toolName === 'web_fetch')
    return toolTarget(message)
      ? displayText('activity', 'checked')
      : displayText('activity', 'webPagesChecked');
  if (completedBrowserTool(message))
    return toolTarget(message)
      ? displayText('activity', 'browserActionCompleted')
      : usedBrowserLabel();
  const completed = completedActions.get(message.toolName);
  if (completed) return displayText('activity', completed);
  if (message.toolName === 'shell_execute')
    return message.shell ? shellTitle(message) : displayText('activity', 'commandRanTitle');
  // Preserve custom and provider titles on legacy rows.
  if (message.title?.trim() && message.title.trim() !== message.toolName) return label;
  switch (message.toolName) {
    case 'list_mcp_resources':
      return displayText('activity', 'mcpResourcesListed');
    case 'list_mcp_tools':
      return displayText('activity', 'mcpToolsListed');
    case 'mcp_tool':
      return displayText('activity', 'mcpCallCompleted');
    case 'read_mcp_resource':
      return displayText('activity', 'mcpResourceRead');
    case 'request_plan_review':
      return displayText('activity', 'planReviewRequested');
    case 'skill':
      return displayText('activity', 'skillUsedTitle');
    case 'task':
      return displayText('activity', 'taskRanTitle');
    case 'ask_user':
      return displayText('activity', 'questionAskedTitle');
    case 'write_plan':
      return displayText('activity', 'planWrittenTitle');
    case 'view_images':
      return message.toolImageCount ? displayText('activity', 'imageViewedTitle') : label;
    default:
      return label;
  }
}

function toolActionTitle(message: Message): string {
  if (message.toolName === 'computer_execute')
    return message.status === 'unknown'
      ? [
          TOOL_LABELS.computer_execute,
          displayText('activity', 'outcomeUnknown'),
          ...(message.computerRechecked
            ? [displayText('activity', 'computerWindowRechecked')]
            : []),
        ].join(' · ')
      : TOOL_LABELS.computer_execute!;
  if (
    message.toolName &&
    [
      'read_file',
      'edit_file',
      'write_file',
      'planning.write',
      'search_skills',
      'load_skill',
      'read_skill_resource',
      'shell_execute',
      'web_fetch',
    ].includes(message.toolName)
  )
    return TOOL_LABELS[message.toolName]!;
  const title = message.title?.trim();
  if (title && title !== message.toolName) return title;
  return (
    (message.toolName && TOOL_LABELS[message.toolName]) ||
    title ||
    message.toolName ||
    displayText('activity', 'toolExecution')
  );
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
    !canDisplayToolOutcome(message) ||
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
    return displayText('activity', 'commandTimedOut');
  if (jobStatus === 'failed' || (operation === 'execute' && message.status === 'failed'))
    return displayText('activity', 'commandFailed');
  return message.status === 'failed' ? displayText('activity', 'couldNotStartCommand') : undefined;
}

export function shellTitle(message: Message): string {
  const failureTitle = toolFailureTitle(message);
  if (failureTitle) return failureTitle;
  const operation = shellOperation(message);
  if (
    (operation === 'execute' || operation === 'launch') &&
    shellResult(message, false).kind === 'stopped'
  )
    return displayText('activity', 'commandStopped');
  const action = {
    execute: displayText('activity', 'runCommand'),
    launch: displayText('activity', 'startCommand'),
    read: displayText('activity', 'readOutput'),
    wait: displayText('activity', 'waitingForCommand'),
    stop: displayText('activity', 'stopCommand'),
  }[operation];
  if (message.status === 'completed' && !confirmedToolSuccess(message)) return action;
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
      execute: displayText('activity', 'ran'),
      launch: displayText('activity', 'runRequested'),
      read: displayText('activity', 'toolActivityLabelsReadOutput'),
      wait: displayText('activity', 'waitedForCommand'),
      stop: displayText('activity', 'stopRequested'),
    }[operation];
  return action;
}

export const usedBrowserLabel = () => displayText('activity', 'toolActivityLabelsUsedBrowser');
export function browserActivityLabel(message?: Message) {
  const action = message && toolTarget(message)?.trim();
  const fallback =
    message?.status === 'unknown' || message?.status === 'recovery_required'
      ? displayText('activity', 'outcomeUnknown')
      : message?.status === 'running'
        ? displayText('activity', 'inProgress')
        : message && completedBrowserTool(message)
          ? displayText('activity', 'completed')
          : displayText('activity', 'incomplete');
  return [displayText('activity', 'browserAction'), action || fallback].join(' · ');
}

export function confirmedToolSuccess(message: Message) {
  return (
    message.status === 'completed' &&
    (message.dispatchCommitted !== false || !!message.fileEditBatchAppliedMember) &&
    (!message.approval || message.approval.state === 'approved') &&
    !message.decisionRefresh &&
    canDisplayToolOutcome(message) &&
    !message.ask?.cancelled &&
    !message.mcpLogin &&
    !message.toolStopping &&
    !message.toolResult?.terminationReason &&
    message.toolResult?.ok !== false
  );
}

/** A confirmed browser outcome belongs to its page trace, including a lone first step. */
export function browserReceiptLabel(message: Message) {
  if (message.toolName !== 'browser_execute' || !message.settled || !canDisplayToolOutcome(message))
    return;
  switch (message.status) {
    case 'unknown':
    case 'recovery_required':
      return browserResultUnconfirmed(message) ? toolTraceLabel(message) : undefined;
    case 'failed':
      return toolTraceLabel(message);
    case 'rejected':
      return displayText('activity', 'denied');
    case 'cancelled':
    case 'interrupted':
      return displayText('activity', 'stopped');
    case 'not_executed':
      return displayText('activity', 'notRun');
    default:
      return undefined;
  }
}

/** A settled unknown outcome is not a request for human approval. */
export function browserResultUnconfirmed(message: Message) {
  return (
    message.toolName === 'browser_execute' &&
    message.settled &&
    canDisplayToolOutcome(message) &&
    (message.status === 'unknown' || message.status === 'recovery_required') &&
    message.approval?.state !== 'awaiting_user'
  );
}

/** Match only a confirmed load failure of one accepted browser.open. */
export function browserStartupFailureDetail(message: Message): string | undefined {
  if (
    message.toolName !== 'browser_execute' ||
    message.status !== 'failed' ||
    !message.settled ||
    !canDisplayToolOutcome(message) ||
    message.approval?.state === 'awaiting_user'
  )
    return;
  for (const content of [message.text, message.toolResult?.stderr, message.toolResult?.stdout]) {
    if (!content) continue;
    try {
      const receipt = JSON.parse(content);
      if (
        receipt?.actionExecuted !== false ||
        receipt?.navigationDispatched !== true ||
        receipt?.replayAllowed !== false ||
        receipt?.recoverable !== false ||
        !Array.isArray(receipt.operations) ||
        receipt.operations.length !== 1 ||
        receipt.operations[0]?.[0] !== 'browser.open' ||
        receipt.operations[0]?.[1] !== 'accepted'
      )
        continue;
      if (receipt.error === 'browser_page_navigation_connection_refused')
        return displayText('activity', 'browserOpeningConnectionRefused');
      if (receipt.error === 'browser_page_navigation_name_not_resolved')
        return displayText('activity', 'browserOpeningNameNotResolved');
    } catch {
      // Leave all other tool details and historic formats unchanged.
    }
  }
  return undefined;
}

/** Present only known browser protocol errors; keep the original receipt for diagnostics. */
export function browserUnknownDetail(message: Message): string | undefined {
  if (!browserResultUnconfirmed(message)) return;
  for (const content of [message.text, message.toolResult?.stderr, message.toolResult?.stdout]) {
    if (!content) continue;
    try {
      const receipt = JSON.parse(content);
      if (
        receipt?.actionExecuted !== 'unknown' ||
        receipt?.replayAllowed !== false ||
        typeof receipt?.error !== 'string' ||
        !receipt.error.startsWith('browser_')
      )
        continue;
      return displayText(
        'activity',
        receipt.error === 'browser_startup_outcome_unknown' &&
          Array.isArray(receipt.operations) &&
          receipt.operations.length === 1 &&
          receipt.operations[0]?.[0] === 'browser.open' &&
          receipt.operations[0]?.[1] === 'accepted'
          ? 'browserOpeningResultUnknown'
          : 'browserOperationResultUnknown',
      );
    } catch {
      // Previous clients and non-protocol tool details remain untouched.
    }
  }
  return undefined;
}

export function completedBrowserTool(message: Message) {
  return message.toolName === 'browser_execute' && confirmedToolSuccess(message);
}

/** Loading browser-use is setup for the browser action. Keep each receipt in the open trace. */
function browserTraceOnly(tools: readonly Message[]) {
  return (
    tools.some((item) => item.toolName === 'browser_execute') &&
    tools.every((item) => {
      if (item.toolName === 'browser_execute') return true;
      if (!confirmedToolSuccess(item)) return false;
      if (item.toolName === 'load_skill') return toolTarget(item) === 'browser-use';
      return (
        item.toolName === 'read_skill_resource' && toolTarget(item)?.startsWith('browser-use · ')
      );
    })
  );
}
export function completedBrowserTrace(tools: readonly Message[]) {
  return browserTraceOnly(tools) && tools.every(confirmedToolSuccess);
}
export function incompleteBrowserTrace(tools: readonly Message[]) {
  if (!browserTraceOnly(tools)) return undefined;
  for (let index = tools.length - 1; index >= 0; index--) {
    const item = tools[index]!;
    if (item.toolName === 'browser_execute' && !confirmedToolSuccess(item)) return item;
  }
  return undefined;
}

export function computerTargetLabel(target: string | undefined) {
  return target?.toLowerCase() === 'default-browser'
    ? displayText('activity', 'computerDefaultBrowser')
    : target;
}

export function toolTarget(message: Message): string | undefined {
  if (message.toolName === 'computer_execute' && message.computerDescription?.trim())
    return message.computerDescription.trim();
  if (message.toolName === 'computer_execute') return computerTargetLabel(message.target);
  if (message.toolName === 'follow_up_agent') return undefined;
  if (isShellMessage(message)) {
    const operation = shellOperation(message);
    const command = shellCommand(message) ?? message.shell?.commandPreview;
    return operation === 'execute' || operation === 'launch'
      ? command
      : (message.target ?? command ?? message.shell?.shellId);
  }
  if (message.toolName === 'web_fetch') {
    const urls = message.arguments?.urls;
    let address = message.arguments?.url;
    if (
      Array.isArray(urls) &&
      !Object.hasOwn(message.arguments!, 'url') &&
      urls.length >= 1 &&
      urls.length <= 5 &&
      urls.every((url) => typeof url === 'string' && url.length > 0)
    ) {
      if (urls.length > 1) return displayText('activity', 'requestPages', [urls.length]);
      address = urls[0];
    }
    const raw = address ?? message.target;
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
    case 'search_tools':
    case 'mcp.tools.search':
      return argument('query') ?? argument('name') ?? argument('server_name') ?? argument('source');
    case 'search_skills':
    case 'tool_search':
      return argument('query');
    case 'list_mcp_resources':
      return argument('server');
    case 'list_mcp_tools':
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
    canDisplayToolOutcome(message) &&
    !message.decisionRefresh &&
    (message.status === 'failed' || message.status === 'rejected') &&
    message.dispatchCommitted === false &&
    message.approval?.source === 'user' &&
    message.approval.state === 'rejected' &&
    ((!!message.approval.interactionId && !message.shell?.jobStatus) ||
      (message.shell?.deniedBeforeStart === true &&
        message.shell.jobStatus === 'failed' &&
        message.shell.exitCode === undefined &&
        !message.shell.timedOut &&
        !message.shell.output)) &&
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
    canDisplayToolOutcome(message) &&
    message.status === 'failed' &&
    message.dispatchCommitted === false
  ) {
    if (
      !review &&
      content ===
        'An identical MCP request was previously rejected. No new evidence was supplied. This tool was not executed. Do not resubmit the unchanged request.'
    )
      return displayText('activity', 'previouslyDeniedWithoutNewAuthorizationOrEvidence');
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
        return displayText('activity', 'reviewTimedOutToolNotRunTry');
      if (
        message.text.startsWith('Automatic approval could not complete: ') &&
        message.text.includes(
          'This operation was not executed. No approval or rejection decision was made.',
        )
      ) {
        const reason = message.text.includes('verified conversation')
          ? displayText('activity', 'couldNotPrepareChatHistoryForReview')
          : message.text.includes('payment issue')
            ? displayText('activity', 'checkBillingForTheReviewModel')
            : message.text.includes('exceeded the')
              ? displayText('activity', 'reviewExceedsModelLimits')
              : message.text.includes('invalid decision')
                ? displayText('activity', 'invalidReviewModelResponse')
                : displayText('activity', 'automaticReviewIncomplete');
        return displayText('activity', 'toolNotRunTryAgainLater', [reason]);
      }
    }
  }
  if (
    message.toolSummaryCategory === 'mcp' &&
    message.settled &&
    canDisplayToolOutcome(message) &&
    message.status === 'failed' &&
    message.dispatchCommitted === false &&
    review?.source === 'auto' &&
    review.state === 'rejected' &&
    review.reason &&
    content ===
      `Automatic approval did not authorize this tool; it was not executed. Reason: ${review.reason}\nContinue only the originally authorized work. Do not bypass this refusal through another tool or path.`
  )
    return displayText('activity', 'reviewDeniedToolNotRun', [review.reason]);
  if (message.toolName === 'read_skill_resource' && message.status === 'failed') {
    const explanation = new Map([
      ['skill_resource_not_declared', displayText('activity', 'undeclaredResourceUseAPathFromThe')],
      ['skill_resource_missing', displayText('activity', 'resourceMissingFromInstalledPlugin')],
      [
        'skill_resource_changed',
        displayText('activity', 'resourceDiffersFromInstalledPluginVersion'),
      ],
      [
        'skill_resource_snapshot_unavailable',
        displayText('activity', 'cannotVerifyInstalledPluginSharedResourcesUnavailable'),
      ],
      ['skill_resource_denied', displayText('activity', 'resourcePathOutsideSkillScope')],
    ]).get(content.trim());
    if (explanation) return `${explanation}\n${content}`;
  }
  return message.toolName === 'web_fetch' && content.trim() === 'web_timeout'
    ? displayText('activity', 'networkRequestOrPageParsingTimedOut', [content])
    : content;
}

function isRunningTraceTool(step: Message) {
  return (
    step.role === 'tool' &&
    !step.settled &&
    step.status === 'running' &&
    !step.executionUnconfirmed &&
    step.dispatchCommitted !== false &&
    !automaticChecking(step) &&
    step.approval?.state !== 'awaiting_user'
  );
}

export function isToolMoving(message: Message) {
  return (
    isRunningTraceTool(message) &&
    !message.toolStopping &&
    message.questionState !== 'pending' &&
    message.questionState !== 'submitted' &&
    message.approval?.state !== 'submitted' &&
    traceStatus(message) === 'running'
  );
}

export function latestRunningTraceTool(steps: readonly Message[]) {
  let tool: Message | undefined;
  for (const step of steps) {
    if (isToolMoving(step) && (!tool || (step.toolStartOrder ?? 0) >= (tool.toolStartOrder ?? 0)))
      tool = step;
  }
  return tool;
}

export function toolIcon(message: Message) {
  if (isShellMessage(message)) return TerminalIcon;
  switch (message.toolName) {
    case 'generate_image':
      return AiImage01Icon;
    case 'visualize':
      return AiArtIcon;
    case 'view_images':
      return AiVisionRecognitionIcon;
    case 'read_file':
    case 'read_mcp_resource':
    case 'mcp.resources.read':
      return BookOpen01Icon;
    case 'load_skill':
    case 'read_skill_resource':
      return skillIcon;
    case 'search_skills':
    case 'search_tools':
    case 'tool_search':
    case 'list_mcp_tools':
    case 'mcp.tools.search':
      return Search01Icon;
    case 'edit_file':
    case 'write_file':
      return AiEditingIcon;
    case 'computer_execute':
      return AiComputerIcon;
    case 'browser_execute':
      return browserControlIcon;
    case 'web_search':
      return AiSearch01Icon;
    case 'web_fetch':
      return AiWebBrowsingIcon;
    case 'follow_up_agent':
      return AiChat01Icon;
    case 'task':
    case 'spawn_agent':
    case 'send_agent_message':
    case 'wait_agent_events':
    case 'list_agents':
    case 'interrupt_agent':
      return AiUserIcon;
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
      return AiIdeaIcon;
    default:
      return AiElementsIcon;
  }
}

function activityAction(message: Message, trace = false): string {
  if (message.toolName === 'computer_execute') return TOOL_LABELS.computer_execute!;
  if (trace && isShellMessage(message))
    return {
      execute: displayText('activity', 'runCommand'),
      launch: displayText('activity', 'startBackgroundShell'),
      read: displayText('activity', 'viewCommandOutput'),
      wait: displayText('activity', 'waitingForCommand'),
      stop: displayText('activity', 'requestCommandStop'),
    }[shellOperation(message)];
  if (trace && message.fileCreated) return displayText('activity', 'createFile');
  switch (message.toolName) {
    case 'view_images':
      return displayText('activity', 'viewImage');
    case 'write_file':
      if (trace) return displayText('activity', 'writeFile');
      return displayText('activity', 'editFile');
    case 'edit_file':
      return displayText('activity', 'editFile');
    case 'planning.write':
      return TOOL_LABELS['planning.write']!;
    case 'read_file':
      return displayText('activity', 'readFile');
    case 'shell_execute':
    case 'shell.launch':
      return displayText('activity', 'runCommand');
    case 'shell.read':
    case 'shell.wait':
      return displayText('activity', 'viewCommandOutput');
    case 'shell.stop':
      return displayText('activity', 'requestCommandStop');
    case 'web_fetch':
      return displayText('activity', 'readWebPage');
    case 'mcp_tool':
      return displayText('activity', 'callMcpTool');
    case 'read_mcp_resource':
      return displayText('activity', 'readResource');
    case 'list_mcp_resources':
      return displayText('activity', 'viewResource');
    case 'list_mcp_tools':
    case 'search_tools':
    case 'tool_search':
      return displayText('activity', 'findTools');
    case 'skill':
      return displayText('activity', 'toolActivityLabelsUseSkill');
    case 'task':
      return displayText('activity', 'runSubagentTask');
    case 'spawn_agent':
      return displayText('activity', 'createSubagent');
    case 'follow_up_agent':
      return displayText('activity', 'resumeSubagentTask');
    case 'send_agent_message':
      return displayText('activity', 'sendAgentMessage');
    case 'wait_agent_events':
    case 'list_agents':
      return displayText('activity', 'viewAgentProgress');
    case 'interrupt_agent':
      return displayText('activity', 'requestAgentInterruption');
    case 'ask_user':
      return displayText('activity', 'askUser');
    case 'write_plan':
    case 'update_plan':
      return displayText('activity', 'updatePlan');
    case 'request_plan_review':
      return displayText('activity', 'requestPlanReview');
    default:
      return (trace && (message.title || message.toolName)) || displayText('activity', 'useTool');
  }
}

function actionList(
  actions: Iterable<string>,
  pair: 'actionPair' | 'completedActionPair' = 'actionPair',
): string {
  let result = '';
  for (const action of actions) {
    result = result ? displayText('activity', pair, [result, action]) : action;
  }
  return result;
}

export function activityLabel(messages: readonly Message[]): string {
  return actionList(new Set(messages.map((message) => activityAction(message))));
}

export function toolTraceLabel(message: Message): string {
  const failure = toolFailureTitle(message);
  if (failure) return failure;
  if (browserResultUnconfirmed(message)) return displayText('activity', 'outcomeUnknown');
  if (message.fileCreated && confirmedToolSuccess(message))
    return displayText('activity', 'fileCreated');
  if (isShellMessage(message)) return shellTitle(message);
  return toolTextFailed(message) ? toolActionTitle(message) : toolTitle(message);
}

export function toolTraceTitle(message: Message): string {
  return toolTraceParts(message).filter(Boolean).join(' ');
}

export function toolTraceParts(message: Message): [string, string?] {
  if (
    message.toolName === 'browser_execute' &&
    (toolTarget(message) || completedBrowserTool(message)) &&
    !toolFailureTitle(message) &&
    !browserResultUnconfirmed(message)
  )
    return [browserActivityLabel(message)];
  const batch = webFetchBatchDisplay(message);
  const target = toolTarget(message);
  const multiplePages = isMultiPageFetch(message, batch?.pages.length);
  if (multiplePages && batch?.succeeded) return [batch.label];
  if (multiplePages)
    return [
      displayText('activity', 'multiplePages', [
        batch?.label ?? toolFailureTitle(message) ?? displayText('activity', 'readWebPage'),
      ]),
    ];
  const label =
    batch?.succeeded && !target
      ? displayText('activity', 'webPagesChecked')
      : (batch?.label ?? toolTraceLabel(message));
  return [label, target?.replace(/\s+/g, ' ').trim().slice(0, 512)];
}

export function isMultiPageFetch(message: Message, pageCount?: number) {
  if (message.toolName !== 'web_fetch') return false;
  if (pageCount !== undefined) return pageCount > 1;
  const urls = message.arguments?.urls;
  if (
    Array.isArray(urls) &&
    !Object.hasOwn(message.arguments!, 'url') &&
    urls.length >= 1 &&
    urls.length <= 5 &&
    urls.every((url) => typeof url === 'string' && url.length)
  )
    return urls.length > 1;
  return false;
}

export function toolTextFailed(message: Message): boolean {
  return (
    !confirmedUserRejection(message) &&
    (traceStatus(message) === 'error' || message.shell?.jobStatus === 'failed')
  );
}

type CountedAction =
  | 'filesReadCount'
  | 'filesEditedCount'
  | 'filesWrittenCount'
  | 'commandsRunCount'
  | 'mcpToolsCalledCount'
  | 'skillsLoadedCount';
type CompletedAction = { label: string; countKey?: CountedAction };

function phrase(key: TranslationKey<'activity'>, countKey?: CountedAction): CompletedAction {
  return { label: displayText('activity', key), countKey };
}

/** Only verified operations on the summary allowlist contribute a phrase. */
function completedAction(message: Message): CompletedAction | undefined {
  if (
    (message.dispatchCommitted === false && !message.fileEditBatchAppliedMember) ||
    !canDisplayToolOutcome(message) ||
    message.decisionRefresh ||
    message.toolStopping ||
    (message.approval && message.approval.state !== 'approved')
  )
    return;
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
      return phrase('toolActivityLabelsRanCommand', 'commandsRunCount');
    return;
  }
  if (!confirmedToolSuccess(message)) return;
  if (message.toolSummaryCategory === 'mcp' || message.toolName === 'mcp_tool')
    return phrase('calledMcpTool', 'mcpToolsCalledCount');
  if (message.toolName === 'search_skills') return phrase('searchedSkillsTitle');
  if (message.toolSummaryCategory === 'skill' || message.toolName === 'load_skill')
    return phrase('loadedSkill', 'skillsLoadedCount');
  switch (message.toolName) {
    case 'read_file':
      return message.fileMissing
        ? phrase('inspectedFile')
        : phrase('toolActivityLabelsReadFile', 'filesReadCount');
    case 'write_file':
      return message.fileCreated
        ? phrase('createdFile', 'filesWrittenCount')
        : phrase('wroteFile', 'filesWrittenCount');
    case 'edit_file':
      return phrase('editedFile', 'filesEditedCount');
    case 'view_images':
      return (message.toolImageCount ?? 0) > 0 ? phrase('viewedImage') : undefined;
    case 'web_fetch': {
      const batch = webFetchBatchDisplay(message);
      if (batch && batch.succeeded < batch.pages.length) return { label: batch.label };
      return phrase('toolActivityLabelsReadWebPage');
    }
    case 'web_search':
      return phrase('searchedTheWeb');
    case 'ask_user':
      return phrase('askedUser');
    default:
      return undefined;
  }
}

export function completedToolSummary(message: Message): string | undefined {
  return completedAction(message)?.label;
}

// Scope to one conversation and language. Facts are immutable, including corrections.
// Never cache a renderer, disclosure state or a capability with the display string.
export function traceActionSummaries() {
  const actions = new WeakMap<Message, CompletedAction | undefined>();
  const groups = new WeakMap<
    Message,
    { members: readonly Message[]; ended: boolean; label: string }
  >();
  return (tools: readonly Message[], ended = true) => {
    const first = tools[0];
    if (!first) return '';
    const prior = groups.get(first);
    if (
      prior?.ended === ended &&
      prior.members.length === tools.length &&
      tools.every((item, i) => item === prior.members[i])
    )
      return prior.label;
    const label = completedToolActions(tools, ended, actions);
    groups.set(first, { members: tools, ended, label });
    return label;
  };
}

export function completedToolActions(
  messages: readonly Message[],
  ended = true,
  cache?: WeakMap<Message, CompletedAction | undefined>,
): string {
  const counts = new Map<CountedAction, Set<string> | null>();
  for (const message of messages) {
    if (ended && !message.settled) continue;
    const action = cache?.has(message) ? cache.get(message) : completedAction(message);
    cache?.set(message, action);
    const key = action?.countKey;
    // Only the six counted categories contribute to a group heading.
    // Discovery, questions, web/image operations and other activities remain individual trace steps.
    if (!key) continue;
    const identities = counts.get(key);
    if (identities === null) continue;
    const executionCount = key === 'commandsRunCount' || key === 'mcpToolsCalledCount';
    const id =
      key === 'commandsRunCount'
        ? (message.shell?.jobExecutionId ?? message.presentationKey ?? message.id)
        : key === 'mcpToolsCalledCount'
          ? (message.presentationKey ?? message.id)
          : toolTarget(message);
    // A missing or clipped identity makes a unique file/skill total unreliable.
    if (!id?.trim() || (!executionCount && id.endsWith('…'))) {
      counts.set(key, null);
      continue;
    }
    counts.set(key, (identities ?? new Set<string>()).add(id));
  }
  const labels: string[] = [];
  for (const [key, identities] of counts) {
    if (identities?.size) labels.push(displayText('activity', key, { count: identities.size }));
  }
  return actionList(labels, 'completedActionPair');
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
    !canDisplayToolOutcome(message) &&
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
      return displayText('activity', 'approvalResponseSubmitted');
    case 'submission_unconfirmed':
      return undefined;
    case 'unavailable':
      return displayText('activity', 'automaticApprovalUnknown');
    case 'cancelled':
      return approval.source === 'auto'
        ? displayText('activity', 'automaticApprovalStopped')
        : displayText('activity', 'approvalCancelled');
    case 'checking':
    case 'reviewing':
      return message.settled
        ? displayText('activity', 'automaticApprovalStopped')
        : displayText('activity', 'toolActivityLabelsApprovingAutomatically');
    case 'awaiting_user':
      return message.settled ? undefined : displayText('activity', 'awaitingManualApproval');
    case 'rejected':
      return approval.source === 'auto'
        ? displayText('activity', 'automaticApprovalDenied')
        : displayText('activity', 'manuallyDenied');
    case 'approved':
      return approval.source === 'auto'
        ? displayText('activity', 'automaticallyApproved')
        : approval.optionKind === 'scope' && approval.presentation
          ? displayText('activity', 'manuallyApproved', [approval.presentation.label])
          : displayText('activity', 'toolActivityLabelsManuallyApproved');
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
  const uiText = useTranslation('activity');

  const [open, setOpen] = useState(false);
  if (message.toolSummaryCategory === 'mcp' && !message.settled && automaticChecking(message))
    return (
      <span className="tool-approval" role="status" aria-label={label}>
        {uiText('reviewing')}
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

const hidden = { kind: 'hidden', label: '' } as const;
function result<K extends TranslationKey<'activity'>>(kind: K) {
  return { kind, label: displayText('activity', kind) };
}

export function executionResult(message: Message, diagnostics: boolean) {
  if (message.fileEditBatchRejectedMember) return hidden;
  if (executionUnconfirmed(message))
    return diagnostics ? result('executionStatusUnverified') : hidden;
  const login = mcpLoginToolLabel(message);
  if (login) return { kind: 'login' as const, label: login };
  if (message.ask?.cancelled) return result('answerCancelled');
  if (message.fileMissing && message.toolName === 'read_file' && confirmedToolSuccess(message))
    return result('fileNotFound');
  if (message.status === undefined && !diagnostics) return hidden;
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
    return hidden;
  if (
    message.status === 'not_executed' ||
    (message.status === 'completed' &&
      message.dispatchCommitted === false &&
      !message.fileEditBatchAppliedMember)
  )
    return message.decisionRefresh === 'context_refresh_required'
      ? result('contextChangedNotRun')
      : message.decisionRefresh === 'capability_refresh_required'
        ? result('toolInformationChangedNotRun')
        : result('notRun');
  if (message.status === 'completed' && !confirmedToolSuccess(message)) {
    if (message.toolResult?.terminationReason === 'timed_out') return result('timedOut');
    if (
      message.toolResult?.terminationReason === 'cancelled' ||
      message.approval?.state === 'cancelled'
    )
      return result('cancelled');
    if (message.toolResult?.ok === false && canDisplayToolOutcome(message)) return result('failed');
    return result('outcomeUnknown');
  }
  if (createdChildTask(message)) return result('created');
  if (automaticChecking(message) && !message.settled) return hidden;
  if (message.approval?.state === 'awaiting_user' && !message.settled) return hidden;
  if (message.toolResult?.terminationReason === 'timed_out') return result('timedOut');
  return message.status === 'completed'
    ? result('success')
    : message.status === 'queued'
      ? result('waitingToRun')
      : message.status === 'running'
        ? result('running')
        : message.status
          ? { kind: message.status, label: statusLabel(message.status) }
          : result('outcomeUnknown');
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

export function shellResult(message: Message, diagnostics: boolean) {
  if (executionUnconfirmed(message))
    return diagnostics ? result('executionStatusUnverified') : hidden;
  if (
    message.status !== 'unknown' &&
    message.shell?.operation === 'execute' &&
    message.shell.timedOut
  )
    return result('timedOut');
  const original = executionResult(message, diagnostics);
  if (
    message.shell?.cancelRequested &&
    message.shell.jobStatus === 'outcome_unknown' &&
    (message.shell.operation === 'execute' || message.shell.operation === 'launch')
  )
    return result('shellStopOutcomeUnknown');
  const exitCode = message.shell?.exitCode ?? message.toolResult?.exitCode;
  // A nonzero command can still return useful diagnostic output. Keep the
  // failed receipt and its detail; describe the process fact, not task failure.
  if (
    (original.kind === 'failed' ||
      (original.kind === 'success' &&
        message.shell?.operation === 'launch' &&
        message.shell.accepted === true)) &&
    Number.isSafeInteger(exitCode) &&
    exitCode !== 0 &&
    message.shell?.jobStatus === 'failed'
  )
    return result('ranNonzeroExit');
  if (
    original.kind === 'hidden' ||
    message.status === 'unknown' ||
    message.status === 'failed' ||
    message.status === 'rejected'
  )
    return original;
  const shell = message.shell;
  // The target job's queue is not the stop/read request's own lifecycle.
  // Their action title already identifies the pending operation.
  if (
    ['read', 'stop'].includes(shellOperation(message)) &&
    !message.settled &&
    (message.status === 'queued' || message.status === 'running') &&
    (original.kind === 'waitingToRun' || original.kind === 'running') &&
    !shell?.cancelRequested
  )
    return hidden;
  if (!shell) return original;
  if (message.status === 'cancelled')
    return shell.jobStatus === 'cancelled' ? result('stopped') : result('actionCancelled');
  if (
    shell.operation === 'wait' &&
    shell.timedOut &&
    ['planned', 'dispatching', 'running'].includes(shell.jobStatus ?? '')
  )
    return shell.jobStatus === 'planned'
      ? result('waitTimedOutPending')
      : result('waitTimedOutCommandStillRunning');
  if (
    shell.cancelRequested &&
    ['planned', 'dispatching', 'running'].includes(shell.jobStatus ?? '')
  )
    return result('stopRequestedWaitingForExit');
  if (shell.operation === 'execute' && shell.timedOut) return result('timedOut');
  if (shell.jobStatus)
    return {
      planned: result('waitingToRun'),
      dispatching: result('running'),
      running: result('running'),
      succeeded: result('success'),
      failed: result('failed'),
      cancelled: result('stopped'),
      outcome_unknown: result('outcomeUnknown'),
    }[shell.jobStatus];
  if (message.status === 'completed')
    return {
      execute: result('commandResultUnavailable'),
      launch: shell.accepted ? result('accepted') : result('startResultUnavailable'),
      read: result('readResultUnavailable'),
      wait: result('waitResultUnavailable'),
      stop: shell.cancelRequested ? result('stopRequested') : result('stopResultUnavailable'),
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
    !confirmedUserRejection(message) &&
    (needsResultDetails(message) ||
      shell?.jobStatus === 'failed' ||
      shell?.jobStatus === 'outcome_unknown');
  const failure = stoppedBeforeExecution
    ? displayText('activity', 'taskStoppedDuringAutomaticApprovalCommandNot')
    : showFailure
      ? toolDetailText({
          ...message,
          toolResult: undefined,
          text: shell?.failureReason ?? message.text,
        })
      : '';
  const operation = shellOperation(message);
  const verifiedEmptyRead =
    operation === 'read' &&
    confirmedToolSuccess(message) &&
    shell?.outputComplete === true &&
    !showFailure &&
    !streams;
  let output: string;
  if (verifiedEmptyRead) output = displayText('activity', 'noNewOutput');
  else if (shell?.output || (shell?.output === '' && !shell.outputComplete)) output = shell.output;
  else if (streams) output = streams;
  else if (showFailure || stoppedBeforeExecution) output = '';
  else if (shell) {
    if (
      shell.jobStatus === 'succeeded' &&
      shell.outputComplete === true &&
      (operation === 'execute' || operation === 'launch')
    )
      output = displayText('activity', 'commandCompletedWithoutOutput');
    else if (!shell.jobStatus && message.text && !(shell.operation === 'launch' && shell.accepted))
      output = message.text;
    else
      output =
        shell.outputComplete === false
          ? displayText('activity', 'recordContainsIncompleteOutput')
          : '';
  } else
    output =
      message.status === 'completed'
        ? displayText('activity', 'commandCompletedWithoutOutput')
        : message.text;
  const outputText =
    output ||
    ((operation === 'execute' || operation === 'launch') &&
    shell?.output === undefined &&
    !failure &&
    !command &&
    !preview &&
    !message.settled &&
    (message.status === 'running' || message.status === 'queued') &&
    !executionUnconfirmed(message)
      ? displayText('activity', 'waitingForOutput')
      : '');
  return {
    command,
    preview,
    failure,
    outputText,
    compact: operation === 'stop' || operation === 'read' || operation === 'wait',
    partialOutput:
      shell?.output === undefined && !truncated && shell?.outputComplete === false && !!streams,
  };
}

function skillSearchResultText(message: Message, text: string): string {
  if (message.toolName !== 'search_skills' || !confirmedToolSuccess(message)) return text;
  try {
    const receipt = JSON.parse(text);
    if (!receipt || !Array.isArray(receipt.items)) return text;
    const project = receipt.source === 'project_skill_diagnostics';
    if (!project && receipt.source !== 'skill_guides' && receipt.source !== undefined) return text;
    const rows: string[] = [];
    for (const item of receipt.items) {
      if (project) {
        if (typeof item?.alias !== 'string' || item.scope !== 'project') return text;
        const state =
          item.state === 'available'
            ? displayText('activity', 'skillSearchAvailable')
            : item.state === 'disabled'
              ? displayText('settings', 'skillsSettingsDisabled')
              : item.state === 'unavailable'
                ? displayText('activity', 'unavailable')
                : undefined;
        if (!state) return text;
        rows.push(
          [item.alias, state, typeof item.reason === 'string' ? item.reason : '']
            .filter(Boolean)
            .join(' · '),
        );
      } else {
        if (typeof item?.skill_id !== 'string') return text;
        rows.push(
          [
            item.skill_id,
            item.name !== item.skill_id && typeof item.name === 'string' ? item.name : '',
          ]
            .filter(Boolean)
            .join(' · '),
        );
      }
    }
    if (!rows.length) rows.push(displayText('settings', 'noMatchingSkills'));
    if (receipt.complete === false)
      rows.push(displayText('settings', 'skillsDirectoryUnavailable').replace(/[:：]$/, ''));
    return rows.join('\n');
  } catch {
    return text;
  }
}

export function describeTextOutput(message: Message) {
  const text = message.toolResult?.stderr || message.toolResult?.stdout || message.text;
  return {
    text: skillSearchResultText(message, text),
    failure: needsResultDetails(message) ? toolDetailText(message) : undefined,
  };
}
