import { expect } from 'bun:test';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { Execution, Interaction, Message, Run, Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeDirectory,
  NativeDraft,
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeRequest,
  NativeState,
  NativeWorkspaceRemoval,
} from '../../../src/native-bridge';
import { installImagePreviewWorker } from '../../image-preview-worker.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  setPromptText,
} from '../../native-page-dom.fixture';

const bootstrap = new JSDOM('<!doctype html><div></div>', { pretendToBeVisual: true });
const originals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
export const { NativeDesktop } = await import('../../../src/native');
export const { joinPromptReferences } = await import('@kite-ai/ui/desktop');
Object.assign(globalThis, originals);
bootstrap.window.close();

export function chatRunConfiguration(modelId = 'model') {
  return {
    modelId,
    snapshot: JSON.parse(
      JSON.stringify(
        createConfigurationSnapshot({
          modelId,
          tools: [],
          models: [
            {
              id: modelId,
              provider: 'compatible',
              model: modelId === 'model' ? 'Model' : modelId,
              protocol: 'chat-completions',
              baseURL: 'http://127.0.0.1/v1',
            },
          ],
        }),
      ),
    ),
  };
}

export function fixture(
  withPermissions = false,
  trusted = true,
  initialMode: 'accept_edits' | 'auto' | 'full' = 'accept_edits',
  options: {
    withoutSelection?: boolean;
    originalUpdatedAt?: number;
    messages?: Message[];
    workspaceIds?: readonly ('w' | 'empty')[];
    holdDirectory?: boolean;
    firstHumanInput?: boolean;
    deferFirstRun?: boolean;
    provisionalFirst?: boolean;
    runs?: Run[];
    storeId?: string;
    contextSelectionId?: string;
    unselectedModel?: boolean;
    workspaceUnavailable?: boolean | string;
    interactions?: Interaction[];
    executions?: Execution[];
    canReadContext?: boolean;
    projectless?: boolean;
  } = {},
) {
  const fixtureStoreId = options.storeId ?? 'store';
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restore = prepareDesktopDom(dom);
  // JSDOM 29's deprecated clip numeric parser can throw on Radix's valid zero
  // rectangle after earlier DOM fixtures. An unset variable's identical fallback
  // preserves the CSS while the original setter handles it without numeric parsing.
  const stylePrototype = Object.getPrototypeOf(dom.window.document.createElement('div').style);
  const clip = Object.getOwnPropertyDescriptor(stylePrototype, 'clip')!;
  Object.defineProperty(stylePrototype, 'clip', {
    ...clip,
    set(value: string) {
      clip.set!.call(
        this,
        value === 'rect(0, 0, 0, 0)'
          ? 'var(--native-test-clip-zero, rect(0px, 0px, 0px, 0px))'
          : value,
      );
    },
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const restoreWorker = installImagePreviewWorker();
  const host = dom.window.document;
  let root = createRoot(host.getElementById('root')!);
  let draftFlush: (() => Promise<void>) | undefined;
  let draftFlushState: ((active: boolean) => void) | undefined;
  const calls: NativeRequest[] = [],
    messages: Message[] = [...(options.messages ?? [])],
    runs: Run[] = [...(options.runs ?? [])],
    drafts = new Map<string, string>([
      ['a', 'saved A'],
      ['b', 'saved B'],
    ]);
  const projectlessWorkspaces = new Map<string, { id: string; name: string; rootUri: string }>();
  const session = (id: string): Session => ({
    id,
    workspaceId: projectlessWorkspaces.get(id)?.id ?? 'w',
    rootSessionId: id,
    parentSessionId: null,
    title: id === 'a' ? 'Original A' : id === 'b' ? 'Other B' : '新对话',
    nextSeq: messages.filter((message) => message.sessionId === id).at(-1)?.seq ?? '0',
    deletedAt: null,
    controlRevision: '0',
    contextSelectionId: options.contextSelectionId ?? 'context',
  });
  const sessions = [session('a'), session('b')];
  if (options.originalUpdatedAt !== undefined)
    Object.assign(sessions[0]!, {
      activity: {
        updatedAt: options.originalUpdatedAt,
        run: {
          id: 'original',
          status: 'running',
          isActive: true,
          sortAt: options.originalUpdatedAt,
        },
        queued: false,
        pendingInteractions: 0,
      },
    });
  const modes = new Map<string, 'accept_edits' | 'auto' | 'full'>([
    ['a', initialMode],
    ['b', 'auto'],
  ]);
  const modeRevisions = new Map<string, number>();
  const registeredWorkspaces = [
    { id: 'w', name: 'Workspace', rootUri: 'file:///workspace' },
    { id: 'empty', name: 'Ordinary directory', rootUri: 'file:///ordinary' },
  ];
  let workspaceIds = options.workspaceIds ?? ['w', 'empty'];
  const directoryFacts = () => ({
    storeId: fixtureStoreId,
    sessions: [...sessions],
    canStartProjectless: options.projectless,
    workspaces: [
      ...workspaceIds.map((id) => ({
        ...registeredWorkspaces.find((workspace) => workspace.id === id)!,
        ...(id === 'w' && options.workspaceUnavailable ? { rootUnavailable: true } : {}),
      })),
      ...new Map(
        [...projectlessWorkspaces.values()].map((workspace) => [workspace.id, workspace]),
      ).values(),
    ],
  });
  let publishDirectory = false,
    holdDirectory = options.holdDirectory,
    releaseDirectory: (() => void) | undefined,
    holdBranch = false,
    releaseBranch: (() => void) | undefined;
  let rejectBranch = false;
  let selectionPresent = !options.withoutSelection;
  let selected = 'a',
    release: ((value: NativeConversationResult) => void) | undefined;
  let rejectNext = false;
  let trustDescription = '只读关联目录 /host/reference';
  let trustRelease: (() => void) | undefined;
  let holdTrust = false;
  let unknownTrust = false;
  let holdSelection = false,
    holdHistory = false;
  let releaseSelection: (() => void) | undefined, releaseHistory: (() => void) | undefined;
  let heldSelectionSession: string | undefined;
  let holdModels = false,
    releaseModels: (() => void) | undefined;
  const permissionSubmissions: NativeState['permissionSubmissions'][number][] = [];
  let workspaceRemovalSubmissions: NativeWorkspaceRemoval[] = [];
  let workspaceRemovalUnavailable = false;
  let releaseWorkspaceRemoval: ((result: NativeWorkspaceRemoval) => void) | undefined;
  let removedSelection: NativeState['removedSelection'];
  function removeFromDirectory(workspaceId: string) {
    if (
      selectionPresent &&
      sessions.some((s) => s.id === selected && s.workspaceId === workspaceId)
    ) {
      selectionPresent = false;
      removedSelection = { storeId: fixtureStoreId, workspaceId, sessionId: selected };
    }
    workspaceIds = workspaceIds.filter((id) => id !== workspaceId);
    sessions.splice(0, sessions.length, ...sessions.filter((s) => s.workspaceId !== workspaceId));
    publishDirectory = true;
  }
  let viewGeneration = 1;
  let connectionGeneration = 1;
  const creationSubmissions: NativeState['creationSubmissions'][number][] = [];
  let modelSettingsSubmissions: NativeModelSettingsSubmission[] = [];
  let additionalModels: NativeModelSettingsFacts['models'] = [];
  const firstInputObservations: NativeState['inputSubmissions'][number][] = [];
  const unavailableWorkspace = () =>
    options.workspaceUnavailable === true || options.workspaceUnavailable === selected;
  const state = (): NativeState => ({
    generation: connectionGeneration,
    creationSubmissions,
    inputSubmissions: firstInputObservations.slice(),
    permissionSubmissions,
    interactionSubmissions: [],
    workspaceRemovalSubmissions,
    modelSettingsSubmissions,
    workspaceRemovalUnavailable,
    removedSelection,
    ...(publishDirectory ? { directory: directoryFacts() } : {}),
    selection: selectionPresent
      ? {
          storeId: fixtureStoreId,
          canReadModelOutput: false,
          ...(options.canReadContext ? { canReadContext: true } : {}),
          viewGeneration,
          viewSelection: 1,
          session: sessions.find((session) => session.id === selected)!,
          runs: runs.filter((run) => run.sessionId === selected),
          executions: options.executions ?? [],
          interactions: options.interactions ?? [],
          interactionsAfterId: null,
          ...(unavailableWorkspace() ? { workspaceUnavailable: true } : {}),
          ...(withPermissions && unavailableWorkspace()
            ? {
                permissionModeFacts: {
                  observationId: selected === 'a' ? 1 : 2,
                  mode: {
                    storeId: fixtureStoreId,
                    sessionId: selected,
                    scopeSessionId: selected,
                    mode: modes.get(selected) ?? 'auto',
                    revision: String(modeRevisions.get(selected) ?? 0),
                    defaultMode: 'auto' as const,
                    defaultRevision: '0',
                  },
                },
              }
            : {}),
          ...(withPermissions && !unavailableWorkspace()
            ? {
                permissions: {
                  observationId: selected === 'a' ? 1 : 2,
                  mode: {
                    storeId: fixtureStoreId,
                    sessionId: selected,
                    scopeSessionId: selected,
                    mode: modes.get(selected) ?? 'auto',
                    revision: String(modeRevisions.get(selected) ?? 0),
                    defaultMode: 'auto' as const,
                    defaultRevision: '0',
                  },
                  trust: {
                    storeId: fixtureStoreId,
                    workspaceId: 'w',
                    status: trusted ? ('trusted' as const) : ('untrusted' as const),
                    trusted,
                    revision: '0',
                    canonicalIdentity: 'a'.repeat(64),
                    externalReadScopeDigest: 'b'.repeat(64),
                    readScopes: [
                      { kind: 'workspace' as const, description: 'Workspace' },
                      { kind: 'external_read', description: trustDescription },
                    ],
                  },
                },
              }
            : {}),
        }
      : undefined,
  });
  let watcher: Parameters<NativeBridge['watch']>[0] | undefined;
  const draftRevisions = new Map<string, number>();
  const bridge: NativeBridge = {
    registerDraftFlush(listener, onStateChange) {
      draftFlush = listener;
      draftFlushState = onStateChange;
      return () => {
        onStateChange?.(false);
        if (draftFlush === listener) {
          draftFlush = undefined;
          draftFlushState = undefined;
        }
      };
    },
    watch: (listener) => {
      watcher = listener;
      return () => {
        watcher = undefined;
      };
    },
    async request(input) {
      calls.push(input);
      if (input.method === 'attach' || input.method === 'state')
        return input.method === 'state' && releaseSelection && heldSelectionSession === selected
          ? { ...state(), selection: undefined }
          : state();
      if (input.method === 'directory') {
        const result = directoryFacts();
        if (holdDirectory) {
          holdDirectory = false;
          await new Promise<void>((resolve) => {
            releaseDirectory = resolve;
          });
        }
        return result;
      }
      if (input.method === 'workspace.remove') {
        workspaceRemovalSubmissions = [
          {
            kind: 'workspace.removal',
            storeId: fixtureStoreId,
            workspaceId: input.workspaceId,
            label: 'Workspace',
            commandId: 'remove-workspace',
            phase: 'submitting',
          },
        ];
        watcher?.({ kind: 'changed', generation: 1 });
        return new Promise<NativeWorkspaceRemoval>((resolve) => {
          releaseWorkspaceRemoval = resolve;
        });
      }
      if (input.method === 'workspace.removal.lookup') {
        const result: NativeWorkspaceRemoval = {
          ...workspaceRemovalSubmissions[0]!,
          phase: 'applied',
        };
        workspaceRemovalSubmissions = [result];
        removeFromDirectory(result.workspaceId);
        return result;
      }
      if (input.method === 'select') {
        removedSelection = undefined;
        selectionPresent = true;
        selected = input.sessionId;
        const result = state();
        if (holdSelection) {
          holdSelection = false;
          heldSelectionSession = input.sessionId;
          await new Promise<void>((resolve) => {
            releaseSelection = () => {
              releaseSelection = undefined;
              heldSelectionSession = undefined;
              resolve();
            };
          });
        }
        return result;
      }
      if (input.method === 'permission.trust') {
        expect(input.trusted).toBe(true);
        expect(input.observationId).toBe(selected === 'a' ? 1 : 2);
        if (holdTrust)
          await new Promise<void>((resolve) => {
            trustRelease = resolve;
          });
        if (unknownTrust) {
          permissionSubmissions.push({
            sessionId: selected,
            rootSessionId: selected,
            workspaceId: 'w',
            kind: 'workspace.trust',
            phase: 'unknown',
            intent: {
              expectedStoreId: fixtureStoreId,
              commandId: 'original-trust',
              canonicalIdentity: 'a'.repeat(64),
              externalReadScopeDigest: 'b'.repeat(64),
              trusted: true,
              ifRevision: '0',
            },
          });
          return {
            commandId: 'original-trust',
            state: 'outcome_unknown',
            kind: 'workspace.trust',
            receipt: { status: 'outcome_unknown' },
          };
        }
        trusted = true;
        return {
          commandId: 'trust-command',
          state: 'applied',
          kind: 'workspace.trust',
          receipt: {
            status: 'applied',
            trusted: true,
            revision: '1',
            canonicalIdentity: 'a'.repeat(64),
            externalReadScopeDigest: 'b'.repeat(64),
          },
        };
      }
      if (input.method === 'permission.mode') {
        expect(input.observationId).toBe(selected === 'a' ? 1 : 2);
        expect(input.makeDefault).toBe(false);
        modes.set(selected, input.mode as 'accept_edits' | 'auto' | 'full');
        const revision = (modeRevisions.get(selected) ?? 0) + 1;
        modeRevisions.set(selected, revision);
        return {
          commandId: `mode-${calls.length}`,
          kind: 'permission.mode',
          state: 'applied',
          receipt: {
            status: 'applied',
            mode: input.mode,
            makeDefault: false,
            revision: String(revision),
            defaultRevision: '0',
          },
        };
      }
      if (input.method === 'messages') {
        if (holdHistory) {
          holdHistory = false;
          await new Promise<void>((resolve) => {
            releaseHistory = resolve;
          });
        }
        return {
          messages: messages.filter((message) => message.sessionId === input.sessionId),
          nextAfterSeq: null,
          highWaterSeq: sessions.find((session) => session.id === input.sessionId)?.nextSeq ?? '0',
        };
      }
      if (input.method === 'draft.read' || input.method === 'draft.write') {
        const key = input.sessionId;
        if (input.method === 'draft.write') {
          const previous = draftRevisions.get(key) ?? 1;
          if (input.revision !== previous) throw Error('draft_revision_conflict');
          drafts.set(key, input.content);
          draftRevisions.set(key, previous + 1);
        }
        return {
          id: key,
          storeId: fixtureStoreId,
          workspaceId: input.sessionId === 'new-conversation' ? 'new-conversation' : 'w',
          rootSessionId: input.sessionId,
          revision: draftRevisions.get(key) ?? 1,
          content: drafts.get(key) ?? '',
        };
      }
      if (input.method === 'conversation.branch') {
        const result = {
          kind: 'conversation.branch' as const,
          storeId: fixtureStoreId,
          workspaceId: input.workspaceId,
          repository: input.workspaceId === 'w',
          hasHead: input.workspaceId === 'w',
          current: input.workspaceId === 'w' ? 'main' : undefined,
          branches: input.workspaceId === 'w' ? ['main', 'dev'] : [],
          label: input.workspaceId === 'w' ? 'main' : '本地目录',
        };
        if (holdBranch) {
          holdBranch = false;
          await new Promise<void>((resolve) => {
            releaseBranch = resolve;
          });
        }
        if (rejectBranch) {
          rejectBranch = false;
          throw Error('workspace_observation_unavailable');
        }
        return result;
      }
      if (
        input.method === 'conversation.models.read' ||
        input.method === 'input.models.read' ||
        input.method === 'settings.models.read'
      ) {
        if (holdModels) {
          holdModels = false;
          await new Promise<void>((resolve) => {
            releaseModels = () => {
              releaseModels = undefined;
              resolve();
            };
          });
        }
        return {
          kind: 'settings.models',
          observationId: 1,
          scope: input.method === 'settings.models.read' ? input.scope : 'user',
          storeId: fixtureStoreId,
          canWrite: false,
          errors: [],
          defaultModelId: 'model',
          ...(input.method === 'input.models.read' && !options.unselectedModel
            ? { selectedModelId: 'model' }
            : {}),
          models: [
            {
              id: 'model',
              provider: 'compatible',
              model: 'Model',
              enabled: true,
              configured: true,
              diagnostics: [],
              reasoningEffortChoices: [],
            },
            ...additionalModels,
          ],
        };
      }
      if (input.method === 'settings.providers.read')
        return {
          kind: 'settings.providers',
          observationId: 1,
          storeId: fixtureStoreId,
          canWrite: true,
          errors: [],
          providers: [
            {
              id: 'openai',
              label: 'OpenAI',
              defaultBaseURL: 'https://api.openai.com/v1',
              requiresCredential: true,
              connections: [],
            },
          ],
        };
      if (input.method === 'conversation.send') {
        if (options.projectless && input.creation.workspaceId.startsWith('projectless-')) {
          projectlessWorkspaces.set(input.creation.sessionId, {
            id: input.creation.workspaceId,
            name: '不关联项目',
            rootUri: 'file:///managed/projectless/shared',
          });
          publishDirectory = true;
        }
        drafts.set(input.creation.sessionId, input.intent.content);
        if (rejectNext) {
          rejectNext = false;
          throw Error('fixture_response_loss');
        }
        return await new Promise<NativeConversationResult>((resolve) => {
          release = resolve;
        });
      }
      if (input.method === 'conversation.lookup') {
        const send = calls.find(
          (call) =>
            call.method === 'conversation.send' && call.intent.commandId === input.commandId,
        ) as Extract<NativeRequest, { method: 'conversation.send' }>;
        if (!sessions.some((item) => item.id === send.creation.sessionId))
          sessions.push(session(send.creation.sessionId));
        return {
          kind: 'conversation',
          commandId: input.commandId,
          phase: 'failed',
          stage: 'create',
          creation: { input: send.creation, phase: 'created' },
          code: 'conversation_continue_explicit',
        };
      }
      return null;
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge, configurable: true });
  const find = (name: string) =>
    [...host.querySelectorAll<HTMLElement>('button,[role="menuitemradio"],[role="menuitem"]')].find(
      (item) => item.textContent === name || item.getAttribute('aria-label') === name,
    );
  const click = async (name: string) =>
    act(async () => {
      const button = find(name);
      expect(button).toBeDefined();
      button!.click();
      if (button!.classList.contains('session-row')) await nextDesktopPresentation(dom);
    });
  const edit = async (value: string, label = '新对话草稿') =>
    act(async () => {
      const input = host.querySelector<HTMLElement>(`[role="textbox"][aria-label="${label}"]`)!;
      expect(input).not.toBeNull();
      await setPromptText(input, value);
    });
  const input = (label = '新对话草稿') =>
    host.querySelector<HTMLElement>(`[role="textbox"][aria-label="${label}"]`);
  return {
    dom,
    get root() {
      return root;
    },
    host,
    drafts,
    draftRevision: (sessionId: string) => draftRevisions.get(sessionId) ?? 1,
    setDraftFacts: (sessionId: string, content: string, revision: number) => {
      drafts.set(sessionId, content);
      draftRevisions.set(sessionId, revision);
    },
    flushDrafts: () => draftFlush!(),
    draftFlushState: (active: boolean) => draftFlushState?.(active),
    remount: async () => {
      await act(async () => root.unmount());
      root = createRoot(host.getElementById('root')!);
      await act(async () => root.render(<NativeDesktop />));
    },
    calls,
    publishModelSettings: async (
      next: NativeModelSettingsSubmission[],
      models: NativeModelSettingsFacts['models'],
    ) => {
      modelSettingsSubmissions = next;
      additionalModels = models;
      await act(async () => watcher?.({ kind: 'changed', generation: connectionGeneration }));
    },
    publishWorkspaceRemovals: async (next: NativeWorkspaceRemoval[], unavailable = false) => {
      workspaceRemovalSubmissions = next;
      workspaceRemovalUnavailable = unavailable;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    publishWorkspaceRemoved: async () => {
      removeFromDirectory(workspaceRemovalSubmissions[0]!.workspaceId);
      await act(async () => watcher?.({ kind: 'changed', generation: connectionGeneration }));
    },
    finishWorkspaceRemoval: async (phase: NativeWorkspaceRemoval['phase'], error?: string) => {
      const result: NativeWorkspaceRemoval = { ...workspaceRemovalSubmissions[0]!, phase, error };
      workspaceRemovalSubmissions = [result];
      await act(async () => releaseWorkspaceRemoval?.(result));
    },
    until: async (ready: () => boolean) => {
      for (let i = 0; i < 1500 && !ready(); i++)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 1));
        });
      expect(ready()).toBe(true);
    },
    click,
    chooseModel: async () => {
      await act(async () => nextDesktopPresentation(dom));
      await act(async () => {
        const trigger = host.querySelector<HTMLButtonElement>('[data-model-trigger]')!;
        expect(trigger.disabled).toBe(false);
        trigger.click();
      });
      await act(async () => {
        const choice = host.querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]');
        choice?.click();
      });
      await act(async () => {
        const model = host.querySelector<HTMLElement>('[aria-label="选择模型 model"]');
        expect(model).not.toBeNull();
        model!.click();
      });
      expect(host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toMatch(
        /^模型：Model(?:，|$)/,
      );
      await act(async () =>
        host
          .querySelector('[aria-label="模型与思考程度"]')
          ?.dispatchEvent(
            new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          ),
      );
      expect(host.querySelector('[aria-label="模型与思考程度"]')).toBeNull();
      expect(host.querySelector('[role="dialog"][aria-label="模型"]')).toBeNull();
    },
    edit,
    input,
    releaseDirectory: () => act(async () => releaseDirectory?.()),
    setWorkspaceOrder: (ids: readonly ('w' | 'empty')[]) => {
      workspaceIds = ids;
      publishDirectory = true;
    },
    holdBranch: () => {
      holdBranch = true;
    },
    rejectBranch: () => {
      rejectBranch = true;
    },
    releaseBranch: () => act(async () => releaseBranch?.()),
    holdModels: () => {
      holdModels = true;
    },
    modelsHeld: () => !!releaseModels,
    refreshWhileSelecting: () => act(async () => watcher?.({ kind: 'changed', generation: 1 })),
    releaseModels: () => act(async () => releaseModels?.()),
    selected: () => selected,
    async observeFirstRejection(send: Extract<NativeRequest, { method: 'conversation.send' }>) {
      firstInputObservations.push({
        intent: send.intent,
        sessionId: send.creation.sessionId,
        phase: 'rejected',
        error: 'credential_unavailable',
        command: {
          id: send.intent.commandId,
          kind: send.intent.kind,
          originStoreId: send.intent.expectedStoreId,
          sessionId: send.creation.sessionId,
          status: 'rejected',
          cancelRequestedAt: null,
          receipt: null,
        },
      });
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    publishFirstCreation: async (confirmed = false, publishProvisional = false, title?: string) => {
      const send = [...calls]
        .reverse()
        .find((call) => call.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      if (
        (!options.provisionalFirst || publishProvisional) &&
        !sessions.some((item) => item.id === send.creation.sessionId)
      ) {
        const created = session(send.creation.sessionId);
        sessions.push(title === undefined ? created : { ...created, title });
      }
      if (confirmed)
        creationSubmissions.push({
          input: options.provisionalFirst
            ? { ...send.creation, firstInputCommandId: send.intent.commandId }
            : send.creation,
          phase: 'created',
        });
      publishDirectory = true;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
      return send;
    },
    publishTime: async (sessionId: string, updatedAt: number, runId?: string, active = false) => {
      const index = sessions.findIndex((session) => session.id === sessionId);
      const run = runId
        ? {
            id: runId,
            status: active ? 'running' : 'completed',
            isActive: active,
            sortAt: updatedAt,
          }
        : null;
      const activity = { updatedAt, run, queued: false, pendingInteractions: 0 };
      sessions[index] = Object.assign({}, sessions[index]!, { activity });
      publishDirectory = true;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    publishTitle: async (sessionId: string, title: string) => {
      const index = sessions.findIndex((session) => session.id === sessionId);
      sessions[index] = { ...sessions[index]!, title };
      publishDirectory = true;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    holdSelection: () => {
      holdSelection = true;
    },
    releaseSelection: () => act(async () => releaseSelection?.()),
    holdHistory: () => {
      holdHistory = true;
    },
    releaseHistory: () => act(async () => releaseHistory?.()),
    trustWorkspace: () => {
      trusted = true;
    },
    unknownTrust: () => {
      unknownTrust = true;
    },
    holdTrust: () => {
      holdTrust = true;
    },
    releaseTrust: async () => {
      await act(async () => trustRelease?.());
    },
    reconnect: async () => {
      connectionGeneration++;
      Object.defineProperty(dom.window, 'kiteNative', { value: { ...bridge }, configurable: true });
      await act(async () => root.render(<NativeDesktop />));
    },
    refreshFacts: async () => {
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    publishMessages: async (next: Message[], nextRuns: Run[]) => {
      messages.splice(0, messages.length, ...next);
      runs.splice(0, runs.length, ...nextRuns);
      for (const item of sessions)
        item.nextSeq =
          messages.filter((message) => message.sessionId === item.id).at(-1)?.seq ?? '0';
      viewGeneration++;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
    },
    snapshot: () => ({ messages: [...messages], runs: [...runs] }),
    lifecycle: (phase: 'active' | 'quitting') =>
      act(async () => watcher?.({ kind: 'lifecycle', phase })),
    changeTrustScope: (description: string) => {
      trustDescription = description;
    },
    loseNextResponse: () => {
      rejectNext = true;
    },
    async resolve(
      phase: 'failed' | 'unknown' | 'accepted',
      created = true,
      code?: string,
      applied = true,
      firstInputRetryToken?: string,
    ) {
      const send = [...calls]
        .reverse()
        .find((call) => call.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      if (
        created &&
        (!options.provisionalFirst || (phase === 'accepted' && applied)) &&
        !sessions.some((item) => item.id === send.creation.sessionId)
      )
        sessions.push(session(send.creation.sessionId));
      if (phase === 'accepted' && applied && !options.deferFirstRun) {
        const runId = `${options.firstHumanInput ? 'processing-run' : 'first-run'}-${send.intent.commandId}`;
        runs.push({
          id: runId,
          sessionId: send.creation.sessionId,
          originStoreId: fixtureStoreId,
          originCommandId: options.firstHumanInput
            ? `processing-${send.intent.commandId}`
            : send.intent.commandId,
          isActive: false,
          status: 'completed',
          configuration: chatRunConfiguration(),
          createdAt: 1,
          finishedAt: 2,
          reason: null,
        } as Run);
        const userMessage: Message = {
          id: `message-${send.intent.commandId}`,
          sessionId: send.creation.sessionId,
          runId,
          seq: '1',
          status: 'complete',
          role: 'user',
          content: send.intent.content,
          files: [
            ...(send.intent.files ?? []),
            ...(send.fileIds ?? []).map((id) => {
              const prepared = calls.find(
                (call) => call.method === 'input.files.begin' && call.id === id,
              );
              if (prepared?.method !== 'input.files.begin')
                throw Error('fixture_prepared_file_missing');
              return { name: prepared.name, uri: `file:///synthetic/${prepared.name}` };
            }),
          ],
          sourceIds: [
            options.firstHumanInput ? `processing-${send.intent.commandId}` : send.intent.commandId,
          ],
          ...(options.firstHumanInput
            ? {
                humanInput: {
                  inputCommandId: `raw-${send.intent.commandId}`,
                  publicCommandId: send.intent.commandId,
                },
              }
            : {}),
        };
        const staged = messages.findIndex(
          (message) =>
            message.id === userMessage.id &&
            message.sessionId === userMessage.sessionId &&
            message.role === 'user' &&
            message.originCommandId === send.intent.commandId &&
            message.runId === null,
        );
        if (staged >= 0)
          messages[staged] = { ...messages[staged], ...userMessage, seq: messages[staged]!.seq };
        else messages.push(userMessage);
        sessions.find((session) => session.id === send.creation.sessionId)!.nextSeq = messages
          .filter(({ sessionId }) => sessionId === send.creation.sessionId)
          .at(-1)!.seq;
      }
      await act(async () =>
        release?.({
          kind: 'conversation',
          commandId: send.intent.commandId,
          phase,
          stage: firstInputRetryToken ? 'permission' : created ? 'input' : 'create',
          creation: {
            input: options.provisionalFirst
              ? { ...send.creation, firstInputCommandId: send.intent.commandId }
              : send.creation,
            phase: created ? 'created' : 'unknown',
          },
          ...(options.provisionalFirst && phase === 'accepted'
            ? {
                input: {
                  intent: send.intent,
                  sessionId: send.creation.sessionId,
                  phase: applied ? 'applied' : 'accepted',
                  command: {
                    id: send.intent.commandId,
                    kind: send.intent.kind,
                    originStoreId: send.intent.expectedStoreId,
                    sessionId: send.creation.sessionId,
                    status: applied ? 'applied' : 'accepted',
                    cancelRequestedAt: null,
                    receipt: null,
                  },
                },
              }
            : {}),
          firstInputRetryToken,
          code: code ?? (phase === 'failed' ? 'input_rejected' : undefined),
        }),
      );
      return send;
    },
    async close() {
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      restore();
      restoreWorker();
      Object.defineProperty(stylePrototype, 'clip', clip);
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}

/** The bridge supplies persisted directory provenance only; Native owns navigation and draft retention. */
export function worktreeNavigationFixture(unavailableSession?: string, unselectedModel = false) {
  const f = fixture(true, true, 'auto', {
    workspaceUnavailable: unavailableSession,
    unselectedModel,
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request.bind(bridge);
  let directoryStore = 'store',
    sourceVisible = true,
    sourceCreated = true;
  let relation: { sessionId: string; workspaceId: string } | undefined = {
    sessionId: 'a',
    workspaceId: 'w',
  };
  let holdDirectory = false,
    releaseDirectory: (() => void) | undefined;
  const third: Session = {
    id: 'c',
    workspaceId: 'w',
    rootSessionId: 'c',
    parentSessionId: null,
    title: 'Third C',
    nextSeq: '0',
    deletedAt: null,
    controlRevision: '0',
    contextSelectionId: 'context',
  };
  const patchDirectory = (value: NativeDirectory): NativeDirectory => ({
    ...value,
    storeId: directoryStore,
    workspaces: [
      { id: 'w', name: 'Workspace', rootUri: 'file:///workspace' },
      { id: 'worktree', name: 'Worktree project', rootUri: 'file:///worktree' },
    ],
    sessions: [
      ...value.sessions
        .filter((session) => sourceVisible || session.id !== 'a')
        .map((session) =>
          session.id === 'b'
            ? {
                ...session,
                workspaceId: 'worktree',
                ...(relation ? { worktreeSource: relation } : {}),
              }
            : {
                ...session,
                ...(sourceCreated
                  ? {
                      activity: {
                        updatedAt: null,
                        run: null,
                        queued: false,
                        pendingInteractions: 0,
                        hasCreatedWorktree: true,
                      },
                    }
                  : {}),
              },
        ),
      third,
    ],
  });
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'submit')
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    if (unselectedModel && value && 'kind' in value && value.kind === 'settings.models')
      return { ...value, defaultModelId: null, selectedModelId: undefined, models: [] };
    if (input.method === 'directory') {
      const result = patchDirectory(value as NativeDirectory);
      if (holdDirectory) {
        holdDirectory = false;
        await new Promise<void>((resolve) => {
          releaseDirectory = resolve;
        });
      }
      return result;
    }
    if (input.method === 'draft.read' || input.method === 'draft.write')
      return { ...(value as NativeDraft), workspaceId: input.sessionId === 'b' ? 'worktree' : 'w' };
    if (value && 'generation' in value) {
      const state = value as NativeState;
      const selection = state.selection;
      const id = selection?.session?.id ?? f.selected();
      return {
        ...state,
        ...(state.directory ? { directory: patchDirectory(state.directory) } : {}),
        ...(selection
          ? {
              selection: {
                ...selection,
                session:
                  id === 'c'
                    ? third
                    : { ...selection.session, workspaceId: id === 'b' ? 'worktree' : 'w' },
                ...(selection.permissions
                  ? {
                      permissions: {
                        ...selection.permissions,
                        trust: {
                          ...selection.permissions.trust,
                          workspaceId: id === 'b' ? 'worktree' : 'w',
                        },
                      },
                    }
                  : {}),
              },
            }
          : {}),
      };
    }
    return value;
  };
  return {
    ...f,
    setSourceVisible: (value: boolean) => {
      sourceVisible = value;
    },
    setSourceCreated: (value: boolean) => {
      sourceCreated = value;
    },
    setRelation: (value: typeof relation) => {
      relation = value;
    },
    setDirectoryStore: (value: string) => {
      directoryStore = value;
    },
    holdNavigationDirectory: () => {
      holdDirectory = true;
    },
    directoryHeld: () => !!releaseDirectory,
    releaseNavigationDirectory: () =>
      act(async () => {
        releaseDirectory?.();
        releaseDirectory = undefined;
      }),
  };
}

export const worktreeBusinessMethods = new Set([
  'conversation.send',
  'submit',
  'caller.prepare',
  'caller.submit',
  'extensions.invoke',
  'workspace.remove',
  'permission.mode',
  'permission.trust',
  'fileRecovery.begin',
  'fileRecovery.continue',
  'input.queue.steer',
]);

export async function sendWorktreeExitInput(f: ReturnType<typeof worktreeNavigationFixture>) {
  const button = f.host.querySelector<HTMLButtonElement>('.composer [aria-label="返回来源会话"]');
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
}

export function savedPromptFixture(
  options: { unknown?: boolean; holdSubmit?: boolean; callerOnly?: boolean } = {},
) {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const saved = new Map<string, NativeDraft>(
    ['a', 'b'].map((id) => [
      id,
      {
        id,
        storeId: 'store',
        workspaceId: 'w',
        rootSessionId: id,
        revision: 1,
        content: id === 'a' ? 'saved A' : 'saved B',
      },
    ]),
  );
  let submission: NativeState['inputSubmissions'][number] | undefined;
  let caller: NativeCallerMetadata | undefined;
  let readOverride: ((value: NativeDraft) => Promise<NativeDraft> | NativeDraft) | undefined;
  let releaseSubmit: (() => void) | undefined;
  const consume = () => {
    if (!caller?.draft || !submission) return;
    const previous = saved.get(submission.sessionId)!;
    if (caller.draft.revision === String(previous.revision))
      saved.set(submission.sessionId, {
        ...previous,
        content: '',
        revision: previous.revision + 1,
        consumedFrom: {
          commandId: caller.request.commandId,
          revision: previous.revision,
        },
      });
  };
  bridge.request = async (input) => {
    if (input.method === 'draft.read') {
      f.calls.push(input);
      const value = { ...saved.get(input.sessionId)! };
      return readOverride ? readOverride(value) : value;
    }
    if (input.method === 'draft.write') {
      f.calls.push(input);
      const previous = saved.get(input.sessionId)!;
      if (input.revision !== previous.revision) throw Error('draft_revision_conflict');
      const value = { ...previous, content: input.content, revision: previous.revision + 1 };
      delete value.consumedFrom;
      saved.set(input.sessionId, value);
      return value;
    }
    if (input.method === 'submit') {
      f.calls.push(input);
      const previous = saved.get(input.sessionId)!;
      const proof =
        previous.content === input.intent.content
          ? { id: previous.id, revision: String(previous.revision), textDigest: '0'.repeat(64) }
          : undefined;
      submission = {
        sessionId: input.sessionId,
        intent: {
          kind: input.intent.kind,
          expectedStoreId: input.intent.expectedStoreId,
          commandId: input.intent.commandId,
        },
        phase: options.unknown ? 'unknown' : 'accepted',
      };
      caller = {
        scope: { storeId: 'store', workspaceId: 'w', sessionId: input.sessionId },
        subjectId: 'local-user',
        target: { kind: 'session', id: input.sessionId },
        bodyDigest: '0'.repeat(64),
        requestDigest: '0'.repeat(64),
        request: submission.intent,
        phase: options.unknown ? 'unknown' : 'accepted',
        draft: proof,
      };
      if (options.holdSubmit)
        await new Promise<void>((resolve) => {
          releaseSubmit = resolve;
        });
      if (!options.unknown) consume();
      return { ...submission, draft: proof };
    }
    const result = await request(input);
    if (!options.unknown || !result || !('generation' in result) || !submission || !caller)
      return result;
    return {
      ...result,
      inputSubmissions: options.callerOnly ? [] : [submission],
      callerSubmissions: [caller],
    };
  };
  return {
    ...f,
    saved,
    setReadOverride: (override?: typeof readOverride) => {
      readOverride = override;
    },
    releaseSubmit: () => act(async () => releaseSubmit?.()),
    confirm: async () => {
      submission = { ...submission!, phase: 'accepted' };
      caller = { ...caller!, phase: 'applied' };
      consume();
      await f.refreshFacts();
    },
    writes: () => f.calls.filter((input) => input.method === 'draft.write'),
  };
}
