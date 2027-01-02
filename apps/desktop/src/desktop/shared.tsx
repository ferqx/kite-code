import type { Interaction, Message } from '@kite-ai/client';
import {
  isMcpCredentialBinding,
  type PlanReviewDraft,
  type QuestionAnswerDraft,
} from '@kite-ai/ui';
import type { SessionPageProps } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

import { type ReactNode, useCallback } from 'react';
import type { InputMetadata } from '../input';
import type {
  NativeBranchFacts,
  NativeConversationResult,
  NativeCreation,
  NativeState,
} from '../native-bridge';
import type { NativeModelDisplay } from '../native-model-picker';

export const imageScope = (storeId: string | undefined, sessionId: string) =>
  JSON.stringify([storeId, sessionId]);

export function rejectedFirstInput(
  state: NativeState | undefined,
  { expectedStoreId, sessionId, workspaceId }: NativeCreation['input'],
  commandId: string,
): InputMetadata | undefined {
  const input = state?.inputSubmissions.find(
    ({ intent, sessionId: id, phase, withdrawn }) =>
      phase === 'rejected' &&
      !withdrawn &&
      intent.kind === 'run.start' &&
      intent.expectedStoreId === expectedStoreId &&
      intent.commandId === commandId &&
      id === sessionId,
  );
  if (input) return input;
  const caller = state?.callerSubmissions?.find(
    ({ request, scope, phase, withdrawn }) =>
      phase === 'rejected' &&
      !withdrawn &&
      scope.storeId === expectedStoreId &&
      scope.sessionId === sessionId &&
      scope.workspaceId === workspaceId &&
      request.kind === 'run.start' &&
      request.expectedStoreId === expectedStoreId &&
      request.commandId === commandId,
  );
  if (caller)
    return {
      intent: { kind: 'run.start', expectedStoreId, commandId },
      sessionId,
      phase: 'rejected',
    };
  return undefined;
}

export function savedNativeInput(
  message: Message,
  commandId: string,
  scope: { storeId: string; sessionId: string },
  selection: NativeState['selection'],
) {
  return (
    message.role === 'user' &&
    !message.originMessage &&
    message.sessionId === scope.sessionId &&
    selection?.storeId === scope.storeId &&
    selection.session.id === scope.sessionId &&
    (message.originCommandId === commandId ||
      (message.sourceIds?.includes(commandId) &&
        selection.runs.some(
          (run) =>
            run.id === message.runId &&
            run.originStoreId === scope.storeId &&
            run.sessionId === scope.sessionId &&
            run.originCommandId === commandId,
        )))
  );
}

export function hasGitContext(branch: NativeBranchFacts) {
  // A freshly initialized repository may name a branch before its first commit.
  return branch.repository && (branch.hasHead || branch.branches.length > 0);
}

export function worktreeConversationCreated(
  result: NativeConversationResult,
  expected: NativeCreation['input'],
) {
  const creation = result.creation;
  return (
    creation?.phase === 'created' &&
    creation.input.commandId === expected.commandId &&
    creation.input.expectedStoreId === expected.expectedStoreId &&
    creation.input.workspaceId === expected.workspaceId &&
    creation.input.sessionId === expected.sessionId
  );
}

export const emptyHistory: Message[] = [];
export const idleDraftQueue = Promise.resolve();

/** The renderer owns only public presentation; all I/O is the named preload bridge. */
export function nativeRootInteractionBlocksComposer(selection: NativeState['selection']): boolean {
  return !!selection?.interactions.some(
    (card) =>
      isMcpCredentialBinding(card) &&
      card.state === 'pending' &&
      card.originStoreId === selection.storeId &&
      card.sessionId === selection.session.id &&
      card.presentationSessionId === selection.session.id &&
      selection.executions.some(
        (execution) =>
          execution.id === card.executionId &&
          execution.originStoreId === selection.storeId &&
          execution.sessionId === selection.session.id &&
          execution.runId === card.runId &&
          ['planned', 'dispatching', 'running'].includes(execution.status),
      ) &&
      (card.runId === null ||
        selection.runs.some(
          (run) =>
            run.id === card.runId &&
            run.originStoreId === selection.storeId &&
            run.sessionId === selection.session.id &&
            run.isActive,
        )),
  );
}

export function NativePlanReviewMessage({
  identity,
  register,
  focusKey,
  children,
}: {
  identity?: string;
  register: (identity: string, element: HTMLDivElement) => () => void;
  focusKey?: string;
  children?: ReactNode;
}) {
  const target = useCallback(
    (element: HTMLDivElement | null) =>
      element && identity ? register(identity, element) : undefined,
    [identity, register],
  );
  return (
    <div
      className="native-plan-review-message"
      ref={target}
      data-conversation-portal={identity ? true : undefined}
      tabIndex={-1}
      data-conversation-focus={focusKey}
    >
      {children}
    </div>
  );
}

export type InteractionDraft =
  | { kind: 'question'; draft: QuestionAnswerDraft }
  | { kind: 'plan_review'; draft: PlanReviewDraft };

export type CachedComposer = NativeModelDisplay & {
  trackedHistory?: boolean;
  completeBaseline?: { upperSeq: string; epoch: number };
  historyVersion?: { cursor: string; upperSeq: string; contextSelectionId: string; epoch: number };
  checkedActivation?: number;
  sourceId: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
  draft: string;
  permission?: 'auto' | 'accept_edits' | 'full';
  active: boolean;
  stopping: boolean;
  waitingForAskUser: boolean;
  pendingQuestions?: Interaction[];
  available: boolean;
  promptHidden: boolean;
  sendLabel: string;
  queueItems?: NonNullable<NonNullable<SessionPageProps['composer']>['queue']>['items'];
  cacheMetrics?: NonNullable<SessionPageProps['composer']>['cacheMetrics'];
  summaryContextUsage?: NonNullable<SessionPageProps['composer']>['contextUsage'];
  contextUsage?: NonNullable<SessionPageProps['composer']>['contextUsage'];
  canReadTrajectory?: boolean;
};

export const pendingModelDisplay: NativeModelDisplay = {};

export type SidebarDirectoryTarget = {
  generation: number;
  epoch: number;
  storeId: string;
};

export type DirectorySessionTarget = SidebarDirectoryTarget & {
  sessionId: string;
  workspaceId: string;
};

export type SessionSectionEditor = { trigger: HTMLButtonElement } & (
  | (DirectorySessionTarget & { kind: 'create-and-move' })
  | (SidebarDirectoryTarget &
      ({ kind: 'create' } | { kind: 'rename'; sectionId: string; name: string }))
);

export function directorySessionError(code?: string) {
  switch (code) {
    case 'session_observation_changed':
    case 'native_selection_changed':
    case 'session_scope_mismatch':
    case 'session_revision_changed':
      return displayText('activity', 'chatStateChangedCheckAgain');
    case 'session_mutation_pending':
      return displayText('activity', 'checkThePreviousChatActionResultFirst');
    case 'context_execution_unsettled':
      return displayText('activity', 'chatOrSubagentRunningYouCanBranch');
    case 'permission_denied':
      return displayText('activity', 'youDoNotHavePermissionToEdit');
    default:
      return displayText('activity', 'cannotCompleteChatActionRightNowCheck');
  }
}

// Match NativeHistory's observation identity, not its changing view revision.
export function nativeHistoryScope(state: NativeState | undefined): string | undefined {
  const selection = state?.selection;
  return selection && state
    ? JSON.stringify([
        state.generation,
        selection.storeId,
        selection.session.id,
        selection.viewSelection ?? selection.viewGeneration,
        state.historyEpoch ?? 0,
      ])
    : undefined;
}

export function planReadDocument(content: string): string | undefined {
  try {
    const receipt = JSON.parse(content);
    return typeof receipt?.plan?.body === 'string' ? receipt.plan.body : undefined;
  } catch {
    return undefined;
  }
}

export function summaryWorkspacePath(rootUri: string | undefined): string | undefined {
  if (!rootUri) return;
  try {
    const uri = new URL(rootUri);
    if (uri.protocol !== 'file:') return;
    const path = decodeURIComponent(uri.pathname);
    if (uri.hostname && uri.hostname !== 'localhost') return `//${uri.hostname}${path}`;
    return /^\/[a-z]:/i.test(path) ? path.slice(1).replaceAll('/', '\\') : path;
  } catch {
    return;
  }
}

export type PermissionMode = 'accept_edits' | 'auto' | 'full';

export function firstConversationPublished(result: NativeConversationResult) {
  if (result.worktree)
    return (
      result.worktree.continuation?.switched ||
      (result.worktree.status === 'created' &&
        (result.input?.command?.status === 'applied' || result.input?.phase === 'rejected'))
    );
  return (
    result.creation?.input.firstInputCommandId !== result.commandId ||
    result.input?.command?.status === 'applied'
  );
}

export type StateReadIntent = { current: number; nonce: number; epoch: number };
