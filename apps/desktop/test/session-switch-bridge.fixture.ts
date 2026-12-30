import type {
  NativeBridge,
  NativeDirectory,
  NativeDraft,
  NativeEvent,
  NativeReasoningEffort,
  NativeRequest,
  NativeResult,
  NativeSelection,
  NativeSessionSubmission,
  NativeState,
} from '../src/native-bridge';
import { backgroundShellItem } from './background-item.fixture';

/** Explicit fixture port, shared by real Native DOM and browser tests. */
export function sessionSwitchBridge(
  options: {
    active?: boolean;
    drafts?: Record<string, string>;
    sameModel?: boolean;
    unselectedModel?: boolean;
    withoutPermissions?: boolean;
    modelEfforts?: Record<string, NativeReasoningEffort>;
    modelErrors?: Record<string, string>;
    modelNames?: Record<string, string>;
    replyParagraphs?: number;
    protocol?: 'chat-completions' | 'responses';
    turnNotifications?: boolean;
    readTurns?: Map<string, string>;
    cacheMetrics?: boolean;
    contextUsage?: boolean;
    workspaceGit?: boolean;
    openFolder?: (
      request: Extract<NativeRequest, { method: 'workspace.openFolder' }>,
    ) => Promise<void>;
    initialSelection?: boolean;
    holdDraft?: boolean;
    saveDrafts?: boolean;
    worktreeNavigation?: boolean;
    manageSessions?: boolean;
    sessionSidebar?: boolean;
    shellDetails?: boolean;
  } = {},
) {
  const base = backgroundShellItem();
  const ordinary = backgroundShellItem(2);
  ordinary.sourceTool!.definitionId = 'shell.execute';
  ordinary.sourceTool!.continued = true;
  if (options.shellDetails) {
    base.sourceTool!.definitionId = 'shell.execute';
    base.sourceTool!.background = true;
  }
  const shellCommand = (id: string) => `Write-Output '测试 ${id}'\nWrite-Error '诊断 ${id}'`;
  const sessions = ['a', 'b'].map((id) => ({
    ...base.rootSession,
    id,
    rootSessionId: id,
    title: `Session ${id.toUpperCase()}`,
    nextSeq: '3',
  }));
  let selected = 'a',
    view = 1,
    revision = 1,
    selecting = false,
    withdrawn = false,
    refreshing = false,
    failed = false;
  let held = false;
  let shellCommandHeld = !!options.shellDetails;
  let hasSelection = options.initialSelection !== false;
  const pending = new Map<string, (() => void)[]>();
  const listeners = new Set<(event: NativeEvent) => void>();
  const requests: NativeRequest[] = [];
  const readTurns = options.readTurns ?? new Map<string, string>();
  const createdWorktrees = new Set<string>();
  const pendingInteractions = new Map<string, number>();
  let questionSession: string | undefined;
  let receiptFailure = false;
  const completedShells = new Set<string>();
  let startingShell = !!options.shellDetails;
  let shellOutputFailed = false;
  let shellOutputExpanded = false;
  let navigationSource = true;
  let heldDirectory = false;
  const unavailableWorkspaces = new Set<string>();
  let releaseDirectory: (() => void) | undefined;
  let sessionObservation = { id: 0, sessionId: '' };
  let unknownSessionMutation = false;
  let sidebarWriteFailed = false;
  let sidebar: NonNullable<NativeDirectory['sessionSidebar']> = {
    revision: 0,
    sections: [],
    entries: [],
  };
  let removedSelection: NativeState['removedSelection'];
  const sessionSubmissions: NativeSessionSubmission[] = [];
  const savedDrafts = new Map<string, NativeDraft>();
  const send = () => {
    for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
  };
  const wait = (phase: string, result: () => NativeResult) =>
    !held && !(phase === 'shell-command' && shellCommandHeld)
      ? Promise.resolve(result())
      : new Promise<NativeResult>((resolve, reject) => {
          const queue = pending.get(phase) ?? [];
          queue.push(() => {
            try {
              resolve(result());
            } catch (cause) {
              reject(cause);
            }
          });
          pending.set(phase, queue);
        });
  const session = () => sessions.find((value) => value.id === selected)!;
  const retireSelection = (sessionId: string, workspaceId: string) => {
    if (sessionId !== selected) return;
    hasSelection = false;
    removedSelection = { storeId: 'store', sessionId, workspaceId };
  };
  const turns = new Map<
    string,
    {
      id: string;
      status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
      isActive: boolean;
      sortAt?: number;
    }
  >(
    sessions.map((session) => [
      session.id,
      { id: `run-${session.id}`, status: 'running', isActive: true },
    ]),
  );
  const directory = (): NativeDirectory => ({
    storeId: 'store',
    ...(options.manageSessions ? { canManageSessions: true, unavailable: withdrawn } : {}),
    ...(options.sessionSidebar ? { sessionSidebar: sidebar } : {}),
    ...(options.turnNotifications ? { readTurns: [...readTurns] } : {}),
    sessions: sessions
      .filter((session) => !session.deletedAt)
      .map((session) => ({
        ...session,
        ...(options.worktreeNavigation && session.id === 'b'
          ? {
              workspaceId: 'worktree',
              ...(navigationSource ? { worktreeSource: { sessionId: 'a', workspaceId: 'w' } } : {}),
            }
          : {}),
        ...(options.turnNotifications || options.worktreeNavigation
          ? {
              activity: {
                updatedAt: null,
                run: turns.get(session.id)!,
                queued: false,
                pendingInteractions: pendingInteractions.get(session.id) ?? 0,
                ...(createdWorktrees.has(session.id) ||
                (options.worktreeNavigation && session.id === 'a')
                  ? { hasCreatedWorktree: true }
                  : {}),
              },
            }
          : {}),
      })),
    workspaces: [
      {
        id: 'w',
        name: 'Workspace',
        rootUri: 'file:///workspace',
        rootUnavailable: unavailableWorkspaces.has('a'),
      },
      ...(options.worktreeNavigation
        ? [
            {
              id: 'worktree',
              name: 'Worktree project',
              rootUri: 'file:///worktree',
              rootUnavailable: unavailableWorkspaces.has('b'),
            },
          ]
        : []),
    ],
  });
  const protocol = options.protocol;
  const run = () => ({
    ...base.run!,
    id: `run-${selected}`,
    sessionId: selected,
    isActive: options.active ?? true,
    ...(options.turnNotifications ? turns.get(selected) : {}),
    configuration: {
      modelId: `model-${options.sameModel ? 'a' : selected}`,
      snapshot: {
        version: 1,
        digest: 'a'.repeat(64),
        configuration: {
          models: ['a', 'b'].map((id) => ({
            id: `model-${id}`,
            provider: 'compatible',
            protocol: protocol ?? 'chat-completions',
          })),
        },
      },
    },
  });
  const state = (): NativeState => ({
    generation: 1,
    historyEpoch: 0,
    environmentRevision: revision,
    localFileReferences: !!options.openFolder,
    environmentReadUnavailable: selecting || failed || withdrawn,
    backgroundUnavailable: withdrawn || undefined,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    ...(options.turnNotifications || options.worktreeNavigation || options.manageSessions
      ? { directory: directory() }
      : {}),
    ...(options.manageSessions ? { sessionSubmissions: structuredClone(sessionSubmissions) } : {}),
    ...(removedSelection ? { removedSelection } : {}),
    selection:
      selecting || withdrawn || !hasSelection
        ? undefined
        : {
            storeId: 'store',
            viewGeneration: revision,
            viewSelection: view,
            session: {
              ...session(),
              workspaceId: options.worktreeNavigation && selected === 'b' ? 'worktree' : 'w',
            },
            ...(unavailableWorkspaces.has(selected) ? { workspaceUnavailable: true } : {}),
            ...(options.workspaceGit
              ? {
                  workspaceGit: {
                    repository: true,
                    branch: `branch-${selected}`,
                    executionRootUri: `file:///checkout-${selected}`,
                    executionRootRevision: selected,
                    count: 0,
                    truncated: false,
                  },
                }
              : {}),
            ...(options.cacheMetrics === false
              ? {}
              : {
                  sessionUsage: {
                    executionCount: 1,
                    inputTokens: 100,
                    cachedInputTokens: selected === 'a' ? 70 : 30,
                    missingInputCount: 0,
                    missingOutputCount: 0,
                  },
                }),
            runs: [run()],
            executions: [],
            interactions: questionSession === selected ? [pendingQuestion(selected)] : [],
            interactionsAfterId: null,
            canReadModelOutput: false,
            viewLoading: refreshing,
            permissionUnavailable: refreshing || failed,
            ...(!options.withoutPermissions &&
            !refreshing &&
            !failed &&
            !unavailableWorkspaces.has(selected)
              ? {
                  permissions: {
                    observationId: view,
                    mode: {
                      storeId: 'store',
                      sessionId: selected,
                      scopeSessionId: selected,
                      mode: selected === 'a' ? ('auto' as const) : ('full' as const),
                      revision: '1',
                      defaultMode: 'auto' as const,
                      defaultRevision: '1',
                    },
                    trust: {
                      storeId: 'store',
                      workspaceId:
                        options.worktreeNavigation && selected === 'b' ? 'worktree' : 'w',
                      status: 'trusted' as const,
                      trusted: true,
                      revision: '1',
                      canonicalIdentity: 'a'.repeat(64),
                      externalReadScopeDigest: 'b'.repeat(64),
                      readScopes: [{ kind: 'workspace' as const, description: 'Workspace' }],
                    },
                  },
                }
              : {}),
          },
  });
  const scope = (request: Extract<NativeRequest, { readId: string }>) => ({
    generation: 1,
    storeId: 'store',
    sessionId: selected,
    workspaceId: options.worktreeNavigation && selected === 'b' ? 'worktree' : 'w',
    viewSelection: 'viewSelection' in request ? request.viewSelection : view,
    historyEpoch: 0,
  });
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(request) {
      requests.push(request);
      switch (request.method) {
        case 'session.directory.observe': {
          if (withdrawn) throw Error('session_observation_changed');
          const row = directory().sessions.find(({ id }) => id === request.sessionId);
          if (!row) throw Error('session_scope_mismatch');
          sessionObservation = { id: sessionObservation.id + 1, sessionId: row.id };
          const observationId = sessionObservation.id;
          return wait('session-observation', () => ({ observationId, session: row }));
        }
        case 'session.directory.submit': {
          const row = sessions.find(({ id }) => id === sessionObservation.sessionId);
          const display = directory().sessions.find(({ id }) => id === row?.id);
          if (!row || !display || request.observationId !== sessionObservation.id || withdrawn)
            throw Error('session_observation_changed');
          const { mutation } = request;
          const entry: NativeSessionSubmission = {
            kind: mutation.kind,
            source: 'directory',
            label: row.title,
            phase: 'submitting',
            sessionId: row.id,
            workspaceId: display.workspaceId,
            intent: {
              expectedStoreId: 'store',
              commandId: `session-command-${sessionObservation.id}`,
              ifRevision: row.controlRevision,
              expectedContextSelectionId: row.contextSelectionId,
            },
          };
          sessionSubmissions.push(entry);
          send();
          return wait('session-mutation', () => {
            if (mutation.kind === 'fork' && row.id === selected && run().isActive) {
              entry.phase = 'failed';
              entry.error = 'context_execution_unsettled';
              send();
              return { kind: 'session.directory.result', submission: { ...entry } };
            }
            if (mutation.kind === 'rename') row.title = mutation.title;
            if (mutation.kind === 'delete') row.deletedAt = 1;
            if (mutation.kind === 'fork') {
              const id = `fork-${request.observationId}`;
              entry.newSessionId = id;
              sessions.push({
                ...row,
                id,
                rootSessionId: id,
                workspaceId: display.workspaceId,
                title: `${row.title}（分支）`,
              });
            } else row.controlRevision = String(BigInt(row.controlRevision) + 1n);
            entry.phase = unknownSessionMutation ? 'unknown' : 'applied';
            unknownSessionMutation = false;
            if (mutation.kind === 'delete' && entry.phase === 'applied')
              retireSelection(row.id, entry.workspaceId);
            send();
            return { kind: 'session.directory.result', submission: { ...entry } };
          });
        }
        case 'session.sidebar.change': {
          const { sessionId, change } = request;
          if (
            !options.sessionSidebar ||
            withdrawn ||
            request.generation !== 1 ||
            request.expectedStoreId !== 'store' ||
            !directory().sessions.some(({ id }) => id === sessionId)
          )
            throw Error('session_scope_mismatch');
          return wait('sidebar-change', () => {
            if (sidebarWriteFailed) {
              sidebarWriteFailed = false;
              throw Error('fixture_sidebar_write_failed');
            }
            const ids =
              change.kind === 'batch' ? [sessionId, ...change.additionalIds] : [sessionId];
            if (
              change.kind === 'batch' &&
              (change.revision !== sidebar.revision ||
                ids.some((id) => !directory().sessions.some((row) => row.id === id)))
            )
              throw Error('session_sidebar_changed');
            const operation = change.kind === 'batch' ? change.operation : change;
            let sections = sidebar.sections;
            const entries = sidebar.entries.filter((entry) => !ids.includes(entry.sessionId));
            for (const id of ids) {
              const previous = sidebar.entries.find((entry) => entry.sessionId === id);
              const next = { ...previous, sessionId: id };
              switch (operation.kind) {
                case 'archive':
                  next.archived = operation.archived ? true : undefined;
                  break;
                case 'pin':
                  next.pinned = operation.pinned ? true : undefined;
                  break;
                case 'unread':
                  next.unread = operation.unread ? true : undefined;
                  if (!operation.unread) {
                    const turn = turns.get(id);
                    if (turn && !turn.isActive)
                      next.readTurn = JSON.stringify([turn.id, turn.status]);
                  }
                  break;
                case 'move':
                  next.sectionId = operation.sectionId ?? undefined;
                  break;
                case 'create': {
                  const section = { id: `section-${sections.length + 1}`, name: operation.name };
                  sections = [...sections, section];
                  next.sectionId = section.id;
                  break;
                }
              }
              entries.push(next);
            }
            sidebar = {
              revision: (sidebar.revision ?? 0) + 1,
              sections,
              entries,
            };
            send();
            return directory();
          });
        }
        case 'session.window.open':
        case 'session.directory.copyMarkdown':
          if (!options.sessionSidebar || withdrawn) throw Error('session_scope_mismatch');
          return wait(request.method, () => null);
        case 'session.sidebar.section.change': {
          if (
            !options.sessionSidebar ||
            withdrawn ||
            request.generation !== 1 ||
            request.expectedStoreId !== 'store'
          )
            throw Error('session_scope_mismatch');
          return wait('sidebar-change', () => {
            if (sidebarWriteFailed) {
              sidebarWriteFailed = false;
              throw Error('fixture_sidebar_write_failed');
            }
            const { change } = request;
            let { sections, entries } = sidebar;
            if (change.kind === 'create' || change.kind === 'rename') {
              if (
                sections.some(
                  (section) =>
                    section.name === change.name &&
                    (change.kind === 'create' || section.id !== change.sectionId),
                )
              )
                throw Error('session_section_name_exists');
            }
            if (change.kind === 'create') {
              const id = `section-${sections.length + 1}`;
              sections = [...sections, { id, name: change.name }];
            } else {
              if (!sections.some(({ id }) => id === change.sectionId))
                throw Error('session_section_unavailable');
              if (change.kind === 'rename') {
                sections = sections.map((section) =>
                  section.id === change.sectionId ? { ...section, name: change.name } : section,
                );
              } else if (change.kind === 'remove') {
                sections = sections.filter(({ id }) => id !== change.sectionId);
                entries = entries.map((entry) =>
                  entry.sectionId === change.sectionId ? { ...entry, sectionId: undefined } : entry,
                );
              } else {
                entries = entries.map((entry) =>
                  entry.sectionId === change.sectionId ? { ...entry, unread: undefined } : entry,
                );
              }
            }
            sidebar = { revision: (sidebar.revision ?? 0) + 1, sections, entries };
            send();
            return directory();
          });
        }
        case 'lookupSessionMutation': {
          const entry = sessionSubmissions.find(
            ({ intent }) => intent.commandId === request.commandId,
          );
          if (!entry) throw Error('session_intent_missing');
          return wait('session-lookup', () => {
            entry.phase = 'applied';
            if (entry.kind === 'delete') retireSelection(entry.sessionId, entry.workspaceId);
            send();
            return { kind: 'session.directory.result', submission: { ...entry } };
          });
        }
        case 'scheduled.list':
          return { kind: 'scheduled.tasks', tasks: [], runs: [] };
        case 'outputs.library':
          return { kind: 'outputs.library', page: { storeId: request.storeId, items: [] } };
        case 'session.markRead':
          if (receiptFailure) throw Error('turn_read_storage_unavailable');
          return wait('receipt', () => {
            readTurns.set(request.sessionId, JSON.stringify([request.runId, request.status]));
            send();
            return state();
          });
        case 'attach':
        case 'state':
          return state();
        case 'workspace.openFolder':
          if (!options.openFolder) throw Error('workspace_folder_unavailable');
          await options.openFolder(request);
          return null;
        case 'directory': {
          const result = directory();
          if (heldDirectory) {
            heldDirectory = false;
            await new Promise<void>((resolve) => {
              releaseDirectory = resolve;
            });
          }
          return result;
        }
        case 'select': {
          hasSelection = true;
          selected = request.sessionId;
          view++;
          revision++;
          selecting = held;
          if (held) {
            queueMicrotask(send);
            await wait('selection', () => {
              selecting = false;
              return null;
            });
          }
          return state();
        }
        case 'draft.read': {
          const preparation = request.sessionId === 'new-conversation' && options.manageSessions;
          const draft =
            savedDrafts.get(request.sessionId) ??
            (preparation
              ? {
                  id: request.sessionId,
                  storeId: 'store',
                  workspaceId: 'new-conversation',
                  rootSessionId: request.sessionId,
                  revision: 1,
                  content: '',
                }
              : {
                  id: selected,
                  storeId: 'store',
                  workspaceId: options.worktreeNavigation && selected === 'b' ? 'worktree' : 'w',
                  rootSessionId: selected,
                  revision: 1,
                  content: options.drafts?.[selected] ?? `Draft ${selected.toUpperCase()}`,
                });
          return options.holdDraft ? wait('draft', () => draft) : draft;
        }
        case 'draft.write': {
          if (!options.saveDrafts && !options.manageSessions && !options.worktreeNavigation)
            return null;
          const prior = savedDrafts.get(request.sessionId);
          if (request.revision !== (prior?.revision ?? 1)) throw Error('draft_revision_conflict');
          const draft: NativeDraft = {
            id: request.sessionId,
            storeId: 'store',
            workspaceId:
              request.sessionId === 'new-conversation'
                ? 'new-conversation'
                : (request.workspaceId ??
                  (options.worktreeNavigation && request.sessionId === 'b' ? 'worktree' : 'w')),
            rootSessionId: request.sessionId,
            revision: request.revision + 1,
            content: request.content,
            browserAnnotations: request.browserAnnotations,
            annotationImageOffset: request.annotationImageOffset,
            outputFiles: request.outputFiles,
          };
          savedDrafts.set(request.sessionId, draft);
          return draft;
        }
        case 'messages': {
          if (withdrawn) throw Error('native_view_unavailable');
          const id = selected;
          return wait('history', () => ({
            messages: [
              {
                id: `u-${id}`,
                sessionId: id,
                runId: `run-${id}`,
                role: 'user',
                status: 'complete',
                seq: '1',
                content: `Question ${id}`,
              },
              {
                id: `m-${id}`,
                sessionId: id,
                runId: `run-${id}`,
                role: 'assistant',
                status: 'complete',
                seq: '2',
                content: [
                  `Reply ${id}`,
                  ...Array.from(
                    { length: options.replyParagraphs ?? 0 },
                    (_, index) => `第${index + 1}段历史正文，供实际滚动与阅读位置回归使用。`,
                  ),
                ].join('\n\n'),
                sourceIds: [`model-${id}`],
              },
            ],
            nextAfterSeq: null,
            highWaterSeq: request.upperSeq!,
          }));
        }
        case 'conversation.branch':
          return {
            kind: 'conversation.branch',
            storeId: 'store',
            workspaceId: request.workspaceId,
            repository: false,
            branches: [],
            label: '本地目录',
          };
        case 'conversation.models.read':
        case 'input.models.read': {
          const id = selected;
          return wait('models', () => {
            if (options.modelErrors?.[id]) throw Error(options.modelErrors[id]);
            return {
              kind: 'settings.models',
              storeId: 'store',
              scope: 'user',
              observationId: view,
              canWrite: false,
              errors: [],

              ...(request.method === 'input.models.read'
                ? {
                    selectedModelId: options.unselectedModel
                      ? undefined
                      : `model-${options.sameModel ? 'a' : id}`,
                  }
                : {}),
              models: ['a', 'b'].map((model) => ({
                id: `model-${model}`,
                provider: 'compatible',
                ...(protocol ? { protocol } : {}),
                model: options.modelNames?.[model] ?? `Model ${model.toUpperCase()}`,
                configured: true,
                enabled: true,
                diagnostics: [],
                reasoningEffort: options.modelEfforts?.[model] ?? 'medium',
                reasoningEffortChoices: ['low', 'medium', 'high'],
              })),
            };
          });
        }
        case 'fileTargets.list':
        case 'fileChanges.list':
          return {
            kind: request.method === 'fileTargets.list' ? 'fileTargets.page' : 'fileChanges.page',
            readId: request.readId,
            scope: scope(request),
            entries: [],
          };
        case 'toolMessages.list':
          return {
            kind: 'toolMessages.page',
            readId: request.readId,
            scope: scope(request),
            entries: [],
          };
        case 'toolMessages.runs':
          return {
            kind: 'toolMessages.runs',
            readId: request.readId,
            scope: scope(request),
            runs: [{ ...run(), status: 'running', finishedAt: null }],
          };
        case 'toolMessages.usage': {
          const id = selected;
          const result = {
            kind: 'toolMessages.usage',
            readId: request.readId,
            scope: scope(request),
            entries: (options.cacheMetrics === false ? [] : request.messageIds).map(
              (messageId) => ({
                messageId,
                executionId: `model-${id}`,
                originStoreId: 'store',
                cacheHitTokens: id === 'a' ? 70 : 30,
                cacheMissTokens: id === 'a' ? 30 : 70,
              }),
            ),
          } as const;
          return options.contextUsage ? wait('usage', () => result) : result;
        }
        case 'toolMessages.contextUsage': {
          if (!options.contextUsage) return null;
          const id = selected;
          const reading = scope(request);
          const contextSelectionId = session().contextSelectionId;
          return wait('context', () => ({
            kind: 'toolMessages.contextUsage',
            readId: request.readId,
            scope: reading,
            context: {
              modelId: `model-${id}`,
              contextSelectionId,
              totalInputTokens: id === 'a' ? 5700 : 12000,
              contextWindowTokens: 272000,
              breakdown: {
                mcpTools: 100,
                systemTools: 2200,
                systemPrompt: 1900,
                skills: 700,
                projectFiles: 300,
                messages: id === 'a' ? 500 : 6800,
                other: 0,
                mcpToolCount: 1,
                mcpToolNames: ['fixture-tool'],
                projectFileCount: 1,
                projectFileNames: ['AGENTS.md'],
              },
            },
          }));
        }
        case 'background.open': {
          const entries = (options.shellDetails ? [base, ordinary] : [base]).map((item) => ({
            ...item,
            session: session(),
            rootSession: session(),
            run: run(),
            execution: {
              ...item.execution,
              id: item === base ? `shell-${selected}` : `ordinary-${selected}`,
              sessionId: selected,
              rootSessionId: selected,
              status:
                item !== base
                  ? item.execution.status
                  : completedShells.has(selected)
                    ? ('succeeded' as const)
                    : startingShell
                      ? ('dispatching' as const)
                      : item.execution.status,
            },
          }));
          return {
            kind: 'background.page',
            viewGeneration: 1,
            viewSelection: view,
            rootSessionId: selected,
            storeId: 'store',
            readId: request.readId,
            observationId: revision,
            startIndex: 0,
            nextIndex: entries.length,
            total: entries.length,
            complete: true,
            entries,
          };
        }
        case 'background.shellCommand': {
          if (!options.shellDetails) return null;
          if (
            request.surface !== 'environment' ||
            request.executionId !== `shell-${selected}` ||
            request.observationId !== revision
          )
            throw Error('background_observation_changed');
          const command = shellCommand(selected);
          return wait('shell-command', () => ({
            kind: 'background.shellCommand',
            observationId: request.observationId,
            executionId: request.executionId,
            command,
          }));
        }
        case 'background.output.open': {
          if (!options.shellDetails) return null;
          if (
            request.surface !== 'environment' ||
            request.executionId !== `shell-${selected}` ||
            request.observationId !== revision
          )
            throw Error('background_observation_changed');
          const id = selected;
          const output: {
            stream: 'stdout' | 'stderr';
            content: string;
            droppedBytes?: string;
          }[] = [
            { stream: 'stdout', content: '\u001b[3' },
            { stream: 'stdout', content: `2mShell ${id} \u001b[0m` },
            { stream: 'stderr', content: '\u001b[43m初始输出\u001b[49m\n' },
            { stream: 'stderr', content: `\u001b[1;31mShell ${id} 诊断输出\u001b[0m\n` },
            {
              stream: 'stdout',
              content: 'Listening on \u001b[34mhttp://127.0.0.1:4173\u001b[0m\n',
            },
          ];
          if (shellOutputExpanded) {
            output.push({ stream: 'stdout', content: '', droppedBytes: '26' });
            for (let line = 1; line <= 40; line++)
              output.push({
                stream: 'stdout',
                content: `Shell ${id} 追加输出 ${line}\n${line === 1 ? `${'UnbrokenOutput'.repeat(30)}\n` : ''}`,
              });
          }
          if (completedShells.has(id))
            output.push({ stream: 'stdout', content: `Shell ${id} 结束输出\n` });
          const upperSeq = String(output.length);
          const unchanged = request.knownUpperSeq === upperSeq;
          const result = {
            kind: 'jobOutput.page' as const,
            readId: request.readId,
            scope: {
              ...scope(request),
              viewSelection: request.observationId,
              originStoreId: 'store',
              executionId: request.executionId,
            },
            afterSeq: unchanged ? upperSeq : '0',
            upperSeq,
            nextAfterSeq: upperSeq,
            complete: true,
            page: {
              highWaterSeq: upperSeq,
              items: unchanged
                ? []
                : output.map((item, index) => ({
                    executionId: request.executionId,
                    seq: String(index + 1),
                    throughSeq: String(index + 1),
                    stream: item.stream,
                    content: item.content,
                    droppedBytes: item.droppedBytes ?? '0',
                  })),
            },
          };
          return wait('shell-output', () => {
            if (shellOutputFailed) throw Error('fixture_output_failed');
            return result;
          });
        }
        default:
          return null;
      }
    },
  };
  return {
    bridge,
    requests,
    hold() {
      held = true;
    },
    pending: (phase: string) => pending.get(phase)?.length ?? 0,
    release(phase: string) {
      for (const resolve of pending.get(phase) ?? []) resolve();
      pending.delete(phase);
    },
    resume() {
      held = false;
      for (const [phase, queue] of pending) {
        if (phase === 'shell-command' && shellCommandHeld) continue;
        for (const resolve of queue) resolve();
        pending.delete(phase);
      }
    },
    holdShellCommand(value: boolean) {
      shellCommandHeld = value;
      if (!value && !held) {
        for (const resolve of pending.get('shell-command') ?? []) resolve();
        pending.delete('shell-command');
      }
    },
    loseNextSessionReceipt() {
      unknownSessionMutation = true;
    },
    rejectNextSidebarWrite() {
      sidebarWriteFailed = true;
    },
    deleteSessionFromService(sessionId: string) {
      const row = sessions.find(({ id }) => id === sessionId);
      const visible = directory().sessions.find(({ id }) => id === sessionId);
      if (!row || !visible) throw Error('missing fixture session');
      row.deletedAt = 1;
      retireSelection(sessionId, visible.workspaceId);
      send();
    },
    restoreConnection() {
      withdrawn = false;
      revision++;
      send();
    },
    withdraw() {
      withdrawn = true;
      revision++;
      send();
    },
    publish() {
      revision++;
      send();
    },
    notifyTreeRemoval(commandId: string) {
      for (const listener of listeners)
        listener({
          kind: 'settings.storage.removing',
          generation: 1,
          expectedStoreId: 'store',
          commandId,
        });
    },
    notifyPermissions() {
      send();
    },
    publishMessages(sessionId: string, cursor: string, historyEpoch: number) {
      if (sessionId !== selected || !hasSelection || selecting || withdrawn || failed) return;
      for (const listener of listeners)
        listener({
          kind: 'messages.changed',
          generation: 1,
          storeId: 'store',
          sessionId,
          viewSelection: view,
          historyEpoch,
          cursor,
        });
    },
    startShell() {
      startingShell = false;
      revision++;
      send();
    },
    completeShell() {
      completedShells.add(selected);
      revision++;
      send();
    },
    failShellOutput(value: boolean) {
      shellOutputFailed = value;
    },
    expandShellOutput() {
      shellOutputExpanded = true;
    },
    setActive(value: boolean) {
      options.active = value;
      revision++;
      send();
    },
    registerSession(id: string) {
      if (sessions.some((session) => session.id === id)) return;
      sessions.push({
        ...sessions[0]!,
        id,
        rootSessionId: id,
        title: 'First Session',
        nextSeq: '1',
      });
      turns.set(id, { id: `run-${id}`, status: 'running', isActive: false });
      revision++;
    },
    setTurn(
      sessionId: string,
      status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted',
      id = `run-${sessionId}`,
      sortAt?: number,
    ) {
      turns.set(sessionId, { id, status, isActive: status === 'running', sortAt });
      revision++;
      send();
    },
    createdWorktree(sessionId: string) {
      createdWorktrees.add(sessionId);
      revision++;
      send();
    },
    setPendingInteractions(sessionId: string, count: number) {
      pendingInteractions.set(sessionId, count);
      revision++;
      send();
    },
    setQuestion(visible: boolean) {
      questionSession = visible ? selected : undefined;
      revision++;
      send();
    },
    refresh(value: boolean) {
      refreshing = value;
      revision++;
      send();
    },
    fail(value: boolean) {
      failed = value;
      refreshing = false;
      revision++;
      send();
    },
    modelFailure(sessionId: string, code?: string) {
      options.modelErrors ??= {};
      if (code) options.modelErrors[sessionId] = code;
      else delete options.modelErrors[sessionId];
    },
    failReceipt(value: boolean) {
      receiptFailure = value;
      revision++;
      send();
    },
    navigationSource(value: boolean) {
      navigationSource = value;
    },
    unavailableWorkspace(sessionId: string, value: boolean) {
      if (value) unavailableWorkspaces.add(sessionId);
      else unavailableWorkspaces.delete(sessionId);
      revision++;
      send();
    },
    holdNavigationDirectory() {
      heldDirectory = true;
    },
    navigationDirectoryHeld: () => !!releaseDirectory,
    releaseNavigationDirectory() {
      releaseDirectory?.();
      releaseDirectory = undefined;
    },
  };
}

function pendingQuestion(sessionId: string): NativeSelection['interactions'][number] {
  return {
    id: 'async-question',
    originStoreId: 'store',
    sessionId,
    presentationSessionId: sessionId,
    ancestry: [sessionId],
    runId: `run-${sessionId}`,
    executionId: 'question-tool',
    attempt: 1,
    kind: 'question',
    definitionId: 'ask_user',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'information-async-question-2',
    requiredRefs: [],
    request: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['q1'],
            properties: {
              q1: { title: '汇报对象', type: 'string', enum: ['个人', '团队'] },
            },
          },
          { const: null, title: '取消回答' },
        ],
      },
    },
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
}
