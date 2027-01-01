import type { Execution, Message } from '@kite-ai/client';
import { pluginApp } from '@kite-ai/plugins';
import { type Message as DesktopMessage, ToolActivity } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useState } from 'react';
import type { NativeBridge, NativeSelection } from './native-bridge';
import { sameNativeDisplayValue } from './native-display-cache';
import { nativeMcpModelAction } from './native-mcp-action-label';
import { nativeMcpToolLoginLive } from './native-mcp-auth-status';
import { desktopShell } from './native-shell-receipt';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from './tool-messages-bridge';
import {
  mcpSnapshotLabel,
  nativeShellApplicationName,
  nativeShellJobMatches,
  needsToolInput,
} from './tool-messages-bridge';
import {
  nativeComputerDescription,
  nativeComputerScript,
  nativeToolDisplayTarget,
  nativeToolRequestTarget,
} from './tool-request-target';

export const emptyToolFacts: NativeToolMessageFact[] = [];

export const PLAN_PROGRESS_TOOL = 'planning.update';

const labels: Record<string, readonly [readonly string[], string]> = {
  get 'files.read'() {
    return [['2', '3', '4', '5'], displayText('activity', 'readFile')] as const;
  },
  get 'files.write'() {
    return [['2', '3'], displayText('activity', 'write')] as const;
  },
  get 'files.edit'() {
    return [['2'], displayText('activity', 'edit')] as const;
  },
  get 'files.view_images'() {
    return [['1'], displayText('activity', 'viewImage')] as const;
  },
  get 'image.generate'() {
    return [['1'], displayText('activity', 'generateImage')] as const;
  },
  get visualize() {
    return [['1'], displayText('activity', 'visualDesign')] as const;
  },
  get 'shell.launch'() {
    return [['1'], displayText('activity', 'startBackgroundShell')] as const;
  },
  get 'shell.execute'() {
    return [['1'], displayText('activity', 'runCommand')] as const;
  },
  get 'shell.read'() {
    return [['1'], displayText('activity', 'readBackgroundShell')] as const;
  },
  get 'shell.wait'() {
    return [['1'], displayText('activity', 'waitForBackgroundShell')] as const;
  },
  get 'shell.stop'() {
    return [['1'], displayText('activity', 'requestBackgroundShellStop')] as const;
  },
  get 'git.worktree'() {
    return [['1'], displayText('activity', 'gitWorktree')] as const;
  },
  get ask_user() {
    return [['1'], displayText('activity', 'askUser')] as const;
  },
  get web_fetch() {
    return [['1'], displayText('activity', 'readWebPage')] as const;
  },
  get 'web.search'() {
    return [['1'], displayText('activity', 'webSearch')] as const;
  },
  get 'task.spawn'() {
    return [['1'], displayText('activity', 'createSubagent')] as const;
  },
  get 'task.follow_up'() {
    return [['1'], displayText('activity', 'messageSubagent')] as const;
  },
  get 'task.message'() {
    return [['1'], displayText('activity', 'sendAgentMessage')] as const;
  },
  get 'task.events'() {
    return [['1'], displayText('activity', 'waitForAgentEvent')] as const;
  },
  get 'task.list'() {
    return [['1'], displayText('activity', 'listSubagents')] as const;
  },
  get 'task.interrupt'() {
    return [['1'], displayText('activity', 'stopSubagent')] as const;
  },
  get 'planning.read'() {
    return [['1'], displayText('activity', 'readPlan')] as const;
  },
  get 'planning.write'() {
    return [['1'], displayText('activity', 'writeProposal')] as const;
  },
  get 'planning.review'() {
    return [['1'], displayText('activity', 'requestPlanReview')] as const;
  },
  get [PLAN_PROGRESS_TOOL]() {
    return [['1'], displayText('activity', 'updatePlan')] as const;
  },
  get search_tools() {
    return [['unavailable'], displayText('activity', 'searchTools')] as const;
  },
  get 'skills.register.github'() {
    return [['1'], displayText('activity', 'registerSkill')] as const;
  },
  get 'skills.install'() {
    return [['1'], displayText('activity', 'installSkill')] as const;
  },
  get 'skills.search'() {
    return [['1'], displayText('activity', 'skillSearchTitle')] as const;
  },
  get 'skills.load'() {
    return [['1'], displayText('activity', 'loadSkill')] as const;
  },
  get 'skills.resource'() {
    return [['1'], displayText('activity', 'readSkillResources')] as const;
  },
  get 'computer.execute'() {
    return [['1'], 'computer_execute'] as const;
  },
  get 'browser.execute'() {
    return [['1'], displayText('activity', 'browserAction')] as const;
  },
  get 'browser.structured.navigate'() {
    return [['1'], displayText('activity', 'openPage')] as const;
  },
  get 'browser.structured.observe_pages'() {
    return [['1'], displayText('activity', 'observeMultiplePages')] as const;
  },
  get 'browser.structured.snapshot'() {
    return [['1'], displayText('activity', 'readWebPage')] as const;
  },
  get 'browser.structured.click'() {
    return [['1'], displayText('activity', 'clickPageElement')] as const;
  },
  get 'browser.structured.type'() {
    return [['1'], displayText('activity', 'fillPageField')] as const;
  },
  get 'browser.structured.fill_form'() {
    return [['1'], displayText('activity', 'fillWebForm')] as const;
  },
  get 'browser.structured.tabs'() {
    return [['1'], displayText('activity', 'manageBrowserTabs')] as const;
  },
  get 'browser.structured.screenshot'() {
    return [['1'], displayText('activity', 'capturePageScreenshot')] as const;
  },
  get 'browser.structured.press'() {
    return [['1'], displayText('activity', 'sendBrowserKeystroke')] as const;
  },
  get 'browser.structured.wait'() {
    return [['1'], displayText('activity', 'waitingForPageState')] as const;
  },
  get 'browser.structured.dialog'() {
    return [['1'], displayText('activity', 'handlePageDialog')] as const;
  },
  get 'browser.structured.history'() {
    return [['1'], displayText('activity', 'navigateBrowsingHistory')] as const;
  },
  get 'browser.structured.pointer'() {
    return [['1'], displayText('activity', 'interactWithPageImage')] as const;
  },
};
const failureTitles: Readonly<Record<string, string>> = {
  get 'files.read'() {
    return displayText('activity', 'fileReadFailed');
  },
  get 'files.write'() {
    return displayText('activity', 'couldNotWriteFile');
  },
  get 'files.edit'() {
    return displayText('activity', 'editFailed');
  },
  get 'files.view_images'() {
    return displayText('activity', 'couldNotReadImage');
  },
  get 'image.generate'() {
    return displayText('activity', 'imageGenerationFailed');
  },
  get visualize() {
    return displayText('activity', 'couldNotCreateVisualization');
  },
  get 'git.worktree'() {
    return displayText('activity', 'couldNotPerformWorktreeAction');
  },
  get ask_user() {
    return displayText('activity', 'couldNotAskQuestion');
  },
  get web_fetch() {
    return displayText('activity', 'pageReadFailed');
  },
  get 'web.search'() {
    return displayText('activity', 'couldNotSearchTheWeb');
  },
  get 'task.spawn'() {
    return displayText('activity', 'couldNotCreateSubagent');
  },
  get 'task.follow_up'() {
    return displayText('activity', 'couldNotResumeSubagent');
  },
  get 'task.message'() {
    return displayText('activity', 'couldNotSendAgentMessage');
  },
  get 'task.events'() {
    return displayText('activity', 'couldNotWaitForSubagentResult');
  },
  get 'task.list'() {
    return displayText('activity', 'couldNotListSubagents');
  },
  get 'task.interrupt'() {
    return displayText('activity', 'couldNotRequestSubagentStop');
  },
  get 'planning.read'() {
    return displayText('activity', 'couldNotReadPlan');
  },
  get 'planning.write'() {
    return displayText('activity', 'couldNotSavePlan');
  },
  get 'planning.review'() {
    return displayText('activity', 'couldNotRequestPlanReview');
  },
  get [PLAN_PROGRESS_TOOL]() {
    return displayText('activity', 'couldNotUpdatePlanProgress');
  },
  get 'mcp.source.register'() {
    return displayText('activity', 'couldNotAddMcpServer');
  },
  get 'mcp.sources.list'() {
    return displayText('activity', 'couldNotListMcpServers');
  },
  get 'mcp.connect'() {
    return displayText('activity', 'couldNotConnectToMcpServer');
  },
  get 'mcp.catalogue.refresh'() {
    return displayText('activity', 'couldNotRefreshMcpToolDirectory');
  },
  get 'mcp.reconnection'() {
    return displayText('activity', 'couldNotReadMcpReconnectionHistory');
  },
  get search_tools() {
    return displayText('activity', 'couldNotSearchMcpTools');
  },
  get 'mcp.tools.search'() {
    return displayText('activity', 'couldNotSearchMcpTools');
  },
  get 'mcp.resources.list'() {
    return displayText('activity', 'couldNotListMcpResources');
  },
  get 'mcp.resources.read'() {
    return displayText('activity', 'couldNotReadMcpResource');
  },
  get 'mcp.prompts.list'() {
    return displayText('activity', 'couldNotListMcpPrompts');
  },
  get 'mcp.prompts.get'() {
    return displayText('activity', 'couldNotReadMcpPrompt');
  },
  get 'skills.register.github'() {
    return displayText('activity', 'couldNotRegisterSkill');
  },
  get 'skills.install'() {
    return displayText('activity', 'couldNotInstallSkill');
  },
  get 'skills.search'() {
    return displayText('activity', 'skillSearchFailure');
  },
  get 'skills.load'() {
    return displayText('activity', 'couldNotLoadSkill');
  },
  get 'skills.resource'() {
    return displayText('activity', 'couldNotReadSkillResources');
  },
  get 'browser.execute'() {
    return displayText('activity', 'browserActionFailed');
  },
  get 'browser.structured.navigate'() {
    return displayText('activity', 'couldNotOpenPage');
  },
  get 'browser.structured.observe_pages'() {
    return displayText('activity', 'couldNotObserveMultiplePages');
  },
  get 'browser.structured.snapshot'() {
    return displayText('activity', 'pageReadFailed');
  },
  get 'browser.structured.click'() {
    return displayText('activity', 'couldNotClickPageElement');
  },
  get 'browser.structured.type'() {
    return displayText('activity', 'couldNotFillPageField');
  },
  get 'browser.structured.fill_form'() {
    return displayText('activity', 'couldNotFillWebForm');
  },
  get 'browser.structured.tabs'() {
    return displayText('activity', 'couldNotManageBrowserTabs');
  },
  get 'browser.structured.screenshot'() {
    return displayText('activity', 'couldNotCapturePageScreenshot');
  },
  get 'browser.structured.press'() {
    return displayText('activity', 'couldNotSendBrowserKeystroke');
  },
  get 'browser.structured.wait'() {
    return displayText('activity', 'couldNotWaitForPageState');
  },
  get 'browser.structured.dialog'() {
    return displayText('activity', 'couldNotHandlePageDialog');
  },
  get 'browser.structured.history'() {
    return displayText('activity', 'couldNotNavigateBrowsingHistory');
  },
  get 'browser.structured.pointer'() {
    return displayText('activity', 'couldNotInteractWithPageImage');
  },
};

const operationFailureTitles: Readonly<Record<string, string>> = {
  get 'git.worktree:list'() {
    return displayText('activity', 'couldNotListWorktrees');
  },
  get 'git.worktree:create'() {
    return displayText('activity', 'worktreeCreationFailed');
  },
  get 'git.worktree:remove'() {
    return displayText('activity', 'couldNotRemoveWorktree');
  },
  get 'git.worktree:observe'() {
    return displayText('activity', 'couldNotReadWorktreeActionHistory');
  },
  get 'git.worktree:use'() {
    return displayText('activity', 'couldNotSwitchWorktrees');
  },
  get 'git.worktree:exit'() {
    return displayText('activity', 'couldNotReturnToOriginalWorkspace');
  },
  get 'browser.structured.tabs:list'() {
    return displayText('activity', 'couldNotListTabs');
  },
  get 'browser.structured.tabs:new'() {
    return displayText('activity', 'couldNotCreateTab');
  },
  get 'browser.structured.tabs:select'() {
    return displayText('activity', 'couldNotSwitchTabs');
  },
  get 'browser.structured.tabs:close'() {
    return displayText('activity', 'couldNotCloseTab');
  },
  get 'browser.structured.wait:timeout'() {
    return displayText('activity', 'timedOutWaitingForPageState');
  },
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
  label = displayText('activity', 'requested'),
) {
  const agent = control.name
    ? displayText('activity', 'stopAgentName', [control.name])
    : displayText('activity', 'subagent');
  return control.outcome === 'idle'
    ? displayText('activity', 'isIdle', [agent])
    : displayText('activity', 'toolFactsStop', [agent, label]);
}

export function agentFollowUpTitle(name?: string) {
  return name
    ? displayText('activity', 'message', [displayText('activity', 'followUpAgentName', [name])])
    : displayText('activity', 'unnamedFollowUpAgent');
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
    return fact.target && /^a[1-9][0-9]{0,18}$/u.test(fact.target)
      ? displayText('activity', 'sent')
      : undefined;
  if (fact.status === 'outcome_unknown') return displayText('activity', 'deliveryUnknown');
  if (fact.status === 'cancelled') return displayText('activity', 'cancelled');
  if (fact.status === 'failed') return displayText('activity', 'failed');
  return undefined;
}

/** Same action vocabulary for receipts and approval fallback labels. Unknown
 * definitions remain unknown; a stable name is not a version or authority grant. */
export function nativeKnownToolAction(definitionId: string) {
  return (
    nativeMcpModelAction(definitionId) ??
    (Object.hasOwn(labels, definitionId) ? labels[definitionId] : undefined)
  );
}

/** Names follow stable IDs; structured presentation still requires a supported version. */
export function desktopToolPresentation(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion'> &
    Pick<
      Partial<NativeToolMessageFact>,
      | 'label'
      | 'worktreeAction'
      | 'mcpAppId'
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
  | 'toolName'
  | 'mcpAppId'
  | 'toolSummaryCategory'
  | 'webSearchReceipt'
  | 'browserOperation'
  | 'title'
  | 'presentation'
  | 'shell'
> {
  const label = nativeKnownToolAction(fact.definitionId);
  const known = label?.[0].includes(fact.definitionVersion);
  const agentControl = verifiedNativeAgentControl(fact);
  const unstartedSpawn = verifiedNativeAgentUnstartedSpawn(fact);
  const unstartedLabel =
    unstartedSpawn?.reason === 'cancelled_before_start'
      ? displayText('activity', 'stoppedBeforeStartup')
      : displayText('activity', 'toolFactsNotStarted');
  const mcp = /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.test(fact.definitionId);
  const match = mcp
    ? /^MCP · ([A-Za-z0-9][A-Za-z0-9._-]{0,127}) · (.+)$/u.exec(fact.label ?? '')
    : null;
  const server = match?.[1];
  const tool = match?.[2];
  const app =
    server && fact.mcpAppId === `kite-apps:${server}` ? pluginApp(fact.mcpAppId) : undefined;
  const namedMcp = server && !/^mcp-[a-f0-9]{64}$/.test(server);
  const agentMessage = known && fact.definitionId === 'task.message';
  const delivery = agentMessageDeliveryLabel(fact);
  const worktreeTitle =
    known && fact.definitionId === 'git.worktree' && fact.worktreeAction
      ? displayText(
          'activity',
          (
            {
              create: 'toolFactsWorktreeCreate',
              list: 'toolFactsWorktreeList',
              observe: 'toolFactsWorktreeObserve',
              remove: 'toolFactsWorktreeRemove',
              use: 'toolFactsWorktreeUse',
              exit: 'toolFactsWorktreeExit',
            } as const
          )[fact.worktreeAction],
        )
      : undefined;

  return {
    ...(known && fact.definitionId.startsWith('browser.')
      ? {
          browserOperation:
            fact.definitionId === 'browser.execute'
              ? 'script'
              : fact.definitionId === 'browser.structured.wait'
                ? 'wait'
                : 'structured',
        }
      : {}),
    ...(known && fact.definitionId === 'web.search' ? { webSearchReceipt: true as const } : {}),
    // Classification follows the original definition, not a remote display name.
    // Trace icons and completed summaries share it. Result readers still check versions.
    ...(mcp
      ? { toolSummaryCategory: 'mcp' as const, ...(app ? { mcpAppId: app.entryId } : {}) }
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
            'image.generate': 'generate_image',
            'shell.execute': 'shell_execute',
            'task.spawn': 'spawn_agent',
            'task.follow_up': 'follow_up_agent',
            'task.message': 'send_agent_message',
            'task.events': 'wait_agent_events',
            'task.list': 'list_agents',
            'task.interrupt': 'interrupt_agent',
            'skills.search': 'search_skills',
            'skills.load': 'load_skill',
            'skills.resource': 'read_skill_resource',
            'browser.execute': 'browser_execute',
            'computer.execute': 'computer_execute',
          } as Record<string, string>
        )[fact.definitionId] ??
        (fact.definitionId.startsWith('browser.structured.')
          ? 'browser_execute'
          : fact.definitionId))
      : undefined,
    title: unstartedSpawn
      ? unstartedSpawn.name
        ? displayText('activity', 'create', [unstartedSpawn.name, unstartedLabel])
        : displayText('activity', 'toolFactsCreateSubagent', [unstartedLabel])
      : agentControl
        ? agentControlTitle(agentControl)
        : agentMessage
          ? [
              fact.agentMessageRecipient
                ? displayText('activity', 'messageToNamedAgent', [fact.agentMessageRecipient])
                : fact.target === 'parent'
                  ? displayText('activity', 'messageToParentAgent')
                  : fact.target
                    ? displayText('activity', 'messageToAgentId', [fact.target])
                    : displayText('activity', 'sendAgentMessage'),
              delivery,
            ]
              .filter(Boolean)
              .join(' · ')
          : known &&
              fact.definitionId === 'mcp.connect' &&
              fact.status === 'succeeded' &&
              fact.mcpConnection?.connected
            ? [
                displayText('activity', 'connectMcpServer'),
                fact.mcpConnection.name,
                displayText('activity', 'connected'),
              ]
                .filter(Boolean)
                .join(' · ')
            : label
              ? fact.agentDispatchAcceptanceUnknown
                ? displayText('activity', 'acceptanceUnknown', [label[1]])
                : (worktreeTitle ?? label[1])
              : mcp
                ? namedMcp
                  ? [
                      app ? app.name : displayText('activity', 'toolFactsCallMcpTool', [server]),
                      tool && !/[<>]/u.test(tool) ? tool : undefined,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : displayText('activity', 'callMcpTool')
                : fact.definitionId.startsWith('mcp.')
                  ? displayText('activity', 'mcpAction')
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
  let group: { turn: string; key: string } | undefined;
  return messages.map((message) => {
    if (message.role === 'tool' && message.turnId) {
      if (group?.turn !== message.turnId)
        group = {
          turn: message.turnId,
          key: JSON.stringify(['native-tools', message.turnId, boundary]),
        };
      const presentationGroupId = group.key;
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
      !(message.role === 'assistant' && message.settled && !message.text && !message.hasOutputBody)
    ) {
      boundary = message.id;
      group = undefined;
    }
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

export function shellInputMissing(fact: NativeToolMessageFact | undefined) {
  const input = fact?.definitionVersion === '1' ? fact.shellInput : undefined;
  return (
    !!input &&
    (['execute', 'launch'].includes(input.operation)
      ? input.command === undefined
      : !input.shellId && !input.sessionId)
  );
}
export function withoutToolInput(fact: NativeToolMessageFact): NativeToolMessageFact {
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
          shellStop: undefined,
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

export function modelSourceScope(message: Message) {
  const origin = message.originMessage ?? message;
  return JSON.stringify([
    message.sessionId,
    message.originMessage?.storeId,
    origin.sessionId,
    origin.runId,
  ]);
}

/** Index the selected history once. A receipt may only inspect earlier Models from its exact origin. */
export function indexModelSources(messages: readonly Message[]) {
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

export function previousModel(ordered: ModelSources['ordered'] | undefined, seq: bigint) {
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

export function shellCallCompatible(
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
export function toolInputRevision(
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
export function sameToolHistory(before: readonly Message[], after: readonly Message[]) {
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

function desktopWorktreeSummary(
  fact: Pick<NativeToolMessageFact, 'definitionId' | 'definitionVersion' | 'status'> &
    Pick<Partial<NativeToolMessageFact>, 'worktreeAction' | 'worktreeSummary'>,
): string | undefined {
  const result = fact.worktreeSummary;
  if (
    fact.definitionId !== 'git.worktree' ||
    fact.definitionVersion !== '1' ||
    fact.status !== 'succeeded' ||
    !result ||
    result.action !== fact.worktreeAction
  )
    return;
  const count = result.count;
  const paths = result.paths ?? [];
  const lines: string[] = [];
  if (result.action === 'observe') {
    if (result.originalAction) {
      const operations = {
        list: 'toolFactsWorktreeList',
        create: 'toolFactsWorktreeCreate',
        remove: 'toolFactsWorktreeRemove',
      } as const;
      const operation = displayText('activity', operations[result.originalAction]);
      const status =
        result.originalOutcome === 'succeeded'
          ? displayText('activity', 'success')
          : result.originalOutcome === 'failed'
            ? displayText('activity', 'toolFactsWorktreeSummaryFailed')
            : result.originalOutcome === 'cancelled'
              ? displayText('activity', 'cancelled')
              : displayText('activity', 'outcomeUnknown');
      lines.push(displayText('activity', 'toolFactsWorktreeSummaryOriginal', [operation, status]));
    } else lines.push(displayText('activity', 'toolFactsWorktreeSummaryObserved'));
  } else if (result.action !== 'list') {
    const keys = {
      create: 'toolFactsWorktreeSummaryCreated',
      remove: 'toolFactsWorktreeSummaryRemoved',
      use: 'toolFactsWorktreeSummaryUsed',
      exit: 'toolFactsWorktreeSummaryExited',
    } as const;
    lines.push(
      displayText(
        'activity',
        result.entered
          ? 'toolFactsWorktreeSummaryCreatedAndEntered'
          : result.entryUnconfirmed
            ? 'toolFactsWorktreeSummaryEntryUnconfirmed'
            : keys[result.action],
      ),
    );
  }
  if (count !== undefined)
    lines.push(displayText('activity', 'toolFactsWorktreeSummaryCount', [count]));
  if (paths.length) lines.push(...paths);
  if (count !== undefined && count > paths.length && paths.length)
    lines.push(displayText('activity', 'toolFactsWorktreeSummaryMore', [count - paths.length]));
  if (result.path)
    lines.push(displayText('activity', 'toolFactsWorktreeSummaryDirectory', [result.path]));
  if (result.branch)
    lines.push(displayText('activity', 'toolFactsWorktreeSummaryBranch', [result.branch]));
  else if (result.branch === null)
    lines.push(displayText('activity', 'toolFactsWorktreeSummaryDetached'));
  if (result.head)
    lines.push(
      displayText('activity', 'toolFactsWorktreeSummaryCommit', [result.head.slice(0, 12)]),
    );
  return lines.join('\n');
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
      | 'searchLimit'
      | 'fileMissing'
      | 'fileCreated'
      | 'planWriteFile'
      | 'images'
      | 'agentMessageAccepted'
      | 'agentMessageRecipient'
      | 'agentDispatchAcceptanceUnknown'
      | 'agentControl'
      | 'agentSpawnInputRejected'
      | 'agentSpawnCancelledBeforeStart'
      | 'agentWait'
      | 'webFetchBatch'
      | 'computerAction'
      | 'computerDescription'
      | 'computerScript'
      | 'shellInput'
      | 'shellDisplay'
      | 'shellOutputReceipt'
      | 'shellResultVerified'
      | 'shellSession'
      | 'shellStop'
      | 'shellJobExecutionId'
      | 'shellJobSettlement'
      | 'failureOperation'
      | 'worktreeFailure'
      | 'worktreeAction'
      | 'worktreeSummary'
      | 'mcpAppId'
      | 'mcpConnection'
      | 'label'
    >,
  id: string,
  text: string,
): DesktopMessage {
  const shell = desktopShell(fact, text);
  const presentation = desktopToolPresentation(fact);
  const worktreeIssue = desktopWorktreeFailure(fact);
  const worktreeSummary = desktopWorktreeSummary(fact);
  const suppressRawWorktree =
    fact.definitionId === 'git.worktree' &&
    fact.definitionVersion === '1' &&
    /^[\s\uFEFF]*[[{]/u.test(text);
  const mcpTool = /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/u.test(fact.definitionId);
  const knownDefinition = nativeKnownToolAction(fact.definitionId)?.[0].includes(
    fact.definitionVersion,
  );
  const unavailable =
    fact.definitionVersion === 'unavailable' &&
    fact.status === 'failed' &&
    fact.authorization?.dispatched !== true &&
    text === 'tool_not_available';
  const failureTitle =
    (knownDefinition &&
      (operationFailureTitles[`${fact.definitionId}:${fact.failureOperation}`] ??
        failureTitles[fact.definitionId])) ||
    (mcpTool
      ? displayText('activity', 'mcpToolCallFailed')
      : displayText('activity', 'toolExecutionFailed'));
  const agentControl = verifiedNativeAgentControl(fact);
  const wait = fact.agentWait;
  const waitText =
    wait?.reason === 'failed'
      ? {
          invalid_cursor: displayText('activity', 'invalidEventCursorTheSubagentCanKeep'),
          cursor_expired: displayText('activity', 'eventCursorExpiredObserveAgain'),
          invalid_request: displayText('activity', 'invalidWaitParameters'),
          invalid_work_reference: displayText('activity', 'cannotVerifyTheSubagentTaskToWait'),
          agent_unavailable: displayText('activity', 'cannotReadTheSelectedSubagentSStatus'),
          permission_denied: displayText('activity', 'currentPermissionsDoNotAllowViewingSubagent'),
          operation_cancelled: displayText(
            'activity',
            'eventObservationCancelledTheSubagentCanKeep',
          ),
          receipt_unverifiable: displayText('activity', 'cannotVerifySubagentEventsRightNow'),
        }[wait.code]
      : wait?.historyGap
        ? wait.events
          ? displayText('activity', 'receivedSubagentEventsEarlierEventsExpired', [wait.events])
          : displayText('activity', 'earlierSubagentEventsExpiredResumedFromThe')
        : wait &&
          {
            events: displayText('activity', 'receivedSubagentEvents', [wait.events]),
            completed: displayText('activity', 'theAwaitedSubagentTaskFinished'),
            input: displayText('activity', 'newInputReceivedStoppedWaiting'),
            message: displayText('activity', 'subagentMessageReceivedStoppedWaiting'),
            timeout: displayText('activity', 'noNewEventsWhileWaiting'),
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
  // A missing service is an empty lookup, with no dispatched operation to label as a success.
  const noSourceMatch =
    fact.definitionId === 'search_tools' &&
    fact.definitionVersion === 'unavailable' &&
    fact.status === 'failed' &&
    fact.authorization?.dispatched !== true &&
    text === 'source_not_found';
  const searchError =
    fact.status === 'failed' &&
    fact.definitionId === 'search_tools' &&
    fact.definitionVersion === 'unavailable'
      ? text === 'ambiguous_source'
        ? displayText('activity', 'toolSourceAmbiguous')
        : text === 'invalid_tool_arguments'
          ? fact.searchLimit
            ? displayText('activity', 'toolSearchLimit', [String(fact.searchLimit)])
            : displayText('activity', 'toolSearchArguments')
          : undefined
      : fact.status === 'failed' &&
          fact.definitionId === 'mcp.tools.search' &&
          text === 'tool_search_cursor_invalid'
        ? displayText('activity', 'toolSearchCursor')
        : undefined;
  const mcpSearch: DesktopMessage['mcpSearch'] = noSourceMatch
    ? { items: [], incomplete: false, missingSource: true }
    : fact.definitionId === 'mcp.tools.search' && fact.definitionVersion === '1'
      ? fact.mcpSearch
      : undefined;
  const target =
    hiddenMcpTargets.has(fact.definitionId) || agentControl || unavailable
      ? undefined
      : fact.definitionId === 'task.message' && fact.definitionVersion === '1'
        ? fact.status === 'failed'
          ? (fact.agentMessageRecipient ??
            (fact.target === 'parent' ? displayText('activity', 'mainAgent') : fact.target))
          : undefined
        : (fact.target ??
          (fact.status === 'failed' && mcpTool
            ? fact.authorization?.dispatched === false
              ? undefined
              : fact.label
            : fact.status === 'failed' && !knownDefinition
              ? fact.definitionId
              : undefined));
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
      mcpSearch ||
      fact.fileEditBatchRejectedMember ||
      fact.mcpLogin ||
      (fact.definitionId === 'mcp.connect' && fact.mcpConnection?.connected)
        ? ''
        : unavailable
          ? displayText('activity', 'toolUnavailable')
          : (searchError ??
            worktreeSummary ??
            waitText ??
            (suppressRawWorktree ||
            (shell && (fact.shellResultVerified || /^[\s\uFEFF]*[[{]/u.test(text)))
              ? ''
              : text)),
    ...(waitText ? { agentWait: true as const } : {}),
    ...(fact.mcpLogin ? { mcpLogin: fact.mcpLogin } : {}),
    ...(fact.mcpLoginFailure ? { mcpLoginFailure: fact.mcpLoginFailure } : {}),
    ...(webFetchBatch ? { webFetchBatch } : {}),
    ...(mcpSearch ? { mcpSearch } : {}),
    settled: !['planned', 'dispatching', 'running'].includes(fact.status),
    ...(fact.fileEditBatchAppliedMember ? { fileEditBatchAppliedMember: true } : {}),
    ...(fact.fileEditBatchRejectedMember ? { fileEditBatchRejectedMember: true } : {}),
    ...presentation,
    ...(fact.definitionId === 'computer.execute' &&
    fact.definitionVersion === '1' &&
    fact.target &&
    fact.computerScript
      ? {
          computerAction: fact.computerAction,
          computerScript: fact.computerScript,
          computerDescription: fact.computerDescription,
        }
      : {}),
    ...(!noSourceMatch &&
    fact.status === 'failed' &&
    !shell &&
    !verifiedNativeAgentUnstartedSpawn(fact)
      ? { failureTitle }
      : {}),
    target: !knownDefinition && target === presentation.title ? undefined : target,
    ...(shell ? { shell } : {}),
    ...(worktreeIssue ? { toolResult: { ok: false, stderr: worktreeIssue } } : {}),
    ...(fact.ask ? { ask: fact.ask } : {}),
    ...(fact.fileMissing && fact.status === 'succeeded' ? { fileMissing: true } : {}),
    ...(fact.fileCreated && fact.status === 'succeeded' ? { fileCreated: true } : {}),
    ...(fact.status === 'succeeded' &&
    (fact.definitionId === 'files.view_images' || fact.definitionId === 'image.generate')
      ? { toolImageCount: fact.images?.length ?? 0 }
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
    ...(shell?.deniedBeforeStart && fact.status === 'failed'
      ? {
          dispatchCommitted: false,
          approval: { state: 'rejected' as const, source: 'user' as const },
        }
      : {}),
    status: noSourceMatch
      ? undefined
      : fact.status === 'failed' && (fact.decisionRefresh || fact.fileEditBatchRejectedMember)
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
    !fact.mcpSavedText &&
    (fact.definitionVersion !== '1' ||
      (fact.definitionId !== 'task.message' && fact.definitionId !== 'task.follow_up'))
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
      ...(fact.mcpSavedText
        ? { includeMcpBody: true as const }
        : { includeAgentMessageBody: true as const }),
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
      entry.definitionVersion !== fact.definitionVersion
    )
      throw Error('tool_message_identity_mismatch');
    if (fact.mcpSavedText) {
      if (!entry.mcpSavedText || typeof entry.mcpFullBody !== 'string')
        throw Error('tool_message_identity_mismatch');
      return entry.mcpFullBody;
    }
    if (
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
    process_start: displayText('activity', 'gitFailedToStartCheckTheInstallation'),
    permission_denied: displayText('activity', 'fileSystemAccessDeniedForGitWorktree'),
    git_command: displayText('activity', 'gitCommandFailedGitStartedCheckThe', [
      failure.exitCode === undefined
        ? ''
        : displayText('activity', 'toolFactsExitCode', [failure.exitCode]),
    ]),
    verification: displayText('activity', 'gitWorktreeVerificationFailedKeepAndCheck'),
    authorization_denied: displayText('activity', 'theCurrentPolicyDidNotApproveThis'),
    unclassified: displayText('activity', 'thisOlderRecordHasNoFailureCategory'),
  }[failure.category];
  if (!category || !['not_started', 'completed', 'partial', 'unknown'].includes(failure.mutation))
    return;
  const effects =
    fact.status === 'outcome_unknown' || failure.mutation === 'unknown'
      ? displayText('activity', 'changeOutcomeUnconfirmedCheckOnlyTheOriginal')
      : failure.mutation === 'partial'
        ? displayText('activity', 'someChangesOccurredCheckTheOriginalOperation')
        : failure.mutation === 'completed'
          ? displayText('activity', 'someChangesCompletedCheckResultsForThe')
          : displayText('activity', 'worktreeChangesHadNotBegunWhenChecked');
  return `${category}${failure.errno ? displayText('activity', 'systemError', [failure.errno]) : ''}${failure.cleanupUnconfirmed ? displayText('activity', 'processOrOutputResourceCleanupRemainsUnconfirmed') : ''}\n${effects}`;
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
  const runs = new Map(
    selection.runs
      .filter(
        (run) => run.originStoreId === selection.storeId && run.sessionId === selection.session.id,
      )
      .map((run) => [run.id, run]),
  );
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
      !job.authorization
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
        needsToolInput(runs.get(execution.runId), execution) &&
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
      const run = runs.get(execution.runId!);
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
        (execution.definitionId === 'shell.execute' || execution.definitionId === 'shell.launch') &&
        execution.definitionVersion === '1' &&
        !execution.authorization?.check &&
        !execution.authorization?.human &&
        job?.status === 'planned' &&
        job.authorization?.dispatched === false &&
        nativeShellJobMatches(job, {
          ...execution,
          executionId: execution.id,
          jobExecutionId: job.id,
        })
          ? authorizationApproval(job.authorization)
          : undefined;
      // The parent Tool only scheduled this Job. While the Job is waiting,
      // its own pending interaction supplies the visible approval state.
      const pending =
        approval ??
        (shellCheck?.state === 'awaiting_user' && job
          ? selection.interactions?.find(
              (card) =>
                card.id === shellCheck.interactionId &&
                card.kind === 'approval' &&
                card.executionId === job.id &&
                card.originStoreId === job.originStoreId &&
                card.sessionId === job.sessionId &&
                card.presentationSessionId === selection.session.id &&
                card.definitionId === job.definitionId &&
                card.definitionVersion === job.definitionVersion &&
                card.state === 'pending',
            )
          : undefined);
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
              computerDescription:
                execution.computerDescription ??
                nativeComputerDescription(
                  execution.toolInput,
                  execution.definitionId,
                  execution.definitionVersion,
                ),
              computerScript:
                execution.computerScript ??
                nativeComputerScript(
                  execution.toolInput,
                  execution.definitionId,
                  execution.definitionVersion,
                ),
              ...mcpSnapshotLabel(execution),
              ...(input?.label ? { label: input.label, mcpAppId: input.mcpAppId } : {}),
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
          ...(shellCheck ? { approval: shellCheck, dispatchCommitted: false } : {}),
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
          ...(pending
            ? {
                approval: {
                  state: submittedInteractions.has(pending.id)
                    ? ('submitted' as const)
                    : unconfirmedApprovals.has(pending.id)
                      ? ('submission_unconfirmed' as const)
                      : ('awaiting_user' as const),
                  source: 'user' as const,
                  interactionId: pending.id,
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
