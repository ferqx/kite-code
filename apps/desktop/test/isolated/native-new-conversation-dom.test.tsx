import { expect, test } from 'bun:test';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { Execution, Interaction, Message, Run, Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { markdownMarkup } from '../../../../packages/ui/test/markdown-dom.fixture';
import type { NativePendingAttachments } from '../../src/input-images-bridge';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeDirectory,
  NativeDraft,
  NativeModelSettingsFacts,
  NativeRequest,
  NativeResult,
  NativeState,
  NativeWorkspaceRemoval,
} from '../../src/native-bridge';
import type { NativeModelPreferenceBridge } from '../../src/native-model-preference-bridge';
import { desktopConversationMessages } from '../../src/native-presentation';
import { sharedProjectlessWorkspaceId } from '../../src/native-projectless';
import { insertWorktreePreparation } from '../../src/native-worktree-preparation';
import { installImagePreviewWorker } from '../image-preview-worker.fixture';
import {
  captureQueuedPromptChange,
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from '../native-page-dom.fixture';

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
const { NativeDesktop } = await import('../../src/native');
const { joinPromptReferences } = await import('@kite-ai/ui/desktop');
Object.assign(globalThis, originals);
bootstrap.window.close();

function chatRunConfiguration(modelId = 'model') {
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

function fixture(
  withPermissions = false,
  trusted = true,
  initialMode: 'accept_edits' | 'auto' | 'full' = 'accept_edits',
  options: {
    withoutSelection?: boolean;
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
    sessions,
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
  let viewGeneration = 1;
  let connectionGeneration = 1;
  const creationSubmissions: NativeState['creationSubmissions'][number][] = [];
  const unavailableWorkspace = () =>
    options.workspaceUnavailable === true || options.workspaceUnavailable === selected;
  const state = (): NativeState => ({
    generation: connectionGeneration,
    creationSubmissions,
    inputSubmissions: [],
    permissionSubmissions,
    interactionSubmissions: [],
    workspaceRemovalSubmissions,
    workspaceRemovalUnavailable,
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
        workspaceIds = workspaceIds.filter((id) => id !== result.workspaceId);
        sessions.splice(
          0,
          sessions.length,
          ...sessions.filter((session) => session.workspaceId !== result.workspaceId),
        );
        publishDirectory = true;
        return result;
      }
      if (input.method === 'select') {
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
    publishWorkspaceRemovals: async (next: NativeWorkspaceRemoval[], unavailable = false) => {
      workspaceRemovalSubmissions = next;
      workspaceRemovalUnavailable = unavailable;
      await act(async () => watcher?.({ kind: 'changed', generation: 1 }));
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
          stage: created ? 'input' : 'create',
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
function worktreeNavigationFixture(unavailableSession?: string, unselectedModel = false) {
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

const worktreeBusinessMethods = new Set([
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

async function sendWorktreeExitInput(f: ReturnType<typeof worktreeNavigationFixture>) {
  const button = f.host.querySelector<HTMLButtonElement>('.composer [aria-label="返回来源会话"]');
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
}

test('source navigation via its header only returns to the original source and preserves both drafts', async () => {
  const f = worktreeNavigationFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Other B');
    await f.until(() => !!f.input('当前会话私有草稿'));
    await f.edit('工作树里尚未发送的草稿', '当前会话私有草稿');
    expect(f.host.querySelector('[aria-label="返回来源会话"]')?.getAttribute('title')).toContain(
      'Original A',
    );
    await f.click('返回来源会话');
    await f.until(() => f.selected() === 'a' && !!f.input('当前会话私有草稿'));
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved A');
    await f.until(() => !!f.host.querySelector('[aria-label="工作树导航"]'));
    expect(f.host.querySelector('[aria-label="工作树导航"]')?.textContent).toContain(
      '已返回来源会话',
    );
    await f.click('Other B');
    await f.until(() => promptValue(f.input('当前会话私有草稿')) === '工作树里尚未发送的草稿');
    expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('standalone source navigation input navigates without sending the command or deleting, including an unavailable directory', async () => {
  for (const unavailable of [undefined, 'b', 'a']) {
    const f = worktreeNavigationFixture(unavailable);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.until(() => !!f.input('当前会话私有草稿'));
      await f.edit('返回来源会话', '当前会话私有草稿');
      await sendWorktreeExitInput(f);
      await f.until(() => f.selected() === 'a');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
      expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
      await f.click('Other B');
      await f.until(() => promptValue(f.input('当前会话私有草稿')) === '返回来源会话');
    } finally {
      await f.close();
    }
  }
});

test('source navigation needs no configured model and the header remains available from a missing workspace', async () => {
  for (const inputCommand of [true, false]) {
    const f = worktreeNavigationFixture('b', true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
      if (inputCommand) {
        await f.edit('返回来源会话', '当前会话私有草稿');
        await sendWorktreeExitInput(f);
      } else {
        expect(
          f.host.querySelector<HTMLButtonElement>('[aria-label="返回来源会话"]')?.disabled,
        ).toBe(false);
        await f.click('返回来源会话');
      }
      await f.until(() => f.selected() === 'a');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('source navigation input already at the creation source stays there and unavailable provenance preserves the command draft', async () => {
  const f = worktreeNavigationFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('返回来源会话', '当前会话私有草稿');
    await sendWorktreeExitInput(f);
    await f.until(() => !!f.host.querySelector('[aria-label="工作树导航"]'));
    expect(f.selected()).toBe('a');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('返回来源会话');
    expect(f.host.querySelector('[aria-label="工作树导航"]')?.textContent).toContain(
      '已是工作树的创建来源会话',
    );
    await f.click('Other B');
    f.setRelation(undefined);
    await f.edit('返回来源项目', '当前会话私有草稿');
    await sendWorktreeExitInput(f);
    await f.until(
      () => !!f.host.querySelector('[aria-label="工作树导航"]')?.textContent?.includes('无法核实'),
    );
    expect(f.selected()).toBe('b');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('返回来源项目');
    expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('source navigation rechecks vanished, cross-Store and mismatched source relationships before selecting', async () => {
  for (const invalid of ['missing', 'foreign-store', 'wrong-workspace'] as const) {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.edit('保留目标会话草稿', '当前会话私有草稿');
      if (invalid === 'missing') f.setSourceVisible(false);
      if (invalid === 'foreign-store') f.setDirectoryStore('another-store');
      if (invalid === 'wrong-workspace') f.setRelation({ sessionId: 'a', workspaceId: 'worktree' });
      await f.click('返回来源会话');
      await f.until(
        () =>
          !!f.host.querySelector('[aria-label="工作树导航"]')?.textContent?.includes('无法核实'),
      );
      expect(f.selected()).toBe('b');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('保留目标会话草稿');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('late source navigation directory results cannot override a later explicit session selection', async () => {
  const f = worktreeNavigationFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Other B');
    await f.edit('工作树草稿保留', '当前会话私有草稿');
    f.holdNavigationDirectory();
    await f.click('返回来源会话');
    await f.until(f.directoryHeld);
    await f.click('Third C');
    await f.releaseNavigationDirectory();
    await f.until(() => f.selected() === 'c' && !!f.input('当前会话私有草稿'));
    expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Third C');
    expect(f.host.querySelector('[aria-label="工作树导航"]')).toBeNull();
    await f.click('Other B');
    await f.until(() => promptValue(f.input('当前会话私有草稿')) === '工作树草稿保留');
    expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a late selection cannot take over the composer after opening a new conversation', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.until(() => !!f.input('当前会话私有草稿'));
    f.holdSelection();
    await f.click('Other B');
    await f.until(() => f.calls.some((call) => call.method === 'select' && call.sessionId === 'b'));
    await f.click('新对话');
    await f.until(() => !!f.input());
    await f.edit('为新会话输入的草稿');
    await f.releaseSelection();
    expect(!!f.input()).toBe(true);
    expect(promptValue(f.input())).toBe('为新会话输入的草稿');
    expect(!!f.input('当前会话私有草稿')).toBe(false);
  } finally {
    await f.releaseSelection();
    await f.close();
  }
});

test('marketplace trial opens a new conversation with the exact plugin reference and waits for Send', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge & Partial<NativeModelPreferenceBridge>;
  bridge.readRecommendedModel = async () => ({ modelId: 'model' });
  const request = bridge.request;
  const entry = {
    id: 'mcp-registry:io.example/calendar',
    sourceId: 'mcp-registry',
    name: 'Calendar',
    installedPluginId: 'installed-calendar',
  };
  const registered = {
    pluginId: entry.installedPluginId,
    marketplaceEntryId: entry.id,
    source: 'https://example.test/calendar',
    revision: 'a'.repeat(40),
    manifest: { name: 'Calendar Assistant' },
    skills: [{ name: 'organize-calendar', description: 'Calendar planning', path: 'skill' }],
    mcp: [{ name: 'calendar', transport: 'streamable-http' as const, available: true }],
    diagnostics: [],
    enabled: true,
  };
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method === 'settings.plugins.marketplace.list')
      return {
        kind: 'settings.plugins.marketplace',
        entries: [entry],
        sources: [{ id: 'mcp-registry', name: 'MCP Registry', enabled: true, builtin: true }],
        failures: [],
        total: 1,
      };
    if (input.method === 'settings.plugins.list')
      return { kind: 'settings.plugins.list', plugins: [registered] };
    if (input.method === 'input.references.resolve')
      return {
        kind: 'input.references.resolve',
        unavailableIds: input.ids.filter((id) => id !== `plugin:${registered.pluginId}`),
      };
    return result;
  };
  const draft =
    '请使用 @"Calendar Assistant" 演示一个适合它的任务，按需调用该插件提供的 MCP 服务或技能。';
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.until(() => !!f.input());
    await f.click('插件');
    const trigger = () =>
      f.host.querySelector<HTMLButtonElement>('[aria-label="Calendar 更多操作"]');
    await f.until(() => !!trigger());
    await act(async () => {
      trigger()!.focus();
      trigger()!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await f.click('试用');
    await f.until(
      () =>
        f.host.querySelector('[data-prompt-mention="plugin"]')?.textContent ===
        '@"Calendar Assistant"',
    );
    expect(f.host.querySelector('.kite-marketplace')).toBeNull();
    expect(promptValue(f.input())).toBe(draft);
    expect(
      f.calls.some(({ method }) => method === 'submit' || method === 'conversation.send'),
    ).toBeFalse();
    await f.until(
      () =>
        f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled === false,
    );
    await f.click('发送首条消息');
    await f.until(() => f.calls.some(({ method }) => method === 'conversation.send'));
    expect(f.calls.find(({ method }) => method === 'conversation.send')).toMatchObject({
      intent: {
        content: joinPromptReferences(draft, [
          { kind: 'plugin', id: registered.pluginId, name: registered.manifest.name },
        ]),
      },
    });
  } finally {
    await f.close();
  }
});

test('a pending source navigation directory read keeps the draft editable and restores the latest edit after returning', async () => {
  const f = worktreeNavigationFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Other B');
    await f.edit('目录读取前的工作树草稿', '当前会话私有草稿');
    f.holdNavigationDirectory();
    await f.click('返回来源会话');
    await f.until(f.directoryHeld);
    expect(f.input('当前会话私有草稿')?.hasAttribute('readonly')).toBe(false);
    expect(f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled).toBe(false);
    expect(
      f.host.querySelector<HTMLButtonElement>('.session-header [aria-label="返回来源会话"]')
        ?.disabled,
    ).toBe(true);
    await f.edit('读取期间继续编辑的最新草稿', '当前会话私有草稿');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('读取期间继续编辑的最新草稿');
    expect(
      f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
    ).toBe(true);
    await f.click('发送明确的新轮次');
    expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    await f.releaseNavigationDirectory();
    await f.until(() => f.selected() === 'a');
    await f.click('Other B');
    await f.until(() => promptValue(f.input('当前会话私有草稿')) === '读取期间继续编辑的最新草稿');
    expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

for (const content of [
  '退出工作树',
  '退出 Git 工作树',
  'exit worktree',
  'leave worktree',
  '请解释退出工作树会发生什么。',
  '```\nexit worktree\n```',
  '"退出工作树"',
  '删除工作树 D:/example/worktree',
]) {
  test(`ordinary text remains model input instead of a local worktree exit: ${content}`, async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.until(() => {
        const editor = f.input('当前会话私有草稿');
        const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
        return promptValue(editor) === 'saved B' && send?.disabled === false;
      });
      await f.edit(content, '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => f.calls.some((call) => call.method === 'submit'));
      expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
        sessionId: 'b',
        intent: {
          kind: 'run.start',
          content: content.startsWith('```') ? expect.stringContaining('exit worktree') : content,
        },
      });
      expect(f.selected()).toBe('b');
    } finally {
      await f.close();
    }
  });
}

test('a standalone worktree exit with a file attachment remains ordinary model input', async () => {
  const f = worktreeNavigationFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Other B');
    (f.dom.window.kiteNative! as NativeBridge).fileReferences = () => [
      { name: 'context.pdf', uri: 'file:///synthetic/context.pdf' },
    ];
    await act(async () =>
      f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
    const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
    Object.defineProperty(picker, 'files', {
      value: [new f.dom.window.File(['context'], 'context.pdf', { type: 'application/pdf' })],
    });
    await act(async () =>
      picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
    );
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'context.pdf',
    );
    await f.edit('退出工作树', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    await f.until(() => f.calls.some((call) => call.method === 'submit'));
    expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
      sessionId: 'b',
      intent: {
        kind: 'run.start',
        content: '退出工作树',
      },
      fileIds: [expect.any(String)],
    });
    expect(f.selected()).toBe('b');
    expect(f.host.querySelector('[aria-label="工作树导航"]')).toBeNull();
  } finally {
    await f.close();
  }
});

function savedPromptFixture(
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

test('saving after accepted saved input uses the consumed draft revision in the same Session', async () => {
  const f = savedPromptFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.edit('/plan', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    const plan = () => f.host.querySelector('[aria-label="关闭计划模式"]');
    expect(plan()).not.toBeNull();
    await f.edit('saved and submitted A', '当前会话私有草稿');
    await f.click('保留草稿');
    await f.click('发送计划任务');
    expect(f.saved.get('a')?.revision).toBe(3);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(plan()).not.toBeNull();
    await f.click('关闭计划模式');
    expect(plan()).toBeNull();
    await f.edit('new draft B', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([1, 3]);
    expect(f.saved.get('a')?.content).toBe('new draft B');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('saved draft reconciliation preserves edits queued during acceptance and during its awaited read', async () => {
  const f = savedPromptFixture({ holdSubmit: true });
  let releaseRead: (() => void) | undefined;
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    const queuedChange = captureQueuedPromptChange(f.input('当前会话私有草稿')!);
    await f.click('发送明确的新轮次');
    await act(async () => queuedChange('B typed before acceptance'));
    await f.releaseSubmit();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('B typed before acceptance');
    f.setReadOverride(
      (value) =>
        new Promise((resolve) => {
          releaseRead = () => resolve(value);
        }),
    );
    const duringRead = captureQueuedPromptChange(f.input('当前会话私有草稿')!);
    await f.click('保留草稿');
    expect(releaseRead).toBeDefined();
    expect(f.writes()).toHaveLength(0);
    await act(async () => duringRead('C typed while checking revision'));
    f.setReadOverride();
    await act(async () => releaseRead?.());
    expect(f.writes().map((input) => [input.revision, input.content])).toEqual([
      [2, 'B typed before acceptance'],
    ]);
    expect(f.saved.get('a')).toMatchObject({ revision: 3, content: 'B typed before acceptance' });
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('C typed while checking revision');
    await f.click('保留草稿');
    expect(f.saved.get('a')).toMatchObject({
      revision: 4,
      content: 'C typed while checking revision',
    });
    expect(f.writes().map((input) => input.revision)).toEqual([2, 3]);
  } finally {
    await f.releaseSubmit();
    await act(async () => releaseRead?.());
    await f.close();
  }
});

for (const callerOnly of [false, true])
  test(`an accepted-after-unknown saved draft reconciles without clearing later input (${callerOnly ? 'caller' : 'input then caller'})`, async () => {
    const f = savedPromptFixture({ unknown: true, callerOnly });
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      await f.edit('later input after unknown', '当前会话私有草稿');
      await f.confirm();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('later input after unknown');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([2]);
      expect(f.saved.get('a')?.content).toBe('later input after unknown');
      const reads = f.calls.filter((input) => input.method === 'draft.read').length;
      await f.refreshFacts();
      await f.refreshFacts();
      await f.edit('another edit', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([2, 3]);
      expect(f.calls.filter((input) => input.method === 'draft.read')).toHaveLength(reads);
      expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

test('ordinary unsaved input is saved before submission and later edits use its consumed CAS baseline', async () => {
  const f = savedPromptFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.edit('not the saved input', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    const reads = f.calls.filter((input) => input.method === 'draft.read').length;
    await f.edit('next unsent edit', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([1, 3]);
    expect(f.calls.filter((input) => input.method === 'draft.read')).toHaveLength(reads + 1);
    expect(f.saved.get('a')?.content).toBe('next unsent edit');
  } finally {
    await f.close();
  }
});

test('an accepted original proof cannot silently rebase over newer nonempty persisted text', async () => {
  const f = savedPromptFixture({ unknown: true });
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.click('发送明确的新轮次');
    f.saved.set('a', { ...f.saved.get('a')!, revision: 2, content: 'another writer saved this' });
    await f.confirm();
    await f.edit('my later edit', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([1]);
    expect(f.saved.get('a')?.content).toBe('another writer saved this');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('my later edit');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
  } finally {
    await f.close();
  }
});

test('an independent empty saved draft is not mistaken for committed receipt consumption', async () => {
  const f = savedPromptFixture({ unknown: true });
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.click('发送明确的新轮次');
    f.saved.set('a', { ...f.saved.get('a')!, revision: 2, content: '' });
    await f.confirm();
    await f.edit('my later edit', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([1]);
    expect(f.saved.get('a')?.content).toBe('');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('my later edit');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
  } finally {
    await f.close();
  }
});

for (const mismatch of [
  { id: 'different-draft' },
  { storeId: 'different-store' },
  { workspaceId: 'different-workspace' },
  { rootSessionId: 'different-session' },
  { revision: 3 },
  { consumedFrom: { commandId: 'different-command', revision: 1 } },
  { consumedFrom: undefined },
])
  test(`saved draft reconciliation rejects a nonmatching consumed read ${JSON.stringify(mismatch)}`, async () => {
    const f = savedPromptFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      f.setReadOverride((value) => ({ ...value, ...mismatch }));
      await f.edit('newer editor text', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1]);
      expect(f.saved.get('a')?.revision).toBe(2);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('newer editor text');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

test('saved draft reconciliation requires the original consumed-from revision', async () => {
  const f = savedPromptFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.click('发送明确的新轮次');
    f.setReadOverride((value) => ({
      ...value,
      consumedFrom: { ...value.consumedFrom!, revision: 0 },
    }));
    await f.edit('newer editor text', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([1]);
    expect(f.saved.get('a')?.revision).toBe(2);
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
  } finally {
    await f.close();
  }
});

for (const returnToOriginal of [false, true])
  test(`a late consumed-draft read cannot save into a newer ${returnToOriginal ? 'same-Session view' : 'Session'}`, async () => {
    const f = savedPromptFixture();
    let releaseRead: (() => void) | undefined;
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      await f.edit('A stays unsaved', '当前会话私有草稿');
      f.setReadOverride(
        (value) =>
          new Promise((resolve) => {
            releaseRead = () => resolve(value);
          }),
      );
      await f.click('保留草稿');
      expect(releaseRead).toBeDefined();
      f.setReadOverride();
      await f.click('Other B');
      if (returnToOriginal) await f.click('Original A');
      await act(async () => releaseRead?.());
      expect(f.writes().every((input) => input.sessionId === 'a')).toBe(true);
      expect(f.writes()).toHaveLength(1);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        returnToOriginal ? 'A stays unsaved' : 'saved B',
      );
      await f.click('保留草稿');
      expect(f.writes().map((input) => [input.sessionId, input.revision])).toEqual([
        ['a', 2],
        [returnToOriginal ? 'a' : 'b', returnToOriginal ? 3 : 1],
      ]);
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    } finally {
      await act(async () => releaseRead?.());
      await f.close();
    }
  });

for (const next of ['other', 'return', 'quitting', 'cancelled-quit'] as const)
  test(`a superseded consumed-draft read rejection stays out of the ${next} view`, async () => {
    const f = savedPromptFixture();
    let rejectRead: (() => void) | undefined;
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      await f.edit('unsaved A survives the read', '当前会话私有草稿');
      f.setReadOverride(
        () =>
          new Promise((_resolve, reject) => {
            rejectRead = () => reject(Error('draft_storage_unavailable'));
          }),
      );
      await f.click('保留草稿');
      expect(rejectRead).toBeDefined();
      f.setReadOverride();
      if (next === 'other' || next === 'return') {
        await f.click('Other B');
        if (next === 'return') await f.click('Original A');
      } else {
        await f.lifecycle('quitting');
        if (next === 'cancelled-quit') await f.lifecycle('active');
      }
      await act(async () => rejectRead?.());
      expect(f.writes().every((input) => input.sessionId === 'a')).toBe(true);
      expect(f.writes()).toHaveLength(next === 'other' || next === 'return' ? 1 : 0);
      expect(f.host.querySelector('[role="alertdialog"]') === null).toBe(true);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        next === 'other' ? 'saved B' : 'unsaved A survives the read',
      );
    } finally {
      await act(async () => rejectRead?.());
      await f.close();
    }
  });

test('a diagnostic consumed-draft read rejection stays silent and an explicit retry still reconciles', async () => {
  const f = savedPromptFixture();
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.click('发送明确的新轮次');
    await f.edit('unsaved draft after accepted input', '当前会话私有草稿');
    f.setReadOverride(() => {
      throw Error('draft_storage_unavailable');
    });
    await f.click('保留草稿');
    expect(f.writes()).toHaveLength(0);
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved draft after accepted input');
    f.setReadOverride();
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([2]);
    expect(f.saved.get('a')?.content).toBe('unsaved draft after accepted input');
  } finally {
    await f.close();
  }
});

test('a diagnostic draft write rejection preserves the newer view without a toast', async () => {
  const f = savedPromptFixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let rejectWrite: (() => void) | undefined;
  bridge.request = async (input) => {
    if (input.method !== 'draft.write' || rejectWrite) return request(input);
    f.calls.push(input);
    return new Promise((_resolve, reject) => {
      rejectWrite = () => reject(Error('draft_storage_unavailable'));
    });
  };
  try {
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    await f.click('Original A');
    await f.click('发送明确的新轮次');
    await f.edit('original explicit save', '当前会话私有草稿');
    await f.click('保留草稿');
    expect(f.writes().map((input) => input.revision)).toEqual([2]);
    await f.click('Other B');
    await act(async () => rejectWrite?.());
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
  } finally {
    await act(async () => rejectWrite?.());
    await f.close();
  }
});

test('late saved prompt reads on a cached Session preserve newer input, including an explicitly empty draft', async () => {
  for (const text of ['new prompt 雪🙂', '']) {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let release: (() => void) | undefined;
    let holdRead = false;
    bridge.request = async (input) => {
      const result = await request(input);
      if (holdRead && input.method === 'draft.read' && input.sessionId === 'b')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await f.click('Original A');
      holdRead = true;
      await f.click('Other B');
      expect(release).toBeDefined();
      expect(f.input('当前会话私有草稿')?.hasAttribute('readonly')).toBe(false);
      await f.edit('an intermediate edit', '当前会话私有草稿');
      await f.edit(text, '当前会话私有草稿');
      await act(async () => release?.());
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
      bridge.request = request;
      await f.click('Original A');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
      expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
    } finally {
      await act(async () => release?.());
      await f.close();
    }
  }
});

test('an accepted prompt is removed from its own cache after leaving, while unknown and rejected submissions retain it', async () => {
  for (const phase of [
    'accepted',
    'applied',
    'terminal',
    'submitting',
    'unknown',
    'failed',
    'rejected',
  ] as const) {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let release: (() => void) | undefined;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'submit') return result;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        sessionId: input.sessionId,
        intent: {
          kind: input.intent.kind,
          expectedStoreId: input.intent.expectedStoreId,
          commandId: input.intent.commandId,
        },
        phase,
      };
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('original submitted prompt 雪🙂', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(release).toBeDefined();
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      // One successful receipt also arrives after A has already become visible again.
      if (phase === 'applied') await f.click('Original A');
      await act(async () => release?.());
      if (phase !== 'applied') expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      else expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        ['accepted', 'applied', 'terminal'].includes(phase) ? '' : 'original submitted prompt 雪🙂',
      );
      if (phase === 'unknown' || phase === 'failed' || phase === 'rejected') {
        const toast = f.host.querySelector('.native-toast-card');
        expect(toast?.textContent).toContain(phase === 'unknown' ? '发送结果尚未确认' : '发送失败');
        expect(toast?.closest('.conversation-viewport')).toBeNull();
        expect(f.host.querySelector('.conversation-viewport .delivery-status')).toBeNull();
        expect(f.host.querySelector('.conversation-viewport .turn-failure')).toBeNull();
        expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      }
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await act(async () => release?.());
      await f.close();
    }
  }
});

test('ordinary saved input takes over its local user message only with matching Store Session and Run provenance', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method !== 'submit') return result;
    submitted = input;
    return {
      sessionId: input.sessionId,
      intent: input.intent,
      phase: 'accepted',
    };
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('ordinary original input 雪🙂\n\n', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(submitted?.intent.kind).toBe('run.start');
    expect(submitted?.intent.content).toBe('ordinary original input 雪🙂');
    const commandId = submitted!.intent.commandId;
    const message: Message = {
      id: 'ordinary-saved-input',
      role: 'user',
      status: 'complete',
      sessionId: 'a',
      runId: 'ordinary-input-run',
      seq: '1',
      // Deliberately different text: takeover must follow identity, never text equality.
      content: 'durable original input 雪🙂',
      sourceIds: [commandId],
    };
    const run = {
      id: message.runId,
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: commandId,
      status: 'completed',
      isActive: false,
      createdAt: 1,
      finishedAt: 2,
      reason: null,
    } as Run;
    // Source IDs on a foreign Session cannot consume A's local projection.
    await f.publishMessages([{ ...message, sessionId: 'b' }], [{ ...run, sessionId: 'b' }]);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')!.textContent).toContain('ordinary original input');
    for (const unrelated of [
      { ...run, originStoreId: 'another-store' },
      { ...run, sessionId: 'b' },
      { ...run, id: 'another-run' },
      { ...run, originCommandId: 'another-command' },
    ]) {
      await f.publishMessages([message], [unrelated]);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      const entries = [...f.host.querySelectorAll('[data-conversation-entry-key]')];
      expect(
        new Set(entries.map((entry) => entry.getAttribute('data-conversation-entry-key'))).size,
      ).toBe(entries.length);
      expect(f.host.body.textContent).toContain('ordinary original input');
      expect(f.host.body.textContent).toContain('durable original input');
    }
    await f.publishMessages([message], [run]);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')!.textContent).toContain('durable original input');
    expect(f.host.body.textContent).not.toContain('ordinary original input');
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    await f.click('Other B');
    await f.click('Original A');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')!.textContent).toContain('durable original input');
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a second saved ordinary input replaces delivery before its Run enters the View', async () => {
  const first: Message = {
    id: 'prior-user',
    sessionId: 'a',
    runId: 'prior-run',
    seq: '1',
    role: 'user',
    status: 'complete',
    content: 'same explicit input',
    originCommandId: 'prior-command',
    sourceIds: ['prior-command'],
  };
  const f = fixture(true, true, 'accept_edits', { messages: [first], runs: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
  bridge.request = async (input) => {
    if (input.method !== 'submit') return request(input);
    submitted = input;
    f.calls.push(input);
    return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit(first.content, '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    const second: Message = {
      ...first,
      id: 'second-user',
      runId: 'second-run',
      seq: '2',
      originCommandId: submitted!.intent.commandId,
      sourceIds: [submitted!.intent.commandId],
    };
    // An inherited record with the same command spelling is not this Store's input.
    await f.publishMessages(
      [
        first,
        {
          ...second,
          originMessage: {
            storeId: 'source-store',
            sessionId: 'source-session',
            messageId: 'source-message',
            runId: 'source-run',
          },
        },
      ],
      [],
    );
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(3);
    await f.publishMessages([first, second], []);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    await f.click('Other B');
    await f.click('Original A');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('an original pending input precedes its Run status and reply while saved user history is delayed', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
  let release: (() => void) | undefined;
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method !== 'submit') return result;
    submitted = input;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
  };
  const assertUserFirst = () => {
    const user = f.host.querySelector('.message.user');
    const turn = f.host.querySelector('.agent-turn');
    expect(user).not.toBeNull();
    expect(turn).not.toBeNull();
    expect(
      user!.compareDocumentPosition(turn!) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('original before its reply', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
    assertUserFirst();
    const commandId = submitted!.intent.commandId;
    const active = {
      id: 'early-observed-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: commandId,
      status: 'running',
      isActive: true,
      createdAt: Date.now(),
      finishedAt: null,
      reason: null,
    } as Run;
    // Main can observe a Run before either the submit response or user history arrives.
    await f.publishMessages([], [active]);
    assertUserFirst();
    expect(f.host.querySelector('.conversation-turn-notice')).toBeNull();
    expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
    expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
    expect(f.host.querySelector('.composer-action')?.getAttribute('aria-label')).toBe('停止任务');
    expect(f.host.querySelector('.message.user.sending')).toBeNull();
    await f.publishMessages([], []);
    expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
    expect(f.host.querySelector('.message.user.sending')).toBeNull();
    await f.publishMessages([], [active]);
    await act(async () => release?.());
    assertUserFirst();
    const reply: Message = {
      id: 'early-observed-reply',
      role: 'assistant',
      status: 'complete',
      sessionId: 'a',
      runId: active.id,
      seq: '2',
      content: 'actual original reply',
    };
    await f.publishMessages([reply], [active]);
    assertUserFirst();
    expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
    expect(f.host.querySelector('.message.assistant')?.textContent).toContain(
      'actual original reply',
    );
    await f.publishMessages(
      [
        {
          id: 'late-saved-user',
          role: 'user',
          status: 'complete',
          sessionId: 'a',
          runId: active.id,
          seq: '1',
          content: submitted!.intent.content,
          sourceIds: [commandId],
        },
        reply,
      ],
      [{ ...active, status: 'completed', isActive: false, finishedAt: Date.now() }],
    );
    assertUserFirst();
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
  } finally {
    await act(async () => release?.());
    await f.close();
  }
});

test('running Composer waits for ask_user, then queues exact input and sends guidance only from the queue', async () => {
  const run = {
    id: 'active-run',
    configuration: chatRunConfiguration(),
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'original-work',
    status: 'running',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
  } as Run;
  const initial = {
    id: 'original-user',
    role: 'user',
    status: 'complete',
    sessionId: 'a',
    runId: run.id,
    seq: '1',
    content: '原任务',
    sourceIds: [run.originCommandId],
  } as Message;
  const f = fixture(true, true, 'accept_edits', { messages: [initial], runs: [run] });
  const question: Interaction = {
    id: 'waiting-question',
    originStoreId: 'store',
    sessionId: 'a',
    presentationSessionId: 'a',
    ancestry: ['a'],
    runId: run.id,
    executionId: 'waiting-question-execution',
    attempt: 1,
    kind: 'question',
    definitionId: 'ask_user',
    definitionVersion: '1',
    inputDigest: 'input',
    policyRevision: 'policy',
    requiredRefs: [],
    request: { schema: { type: 'string' } },
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  const waitingExecution: Execution = {
    id: question.executionId,
    sessionId: question.sessionId,
    originStoreId: question.originStoreId,
    runId: run.id,
    kind: 'tool',
    definitionId: question.definitionId,
    definitionVersion: question.definitionVersion,
    status: 'dispatching',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
  let questionPage: 'resolved' | 'pending' | 'omitted' = 'resolved';
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let queued: Extract<NativeRequest, { method: 'submit' }> | undefined;
  let releaseQueueReceipt: (() => void) | undefined;
  const guideReceipt = Promise.withResolvers<void>();
  let guided = false;
  let guideSaved = false;
  let guideCount = 0;
  bridge.request = async (input) => {
    if (input.method === 'submit') {
      f.calls.push(input);
      queued = input;
      await new Promise<void>((resolve) => {
        releaseQueueReceipt = resolve;
      });
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    }
    if (input.method === 'input.queue.read')
      return {
        kind: 'input.queue.observation',
        scope: {
          generation: 1,
          viewSelection: input.viewSelection,
          historyEpoch: input.historyEpoch,
          storeId: 'store',
          sessionId: 'a',
          workspaceId: 'w',
        },
        readId: input.readId,
        observationId: 7,
        revision: 'a'.repeat(64),
        entries:
          queued && !guideSaved
            ? [
                {
                  id: guided ? 'explicit-guide' : queued.intent.commandId,
                  text: 'content' in queued.intent ? queued.intent.content : '',
                  editable: true,
                  steerable: !guided,
                  afterRunId: run.id,
                  ...(guided && {
                    guidance: { originalId: queued.intent.commandId, targetRunId: run.id },
                  }),
                },
              ]
            : [],
        submissions: [],
      };
    if (input.method === 'input.queue.close') return null;
    if (input.method === 'input.queue.steer') {
      expect(input.targetCommandId).toBe(queued!.intent.commandId);
      guideCount++;
      await guideReceipt.promise;
      guided = true;
      return {
        scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
        subjectId: 'owner',
        request: {
          kind: 'input.steer',
          commandId: 'explicit-guide',
          expectedStoreId: 'store',
          queuedInputCommandId: input.targetCommandId,
        },
        target: { kind: 'run', id: run.id, contextSelectionId: 'context' },
        bodyDigest: 'a'.repeat(64),
        requestDigest: 'b'.repeat(64),
        phase: 'accepted',
      };
    }
    const value = await request(input);
    if (value && 'selection' in value && value.selection)
      return {
        ...value,
        callerSubmissions:
          guided && queued
            ? [
                {
                  scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
                  subjectId: 'owner',
                  request: {
                    kind: 'input.follow_up' as const,
                    commandId: queued.intent.commandId,
                    expectedStoreId: 'store',
                  },
                  target: { kind: 'after_run' as const, id: run.id },
                  bodyDigest: 'a'.repeat(64),
                  requestDigest: 'b'.repeat(64),
                  phase: 'rejected' as const,
                },
                {
                  scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
                  subjectId: 'owner',
                  request: {
                    kind: 'input.steer' as const,
                    commandId: 'explicit-guide',
                    expectedStoreId: 'store',
                    queuedInputCommandId: queued.intent.commandId,
                  },
                  target: { kind: 'run' as const, id: run.id },
                  bodyDigest: 'a'.repeat(64),
                  requestDigest: 'b'.repeat(64),
                  phase: 'accepted' as const,
                },
              ]
            : [],
        selection: {
          ...value.selection,
          ...(questionPage !== 'resolved'
            ? {
                runs: [{ ...run, status: 'waiting_interaction' as const }],
                executions: [waitingExecution],
                interactions: questionPage === 'pending' ? [question] : [],
              }
            : {}),
          canReadInputQueue: true,
          activeCommand: {
            id: run.originCommandId,
            kind: 'run.start',
            sessionId: 'a',
            originStoreId: 'store',
            status: 'applied',
            receipt: { runId: run.id },
            cancelRequestedAt: null,
          },
        },
      };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const body = '独立问题 进度\n雪🙂';
    await f.edit(body, '当前会话私有草稿');
    const editor = f.input('当前会话私有草稿') as HTMLTextAreaElement;
    const action = () => editor.form?.querySelector<HTMLButtonElement>('.composer-actions button');
    await f.until(() => action()?.disabled === false);
    expect(action()?.getAttribute('aria-label')).toBe('排队后续输入');
    let stopAction: HTMLButtonElement | undefined;
    for (const page of ['pending', 'omitted'] as const) {
      questionPage = page;
      await f.refreshFacts();
      if (page === 'pending') stopAction = action() ?? undefined;
      expect(stopAction).toBeDefined();
      expect(action() === stopAction).toBe(true);
      expect(action()?.getAttribute('aria-label')).toBe('停止任务');
      expect(f.input('当前会话私有草稿') === editor).toBe(true);
      expect(editor.readOnly).toBe(false);
      expect(editor.value).toBe(body);
      await act(async () => {
        editor.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        editor.form!.dispatchEvent(
          new f.dom.window.Event('submit', { bubbles: true, cancelable: true }),
        );
      });
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    }
    questionPage = 'resolved';
    await f.refreshFacts();
    expect(action()?.getAttribute('aria-label')).toBe('排队后续输入');
    expect(f.input('当前会话私有草稿') === editor).toBe(true);
    expect(editor.value).toBe(body);
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    await f.click('排队后续输入');
    expect(queued?.intent).toMatchObject({
      kind: 'input.follow_up',
      afterRunId: run.id,
      contextSelectionId: 'context',
      content: body,
    });
    expect(guideCount).toBe(0);
    expect(action()?.getAttribute('aria-busy')).toBe('true');
    const pendingMarker = `article[data-message-id="${queued!.intent.commandId}"]`;
    expect(!!f.host.querySelector(pendingMarker)).toBe(false);
    await f.publishMessages([initial], [run]);
    await f.until(() => !!f.host.querySelector('[aria-label="引导发送排队消息"]'));
    expect(action()?.hasAttribute('aria-busy')).toBe(false);
    expect(
      f.host.querySelector(`article[data-message-id="${queued!.intent.commandId}"]`),
    ).toBeNull();
    await f.edit('下一条仍未发送的草稿', '当前会话私有草稿');
    expect(action()?.disabled).toBe(true);
    await f.click('引导发送排队消息');
    expect(guideCount).toBe(1);
    expect(f.host.querySelector(pendingMarker)?.textContent).toContain('独立问题 进度');
    expect(f.host.querySelectorAll('[data-queued-prompt]')).toHaveLength(0);
    await act(async () => releaseQueueReceipt?.());
    await act(async () => guideReceipt.resolve());
    await f.refreshFacts();
    expect(f.host.querySelector(pendingMarker)?.textContent).toContain('独立问题 进度');
    expect(f.host.querySelector('.turn-failure[aria-label*="本轮未能启动"]')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('下一条仍未发送的草稿');
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    await act(async () => f.root.render(<NativeDesktop key="reopen-waiting-guidance" />));
    await f.click('Original A');
    await f.until(() => !!f.host.querySelector(pendingMarker));
    const guideBubble = f.host.querySelector(pendingMarker);
    expect(guideBubble?.textContent).toContain('独立问题 进度');
    expect(
      [...f.host.querySelectorAll('article.message.user')].map((item) =>
        item.getAttribute('data-message-id'),
      ),
    ).toEqual([initial.id, queued!.intent.commandId]);
    guideSaved = true;
    await f.publishMessages(
      [
        initial,
        {
          id: 'saved-guide',
          sessionId: 'a',
          runId: run.id,
          seq: '2',
          role: 'user',
          status: 'complete',
          content: body,
          originCommandId: 'explicit-guide',
          sourceIds: ['explicit-guide'],
          inputKind: 'input.steer',
        },
      ],
      [run],
    );
    expect(f.host.querySelectorAll('article[data-message-id="saved-guide"]')).toHaveLength(1);
    expect(f.host.querySelector('article[data-message-id="saved-guide"]') === guideBubble).toBe(
      true,
    );
    expect(!!f.host.querySelector(pendingMarker)).toBe(false);
    expect(guideCount).toBe(1);
    await act(async () => f.root.render(<NativeDesktop key="cold-guidance" />));
    await f.click('Original A');
    expect(f.host.querySelector('.turn-failure[aria-label*="本轮未能启动"]')).toBeNull();
    expect(f.host.querySelectorAll('article[data-message-id="saved-guide"]')).toHaveLength(1);
  } finally {
    guideReceipt.resolve();
    releaseQueueReceipt?.();
    await f.close();
  }
});

test.each([
  true,
  false,
])('an accepted queue input waits for its original rejection outcome before changing its draft (withdrawn: %s)', async (withdrawn) => {
  const run = {
    id: 'queue-run',
    configuration: chatRunConfiguration(),
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'queue-origin',
    status: 'running',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
  } as Run;
  const f = fixture(true, true, 'accept_edits', { runs: [run] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const originalRequest = bridge.request.bind(bridge);
  let record: NativeCallerMetadata | undefined;
  let checking = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  bridge.request = async (input) => {
    if (input.method === 'submit') {
      f.calls.push(input);
      expect(input.intent.kind).toBe('input.follow_up');
      record = {
        scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
        subjectId: 'owner',
        request: {
          kind: 'input.follow_up',
          commandId: input.intent.commandId,
          expectedStoreId: 'store',
        },
        target: { kind: 'after_run', id: run.id },
        bodyDigest: 'a'.repeat(64),
        requestDigest: 'b'.repeat(64),
        phase: 'accepted',
      };
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    }
    if (input.method === 'caller.lookup') {
      const source = record;
      if (!source) throw Error('queue_caller_test_record_missing');
      expect(input.commandId).toBe(source.request.commandId);
      if (source.phase === 'rejected' && source.withdrawn === undefined) {
        checking = true;
        await held;
        record = { ...source, withdrawn };
      }
      return record ?? source;
    }
    const value = await originalRequest(input);
    if (!value || !('generation' in value)) return value;
    return {
      ...value,
      callerSubmissions: record ? [{ ...record }] : [],
      selection: value.selection && {
        ...value.selection,
        activeCommand: {
          id: run.originCommandId,
          sessionId: run.sessionId,
          kind: 'run.start',
          status: 'applied',
          originStoreId: run.originStoreId,
          cancelRequestedAt: null,
          receipt: { runId: run.id },
        },
      },
    };
  };
  const text = '原排队输入 雪🙂';
  const editor = () => promptValue(f.input('当前会话私有草稿'));
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit(text, '当前会话私有草稿');
    await f.click('排队后续输入');
    await f.until(() => editor() === '');
    record = { ...record!, phase: 'rejected' };
    await f.refreshFacts();
    await f.until(() => checking);
    expect(editor()).toBe('');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    await act(async () => release());
    await f.until(() => record?.withdrawn === withdrawn);
    await f.refreshFacts();
    if (withdrawn) {
      expect(editor()).toBe('');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
    } else {
      await f.until(() => editor() === text);
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送失败');
    }
    expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
  } finally {
    await act(async () => release());
    await f.close();
  }
});

test('a later confirmed original receipt consumes only its submitted draft when another Session is visible', async () => {
  for (const source of ['input', 'caller'] as const) {
    for (const later of [undefined, '', 'newer draft after submission']) {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let confirmed = false;
      let submission: NativeState['inputSubmissions'][number] | undefined;
      bridge.request = async (input) => {
        if (input.method === 'submit') {
          f.calls.push(input);
          submission = {
            sessionId: input.sessionId,
            intent: {
              kind: input.intent.kind,
              expectedStoreId: input.intent.expectedStoreId,
              commandId: input.intent.commandId,
            },
            phase: 'unknown',
          };
          return submission;
        }
        const value = await request(input);
        if (!value || !('generation' in value) || !submission) return value;
        return {
          ...value,
          inputSubmissions:
            source === 'input'
              ? [{ ...submission, phase: confirmed ? 'accepted' : 'unknown' }]
              : [],
          callerSubmissions:
            source === 'caller'
              ? [
                  {
                    scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
                    subjectId: 'local-user',
                    target: { kind: 'session', id: 'a' },
                    bodyDigest: '0'.repeat(64),
                    requestDigest: '0'.repeat(64),
                    request: submission.intent,
                    phase: confirmed ? 'applied' : 'unknown',
                  } as NonNullable<NativeState['callerSubmissions']>[number],
                ]
              : [],
        };
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        await f.edit('original unknown input', '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('original unknown input');
        if (later !== undefined) await f.edit(later, '当前会话私有草稿');
        await f.click('Other B');
        confirmed = true;
        await f.refreshFacts();
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        await f.click('Original A');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(later ?? '');
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      } finally {
        await f.close();
      }
    }
  }
});

test('first-send loading preserves editable next drafts through Session handoff without another submission', async () => {
  for (const later of ['下一条提示词 雪🙂', '']) {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('已经提交的首条消息');
      await f.chooseModel();
      await f.click('发送首条消息');
      const editor = f.input() as HTMLTextAreaElement;
      expect(editor.disabled).toBe(false);
      expect(editor.readOnly).toBe(false);
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
      await f.edit('等待期间编辑');
      await f.edit(later);
      await act(async () => {
        editor.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
        f.host
          .querySelector('form.composer')!
          .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      const sent = await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(sent.intent.content).toBe('已经提交的首条消息');
      expect(f.input('当前会话私有草稿')).toBe(editor);
      expect(promptValue(editor)).toBe(later);
      await f.click('在 Workspace 中新建对话');
      expect(promptValue(f.input())).toBe('');
    } finally {
      await f.close();
    }
  }
});

for (const receiptDuringSelection of [true, false])
  test(`draft edits after creation survive the held first selection (input receipt before handoff: ${receiptDuringSelection})`, async () => {
    const f = fixture(true, true, 'accept_edits', { deferFirstRun: true });
    const nextDraft = '正在编辑的下一条消息';
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('首条已提交的消息');
      await f.chooseModel();
      await f.click('发送首条消息');
      f.holdSelection();
      const send = await f.publishFirstCreation(true);
      await f.until(() => f.selected() === send.creation.sessionId);
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBeNull();

      await f.edit(nextDraft);
      expect(promptValue(f.input())).toBe(nextDraft);
      if (receiptDuringSelection) await f.resolve('accepted');
      await f.releaseSelection();
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(nextDraft);
      expect(f.drafts.get(send.creation.sessionId)).toBe(nextDraft);

      if (!receiptDuringSelection) await f.resolve('accepted');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(nextDraft);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

for (const phase of ['accepted', 'failed'] as const)
  test(`first-send creation ends the spinner and opens the original Session before the ${phase} input receipt`, async () => {
    const f = fixture(true, true, 'accept_edits', { deferFirstRun: true });
    const prompt = '等待提交的首条消息';
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit(prompt);
      await f.chooseModel();
      await f.click('发送首条消息');
      const user = f.host.querySelector('.message.user');
      expect(user?.textContent).toContain(prompt);
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');

      const send = await f.publishFirstCreation(true);
      const sessionId = send.creation.sessionId;
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.selected()).toBe(sessionId);
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBeNull();
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      expect(f.host.querySelector('.message.user') === user).toBe(true);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(
        f.calls.some((call) => call.method === 'draft.write' && call.sessionId === sessionId),
      ).toBe(false);

      if (phase === 'accepted') {
        await f.edit('下一条草稿', '当前会话私有草稿');
        await act(async () => {
          f.host
            .querySelector('form.composer')!
            .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
        });
        await f.publishMessages(
          [],
          [
            {
              id: 'running-before-send-receipt',
              sessionId,
              originStoreId: 'store',
              originCommandId: send.intent.commandId,
              isActive: true,
              status: 'running',
              configuration: chatRunConfiguration(),
              createdAt: Date.now(),
              finishedAt: null,
              reason: null,
            },
          ],
        );
        expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
      }
      await f.resolve(phase);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        phase === 'failed' ? prompt : '下一条草稿',
      );
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
      expect(
        f.calls.filter((call) => call.method === 'select' && call.sessionId === sessionId),
      ).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

test('a first Session row with its applied input ends sending before the response', async () => {
  const f = fixture(true, true, 'accept_edits', { provisionalFirst: true });
  const action = () => f.host.querySelector<HTMLButtonElement>('.composer-action')!;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('首条消息已保存');
    await f.chooseModel();
    await f.click('发送首条消息');
    const original = f.host.querySelector('.message.user');
    expect(original?.classList.contains('sending')).toBe(true);
    expect(action().getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');

    await f.publishFirstCreation(true);
    expect(action().getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
    await f.edit('下一条草稿');

    await f.publishFirstCreation(false, true);
    expect(action().hasAttribute('aria-busy')).toBe(false);
    expect(action().disabled).toBe(true);
    expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
    expect(f.host.querySelector('.message.user')).toBe(original);
    expect(original?.classList.contains('sending')).toBe(false);
    expect(promptValue(f.input())).toBe('下一条草稿');

    await f.resolve('accepted');
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('下一条草稿');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('new conversations and pending first sends omit right-side content until Session handoff', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop nativeWindow />));
    await f.until(() => !!f.host.querySelector('.native-window-titlebar'));
    const browserToggle = () => f.host.querySelector('button[aria-label="浏览面板"]');
    const summaryToggle = () => f.host.querySelector('button.environment-information-toggle');
    const expectNoRightPanels = () => {
      expect(summaryToggle()).toBeNull();
      expect(browserToggle()).toBeNull();
      expect(f.host.querySelector('button[aria-label="变更"]')).toBeNull();
      expect(f.host.querySelector('button[aria-label="执行轨迹"]')).toBeNull();
      expect(f.host.querySelector('#session-environment-information, #session-tabs')).toBeNull();
      expect(f.host.querySelector('#details-resize')?.getAttribute('data-open')).toBe('false');
    };

    await f.click('浏览面板');
    expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
    await f.click('显示会话摘要');
    expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('true');
    await f.click('在 Workspace 中新建对话');
    expectNoRightPanels();
    await f.edit('首发时隐藏右栏');
    await f.chooseModel();
    await f.click('发送首条消息');
    expectNoRightPanels();
    expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('首发时隐藏右栏');
    expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');

    const send = await f.publishFirstCreation(false, false, '');
    await f.edit('接管期间继续编辑');
    const editor = f.input();
    editor?.focus();
    f.holdSelection();
    await f.resolve('accepted');
    await f.until(() => f.selected() === send.creation.sessionId);
    await f.publishTitle(send.creation.sessionId, '首发会话');
    expectNoRightPanels();
    expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('首发会话');
    expect(
      f.host.querySelector('.session-row[aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('首发会话');

    await f.releaseSelection();
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(f.input('当前会话私有草稿')).toBe(editor);
    expect(f.host.activeElement).toBe(editor);
    expect(promptValue(editor)).toBe('接管期间继续编辑');
    expect(browserToggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('false');
    await f.click('显示会话摘要');
    expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('true');
    await f.click('浏览面板');
    expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('#session-tabs [role="tab"]')?.textContent).toBe('新标签页');
    await f.click('后退');
    await f.until(() => f.host.querySelector('.breadcrumb strong')?.textContent === 'Original A');
    expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
  } finally {
    await f.close();
  }
});

test('the first Session header and selected row share the title before the send receipt and through handoff', async () => {
  for (const { held, input, initialTitle } of [
    { held: 'selection', input: '11111111', initialTitle: '11111111' },
    { held: 'models', input: '　雪🙂  1234567尾部', initialTitle: '雪🙂 1234567' },
  ] as const) {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop nativeWindow />));
      await f.until(() => !!f.host.querySelector('.native-window-titlebar'));
      await f.click('在 Workspace 中新建对话');
      await f.edit(input);
      await f.chooseModel();
      expect(f.host.querySelector('.session-header') === null).toBe(true);
      await f.click('发送首条消息');
      const row = f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]')!;
      const header = f.host.querySelector('.session-header .breadcrumb strong')!;
      expect(row.getAttribute('aria-label')).toBe(initialTitle);
      expect(header.textContent).toBe(initialTitle);
      expect(row.disabled).toBe(true);
      expect(row.getAttribute('aria-current')).toBe('page');
      const editor = f.input()!;
      editor.focus();
      const send = await f.publishFirstCreation(false, false, '');
      expect(f.host.querySelector('.session-row[aria-current="page"]') === row).toBe(true);
      expect(row.getAttribute('aria-label')).toBe(initialTitle);
      expect(header.textContent).toBe(initialTitle);
      expect(row.disabled).toBe(false);
      expect(row.getAttribute('aria-current')).toBe('page');
      expect(row.classList.contains('selected')).toBe(true);
      expect(f.host.querySelectorAll('.session-row[aria-current="page"]')).toHaveLength(1);
      expect(f.host.querySelectorAll('.sidebar [aria-current="page"]')).toHaveLength(1);
      expect(f.host.activeElement).toBe(editor);
      expect(f.selected()).toBe('a');
      expect(
        f.calls.filter(
          (call) => call.method === 'select' && call.sessionId === send.creation.sessionId,
        ),
      ).toHaveLength(0);
      await f.edit('next editable prompt');
      if (held === 'selection') f.holdSelection();
      else f.holdModels();
      await f.resolve('accepted');
      await f.until(() =>
        held === 'selection' ? f.selected() === send.creation.sessionId : f.modelsHeld(),
      );
      await f.refreshWhileSelecting();
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
      expect(f.input()).toBe(editor);
      expect(promptValue(editor)).toBe('next editable prompt');
      await f.publishTitle(send.creation.sessionId, '数字会话');
      expect(row.getAttribute('aria-label')).toBe('数字会话');
      expect(header.textContent).toBe('数字会话');
      if (held === 'selection') await f.releaseSelection();
      else await f.releaseModels();
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
      expect(f.host.querySelector('.session-header .breadcrumb strong') === header).toBe(true);
      expect(header.textContent).toBe('数字会话');
      expect(f.input('当前会话私有草稿')).toBe(editor);
      expect(promptValue(editor)).toBe('next editable prompt');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
      await f.click('后退');
      await f.until(() => f.host.querySelector('.breadcrumb strong')?.textContent === 'Original A');
      await f.click('前进');
      await f.until(
        () => f.selected() === send.creation.sessionId && !!f.input('当前会话私有草稿'),
      );
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('next editable prompt');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.releaseSelection();
      await f.releaseModels();
      await f.close();
    }
  }
});

test('a late first Session directory row and receipt cannot select over a later explicit conversation', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('first input left before its creation observation');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.click('Other B');
    const row = f.host.querySelector('.session-row[aria-current="page"]');
    expect(row?.getAttribute('aria-label')).toBe('Other B');
    const send = await f.publishFirstCreation(true);
    expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
    await f.resolve('accepted');
    expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
    expect(f.host.querySelector('.session-header .breadcrumb strong')?.textContent).toBe('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    expect(
      f.calls.filter(
        (call) => call.method === 'select' && call.sessionId === send.creation.sessionId,
      ),
    ).toHaveLength(0);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('accepted first-send handoff preserves edits made during target selection and model reads', async () => {
  for (const held of ['selection', 'models'] as const) {
    for (const later of ['accepted 后的新草稿 雪🙂', '']) {
      const f = fixture(true);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('已提交的首条消息');
        await f.chooseModel();
        await f.click('发送首条消息');
        await f.edit('回执前的旧草稿');
        if (held === 'selection') f.holdSelection();
        else f.holdModels();
        const sent = await f.resolve('accepted');
        await f.until(() =>
          held === 'selection' ? f.selected() === sent.creation.sessionId : f.modelsHeld(),
        );
        const editor = f.input() as HTMLTextAreaElement;
        expect(editor.readOnly).toBe(false);
        expect(editor.disabled).toBe(false);
        await f.edit(later);
        expect(promptValue(editor)).toBe(later);
        if (held === 'selection') await f.releaseSelection();
        else await f.releaseModels();
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(f.input('当前会话私有草稿')).toBe(editor);
        expect(promptValue(editor)).toBe(later);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        await f.click('在 Workspace 中新建对话');
        expect(promptValue(f.input())).toBe('');
      } finally {
        await f.close();
      }
    }
  }
});

test('a lost first-send response cannot restore text over edits or an explicit clear made while loading', async () => {
  for (const later of ['等待期间的新提示词', '']) {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method === 'conversation.send') throw Error('fixture_response_loss');
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('原首条消息');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.edit('等待期间的临时内容');
      await f.edit(later);
      await f.resolve('unknown', false);
      expect(promptValue(f.input('当前会话私有草稿') ?? f.input())).toBe(later);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  }
});

test('looking up an original first submission cannot overwrite a later prompt in its created Session', async () => {
  for (const text of ['later prompt 雪🙂', '', 'original unknown first prompt']) {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (
        input.method === 'conversation.lookup' &&
        result &&
        'kind' in result &&
        result.kind === 'conversation'
      )
        return { ...result, phase: 'accepted', code: undefined };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original unknown first prompt');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.resolve('unknown');
      await f.edit('an intermediate later prompt', '当前会话私有草稿');
      await f.edit(text, '当前会话私有草稿');
      await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
      expect(f.host.body.textContent).not.toContain('查询原首次提交');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
    } finally {
      await f.close();
    }
  }
});

for (const receiptSource of ['lookup', 'submit'] as const)
  for (const failedRead of ['directory', 'select'] as const)
    test(`a first accepted ${receiptSource} receipt completes its handoff after a lost ${failedRead} read without another submission`, async () => {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let lookedUp = false,
        failNext = true,
        recovered = false;
      bridge.request = async (input) => {
        const result = await request(input);
        if (
          input.method === 'conversation.lookup' &&
          result &&
          'kind' in result &&
          result.kind === 'conversation'
        ) {
          lookedUp = true;
          return { ...result, phase: 'accepted', code: undefined };
        }
        if (
          input.method === 'conversation.send' &&
          result &&
          'kind' in result &&
          result.kind === 'conversation' &&
          'stage' in result &&
          result.phase === 'accepted'
        )
          lookedUp = true;
        if (lookedUp && input.method === failedRead) {
          if (failNext) {
            failNext = false;
            throw Error('fixture_first_handoff_read_lost');
          }
          recovered = true;
        }
        return result;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('accepted original with a lost handoff read');
        await f.chooseModel();
        await f.click('发送首条消息');
        const original = await f.resolve(
          receiptSource === 'lookup' ? 'unknown' : 'accepted',
          receiptSource === 'submit',
        );
        await f.until(() => recovered && !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
        expect(f.selected()).toBe(original.creation.sessionId);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
        expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(
          receiptSource === 'lookup' ? 1 : 0,
        );
        if (failedRead === 'select') {
          const reads = f.calls.filter(
            (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
          );
          expect(reads).toHaveLength(2);
          expect(reads[1]).toEqual(reads[0]);
        }
        await f.edit('a later editable prompt', '当前会话私有草稿');
        await f.until(() => {
          const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
          return !!send && !send.disabled;
        });
      } finally {
        await f.close();
      }
    });

test('a first receipt lookup joins its pending selection without a new activation or losing later draft edits', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let submission: NativeState['inputSubmissions'][number] | undefined;
  let lookedUp = false;
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'conversation.send') {
      submission = {
        sessionId: input.creation.sessionId,
        intent: input.intent,
        phase: 'accepted',
      };
    }
    if (input.method === 'conversation.lookup' && value && 'kind' in value) {
      lookedUp = true;
      submission = undefined;
      return { ...value, phase: 'accepted', code: undefined } as NativeConversationResult;
    }
    return value && 'generation' in value
      ? { ...value, inputSubmissions: submission ? [submission] : [] }
      : value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('one original accepted first input');
    await f.chooseModel();
    await f.click('发送首条消息');
    f.holdSelection();
    const original = await f.resolve('accepted');
    await f.refreshWhileSelecting();
    await f.until(() => lookedUp);
    const selections = () =>
      f.calls.filter(
        (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
      );
    expect(selections()).toHaveLength(1);
    await f.edit('later edit during original selection');
    await f.releaseSelection();
    await f.until(() => !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('later edit during original selection');
    expect(selections()).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
  } finally {
    await f.releaseSelection();
    await f.close();
  }
});

test('a held directory observation cannot block the accepted first Session handoff', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let lookedUp = false,
    directoryHeld = false,
    releaseDirectory!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseDirectory = resolve;
  });
  bridge.request = async (input) => {
    if (lookedUp && input.method === 'directory') {
      directoryHeld = true;
      await held;
    }
    const result = await request(input);
    if (
      input.method === 'conversation.lookup' &&
      result &&
      'kind' in result &&
      result.kind === 'conversation'
    ) {
      lookedUp = true;
      return { ...result, phase: 'accepted', code: undefined };
    }
    return result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('original accepted message');
    await f.chooseModel();
    await f.click('发送首条消息');
    const original = await f.resolve('unknown', false);
    await f.until(() => directoryHeld && !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
    expect(f.selected()).toBe(original.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
    await act(async () => releaseDirectory());
    expect(f.selected()).toBe(original.creation.sessionId);
  } finally {
    releaseDirectory();
    await f.close();
  }
});

test('querying a still unknown first creation cannot restore a preparation draft the user has cleared', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    const result = await request(input);
    if (
      input.method === 'conversation.lookup' &&
      result &&
      'kind' in result &&
      result.kind === 'conversation'
    )
      return { ...result, phase: 'unknown', creation: undefined, code: undefined };
    return result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('unknown first creation prompt');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.resolve('unknown', false);
    expect(promptValue(f.input())).toBe('unknown first creation prompt');
    await f.edit('');
    await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
    expect(f.host.body.textContent).not.toContain('查询原首次提交');
    expect(promptValue(f.input())).toBe('');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('switching before React commits the latest edit preserves the actual prompt event', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('earlier prompt', '当前会话私有草稿');
    await act(async () => {
      await setPromptText(f.input('当前会话私有草稿')!, 'latest prompt 雪🙂');
      [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')]
        .find((button) => button.textContent?.includes('Other B'))!
        .click();
    });
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest prompt 雪🙂');
    expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
  } finally {
    await f.close();
  }
});

test('switching from a Session to global or project preparation retains the input and never inserts a model loading paragraph', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('会话中尚未发送的草稿', '当前会话私有草稿');
    const input = f.input('当前会话私有草稿')!,
      composer = input.closest('.composer');
    for (const entry of ['在 Workspace 中新建对话', '新对话', '在 Workspace 中新建对话']) {
      f.holdModels();
      await f.click(entry);
      expect(f.modelsHeld()).toBe(true);
      expect(f.input()).toBe(input);
      expect(input.closest('.composer')).toBe(composer);
      expect(input.hasAttribute('readonly')).toBe(false);
      const picker = f.host.querySelector('[aria-label="下一轮模型选择"]')!;
      expect(picker.getAttribute('aria-busy')).toBe('true');
      expect(picker.querySelector('[role="status"]')).toBeNull();
      expect(f.host.body.textContent).not.toContain('正在读取可选模型');
      expect(picker.querySelector<HTMLButtonElement>('[data-model-trigger]')!.disabled).toBe(true);
      await f.edit('准备页独立草稿');
      expect(
        f.host.querySelector<HTMLButtonElement>('button[aria-label="发送首条消息"]')!.disabled,
      ).toBe(true);
      await f.releaseModels();
      expect(f.input()).toBe(input);
      expect(promptValue(input)).toBe('准备页独立草稿');
      expect(picker.hasAttribute('aria-busy')).toBe(false);
      expect(picker.querySelector<HTMLButtonElement>('[data-model-trigger]')!.disabled).toBe(false);
      await f.click('Original A');
      await f.until(() => f.input('当前会话私有草稿') === input);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('会话中尚未发送的草稿');
    }
    expect(
      f.calls.some((call) =>
        ['conversation.send', 'submit', 'permission.mode'].includes(call.method),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('a missing workspace dims only the project while its original conversation sends and receives', async () => {
  const original: Message = {
    id: 'original-history',
    sessionId: 'a',
    runId: null,
    seq: '1',
    status: 'complete',
    role: 'user',
    content: '已保存且可阅读的原历史',
  };
  const f = fixture(true, false, 'auto', {
    workspaceUnavailable: 'a',
    messages: [original],
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    const result = await request(input);
    return input.method === 'submit'
      ? { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' }
      : result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    const project = f.host.querySelector<HTMLButtonElement>('.space-row-muted')!;
    expect(project.textContent).toContain('Workspace');
    expect(project.disabled).toBe(false);
    expect(project.closest('section')?.querySelector('.session-row:disabled')).toBeNull();
    await f.click('Original A');
    await f.until(() => !!f.host.body.textContent?.includes(original.content));
    expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
    await f.edit('继续这段对话', '当前会话私有草稿');
    const send = () => f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
    await f.until(() => send()?.disabled === false);
    await f.click('发送明确的新轮次');
    const submitted = f.calls.find((call) => call.method === 'submit')!;
    expect(submitted).toMatchObject({
      sessionId: 'a',
      intent: { kind: 'run.start', content: '继续这段对话' },
    });
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    const run = {
      id: 'new-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: submitted.intent.commandId,
      status: 'completed',
      isActive: false,
      createdAt: 1,
      finishedAt: 2,
      reason: null,
    } as Run;
    const saved = {
      ...original,
      id: 'saved-input',
      runId: run.id,
      seq: '2',
      content: '继续这段对话',
      sourceIds: [run.originCommandId],
    };
    const reply: Message = {
      ...original,
      id: 'new-reply',
      runId: run.id,
      seq: '3',
      role: 'assistant',
      content: '原会话的新回复',
    };
    await f.publishMessages([original, saved, reply], [run]);
    await f.until(() => !!f.host.body.textContent?.includes(reply.content));
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    f.holdSelection();
    await f.click('Other B');
    expect(f.host.querySelector('.space-row-muted')).toBe(project);
    await f.releaseSelection();
    await f.click('Original A');
    await f.until(() => !!f.host.body.textContent?.includes(reply.content));
    expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    expect(
      f.calls.some((call) => ['permission.mode', 'permission.trust'].includes(call.method)),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('a missing workspace retains composer permission changes and manual compression', async () => {
  const f = fixture(true, false, 'full', { workspaceUnavailable: true, canReadContext: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request.bind(bridge);
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method !== 'context.compressCurrent') return value;
    return {
      id: input.commandId!,
      kind: 'context.compress',
      sessionId: input.sessionId,
      originStoreId: 'store',
      status: 'applied',
      receipt: null,
    } as NativeResult;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    expect(permission.disabled).toBe(false);
    await act(async () => {
      permission.focus();
      permission.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () =>
      f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
    );
    await f.until(() => permission.getAttribute('aria-label') === 'Permission: Auto');
    expect(f.calls.find((call) => call.method === 'permission.mode')).toMatchObject({
      observationId: 1,
      mode: 'auto',
    });
    expect(f.calls.some((call) => call.method === 'permission.trust')).toBe(false);
    await f.edit('/compact', '当前会话私有草稿');
    await f.click('压缩当前会话上下文');
    expect(f.calls.find((call) => call.method === 'context.compressCurrent')).toMatchObject({
      sessionId: 'a',
      viewSelection: 1,
    });
    expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
  } finally {
    await f.close();
  }
});

test('a pending question in a missing workspace accepts an answer and retains the original Run stop action', async () => {
  const run = {
    id: 'waiting-run',
    configuration: chatRunConfiguration(),
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'original-waiting-command',
    status: 'waiting_interaction',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
  } as Run;
  const interaction = {
    id: 'original-question',
    originStoreId: 'store',
    sessionId: 'a',
    presentationSessionId: 'a',
    ancestry: ['a'],
    runId: run.id,
    executionId: 'waiting-tool',
    attempt: 1,
    kind: 'question',
    definitionId: 'ask_user',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['q1'],
            properties: {
              q1: {
                title: '原问题等待回答',
                type: 'object',
                properties: { text: { type: 'string', minLength: 1 } },
                required: ['text'],
                additionalProperties: false,
              },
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
  } as Interaction;
  const f = fixture(true, false, 'auto', {
    workspaceUnavailable: true,
    runs: [run],
    interactions: [interaction],
    executions: [
      {
        id: 'waiting-tool',
        sessionId: 'a',
        runId: run.id,
        originStoreId: 'store',
        kind: 'tool',
        definitionId: 'ask_user',
        definitionVersion: '1',
        status: 'running',
        result: null,
        resultRevision: '0',
        cancelRequestedAt: null,
      },
    ],
    messages: [
      {
        id: 'before-approval',
        sessionId: 'a',
        runId: run.id,
        sourceIds: [run.originCommandId],
        seq: '1',
        status: 'complete',
        role: 'user',
        content: '原任务等待审批',
      },
    ],
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(
      () => f.host.querySelector<HTMLButtonElement>('[aria-label="停止任务"]')?.disabled === false,
    );
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved A');
    const action = f.host.querySelector('.composer-actions button');
    expect(action?.getAttribute('aria-label')).toBe('停止任务');
    expect(f.host.querySelectorAll('[aria-label="停止任务"]')).toHaveLength(1);
    await f.click('取消回答');
    expect(f.calls.find((call) => call.method === 'interaction.answer')).toMatchObject({
      interactionId: interaction.id,
      revision: interaction.revision,
      answer: { kind: 'question', answers: null },
    });
    await f.click('停止任务');
    expect(f.calls.find((call) => call.method === 'caller.prepare')).toMatchObject({
      sessionId: 'a',
      intent: {
        kind: 'command.cancel',
        targetCommandId: run.originCommandId,
        expectedStoreId: 'store',
      },
    });
    expect(f.calls.some((call) => call.method === 'caller.submit')).toBe(true);
    expect(
      f.calls.some((call) =>
        ['submit', 'permission.trust', 'permission.mode'].includes(call.method),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test.each([
  ['web_fetch', 'builtin.web', true],
  ['web.search', 'builtin.web-search', true],
  ['shell.command', 'builtin.shell', false],
] as const)('a recovered %s approval in a missing workspace follows its original scope', async (definitionId, extensionId, canConfirm) => {
  const run = {
    id: 'recovered-run',
    configuration: {
      ...chatRunConfiguration(),
      tools: [{ id: definitionId, version: '1', extensionId }],
    },
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'original-command',
    status: 'waiting_interaction',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
  } satisfies Run;
  const interaction = {
    id: 'original-approval',
    originStoreId: 'store',
    sessionId: 'a',
    presentationSessionId: 'a',
    ancestry: ['a'],
    runId: run.id,
    executionId: 'waiting-tool',
    attempt: 1,
    kind: 'approval',
    definitionId,
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {
      definitionId,
      definitionVersion: '1',
      input:
        definitionId === 'web_fetch'
          ? { url: 'https://fixture.test' }
          : definitionId === 'web.search'
            ? { query: 'original query' }
            : { command: 'fixture' },
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
      ],
    },
    answer: null,
    revision: '3',
    acceptedDecisionRevision: null,
    state: 'pending',
  } as Interaction;
  const f = fixture(true, false, 'accept_edits', {
    workspaceUnavailable: true,
    runs: [run],
    interactions: [interaction],
    messages: [
      {
        id: 'before-approval',
        sessionId: 'a',
        runId: run.id,
        sourceIds: [run.originCommandId],
        seq: '1',
        status: 'complete',
        role: 'user',
        content: '原任务等待审批',
      },
    ],
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const approval = () =>
      f.host.querySelector<HTMLButtonElement>('.tool-approval-form button.primary');
    await f.until(() => approval()?.disabled === !canConfirm);
    expect(f.host.querySelector('.tool-approval-form')).not.toBeNull();
    expect(f.calls.filter((call) => call.method === 'interaction.answer')).toEqual([]);
    if (canConfirm) {
      await act(async () => approval()!.click());
      expect(f.calls.filter((call) => call.method === 'interaction.answer')).toMatchObject([
        {
          interactionId: interaction.id,
          revision: interaction.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        },
      ]);
    }
  } finally {
    await f.close();
  }
});

test('Session switches highlight the pending target without reviving the retired row while the chosen conversation is loading', async () => {
  const f = fixture(true);
  const activeRows = () =>
    [...f.host.querySelectorAll('.session-row[aria-current="page"]')].map((row) =>
      row.getAttribute('aria-label'),
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(activeRows()).toEqual(['Original A']);
    for (const entry of [undefined, '新对话', '在 Workspace 中新建对话']) {
      await f.click('Original A');
      expect(activeRows()).toEqual(['Original A']);
      if (entry) {
        await f.click(entry);
        expect(activeRows()).toEqual([]);
      }
      f.holdSelection();
      await f.click('Other B');
      expect(activeRows()).toEqual(['Other B']);
      expect(f.host.querySelector('.session-row.selected')?.getAttribute('aria-label')).toBe(
        'Other B',
      );
      await f.refreshWhileSelecting();
      expect(activeRows()).toEqual(['Other B']);
      await f.releaseSelection();
      expect(activeRows()).toEqual(['Other B']);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    }
    await f.click('Original A');
    f.holdSelection();
    await f.click('Other B');
    await f.click('Original A');
    expect(activeRows()).toEqual(['Original A']);
    await f.releaseSelection();
    expect(activeRows()).toEqual(['Original A']);
    expect(
      f.calls.some((call) =>
        ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
      ),
    ).toBe(false);
  } finally {
    await f.releaseSelection();
    await f.close();
  }
});

for (const withHistory of [true, false]) {
  test(`a first Session selection waits for confirmed ${withHistory ? 'history' : 'empty history'} before showing content or an empty state`, async () => {
    const f = fixture(true, true, 'accept_edits', {
      withoutSelection: true,
      messages: withHistory
        ? [
            {
              id: 'saved-user-message',
              sessionId: 'a',
              runId: 'saved-run',
              seq: '1',
              role: 'user',
              status: 'complete',
              content: 'The original saved conversation',
            },
          ]
        : [],
    });
    const expectLoading = () => {
      expect(f.host.querySelector('.new-conversation-welcome') === null).toBe(true);
      expect(f.host.querySelector('.welcome') === null).toBe(true);
      expect(f.host.querySelector('.conversation-loading') !== null).toBe(true);
      expect(f.host.querySelector('.conversation-viewport')?.getAttribute('aria-busy')).toBe(
        'true',
      );
      expect(f.host.querySelector('.message.user') === null).toBe(true);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
      f.holdSelection();
      f.holdModels();
      f.holdHistory();
      await f.click('Original A');
      expectLoading();
      await f.refreshWhileSelecting();
      expectLoading();
      await f.releaseSelection();
      expect(f.modelsHeld()).toBe(true);
      expectLoading();
      await f.releaseModels();
      expectLoading();
      await f.releaseHistory();
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
      if (withHistory) {
        expect(f.host.querySelector('.welcome')).toBeNull();
        expect(f.host.querySelector('.message.user')?.textContent).toContain(
          'The original saved conversation',
        );
      } else {
        expect(f.host.querySelector('.message.user')).toBeNull();
        expect(f.host.querySelector('.welcome')).not.toBeNull();
      }
      expect(f.calls.filter((call) => call.method === 'select')).toHaveLength(1);
      expect(
        f.calls.some((call) =>
          ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
        ),
      ).toBe(false);
    } finally {
      await f.releaseSelection();
      await f.releaseModels();
      await f.releaseHistory();
      await f.close();
    }
  });
}

test('a held cached Session switch restores the target draft and controls together while Main confirmation gates writes', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('A own draft', '当前会话私有草稿');
    await f.click('Other B');
    await f.edit('B own draft', '当前会话私有草稿');
    await f.click('Original A');
    const input = f.input('当前会话私有草稿'),
      model = f.host.querySelector('[data-model-trigger]');
    f.holdSelection();
    await f.click('Other B');
    expect(f.input('当前会话私有草稿') === input).toBe(true);
    expect(promptValue(input)).toBe('B own draft');
    expect(input?.hasAttribute('readonly')).toBe(true);
    expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
    expect(f.host.querySelector('[data-model-trigger]') === model).toBe(true);
    expect((model as HTMLButtonElement).disabled).toBe(true);
    await f.refreshWhileSelecting();
    expect(f.input('当前会话私有草稿') === input).toBe(true);
    expect(promptValue(input)).toBe('B own draft');
    expect(f.host.querySelector('[data-model-trigger]') === model).toBe(true);
    const send = f.host.querySelector<HTMLButtonElement>('button[aria-label="发送明确的新轮次"]')!;
    expect(send.disabled).toBe(true);
    await act(async () => send.click());
    await f.releaseSelection();
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('B own draft');
    expect(f.host.querySelector('[data-model-trigger]')).toBe(model);
    expect(
      f.calls.some((call) =>
        ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('settings retain the painted draft and only catch up messages when the overlay closes', async () => {
  const f = fixture();
  async function openSettings() {
    await act(() => {
      const trigger = f.host.querySelector<HTMLButtonElement>('button[aria-label="打开设置"]')!;
      trigger.focus();
      trigger.click();
    });
  }
  const conversationReads = () =>
    f.calls.filter((call) => ['attach', 'select', 'messages', 'draft.read'].includes(call.method));
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('unsent settings draft 雪🙂', '当前会话私有草稿');
    const input = f.input('当前会话私有草稿')!;
    const page = f.host.querySelector<HTMLElement>('.client-panels')!;
    const settingsButton = page.querySelector<HTMLButtonElement>('button[aria-label="打开设置"]')!;
    expect(settingsButton.textContent).toBe('设置');
    const settingsFooter = page.querySelector('.sidebar-settings-footer')!;
    expect(settingsFooter.contains(settingsButton)).toBe(true);
    expect(settingsFooter.previousElementSibling?.classList.contains('workspace-directory')).toBe(
      true,
    );
    expect(page.querySelector('.sidebar')?.lastElementChild).toBe(settingsFooter);
    expect(page.querySelector('.sidebar-utilities')).toBeNull();
    expect(settingsButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    const reads = [...conversationReads()];
    const catchUp = expect.objectContaining({
      method: 'messages',
      sessionId: 'a',
      afterSeq: '0',
    });
    await openSettings();
    const dialog = f.host.querySelector<HTMLElement>('.desktop-settings-dialog[role="dialog"]');
    expect(dialog).not.toBeNull();
    const closeButtons = dialog!.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="关闭设置"]',
    );
    expect(closeButtons).toHaveLength(1);
    const closeSettings = closeButtons[0]!;
    expect(closeSettings.disabled).toBe(false);
    expect(closeSettings.tabIndex).toBe(0);
    const navigation = dialog!.querySelector('.native-settings-rail nav')!;
    const navigationButtons = [...navigation.querySelectorAll('button')];
    expect(navigationButtons.map((button) => button.textContent)).toEqual([
      '常规',
      '外观',
      '提供商与模型',
      '插件',
    ]);
    for (const button of navigationButtons) {
      expect(button.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
      expect(button.querySelector('svg[tabindex]')).toBeNull();
    }
    expect(page.style.opacity).toBe('');
    expect(page.style.pointerEvents).toBe('');
    expect(page.hasAttribute('inert')).toBe(false);
    expect(f.host.querySelector('.native-settings-backdrop') !== null).toBe(true);
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
    const modelReads = f.calls.filter((call) => call.method === 'settings.models.read').length;
    await f.click('提供商与模型');
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(
      modelReads + 1,
    );
    expect(f.host.querySelector('.settings-model-current')).toBeNull();
    expect(f.host.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
    expect(f.host.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(
      f.host.querySelectorAll(
        '[aria-label="默认模型"], [aria-label="选择默认模型"], [aria-label="搜索默认模型"], [aria-label^="设为默认 "]',
      ),
    ).toHaveLength(0);
    expect(f.host.querySelectorAll('[aria-label="提供商列表"]')).toHaveLength(1);
    expect(f.host.querySelectorAll('[role="switch"][aria-label^="启用模型 "]')).toHaveLength(0);
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('[aria-label="管理 其他模型 的模型"]')!.focus(),
    );
    await f.click('管理 其他模型 的模型');
    expect(
      f.host
        .querySelector<HTMLInputElement>('[role="switch"][aria-label="启用模型 model"]')
        ?.getAttribute('aria-checked') === 'true',
    ).toBe(true);
    const managerTrigger = f.host.querySelector<HTMLButtonElement>(
      '[aria-label="管理 其他模型 的模型"]',
    )!;
    const manager = f.host.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="其他模型 的模型管理"]',
    )!;
    expect(manager).not.toBeNull();
    expect(manager.closest('.desktop-settings')).not.toBeNull();
    const search = manager.querySelector('input[type="search"][aria-label="搜索 其他模型 的模型"]');
    expect(search).not.toBeNull();
    expect(f.host.activeElement === search).toBe(true);
    expect(f.host.querySelector('.settings-content')!.contains(manager)).toBe(false);
    await act(async () => {
      manager.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(f.host.querySelector('[aria-label="其他模型 的模型管理"]')).toBeNull();
    expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
    expect(f.host.activeElement === managerTrigger).toBe(true);
    await f.click('管理 其他模型 的模型');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const outside = f.host.querySelector<HTMLElement>('.native-settings-rail')!;
      outside.dispatchEvent(
        new f.dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }),
      );
      outside.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.host.querySelector('[aria-label="其他模型 的模型管理"]') === null).toBe(true);
    expect(f.host.querySelector('.desktop-settings-dialog')).toBe(dialog);
    expect(conversationReads()).toEqual(reads);
    await act(async () => closeSettings.focus());
    expect(f.host.activeElement).toBe(closeSettings);
    await act(async () => closeSettings.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(f.host.querySelector('.desktop-settings-dialog')).toBeNull();
    expect(f.host.activeElement).toBe(settingsButton);
    expect(f.host.querySelector('.client-panels')).toBe(page);
    expect(page.style.opacity).toBe('');
    expect(page.style.pointerEvents).toBe('');
    expect(page.hasAttribute('inert')).toBe(false);
    expect(page.hasAttribute('aria-hidden')).toBe(false);
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
    expect(f.selected()).toBe('a');
    expect(conversationReads()).toEqual([...reads, catchUp]);
    await openSettings();
    await f.click('提供商与模型');
    expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(
      modelReads + 2,
    );
    expect(f.host.querySelector('.settings-model-current')).toBeNull();
    expect(f.host.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
    expect(f.host.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
    expect(
      f.host.querySelectorAll(
        '[aria-label="默认模型"], [aria-label="选择默认模型"], [aria-label="搜索默认模型"], [aria-label^="设为默认 "]',
      ),
    ).toHaveLength(0);
    expect(f.host.querySelectorAll('[aria-label="提供商列表"]')).toHaveLength(1);
    await act(async () => {
      f.host.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(f.host.querySelector('.desktop-settings-dialog')).toBeNull();
    expect(f.host.activeElement).toBe(settingsButton);
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
    expect(conversationReads()).toEqual([...reads, catchUp, catchUp]);
    expect(f.calls.some((call) => call.method === 'conversation.send')).toBe(false);
  } finally {
    await f.close();
  }
});

test('provider configuration replaces the list and asks before discarding a changed editor', async () => {
  const f = fixture();
  const pressEscape = async () => {
    await act(async () => {
      f.host.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('provider settings draft', '当前会话私有草稿');
    const input = f.input('当前会话私有草稿');
    await f.click('打开设置');
    await f.click('提供商与模型');
    await f.click('新增提供商');
    const shell = f.host.querySelector('.desktop-settings')!;
    const main = shell.querySelector('.settings-content')!;
    const rail = shell.querySelector('.settings-editor-panel')!;
    expect(rail.parentElement).toBe(main.parentElement);
    expect(main.parentElement?.classList.contains('native-settings-workspace')).toBe(true);
    expect(rail).toBe(main.parentElement!.lastElementChild!);
    expect(rail.querySelector('.right-sidebar form')).not.toBeNull();
    expect(rail.querySelector('form.right-sidebar-editor')).not.toBeNull();
    expect(rail.querySelector('.right-sidebar-editor-body')).not.toBeNull();
    expect(rail.querySelector('.right-sidebar-editor-footer')).not.toBeNull();
    expect(main.querySelector('form')).toBeNull();
    expect(main.querySelectorAll('.provider-instance')).toHaveLength(0);
    expect(f.host.activeElement?.getAttribute('aria-label')).toBe('服务商预设');
    const preset = rail.querySelector<HTMLButtonElement>('[aria-label="服务商预设"]')!;
    expect(preset.getAttribute('role')).toBe('combobox');
    expect(preset.dataset.slot).toBe('select-trigger');
    expect(preset.textContent).toBe('OpenAI');
    await act(async () =>
      preset.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    expect(f.host.querySelector('[role="listbox"]')).not.toBeNull();
    await pressEscape();
    expect(f.host.querySelector('[role="listbox"]')).toBeNull();
    expect(rail.querySelector('form')).not.toBeNull();
    expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
    expect(f.host.activeElement).toBe(preset);
    expect(rail.querySelectorAll('.provider-preset')).toHaveLength(0);
    expect(rail.textContent).not.toContain('更换预设');
    expect(rail.textContent).not.toContain('提供商提交结果');
    const editSecret = async (value: string) =>
      act(async () => {
        const secret = rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!;
        Object.getOwnPropertyDescriptor(
          f.dom.window.HTMLInputElement.prototype,
          'value',
        )!.set!.call(secret, value);
        secret.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
      });
    await editSecret('escape-only-secret');
    const origin = [...main.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === '新增提供商',
    )!;
    await pressEscape();
    expect(rail.querySelector('form') !== null).toBe(true);
    expect(f.host.querySelector('.native-settings-discard') !== null).toBe(true);
    await f.click('继续编辑');
    expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe(
      'escape-only-secret',
    );
    await pressEscape();
    await f.click('放弃更改');
    expect(rail.querySelector('form')).toBeNull();
    expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
    expect(f.host.activeElement).toBe(origin);
    await f.click('新增提供商');
    expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe('');
    await editSecret('navigation-only-secret');
    await f.click('常规');
    await f.click('放弃更改');
    expect(rail.querySelector('form')).toBeNull();
    await f.click('提供商与模型');
    expect(rail.querySelector('form')).toBeNull();
    await f.click('新增提供商');
    expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe('');
    await editSecret('return-only-secret');
    await f.click('关闭设置');
    await f.click('放弃更改');
    expect(f.host.querySelector('.settings-editor-panel')).toBeNull();
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('provider settings draft');
    expect(
      f.calls.some(
        (call) => call.method === 'settings.providers.save' || call.method === 'conversation.send',
      ),
    ).toBe(false);
    expect(
      f.calls.filter((call) => call.method === 'settings.providers.close').length,
    ).toBeGreaterThanOrEqual(3);
  } finally {
    await f.close();
  }
});

test('original current-Session permission menu uses the observed command, preserves drafts and scopes Full confirmation', async () => {
  const f = fixture(true, false);
  const confirmations: {
    request: import('../../src/native-bridge').NativeFullPermissionConfirmationRequest;
    resolve(value: boolean): void;
  }[] = [];
  const cancelledConfirmations: string[] = [];
  Object.assign(f.dom.window.kiteNative!, {
    confirmFullPermission(
      request: import('../../src/native-bridge').NativeFullPermissionConfirmationRequest,
    ) {
      return new Promise<boolean>((resolve) => confirmations.push({ request, resolve }));
    },
    cancelFullPermissionConfirmation(requestId: string) {
      cancelledConfirmations.push(requestId);
    },
  });
  const permission = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
  const mutations = () => f.calls.filter((call) => call.method === 'permission.mode');
  async function choose(index: number) {
    await act(async () => {
      permission().focus();
      permission().dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () => {
      const item = f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[index]!;
      expect(item).toBeDefined();
      const mouseDown = new f.dom.window.MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
      });
      item.dispatchEvent(mouseDown);
      expect(mouseDown.defaultPrevented).toBe(false);
      item.click();
    });
  }
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    expect(f.host.querySelector('.connection')).toBeNull();
    expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
    expect(f.host.body.textContent).not.toContain('会话工具');
    const ordinaryCalls = [...f.calls];
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
    expect(f.calls).toEqual(ordinaryCalls);
    await f.edit('retained current draft 雪🙂', '当前会话私有草稿');
    expect(permission().getAttribute('aria-label')).toBe('Permission: Request Approval');
    expect(permission().disabled).toBe(false);
    expect(mutations()).toHaveLength(0);
    const tools = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === '会话工具',
    )!;
    if (tools.getAttribute('aria-expanded') !== 'true') await f.click('会话工具');
    expect(f.host.querySelectorAll('input[name="permission-mode"]')).toHaveLength(0);
    expect(f.host.body.textContent).toContain('模式只读。');
    expect(
      [...f.host.querySelectorAll('button')].some(
        (button) => button.textContent === '信任所显示的范围',
      ),
    ).toBe(true);
    expect(mutations()).toHaveLength(0);
    f.trustWorkspace();
    await f.click('Other B');
    await f.click('Original A');
    expect(permission().disabled).toBe(false);
    expect(f.host.querySelectorAll('input[name="permission-mode"]')).toHaveLength(3);
    await choose(1);
    expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
    expect(mutations()).toHaveLength(1);
    expect(mutations()[0]).toMatchObject({
      generation: 1,
      observationId: 1,
      mode: 'auto',
      makeDefault: false,
    });
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('retained current draft 雪🙂');
    await choose(2);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]!.request.language).toBe('en');
    expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
    expect(permission().disabled).toBe(true);
    await act(async () => confirmations[0]!.resolve(false));
    expect(mutations()).toHaveLength(1);
    await choose(2);
    const staleConfirmation = confirmations[1]!;
    await f.click('Other B');
    expect(cancelledConfirmations).toContain(staleConfirmation.request.requestId);
    await act(async () => staleConfirmation.resolve(true));
    expect(mutations()).toHaveLength(1);
    expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
    await choose(2);
    const currentConfirmation = confirmations[2]!;
    expect(currentConfirmation.request.requestId).not.toBe(staleConfirmation.request.requestId);
    expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
    await act(async () => currentConfirmation.resolve(true));
    expect(mutations()).toHaveLength(2);
    expect(mutations()[1]).toMatchObject({ observationId: 2, mode: 'full', makeDefault: false });
    expect(permission().getAttribute('aria-label')).toBe('Permission: Full');
    await f.click('Original A');
    expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('retained current draft 雪🙂');
    expect(
      f.calls.filter((call) =>
        ['submit', 'conversation.send', 'caller.submit'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test.each([
  'confirm',
  'cancel',
  'permission conflict',
] as const)('Native Full confirmation survives tool and approval refreshes until %s', async (decision) => {
  const fixtureStoreId = 'store';
  const f = fixture(true, true, 'auto', {
    runs: [
      {
        id: 'active-run',
        configuration: chatRunConfiguration(),
        sessionId: 'a',
        originStoreId: fixtureStoreId,
        originCommandId: 'original-command',
        status: 'running',
        isActive: true,
        createdAt: 1,
        finishedAt: null,
        reason: null,
      } as Run,
    ],
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const requests: { id: string; decide: (accepted: boolean) => void }[] = [];
  const cancelled: string[] = [];
  const request = bridge.request.bind(bridge);
  const mutations: Extract<NativeRequest, { method: 'permission.mode' }>[] = [];
  let phase: 'ready' | 'refreshing' | 'tool' | 'approval' = 'ready';
  Object.assign(bridge, {
    confirmFullPermission(
      input: import('../../src/native-bridge').NativeFullPermissionConfirmationRequest,
    ) {
      return new Promise<boolean>((decide) => requests.push({ id: input.requestId, decide }));
    },
    cancelFullPermissionConfirmation(id: string) {
      cancelled.push(id);
    },
  });
  bridge.request = async (input) => {
    if (input.method === 'permission.mode') {
      mutations.push(input);
      return request({ ...input, observationId: 1 });
    }
    const value = await request(input);
    if (input.method !== 'state' || !value || !('selection' in value) || !value.selection)
      return value;
    if (phase === 'refreshing')
      return {
        ...value,
        selection: {
          ...value.selection,
          viewLoading: true,
          permissionUnavailable: true,
          permissions: undefined,
        },
      };
    if (phase === 'ready') return value;
    const selection = value.selection;
    const execution = {
      id: 'held-tool',
      sessionId: 'a',
      runId: 'active-run',
      originStoreId: fixtureStoreId,
      kind: 'tool',
      definitionId: 'shell',
      definitionVersion: '1',
      status: phase === 'approval' ? 'planned' : 'succeeded',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    } as Execution;
    const approval = {
      id: 'new-approval',
      originStoreId: fixtureStoreId,
      sessionId: 'a',
      presentationSessionId: 'a',
      ancestry: ['a'],
      runId: 'active-run',
      executionId: execution.id,
      attempt: 1,
      kind: 'approval',
      definitionId: 'shell',
      definitionVersion: '1',
      inputDigest: 'digest',
      policyRevision: 'policy',
      requiredRefs: [],
      request: { command: 'Get-Location' },
      answer: null,
      revision: '1',
      acceptedDecisionRevision: null,
      state: 'pending',
    } as Interaction;
    return {
      ...value,
      selection: {
        ...selection,
        viewGeneration: selection.viewGeneration + (phase === 'tool' ? 1 : 2),
        permissions: selection.permissions && {
          ...selection.permissions,
          observationId: 31,
          mode: {
            ...selection.permissions.mode,
            revision:
              phase === 'approval' && decision === 'permission conflict'
                ? '1'
                : selection.permissions.mode.revision,
          },
        },
        runs: selection.runs.map((run) =>
          phase === 'approval' ? { ...run, status: 'waiting_interaction' } : run,
        ),
        executions: [execution],
        interactions: phase === 'approval' ? [approval] : [],
      },
    };
  };
  const permission = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
  async function chooseFull() {
    await act(async () => {
      permission().focus();
      permission().dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () => {
      f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[2]!.click();
    });
  }
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('retained draft', '当前会话私有草稿');
    await chooseFull();
    expect(requests).toHaveLength(1);
    const beforeUpdate = requests[0]!;
    expect(cancelled).toEqual([]);
    expect(mutations).toHaveLength(0);

    const originalPermission = permission();
    const originalDraft = f.input('当前会话私有草稿');
    for (const next of ['refreshing', 'tool', 'refreshing'] as const) {
      phase = next;
      await f.refreshFacts();
      expect(requests).toEqual([beforeUpdate]);
      expect(cancelled).toEqual([]);
      expect(mutations).toHaveLength(0);
      expect(permission()).toBe(originalPermission);
      expect(f.input('当前会话私有草稿')).toBe(originalDraft);
      expect(permission().getAttribute('aria-busy')).toBe('true');
      expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
    }

    // The user can make the original decision while Main is still refreshing.
    if (decision !== 'cancel') await act(async () => beforeUpdate.decide(true));
    expect(mutations).toHaveLength(0);
    expect(f.host.querySelector('[aria-label="approval new-approval"]')).toBeNull();
    phase = 'approval';
    await f.refreshFacts();
    if (decision === 'cancel') {
      expect(f.host.querySelectorAll('[aria-label="approval new-approval"]')).toHaveLength(1);
      expect(permission().getAttribute('aria-busy')).toBe('true');
      expect(cancelled).toEqual([]);
      await act(async () => beforeUpdate.decide(false));
    }
    await f.until(
      () => permission()?.disabled === false && permission().dataset.readGated !== 'true',
    );
    expect(f.host.querySelectorAll('[aria-label="approval new-approval"]')).toHaveLength(1);
    expect(f.input('当前会话私有草稿')).toBe(originalDraft);
    expect(promptValue(originalDraft)).toBe('retained draft');
    expect(requests).toEqual([beforeUpdate]);
    expect(cancelled).toEqual([]);
    if (decision === 'confirm') {
      expect(mutations).toHaveLength(1);
      expect(mutations[0]).toMatchObject({ observationId: 31, mode: 'full', makeDefault: false });
      expect(permission().getAttribute('aria-label')).toBe('Permission: Full');
    } else {
      expect(mutations).toHaveLength(0);
      expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
      if (decision === 'permission conflict') {
        expect(f.host.body.textContent).toContain('权限状态已变化，请按最新模式重新选择。');
      }
      await chooseFull();
      expect(requests).toHaveLength(2);
      expect(requests[1]!.id).not.toBe(beforeUpdate.id);
      await act(async () => requests[1]!.decide(false));
      expect(mutations).toHaveLength(0);
    }
  } finally {
    await f.close();
  }
});

test('a held permission change preserves the send icon while genuine input submission shows sending', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let releasePermission!: () => void, releaseInput!: () => void;
  const permissionWait = new Promise<void>((resolve) => {
    releasePermission = resolve;
  });
  const inputWait = new Promise<void>((resolve) => {
    releaseInput = resolve;
  });
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'permission.mode') await permissionWait;
    if (input.method === 'submit') await inputWait;
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('stable send icon 雪🙂', '当前会话私有草稿');
    const input = f.input('当前会话私有草稿');
    const send = f.host.querySelector<HTMLButtonElement>('.composer-action[type="submit"]')!;
    const icon = () => [...send.querySelectorAll('path')].map((path) => path.getAttribute('d'));
    const initialIcon = icon();
    const edit = f.host.querySelector<HTMLButtonElement>('.space-new-session')!;
    const more = f.host.querySelector<HTMLButtonElement>('.space-more')!;
    expect(send.disabled).toBe(false);
    await act(async () => {
      const trigger = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      trigger.focus();
      trigger.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () =>
      f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
    );
    expect(f.calls.filter((call) => call.method === 'permission.mode')).toHaveLength(1);
    const heldPermission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    expect(heldPermission.getAttribute('aria-label')).toBe('Permission: Auto, changing');
    expect(heldPermission.getAttribute('aria-disabled')).toBe('true');
    expect(heldPermission.disabled).toBe(false);
    expect(send.disabled).toBe(true);
    expect(send.getAttribute('aria-busy')).toBeNull();
    expect(icon()).toEqual(initialIcon);
    expect(f.host.querySelector('.space-new-session')).toBe(edit);
    expect(f.host.querySelector('.space-more')).toBe(more);
    expect(edit.disabled).toBe(false);
    expect(more.disabled).toBe(false);
    await act(async () => send.click());
    expect(f.selected()).toBe('a');
    expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
    expect(f.calls.some((call) => call.method === 'workspace.remove')).toBe(false);
    expect(f.input('当前会话私有草稿')).toBe(input);
    expect(promptValue(input)).toBe('stable send icon 雪🙂');
    await act(async () => releasePermission());
    expect(heldPermission.getAttribute('aria-label')).toBe('Permission: Auto');
    expect(heldPermission.disabled).toBe(false);
    expect(send.disabled).toBe(false);
    expect(icon()).toEqual(initialIcon);
    expect(edit.disabled).toBe(false);
    expect(more.disabled).toBe(false);
    await act(async () => send.click());
    expect(send.disabled).toBe(true);
    expect(send.getAttribute('aria-busy')).toBe('true');
    expect(icon()).not.toEqual(initialIcon);
    await act(async () => send.click());
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    await act(async () => releaseInput());
    expect(send.hasAttribute('aria-busy')).toBe(false);
    expect(icon()).toEqual(initialIcon);
  } finally {
    await act(async () => {
      releasePermission();
      releaseInput();
    });
    await f.close();
  }
});

test('ordinary permission mode progress stays in its trigger while unknown and failed results retain recovery', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let rows: NativeState['permissionSubmissions'] = [];
  bridge.request = async (input) => {
    const value = await request(input);
    return input.method === 'state' && value && 'permissionSubmissions' in value
      ? { ...value, permissionSubmissions: rows }
      : value;
  };
  const mode: NativeState['permissionSubmissions'][number] = {
    sessionId: 'a',
    rootSessionId: 'a',
    workspaceId: 'w',
    kind: 'permission.mode',
    phase: 'saved',
    intent: {
      expectedStoreId: 'store',
      commandId: 'original-mode',
      mode: 'auto',
      makeDefault: false,
      ifRevision: '0',
      ifDefaultRevision: '0',
    },
  };
  const notice = () => f.host.querySelector<HTMLElement>('[aria-label="项目授权结果"]');
  const trigger = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('stable permission draft 雪🙂', '当前会话私有草稿');
    const input = f.input('当前会话私有草稿');
    const conversation = f.host.querySelector('.conversation-viewport');
    for (const phase of ['saved', 'submitting', 'applied', 'unknown', 'failed'] as const) {
      rows = [
        { ...mode, phase, ...(phase === 'failed' ? { error: 'permission_fixture_failure' } : {}) },
      ];
      await f.refreshFacts();
      expect(notice()).toBeNull();
      const pending = ['saved', 'submitting', 'unknown'].includes(phase);
      expect(trigger().disabled).toBe(false);
      expect(trigger().getAttribute('aria-disabled')).toBe(pending ? 'true' : null);
      expect(trigger().getAttribute('aria-busy')).toBe(pending ? 'true' : null);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('stable permission draft 雪🙂');
      expect(f.host.querySelector('.conversation-viewport')).toBe(conversation);
      if (phase === 'unknown') {
        await f.until(() => f.calls.some((call) => call.method === 'lookupPermission'));
        expect(f.host.body.textContent).not.toContain('查询原权限选择');
        expect(f.calls.filter((call) => call.method === 'lookupPermission')).toEqual([
          { method: 'lookupPermission', generation: 1, commandId: 'original-mode' },
        ]);
      }
      if (phase === 'failed') expect(notice()).toBeNull();
    }
    for (const phase of ['saved', 'submitting'] as const) {
      rows = [
        {
          ...mode,
          kind: 'workspace.trust',
          phase,
          intent: {
            expectedStoreId: 'store',
            commandId: 'original-trust',
            trusted: true,
            ifRevision: '0',
            canonicalIdentity: 'a'.repeat(64),
            externalReadScopeDigest: 'b'.repeat(64),
          },
        },
      ];
      await f.refreshFacts();
      expect(notice()).toBeNull();
    }
    for (const foreign of [
      { sessionId: 'b' },
      { intent: { ...mode.intent, expectedStoreId: 'other' } },
    ]) {
      rows = [{ ...mode, phase: 'unknown', ...foreign }];
      await f.refreshFacts();
      expect(notice()).toBeNull();
    }
    expect(
      f.calls.filter((call) =>
        ['permission.mode', 'permission.trust', 'submit', 'conversation.send'].includes(
          call.method,
        ),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('global preparation selects the default first space while project entries, manual choices and refresh keep their scope', async () => {
  const f = fixture();
  const project = () => f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('新对话');
    expect(project().textContent).toBe('Workspace');
    expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toBe('main');
    await f.edit('keep this preparation');
    await f.click('在 Ordinary directory 中新建对话');
    expect(project().textContent).toBe('Ordinary directory');
    await f.until(() => f.host.activeElement === f.input());
    await f.click('项目');
    await act(async () => {
      const item = [
        ...f.host.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="项目"] button'),
      ].find((element) => element.textContent === 'Workspace');
      expect(item).toBeDefined();
      item!.click();
    });
    expect(project().textContent).toBe('Workspace');
    f.setWorkspaceOrder(['empty', 'w']);
    await f.refreshFacts();
    expect(project().textContent).toBe('Workspace');
    await f.click('Original A');
    await f.click('新对话');
    expect(project().textContent).toBe('Ordinary directory');
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(promptValue(f.input())).toBe('keep this preparation');
    expect(
      f.calls.filter((call) =>
        ['createSession', 'conversation.send', 'submit'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('startup preparation selects the default first space after directory loading and leaves an empty directory unselected', async () => {
  for (const workspaceIds of [['empty', 'w'], []] as const) {
    const f = fixture(false, true, 'accept_edits', {
      withoutSelection: true,
      workspaceIds,
      holdDirectory: true,
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      expect(f.input()).toBeNull();
      expect(f.calls.some((call) => call.method === 'conversation.branch')).toBe(false);
      await f.releaseDirectory();
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe(
        workspaceIds.length ? 'Ordinary directory' : '选择项目',
      );
      await act(async () => {
        const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
        project.focus();
        project.click();
      });
      const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
      expect(menu).not.toBeNull();
      const search = menu.querySelector<HTMLInputElement>('input[aria-label="搜索项目"]')!;
      expect(f.host.activeElement).toBe(search);
      const projects = () => [...menu.querySelectorAll('button[aria-pressed]')];
      expect(projects()).toHaveLength(workspaceIds.length);
      expect(menu.querySelector('button:not([aria-pressed])')?.textContent).toBe('添加项目…');
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(
          f.dom.window.HTMLInputElement.prototype,
          'value',
        )!.set!;
        setValue.call(search, '  WORK  ');
        search.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
      });
      expect(projects().map((row) => row.textContent)).toEqual(
        workspaceIds.length ? ['Workspace'] : [],
      );
      expect(menu.querySelector('[role="status"]')?.textContent).toBe(
        workspaceIds.length ? undefined : '没有匹配的项目',
      );
      await act(async () => {
        search.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      expect(f.host.querySelector('[role="dialog"][aria-label="项目"]')).toBeNull();
      await f.until(() => f.host.activeElement?.getAttribute('aria-label') === '项目');
      await f.click('项目');
      const reopened = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
      expect(reopened.querySelector<HTMLInputElement>('input')?.value).toBe('');
      expect(reopened.querySelectorAll('button[aria-pressed]')).toHaveLength(workspaceIds.length);
      expect(reopened.querySelector('[aria-pressed="true"]')?.textContent).toBe(
        workspaceIds.length ? 'Ordinary directory' : undefined,
      );
      await act(async () => {
        reopened.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      await f.edit('new preparation draft');
      expect(promptValue(f.input())).toBe('new preparation draft');
      expect(
        f.calls
          .filter((call) => call.method === 'conversation.branch')
          .map((call) => call.workspaceId),
      ).toEqual(workspaceIds.length ? ['empty'] : []);
      if (!workspaceIds.length)
        expect(
          f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled,
        ).toBe(true);
      expect(
        f.calls.filter((call) =>
          ['createSession', 'conversation.send', 'submit'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      await f.releaseDirectory();
      await f.close();
    }
  }
});

test('new conversation can select a global skill before choosing a project', async () => {
  const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const pending = Promise.withResolvers<void>();
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'workspace.pick') {
      f.setWorkspaceOrder(['empty']);
      return { kind: 'workspace.picked', workspaceId: 'empty' };
    }
    if (input.method !== 'input.references.search') return request(input);
    f.calls.push(input);
    if (fail) {
      await pending.promise;
      throw Error('catalogue unavailable');
    }
    return {
      kind: 'input.references.search',
      entries: [
        { kind: 'skill', id: 'office.xlsx', name: 'xlsx', source: 'builtin' },
        { kind: 'skill', id: 'user-review', name: 'review', source: 'user' },
        ...(input.workspaceId
          ? [
              {
                kind: 'skill' as const,
                id: 'project-review',
                name: 'project-review',
                source: 'workspace' as const,
              },
              {
                kind: 'file' as const,
                id: 'README.md',
                name: 'README.md',
                detail: 'README.md',
                uri: 'file:///ordinary/README.md',
              },
            ]
          : []),
      ],
    };
  };
  const options = () => [
    ...f.host.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
  ];
  const typeReference = async (value: string) => {
    await act(async () => f.input()!.focus());
    await f.edit(value);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await typeReference('@');
    await f.until(() => f.calls.some((call) => call.method === 'input.references.search'));
    expect(f.host.querySelector('[role="listbox"][aria-busy="true"]')).not.toBeNull();
    expect(options()).toHaveLength(0);
    await act(async () => pending.resolve());
    await f.until(() => Boolean(f.host.querySelector('.prompt-reference-empty')));
    expect(promptValue(f.input())).toBe('@');
    expect(f.dom.window.document.activeElement).toBe(f.input());

    fail = false;
    await typeReference('');
    await typeReference('@');
    await f.until(() => options().length === 2);
    expect(options().map((option) => option.textContent)).toEqual(['xlsx内置', 'review用户']);
    await act(async () => options()[1]!.click());
    expect(f.host.querySelector('.prompt-editor-ink [data-prompt-mention]')?.textContent).toBe(
      '@review',
    );
    expect(f.host.querySelector('[role="listbox"]')).toBeNull();
    expect(f.dom.window.document.activeElement).toBe(f.input());
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      true,
    );
    expect(f.calls.filter((call) => call.method === 'input.references.search')).toEqual([
      {
        method: 'input.references.search',
        generation: 1,
        expectedStoreId: 'store',
        sessionId: 'new-conversation',
        query: '',
      },
      {
        method: 'input.references.search',
        generation: 1,
        expectedStoreId: 'store',
        sessionId: 'new-conversation',
        query: '',
      },
    ]);
    await act(async () => {
      const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
      project.focus();
      project.click();
    });
    await f.click('添加项目…');
    await f.until(
      () => f.host.querySelector('[aria-label="项目"]')?.textContent === 'Ordinary directory',
    );
    expect(f.host.querySelector('.prompt-editor-ink [data-prompt-mention]')?.textContent).toBe(
      '@review',
    );
    await typeReference('@review @');
    await f.until(() => options().length === 4);
    expect(
      options()
        .map((option) => option.textContent)
        .sort(),
    ).toEqual(['README.mdOrdinary directory', 'project-review工作区', 'review用户', 'xlsx内置']);
    expect(
      options()
        .find((option) => option.textContent?.startsWith('README.md'))
        ?.querySelector('.prompt-reference-tag')?.textContent,
    ).toBe('Ordinary directory');
    expect(
      f.calls.filter((call) => call.method === 'input.references.search').at(-1),
    ).toMatchObject({
      workspaceId: 'empty',
      sessionId: 'new-conversation',
    });
    expect(f.calls.some((call) => call.method === 'conversation.send')).toBe(false);
  } finally {
    pending.resolve();
    await f.close();
  }
});

test('preparation displays its target throughout branch reads and preserves same-project controls on repeated clicks', async () => {
  const f = fixture();
  const project = () => f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
  const branch = () => f.host.querySelector<HTMLButtonElement>('[aria-label="分支"]');
  const current = () =>
    [...f.host.querySelectorAll('.sidebar [aria-current="page"]')].map((e) => e.textContent);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    f.holdBranch();
    await f.click('新对话');
    expect(project().textContent).toBe('Workspace');
    expect(project().disabled).toBe(false);
    expect(current()).toEqual(['Workspace']);
    await f.releaseBranch();
    await f.edit('stable draft');
    const projectNode = project(),
      branchNode = branch();
    expect(branchNode?.textContent).toBe('main');
    for (let i = 0; i < 2; i++) {
      f.holdBranch();
      await f.click('新对话');
      expect(project()).toBe(projectNode);
      expect(branch()).toBe(branchNode);
      expect(project().textContent).toBe('Workspace');
      expect(branch()?.textContent).toBe('main');
      expect(current()).toEqual(['Workspace']);
      expect(project().disabled).toBe(false);
      expect(branch()?.disabled).toBe(true);
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        true,
      );
      expect(promptValue(f.input())).toBe('stable draft');
      await f.releaseBranch();
      expect(project()).toBe(projectNode);
      expect(branch()).toBe(branchNode);
      expect(current()).toEqual(['Workspace']);
      expect(project().disabled).toBe(false);
    }
    f.holdBranch();
    await f.click('在 Ordinary directory 中新建对话');
    expect(project().textContent).toBe('Ordinary directory');
    expect(current()).toEqual(['Ordinary directory']);
    expect(branch()).toBeNull();
    expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
    await f.releaseBranch();
    expect(current()).toEqual(['Ordinary directory']);
    expect(branch()).toBeNull();
    expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
  } finally {
    await f.releaseBranch();
    await f.close();
  }
});

test('an unborn project hides Git choices and clears the previous worktree without losing the draft', async () => {
  const f = fixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method !== 'conversation.branch' || !result || !('repository' in result))
      return result;
    return input.workspaceId === 'w'
      ? {
          ...result,
          hasHead: true,
          current: undefined,
          branches: [],
          label: '分离 HEAD',
          worktreeAvailable: true,
        }
      : {
          ...result,
          repository: true,
          hasHead: false,
          current: 'main',
          branches: [],
          label: '尚无提交',
        };
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('新对话');
    await f.edit('keep this draft');
    expect(f.host.querySelector('button[aria-label="分支"]')?.textContent).toBe('分离 HEAD');
    await f.click('更多设置');
    await act(async () => {
      const toggle = f.host.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="新建工作树"]',
      )!;
      toggle.click();
      toggle.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(f.host.querySelector('.new-conversation-worktree-summary')).not.toBeNull();
    await f.click('项目');
    await act(async () => {
      const option = [...f.host.querySelectorAll<HTMLButtonElement>('.project-search-option')].find(
        (item) => item.textContent === 'Ordinary directory',
      );
      expect(option).toBeDefined();
      option!.click();
    });
    expect(f.host.querySelector('button[aria-label="项目"]')?.textContent).toBe(
      'Ordinary directory',
    );
    expect(f.host.querySelector('.new-conversation-worktree-summary')).toBeNull();
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
    expect(promptValue(f.input())).toBe('keep this draft');
    await f.chooseModel();
    await f.click('发送首条消息');
    const sends = f.calls.filter((call) => call.method === 'conversation.send');
    expect(sends).toHaveLength(1);
    expect(sends[0]?.creation.workspaceId).toBe('empty');
    expect(sends[0]?.worktree).toBeUndefined();
    expect(sends[0]?.targetBranch).toBeUndefined();
    await f.resolve('accepted');
  } finally {
    await f.close();
  }
});

test('initial optional project discovery stays silent even in the diagnostic fixture', async () => {
  const f = fixture(false, true, 'auto', { withoutSelection: true });
  try {
    f.rejectBranch();
    await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
    expect(f.calls.some((call) => call.method === 'conversation.branch')).toBe(true);
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(promptValue(f.input())).toBe('');
  } finally {
    await f.close();
  }
});

test('optional branch read failures stay silent and leave the selected project ready to send', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('新对话');
    await f.edit('unsent draft');
    await f.chooseModel();
    f.rejectBranch();
    await f.click('新对话');
    await f.chooseModel();
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Workspace');
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      false,
    );
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    expect(promptValue(f.input())).toBe('unsent draft');
    await f.click('新对话');
    await f.chooseModel();
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      false,
    );
    expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toBe('main');
    await act(async () => {
      const branch = f.host.querySelector<HTMLButtonElement>('[aria-label="分支"]')!;
      branch.focus();
      branch.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    f.rejectBranch();
    await f.click('刷新分支');
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    await act(async () => {
      const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
      project.focus();
      project.click();
    });
    f.rejectBranch();
    await act(async () => {
      const option = [
        ...f.host.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="项目"] button'),
      ].find((item) => item.textContent === 'Ordinary directory');
      expect(option).toBeDefined();
      option!.click();
    });
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(promptValue(f.input())).toBe('unsent draft');
    await f.click('发送首条消息');
    const sends = f.calls.filter((call) => call.method === 'conversation.send');
    expect(sends).toHaveLength(1);
    expect(sends[0]?.creation.workspaceId).toBe('empty');
    expect(sends[0]?.intent.content).toBe('unsent draft');
    expect(sends[0]?.targetBranch).toBeUndefined();
    await f.resolve('accepted');
  } finally {
    await f.close();
  }
});

test('adding a project keeps branch discovery silent and an ordinary directory can send without a branch', async () => {
  const f = fixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    if (input.method !== 'workspace.pick') return request(input);
    f.calls.push(input);
    return { kind: 'workspace.picked', workspaceId: 'empty' };
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('新对话');
    await f.edit('work in an ordinary folder');
    f.rejectBranch();
    await f.click('添加项目');
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(promptValue(f.input())).toBe('work in an ordinary folder');
    await f.click('在 Ordinary directory 中新建对话');
    await f.chooseModel();
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      false,
    );
    await f.click('发送首条消息');
    const sends = f.calls.filter((input) => input.method === 'conversation.send');
    expect(sends).toHaveLength(1);
    expect(sends[0]?.creation.workspaceId).toBe('empty');
    expect(sends[0]?.intent.content).toBe('work in an ordinary folder');
    expect(sends[0]?.targetBranch).toBeUndefined();
    await f.resolve('accepted');
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
  } finally {
    await f.close();
  }
});

test('a successful workspace registration is not relabelled by its subsequent directory read failure', async () => {
  const f = fixture(false, true, 'auto', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let failDirectory = false;
  let failedReads = 0;
  bridge.request = async (input) => {
    if (input.method === 'workspace.pick') {
      f.calls.push(input);
      failDirectory = true;
      return { kind: 'workspace.picked', workspaceId: 'empty' };
    }
    if (input.method === 'directory' && failDirectory) {
      f.calls.push(input);
      failDirectory = false;
      failedReads++;
      throw Error('network_outcome_unknown');
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('keep the unsent draft');
    await f.click('添加项目');
    expect(failedReads).toBe(1);
    expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(f.host.body.textContent).not.toContain('添加项目遇到问题');
    expect(f.host.body.textContent).not.toContain('结果待确认');
    expect(promptValue(f.input())).toBe('keep the unsent draft');
    await f.until(() => f.calls.filter((call) => call.method === 'directory').length >= 3);
    expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(promptValue(f.input())).toBe('keep the unsent draft');
  } finally {
    await f.close();
  }
});

test('a pending branch read cannot replace the later project or delay its first send', async () => {
  const f = fixture();
  const project = () => f.host.querySelector('[aria-label="项目"]')?.textContent;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Ordinary directory 中新建对话');
    await f.edit('the original draft');
    f.holdBranch();
    await f.click('新对话');
    expect(project()).toBe('Workspace');
    expect(f.host.querySelector('.sidebar [aria-current="page"]')?.textContent).toBe('Workspace');
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      true,
    );
    await f.click('在 Ordinary directory 中新建对话');
    expect(project()).toBe('Ordinary directory');
    await f.releaseBranch();
    expect(project()).toBe('Ordinary directory');
    expect(promptValue(f.input())).toBe('the original draft');
    f.holdBranch();
    await f.click('新对话');
    expect(project()).toBe('Workspace');
    await f.chooseModel();
    await f.click('发送首条消息');
    const send = f.calls.find((call) => call.method === 'conversation.send');
    expect(send?.creation.workspaceId).toBe('w');
    expect(send?.intent.content).toBe('the original draft');
    expect(send?.targetBranch).toBeUndefined();
    await f.resolve('accepted');
    await f.releaseBranch();
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.releaseBranch();
    await f.close();
  }
});

test('original global/project preparation and page navigation retain independent drafts without suggestion cards or empty creation', async () => {
  const f = fixture();
  const confirmations: {
    request: import('../../src/native-bridge').NativeFullPermissionConfirmationRequest;
    resolve(value: boolean): void;
  }[] = [];
  Object.assign(f.dom.window.kiteNative!, {
    confirmFullPermission(
      request: import('../../src/native-bridge').NativeFullPermissionConfirmationRequest,
    ) {
      return new Promise<boolean>((resolve) => confirmations.push({ request, resolve }));
    },
    cancelFullPermissionConfirmation() {},
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('unsaved A\n雪🙂', '当前会话私有草稿');
    await f.click('新对话');
    expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
    await f.edit('prepare draft');
    expect(f.host.querySelector('.new-conversation-welcome h1')?.textContent).toBe(
      '今天想在这个项目中完成什么？',
    );
    expect(f.host.querySelector('.new-conversation-welcome button')).toBeNull();
    expect(f.host.querySelector('.task-suggestions')).toBeNull();
    expect(promptValue(f.input())).toBe('prepare draft');
    await f.click('新对话');
    expect(promptValue(f.input())).toBe('prepare draft');
    await f.click('在 Workspace 中新建对话');
    expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toContain('main');
    // Every explicit preparation entry rechecks the current global recommendation.
    expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(3);
    await f.click('在 Ordinary directory 中新建对话');
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(4);
    await f.click('定时任务');
    await f.click('新对话');
    expect(promptValue(f.input())).toBe('prepare draft');
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved A\n雪🙂');
    await f.click('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved A\n雪🙂');
    await f.click('新对话');
    expect(promptValue(f.input())).toBe('prepare draft');
    const permission = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    const chooseFull = async () => {
      await act(async () => {
        permission().focus();
        permission().dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () => {
        const full = [...f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
          (item) => item.textContent?.includes('Full permission'),
        )!;
        expect(full).toBeDefined();
        full.click();
      });
    };
    await chooseFull();
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]!.request.language).toBe('en');
    expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
    await act(async () => confirmations[0]!.resolve(false));
    expect(permission().getAttribute('aria-label')).toBe('Permission: Auto');
    await chooseFull();
    expect(confirmations).toHaveLength(2);
    await act(async () => confirmations[1]!.resolve(true));
    expect(permission().getAttribute('aria-label')).toBe('Permission: Full');
    expect(
      f.calls.filter((call) =>
        ['createSession', 'conversation.send', 'submit'].includes(call.method),
      ),
    ).toHaveLength(0);
    await f.chooseModel();
    await f.click('发送首条消息');
    const firstSend = f.calls.find((call) => call.method === 'conversation.send');
    expect(firstSend).toMatchObject({
      permissionMode: 'full',
      intent: { content: 'prepare draft' },
    });
    await f.resolve('accepted');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('first send clears and renders original text; late failure cannot steal another page, and retry keeps its created Session', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.click('在 Workspace 中新建对话');
    await f.edit('first raw\n雪🙂\n\n');
    await f.chooseModel();
    await act(async () => {
      const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')!;
      expect(send).not.toBeNull();
      send.click();
      send.click();
    });
    expect(promptValue(f.input())).toBe('');
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    expect(f.host.body.textContent).toContain('first raw');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.host.querySelector('.composer-action')!.getAttribute('aria-busy')).toBe('true');
    await f.click('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    const send = await f.resolve('failed');
    expect(f.selected()).toBe('b');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => {
      const item = [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')].find((item) =>
        item.textContent?.includes('新对话'),
      )!;
      item.click();
      await nextDesktopPresentation(f.dom);
    });
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('first raw\n雪🙂\n\n');
    expect(f.calls.filter((call) => call.method === 'createSession')).toHaveLength(0);
    expect(send.creation.workspaceId).toBe('w');
    expect(send.creation.title).toBe('');
    expect(send.intent.modelId).toBe('model');
    expect(send.intent.content).toBe('first raw\n雪🙂');
    expect(send.draftLineEndings).toBe('\n\n');
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.composer-action')!.getAttribute('aria-busy')).toBe('true');
    const retry = [...f.calls]
      .reverse()
      .find((call) => call.method === 'conversation.send') as Extract<
      NativeRequest,
      { method: 'conversation.send' }
    >;
    expect(retry.creation).toEqual(send.creation);
    expect(retry.intent.commandId).not.toBe(send.intent.commandId);
    expect(retry.intent.content).toBe(send.intent.content);
    expect(retry.draftLineEndings).toBe(send.draftLineEndings);
    await f.resolve('accepted');
    expect(f.host.querySelector('.composer-action')!.hasAttribute('aria-busy')).toBe(false);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    expect(
      [...f.host.querySelectorAll('.message.user')].filter((message) =>
        message.textContent?.includes('first raw'),
      ),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a failed first send ends loading and reports through one Toast while the created Session is still loading', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('retryable first input');
    await f.chooseModel();
    await f.click('发送首条消息');
    expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    f.holdSelection();
    const send = await f.resolve('failed', true, 'native_asset_unavailable');
    await f.until(() => !!f.host.querySelector('.native-toast-card'));
    const toast = f.host.querySelector('.native-toast-card');
    expect(toast?.textContent).toContain('本地执行环境尚未就绪');
    expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
    expect(f.input('新对话草稿')).toBeDefined();
    expect(f.host.querySelector('.conversation-viewport .delivery-status')).toBeNull();
    expect(f.host.querySelector('.conversation-viewport .turn-failure')).toBeNull();
    expect(f.host.querySelector('.message.user')).toBeNull();
    await f.releaseSelection();
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(f.host.querySelector('.native-toast-card')).toBe(toast);
    expect(f.selected()).toBe(send.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('retryable first input');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.releaseSelection();
    await f.close();
  }
});

test('a rejected first send removes its temporary sidebar row and preserves its editable draft', async () => {
  const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('retryable provisional input');
    await f.chooseModel();
    await f.click('发送首条消息');
    const pending = f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]');
    expect(pending?.disabled).toBe(true);
    const original = await f.publishFirstCreation(true);
    expect(pending?.disabled).toBe(true);
    expect(f.host.querySelector('.session-row[aria-current="page"]') === pending).toBe(true);
    expect(f.input('新对话草稿')).toBeDefined();
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    await f.resolve('failed', true, 'caller_capacity_exceeded');
    await f.until(() => !!f.host.querySelector('.native-toast-card'));
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('消息未发送');
    expect(pending?.isConnected).toBe(false);
    expect(f.host.querySelector('.session-header') === null).toBe(true);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
    expect(promptValue(f.input('新对话草稿'))).toBe('retryable provisional input');
    expect(
      f.calls.some(
        (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
      ),
    ).toBe(false);
    await f.click('发送首条消息');
    const retry = await f.resolve('accepted');
    await f.until(() => f.selected() === retry.creation.sessionId);
    expect(retry.creation.sessionId).not.toBe(original.creation.sessionId);
    expect(f.host.querySelectorAll('.session-row[aria-label="新对话"]')).toHaveLength(1);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('returning from scheduled tasks keeps an accepted first input in preparation until it applies', async () => {
  const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('first input awaiting application');
    await f.chooseModel();
    await f.click('发送首条消息');
    const first = await f.resolve('accepted', true, undefined, false);
    await f.click('定时任务');
    await f.click('新对话');
    expect(f.input('新对话草稿')).toBeDefined();
    expect(f.host.querySelectorAll('.session-row[aria-current="page"]:disabled')).toHaveLength(1);
    expect(
      f.calls.some(
        (call) => call.method === 'select' && call.sessionId === first.creation.sessionId,
      ),
    ).toBe(false);
    await f.edit('later draft');
    expect(
      f.host.querySelector<HTMLButtonElement>('button[aria-label="发送首条消息"]')?.disabled,
    ).toBe(true);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a completed first send preserves the scheduled page and returning enters its original Session directly', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('late accepted original');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.click('定时任务');
    const send = await f.resolve('accepted');
    expect(f.selected()).toBe('a');
    expect(f.host.querySelector('.scheduled-page')).not.toBeNull();
    await f.click('新对话');
    expect(f.host.body.textContent).not.toContain('正在发送');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.selected()).toBe(send.creation.sessionId);
    expect(f.host.body.textContent).not.toContain('已提交');
    expect(f.host.body.textContent).not.toContain('打开本次会话');
    expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.host.querySelectorAll('.delivery-status')).toHaveLength(0);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const body of [
  '## original first message 雪🙂\n\n**说明：**保留格式\n\n```ts\nconst original = true;\n```',
  '',
]) {
  test(`first submission keeps one readable pending message through delayed selection and history, then hands off without a loading or welcome flash (${body ? 'text and file' : 'file only'})`, async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
      (f.dom.window.kiteNative! as NativeBridge).fileReferences = () => [
        { name: '设计说明.pdf', uri: 'file:///synthetic/design.pdf' },
      ];
      await act(async () =>
        f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
      const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
      Object.defineProperty(picker, 'files', {
        value: [new f.dom.window.File(['synthetic'], '设计说明.pdf', { type: 'application/pdf' })],
      });
      await act(async () =>
        picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
      );
      // File selection now copies independent bytes asynchronously before it becomes sendable.
      for (let attempt = 0; attempt < 100; attempt++) {
        if (f.host.querySelector('.composer-attachment-name')?.textContent === '设计说明.pdf')
          break;
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      }
      expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('设计说明.pdf');
      await act(async () => {
        const { setEditorMarkdown } = await import(
          '../../../../packages/ui/test/prompt-editor.fixture'
        );
        setEditorMarkdown(f.input()!, body);
      });
      await f.chooseModel();
      expect(f.input()!.querySelector('h2')).toBeNull();
      expect(promptValue(f.input())).toBe(body);
      await f.click('发送首条消息');
      const viewport = f.host.querySelector('.conversation-viewport'),
        pending = f.host.querySelector('.message.user');
      expect(pending?.textContent).toContain(body ? 'original first message 雪🙂' : '');
      const markdown = pending?.querySelector('.prompt-markdown');
      const originalMarkdown = markdown && markdownMarkup(markdown);
      if (body) {
        expect(markdown?.querySelector('h2')?.textContent).toBe('original first message 雪🙂');
        expect(markdown?.querySelector('strong')?.textContent).toBe('说明：');
        expect(markdown?.querySelector('.markdown-code-block code')?.textContent?.trimEnd()).toBe(
          'const original = true;',
        );
      }
      expect(
        pending?.querySelector('.message-attachments .composer-attachment-name')?.textContent,
      ).toBe('设计说明.pdf');
      expect(pending?.querySelector('.user-message-body .message-attachments')).toBeNull();
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      f.holdSelection();
      f.holdHistory();
      await f.resolve('accepted');
      const expectPending = () => {
        expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
        expect(f.host.querySelector('.message.user') === pending).toBe(true);
        expect(pending!.isConnected).toBe(true);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        expect(pending!.querySelectorAll('.composer-attachment')).toHaveLength(1);
        expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
        expect(f.host.querySelector('.conversation-loading')).toBeNull();
        expect(f.host.querySelector('.welcome')).toBeNull();
        expect(f.host.querySelector('.delivery-status')).toBeNull();
        expect(f.host.body.textContent).not.toContain('打开本次会话');
      };
      expectPending();
      await f.releaseSelection();
      expectPending();
      await f.releaseHistory();
      expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')!.textContent).toContain(
        body ? 'original first message 雪🙂' : '',
      );
      expect(f.host.querySelector('.message.user') === pending).toBe(true);
      expect(f.host.querySelector('.prompt-markdown') === (markdown ?? null)).toBe(true);
      expect(markdown && markdownMarkup(markdown)).toBe(originalMarkdown);
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(
        f.host.querySelectorAll('.message.user .message-attachments .composer-attachment'),
      ).toHaveLength(1);
      expect(f.host.querySelector('.message.user .user-message-body')?.textContent).toContain(
        body ? 'original first message 雪🙂' : '',
      );
      if (!body)
        expect(f.host.querySelector('.message.user .user-message-body')?.childElementCount).toBe(0);
    } finally {
      await f.close();
    }
  });
}

test('the first reply starts timing with its Run and keeps its place through dispatch and streaming', async () => {
  const executions: Execution[] = [];
  const f = fixture(true, true, 'accept_edits', { deferFirstRun: true, executions });
  const statuses = () => [...f.host.querySelectorAll('.agent-turn .response-status')];
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('首条消息');
    await f.chooseModel();
    await f.click('发送首条消息');
    const user = f.host.querySelector('.message.user')!;
    const footer = user.querySelector('.message-meta')!;
    const status = f.host.querySelector('.conversation-turn-notice')!;
    const expectStatus = (label: string) => {
      expect(f.host.querySelector('.conversation-turn-notice')).toBe(status);
      expect(statuses()).toHaveLength(0);
      expect(status.textContent).toBe(label);
      expect([...f.host.querySelectorAll('.message.user')]).toEqual([user]);
      expect(
        user.compareDocumentPosition(status) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    };
    expectStatus('正在准备回复…');
    expect(footer.textContent).toBe('');
    expect(footer.hasAttribute('data-default-visible')).toBe(false);
    f.holdSelection();
    const sent = await f.resolve('accepted');
    expectStatus('正在准备回复…');
    await f.releaseSelection();
    expectStatus('正在准备回复…');
    expect(footer.textContent).toBe('');

    const createdAt = Date.now() - 3_000;
    const run: Run = {
      id: 'first-run',
      sessionId: sent.creation.sessionId,
      originStoreId: 'store',
      originCommandId: sent.intent.commandId,
      isActive: true,
      status: 'running',
      configuration: chatRunConfiguration(),
      createdAt,
      finishedAt: null,
      reason: null,
    };
    const input: Message = {
      id: 'saved-input',
      sessionId: run.sessionId,
      runId: run.id,
      seq: '1',
      role: 'user',
      status: 'complete',
      originCommandId: run.originCommandId,
      content: sent.intent.content,
      createdAt,
    };
    await f.publishMessages([input], [run]);
    expect(user.querySelector('.message-meta')).toBe(footer);
    expect(footer.querySelector('time')?.dateTime).toBe(new Date(createdAt).toISOString());
    expect(footer.hasAttribute('data-default-visible')).toBe(false);
    const progress = f.host.querySelector('.agent-turn-running');
    const turn = progress?.closest('.agent-turn') ?? null;
    expect(progress?.textContent).toMatch(/^进行中 \d+ 秒$/);
    expect(Number(progress?.textContent?.match(/\d+/)?.[0])).toBeGreaterThanOrEqual(4);
    expect(f.host.querySelector('.conversation-turn-notice')).toBeNull();
    expect([...f.host.querySelectorAll('.message.user')]).toEqual([user]);
    executions.push({
      id: 'first-model',
      kind: 'model',
      originStoreId: run.originStoreId,
      sessionId: run.sessionId,
      runId: run.id,
      definitionId: 'model',
      definitionVersion: '1',
      status: 'dispatching',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    });
    await f.refreshFacts();
    // Dispatch alone is not evidence of public reasoning content.
    expect(f.host.querySelector('.agent-turn-running')).toBe(progress);
    expect(f.host.querySelector('.conversation-trace-line')).toBeNull();
    expect(f.host.body.textContent).not.toContain('思考中');
    expect(statuses()).toHaveLength(0);
    expect(f.host.querySelector('.message.assistant')).toBeNull();
    const reasoning: Message = {
      id: 'first-reply',
      sessionId: run.sessionId,
      runId: run.id,
      seq: '2',
      role: 'assistant',
      status: 'incomplete',
      content: '',
      firstOutput: 'reasoning',
      sourceIds: ['first-model'],
      outputBody: {
        kind: 'model_output',
        executionId: 'first-model',
        complete: false,
        contentBytes: '0',
        reasoningBytes: '18',
        toolCallCount: 0,
      },
    };
    await f.publishMessages([input, reasoning], [run]);
    const summary = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    expect(summary.closest('.agent-turn')).toBe(turn);
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    const thinking = f.host.querySelector('.conversation-trace-line');
    const expandedProgress = f.host.querySelector('.agent-turn-running');
    expect(thinking?.textContent).toBe('思考中');
    expect(expandedProgress?.closest('button') === summary).toBe(true);
    expect(expandedProgress?.textContent).toMatch(/^进行中 \d+ 秒$/);
    expect(statuses()).toHaveLength(0);
    expect(f.host.querySelector('.message.assistant')).toBeNull();
    const reply: Message = {
      ...reasoning,
      content: '首段正文',
      outputBody: { ...reasoning.outputBody!, contentBytes: '12' },
    };
    await f.publishMessages([input, reply], [run]);
    expect(f.host.querySelector('.agent-turn-running') === expandedProgress).toBe(true);
    expect(expandedProgress?.textContent).toMatch(/^进行中 \d+ 秒$/);
    expect(statuses()).toHaveLength(0);
    expect(f.host.querySelector('.message.assistant .message-meta')).toBeNull();
    expect(f.host.querySelector('.conversation-trace-line')).toBe(thinking);
    const visibleReply = f.host.querySelector('.message.assistant .typeset-chat');
    expect(visibleReply?.textContent).toBe('首段正文');
    await act(async () => summary.click());
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('.conversation-trace-line')).toBeNull();
    expect(f.host.querySelector('.message.assistant .typeset-chat')).toBe(visibleReply);
    const terminal: Run = {
      ...run,
      status: 'completed',
      isActive: false,
      finishedAt: createdAt + 9_000,
    };
    // Run completion may arrive before the final saved message change.
    await f.publishMessages([input, reply], [terminal]);
    expect(statuses()).toHaveLength(0);
    expect(f.host.querySelector('.agent-turn-running')).toBeNull();
    expect(f.host.querySelector('.agent-turn-summary')?.textContent).toBe('用时 9 秒');
    expect(f.host.querySelector('.message.assistant .typeset-chat')).toBe(visibleReply);
    expect(f.host.querySelector('button.agent-turn-summary') === summary).toBe(true);
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    await f.publishMessages(
      [
        input,
        { ...reply, status: 'complete', outputBody: { ...reply.outputBody!, complete: true } },
      ],
      [terminal],
    );
    expect(statuses()).toHaveLength(0);
    expect(f.host.querySelector('.agent-turn-final .message-meta .message-time')).not.toBeNull();
    expect(f.host.querySelectorAll('.agent-turn-final .message.assistant')).toHaveLength(1);
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    await act(async () => summary.click());
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.conversation-trace-line')?.textContent).toBe('已思考');
    expect(f.host.querySelector('.agent-turn-final .message.assistant .typeset-chat')).toBe(
      visibleReply,
    );
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a saved first-created conversation waits for fresh grouping when its inactive caches are invalidated', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let historyEpoch = 0;
  let coldReturn = false;
  const metadata: { reader: 'runs' | 'tools'; release: () => void }[] = [];
  bridge.request = async (input) => {
    if (input.method === 'toolMessages.runs' || input.method === 'toolMessages.list') {
      f.calls.push(input);
      const scope = {
        generation: input.generation,
        storeId: 'store',
        sessionId: f.selected(),
        workspaceId: 'w',
        viewSelection: input.viewSelection,
        historyEpoch: input.historyEpoch,
      };
      const result =
        input.method === 'toolMessages.runs'
          ? {
              kind: 'toolMessages.runs' as const,
              readId: input.readId,
              scope,
              runs: f
                .snapshot()
                .runs.filter((run) => run.sessionId === scope.sessionId)
                .map((run) => ({
                  id: run.id,
                  originStoreId: 'store',
                  sessionId: run.sessionId,
                  status: 'completed' as const,
                  isActive: false,
                  createdAt: 1000,
                  finishedAt: 2000,
                  reason: null,
                })),
            }
          : {
              kind: 'toolMessages.page' as const,
              readId: input.readId,
              scope,
              entries: input.messageIds.map((messageId) => ({
                messageId,
                executionId: 'created-tool-execution',
                definitionId: 'task.spawn',
                definitionVersion: '1',
                status: 'succeeded' as const,
                resultRevision: '1',
              })),
            };
      if (!coldReturn) return result;
      return new Promise<NativeResult>((resolve) =>
        metadata.push({
          reader: input.method === 'toolMessages.runs' ? 'runs' : 'tools',
          release: () => resolve(result),
        }),
      );
    }
    const result = await request(input);
    if (
      (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
      result &&
      'generation' in result
    )
      return {
        ...result,
        historyEpoch,
        ...(result.selection
          ? { selection: { ...result.selection, runs: coldReturn ? [] : result.selection.runs } }
          : {}),
      };
    return result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('Created first input remains immediate');
    await f.chooseModel();
    await f.click('发送首条消息');
    expect(f.host.querySelector('.message.user')?.textContent).toContain(
      'Created first input remains immediate',
    );
    const send = await f.resolve('accepted');
    const saved = f.snapshot();
    const original = saved.messages[0]!;
    await f.publishMessages(
      [
        original,
        {
          ...original,
          id: 'created-tool',
          seq: '2',
          role: 'tool',
          sourceIds: ['created-tool-execution'],
          content: 'Saved child tool receipt',
        },
        {
          ...original,
          id: 'created-final',
          seq: '3',
          role: 'assistant',
          sourceIds: [],
          content: 'Saved final reply after creation',
        },
      ],
      saved.runs,
    );
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    await f.click('Other B');
    coldReturn = true;
    historyEpoch++;
    await f.refreshFacts();
    expect(f.selected()).toBe('b');
    f.holdHistory();
    await act(async () => {
      const row = f.host.querySelector<HTMLButtonElement>('.session-row[aria-label="新对话"]');
      expect(row).not.toBeNull();
      row!.click();
      await nextDesktopPresentation(f.dom);
    });
    expect(f.selected()).toBe(send.creation.sessionId);
    // A saved first input must never return as an optimistic placeholder while
    // its uncached persisted history is still being read.
    expect(f.host.querySelector('.message') === null).toBe(true);
    expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
    await f.releaseHistory();
    await f.until(
      () =>
        metadata.some((entry) => entry.reader === 'runs') &&
        metadata.some((entry) => entry.reader === 'tools'),
    );
    expect(f.selected()).toBe(send.creation.sessionId);
    expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
    expect(f.host.querySelector('.message') === null).toBe(true);
    expect(f.host.querySelector('.agent-turn')).toBeNull();
    await act(async () =>
      metadata
        .filter((entry) => entry.reader === 'runs')
        .forEach((entry) => {
          entry.release();
        }),
    );
    expect(f.host.querySelector('.message') === null).toBe(true);
    expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
    await act(async () =>
      metadata
        .filter((entry) => entry.reader === 'tools')
        .forEach((entry) => {
          entry.release();
        }),
    );
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.querySelector('.agent-turn-final')?.textContent).toContain(
      'Saved final reply after creation',
    );
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
    await f.releaseHistory();
    for (const entry of metadata) entry.release();
  }
});

test('a public first input hands its optimistic bubble to processing then business history without duplicating it, including a cold mount', async () => {
  const text = 'One actual first input 雪🙂';
  const f = fixture(true, true, 'accept_edits', { firstHumanInput: true });
  let snapshot: ReturnType<typeof f.snapshot> | undefined;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.click('在 Workspace 中新建对话');
    await f.edit(text);
    await f.chooseModel();
    await f.click('发送首条消息');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
    const send = await f.resolve('accepted');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
    expect(f.host.querySelector('.message.user.sending')).toBeNull();

    const processing = f.snapshot();
    const businessId = `business-message-${send.intent.commandId}`;
    const businessRun = {
      ...processing.runs[0]!,
      id: `business-run-${send.intent.commandId}`,
      originCommandId: `business-${send.intent.commandId}`,
    };
    await f.publishMessages(
      [
        {
          ...processing.messages[0]!,
          humanInput: { ...processing.messages[0]!.humanInput!, duplicateOfMessageId: businessId },
        },
        {
          ...processing.messages[0]!,
          id: businessId,
          runId: businessRun.id,
          seq: '2',
          sourceIds: [businessRun.originCommandId],
          originCommandId: businessRun.originCommandId,
          inputKind: 'input.follow_up',
        },
      ],
      [...processing.runs, businessRun],
    );
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    snapshot = f.snapshot();
  } finally {
    await f.close();
  }

  const cold = fixture(true, true, 'accept_edits', {
    messages: snapshot!.messages.map((message) => ({ ...message, sessionId: 'a' })),
    runs: snapshot!.runs.map((run) => ({ ...run, sessionId: 'a' })),
  });
  try {
    await act(async () => cold.root.render(<NativeDesktop />));
    await cold.click('Original A');
    expect(cold.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(cold.host.querySelector('.message.user')?.textContent).toContain(text);
    expect(cold.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
      false,
    );
  } finally {
    await cold.close();
  }
});

test('one human input keeps its original position before interpretation and business replies, including identical independent inputs and a cold mount', async () => {
  const text = 'Identical original input with complete attachment';
  const rows: Message[] = [];
  const expected: Message[] = [];
  for (const [index, tag] of ['first', 'second'].entries()) {
    const base = index * 4;
    const humanInput = { inputCommandId: `raw-${tag}`, publicCommandId: `public-${tag}` };
    const processing: Message = {
      id: `processing-${tag}`,
      seq: String(base + 1),
      sessionId: 'a',
      runId: null,
      role: 'user',
      status: 'complete',
      content: text,
      humanInput: { ...humanInput, duplicateOfMessageId: `business-${tag}` },
    };
    const interpretation: Message = {
      id: `interpretation-${tag}`,
      seq: String(base + 2),
      sessionId: 'a',
      runId: null,
      role: 'assistant',
      status: 'complete',
      content: `Interpretation reply for ${tag} input`,
    };
    const business: Message = {
      ...processing,
      id: `business-${tag}`,
      seq: String(base + 3),
      humanInput,
      sourceIds: [`business-command-${tag}`],
      originCommandId: `business-command-${tag}`,
      inputKind: 'input.follow_up',
      files: [{ name: `${tag}-complete.txt`, uri: `file:///workspace/${tag}-complete.txt` }],
    };
    const response: Message = {
      ...interpretation,
      id: `reply-${tag}`,
      seq: String(base + 4),
      content: `Business reply for ${tag} input`,
    };
    rows.push(processing, interpretation, business, response);
    expected.push(business, interpretation, response);
  }
  const projected = desktopConversationMessages(rows);
  // The complete actual business Message occupies the earlier display position;
  // its immutable identity, sequence, provenance and attachment references survive.
  expect(projected).toEqual(expected);
  expect(projected[0]).toBe(rows[2]);
  expect(projected[0]?.files).toEqual([
    { name: 'first-complete.txt', uri: 'file:///workspace/first-complete.txt' },
  ]);
  expect(projected[3]).toBe(rows[6]);
  const expectOrder = (host: Document) => {
    const visible = [...host.querySelectorAll('.message.user, .message.assistant')];
    expect(visible).toHaveLength(6);
    expect(
      visible.map((message) => (message.classList.contains('user') ? 'user' : 'assistant')),
    ).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant', 'assistant']);
    for (const [index, tag] of ['first', 'second'].entries()) {
      const start = index * 3;
      expect(visible[start]?.textContent).toContain(text);
      expect(visible[start + 1]?.textContent).toContain(`Interpretation reply for ${tag} input`);
      expect(visible[start + 2]?.textContent).toContain(`Business reply for ${tag} input`);
    }
  };
  const f = fixture(true, true, 'accept_edits');
  let snapshot: ReturnType<typeof f.snapshot> | undefined;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.publishMessages(rows.slice(0, 2), []);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelectorAll('.message.user, .message.assistant')[0]?.textContent).toContain(
      text,
    );
    await f.publishMessages(rows, []);
    expectOrder(f.host);
    snapshot = f.snapshot();
    expect(snapshot.messages).toEqual(rows);
  } finally {
    await f.close();
  }
  const cold = fixture(true, true, 'accept_edits', { messages: snapshot!.messages });
  try {
    await act(async () => cold.root.render(<NativeDesktop />));
    await cold.click('Original A');
    expectOrder(cold.host);
    expect(cold.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
      false,
    );
    expect(cold.snapshot().messages).toEqual(rows);
  } finally {
    await cold.close();
  }
});

test('ordinary history preserves independent identical inputs and processing with clarification but no business message', async () => {
  const user = (id: string, seq: string, inputCommandId: string, content: string): Message => ({
    id,
    seq,
    sessionId: 'a',
    runId: null,
    role: 'user',
    status: 'complete',
    content,
    humanInput: { inputCommandId, publicCommandId: `public-${inputCommandId}` },
  });
  const f = fixture(true, true, 'accept_edits', {
    messages: [
      {
        ...user('processing-one', '1', 'raw-one', 'Identical actual input'),
        humanInput: {
          inputCommandId: 'raw-one',
          publicCommandId: 'public-raw-one',
          duplicateOfMessageId: 'business-one',
        },
      },
      user('business-one', '2', 'raw-one', 'Identical actual input'),
      user('business-two', '3', 'raw-two', 'Identical actual input'),
      user('processing-unresolved', '4', 'raw-three', 'Please clarify which work'),
      {
        id: 'clarification',
        seq: '5',
        sessionId: 'a',
        runId: null,
        role: 'assistant',
        status: 'complete',
        content: 'Which original work should receive this input?',
      },
      {
        ...user(
          'processing-with-unread-replacement',
          '6',
          'raw-four',
          'Retained while replacement is unavailable',
        ),
        humanInput: {
          inputCommandId: 'raw-four',
          publicCommandId: 'public-raw-four',
          duplicateOfMessageId: 'business-not-in-reading',
        },
      },
    ],
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const users = [...f.host.querySelectorAll('.message.user')];
    expect(users).toHaveLength(4);
    expect(
      users.filter((message) => message.textContent?.includes('Identical actual input')),
    ).toHaveLength(2);
    expect(
      users.filter((message) => message.textContent?.includes('Please clarify which work')),
    ).toHaveLength(1);
    expect(
      users.filter((message) =>
        message.textContent?.includes('Retained while replacement is unavailable'),
      ),
    ).toHaveLength(1);
    expect(f.host.querySelector('.message.assistant')?.textContent).toContain(
      'Which original work should receive this input?',
    );
    expect(f.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
      false,
    );
  } finally {
    await f.close();
  }
});

test('sealed Fork history combines only its own proven processing and business copies', async () => {
  const processing: Message = {
    id: 'fork-processing',
    sessionId: 'a',
    runId: null,
    seq: '1',
    role: 'user',
    status: 'complete',
    content: 'One original input in sealed history',
    originMessage: {
      storeId: 'source-store',
      sessionId: 'source-session',
      messageId: 'source-processing',
      runId: 'source-processing-run',
    },
    humanInput: {
      inputCommandId: 'source-input',
      publicCommandId: 'source-public',
      duplicateOfMessageId: 'fork-business',
    },
  };
  const business: Message = {
    ...processing,
    id: 'fork-business',
    seq: '2',
    originMessage: {
      ...processing.originMessage!,
      messageId: 'source-business',
      runId: 'source-business-run',
    },
    humanInput: { inputCommandId: 'source-input', publicCommandId: 'source-public' },
  };
  const f = fixture(true, true, 'accept_edits', { messages: [processing, business] });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')?.textContent).toContain(processing.content);
    await f.publishMessages(
      [
        processing,
        { ...business, originMessage: { ...business.originMessage!, storeId: 'foreign-store' } },
      ],
      [],
    );
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    expect(f.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
      false,
    );
  } finally {
    await f.close();
  }
});

test('returning to a still-pending first submission enters the created Session when its original receipt arrives', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('original pending return');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.click('定时任务');
    await f.click('新对话');
    expect(f.host.querySelector('.message.user')!.textContent).toContain('original pending return');
    const send = await f.resolve('accepted');
    expect(f.selected()).toBe(send.creation.sessionId);
    expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.host.querySelector('.delivery-status')).toBeNull();
    expect(f.host.body.textContent).not.toContain('打开本次会话');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('leaving a delayed first selection or history read preserves the newer Session and draft without replaying input', async () => {
  for (const delay of ['selection', 'history'] as const) {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original delayed first input');
      await f.chooseModel();
      await f.click('发送首条消息');
      if (delay === 'selection') f.holdSelection();
      else f.holdHistory();
      await f.resolve('accepted');
      const placeholder = f.host.querySelector('.message.user');
      if (delay === 'history') {
        expect(placeholder?.textContent).toContain('original delayed first input');
        f.holdSelection();
      }
      await f.click('Other B');
      if (delay === 'history') {
        expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
        expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
        expect(f.host.querySelector('.message.user')).toBeNull();
        expect(f.host.body.textContent).not.toContain('original delayed first input');
        expect(placeholder?.isConnected).toBe(false);
        expect(
          f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
        ).toBe(true);
        await f.releaseSelection();
      }
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      if (delay === 'selection') await f.releaseSelection();
      else await f.releaseHistory();
      expect(f.selected()).toBe('b');
      expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
      expect(f.host.querySelector('.message.user')?.textContent ?? '').not.toContain(
        'original delayed first input',
      );
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'submit')).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('unknown first creation blocks resend and only queries original before an explicit same-Session retry', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('unknown raw');
    await f.chooseModel();
    await f.click('发送首条消息');
    const send = await f.resolve('unknown', false);
    expect(promptValue(f.input())).toBe('unknown raw');
    expect(
      (f.host.querySelector('[aria-label="发送首条消息"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
    expect(f.host.body.textContent).not.toContain('查询原首次提交');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toEqual([
      { method: 'conversation.lookup', generation: 1, commandId: send.intent.commandId },
    ]);
    expect(f.selected()).toBe(send.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unknown raw');
    await f.click('发送明确的新轮次');
    const retry = [...f.calls]
      .reverse()
      .find((call) => call.method === 'conversation.send') as Extract<
      NativeRequest,
      { method: 'conversation.send' }
    >;
    expect(retry.creation).toEqual(send.creation);
    expect(retry.intent.commandId).not.toBe(send.intent.commandId);
    expect(retry.intent.content).toBe('unknown raw');
    await f.resolve('accepted');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('a lost retry response restores original text and prevents a second input POST until its original is checked', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('retry original raw');
    await f.chooseModel();
    await f.click('发送首条消息');
    const original = await f.resolve('failed');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    f.loseNextResponse();
    await f.click('发送明确的新轮次');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('retry original raw');
    expect(
      (f.host.querySelector('[aria-label="发送明确的新轮次"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
    expect(f.host.body.textContent).not.toContain('查询原首次提交');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
    expect(f.selected()).toBe(original.creation.sessionId);
    await f.click('发送明确的新轮次');
    const retry = [...f.calls]
      .reverse()
      .find((call) => call.method === 'conversation.send') as Extract<
      NativeRequest,
      { method: 'conversation.send' }
    >;
    expect(retry.creation).toEqual(original.creation);
    await f.resolve('accepted');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
  } finally {
    await f.close();
  }
});

test('Auto changes to Request Approval only through an explicit current Session choice', async () => {
  const f = fixture(true, true, 'auto');
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    expect(permission.getAttribute('aria-label')).toBe('Permission: Auto');
    expect(f.calls.filter((call) => call.method === 'permission.mode')).toHaveLength(0);
    await act(async () => {
      permission.focus();
      permission.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () => {
      const choices = f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
      expect(choices).toHaveLength(3);
      choices[0]!.click();
    });
    expect(f.calls.filter((call) => call.method === 'permission.mode')).toEqual([
      expect.objectContaining({
        mode: 'accept_edits',
        makeDefault: false,
        generation: 1,
        observationId: 1,
      }),
    ]);
    expect(permission.getAttribute('aria-label')).toBe('Permission: Request Approval');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 20000);

test('first Session input stays in its created Session without a separate project scope confirmation or implicit retry', async () => {
  const f = fixture(true, false);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'permission.trust')).toHaveLength(0);
    await f.edit('first input stays in its created Session');
    await f.chooseModel();
    await f.click('发送首条消息');
    const original = await f.resolve('failed', true, 'workspace_trust_stale');
    expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(f.selected()).toBe(original.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe(original.intent.content);
    expect(f.host.querySelector('[aria-label="项目读取授权"]')).toBeNull();
    expect(f.host.body.textContent).not.toContain('确认项目读取范围');
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(
      f.calls.filter(
        (call) => call.method === 'permission.trust' || call.method === 'permission.mode',
      ),
    ).toHaveLength(0);
    await f.click('发送明确的新轮次');
    const retry = f.calls.filter((call) => call.method === 'conversation.send').at(-1)!;
    expect(retry.creation).toEqual(original.creation);
    expect(retry.intent.content).toBe(original.intent.content);
    await f.resolve('accepted');
    expect(f.selected()).toBe(original.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
    expect(f.calls.filter((call) => call.method === 'permission.trust')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('opening an untrusted Session permits explicit mode selection without a scope dialog and preserves drafts across reopening', async () => {
  const f = fixture(true, false);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('private A', '当前会话私有草稿');
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    expect(permission.disabled).toBe(false);
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    expect(f.host.body.textContent).not.toContain('确认项目读取范围');
    expect(
      f.calls.filter((call) =>
        ['permission.trust', 'permission.mode', 'submit', 'conversation.send'].includes(
          call.method,
        ),
      ),
    ).toHaveLength(0);
    await act(async () => {
      permission.focus();
      permission.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () =>
      f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
    );
    expect(f.calls.filter((call) => call.method === 'permission.mode')).toEqual([
      {
        method: 'permission.mode',
        generation: 1,
        observationId: 1,
        mode: 'auto',
        makeDefault: false,
      },
    ]);
    f.changeTrustScope('new exact external scope /host/changed');
    await f.refreshFacts();
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    await f.click('Other B');
    await f.edit('private B', '当前会话私有草稿');
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('private A');
    expect(f.host.querySelector('[data-permission-trigger]')?.getAttribute('aria-label')).toBe(
      'Permission: Auto',
    );
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    expect(f.host.body.textContent).not.toContain('确认项目读取范围');
    await f.click('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('private B');
    expect(
      f.calls.filter((call) =>
        ['permission.trust', 'submit', 'conversation.send'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('persisted unknown or failed project access retains the original permission lookup without a scope dialog or implicit submission', async () => {
  const f = fixture(true, false);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let phase: 'unknown' | 'failed' = 'unknown';
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method !== 'state') return result;
    return {
      ...(result as NativeState),
      permissionSubmissions: [
        {
          sessionId: 'a',
          rootSessionId: 'a',
          workspaceId: 'w',
          kind: 'workspace.trust',
          phase,
          ...(phase === 'failed' ? { error: 'workspace_trust_stale' } : {}),
          intent: {
            expectedStoreId: 'store',
            commandId: 'original-trust',
            trusted: true,
            ifRevision: '0',
            canonicalIdentity: 'a'.repeat(64),
            externalReadScopeDigest: 'b'.repeat(64),
          },
        },
      ],
    } satisfies NativeState;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('unsent exact draft', '当前会话私有草稿');
    await f.refreshFacts();
    const notice = () => f.host.querySelector<HTMLElement>('[aria-label="项目授权结果"]');
    expect(notice()).toBeNull();
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      true,
    );
    expect(f.host.querySelector('[role="dialog"]')).toBeNull();
    await f.until(() => f.calls.some((call) => call.method === 'lookupPermission'));
    expect(f.host.body.textContent).not.toContain('查询原权限选择');
    expect(f.calls.filter((call) => call.method === 'lookupPermission')).toEqual([
      { method: 'lookupPermission', generation: 1, commandId: 'original-trust' },
    ]);
    phase = 'failed';
    await f.refreshFacts();
    expect(notice()).toBeNull();
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      false,
    );
    expect(f.host.body.textContent).not.toContain('original-trust');
    expect(f.host.body.textContent).not.toContain('确认项目读取范围');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsent exact draft');
    expect(
      f.calls.filter((call) =>
        ['permission.trust', 'permission.mode', 'submit', 'conversation.send'].includes(
          call.method,
        ),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('MCP and Skills share the settings content column, Escape closes details first, and tab changes preserve the conversation draft', async () => {
  const f = fixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const originalRequest = bridge.request;
  bridge.request = async (input) => {
    const result = await originalRequest(input);
    if (input.method === 'attach' || input.method === 'state' || input.method === 'select') {
      const state = result as NativeState;
      return { ...state, selection: { ...state.selection!, canReadSkills: true } };
    }
    if (input.method === 'settings.userMcp.read')
      return {
        kind: 'settings.userMcp',
        observationId: 1,
        storeId: 'store',
        canWrite: true,
        errors: [],
        sources: [
          {
            id: `mcp-${'a'.repeat(64)}`,
            name: 'server',
            transport: 'http',
            address: 'https://mcp.example.test',
            enabled: true,
            configured: true,
            diagnostics: [],
            authentication: { policy: 'none', status: 'none', loginAllowed: false },
            connection: { state: 'disconnected', generation: null, toolCount: null },
          },
        ],
      };
    if (input.method === 'settings.skills.open')
      return {
        kind: 'settings.skills.page',
        readId: input.readId,
        scope: {
          generation: input.generation,
          storeId: 'store',
        },
        page: {
          version: 1,
          storeId: 'store',
          scope: 'user',
          revision: 'b'.repeat(64),
          availability: 'available',
          reason: null,
          entries: [
            {
              id: 'shell-skill',
              name: 'Shell Skill',
              description: 'Complete skill summary',
              version: 'c'.repeat(64),
              source: { scope: 'user', origin: 'configured' },
              enabled: true,
              state: 'available',
              reason: null,
              requiredCapabilities: [],
              missingCapabilities: [],
            },
          ],
          nextAfterId: null,
          complete: true,
        },
      };
    return result;
  };
  const pressEscape = async () => {
    await act(async () =>
      f.host.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  const openSettings = async () => {
    await f.click('打开设置');
  };
  const conversationReads = () =>
    f.calls.filter((input) =>
      ['attach', 'select', 'messages', 'draft.read'].includes(input.method),
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('unchanged extension-settings draft 雪🙂', '当前会话私有草稿');
    const draft = f.input('当前会话私有草稿');
    const reads = [...conversationReads()];
    const catchUp = expect.objectContaining({ method: 'messages', sessionId: 'a', afterSeq: '0' });
    const dialog = () => f.host.querySelector('.desktop-settings-dialog')!;
    const shell = () => dialog().querySelector('.desktop-settings')!;
    const main = () => shell().querySelector('.settings-content')!;
    const rail = () => shell().querySelector('.settings-editor-panel')!;
    const clickSetting = (group: '设置分类' | '插件分类', label: string) =>
      act(async () => {
        const buttons = dialog().querySelectorAll<HTMLButtonElement>(
          `[aria-label="${group}"] button`,
        );
        const button = [...buttons].find((item) => item.textContent === label);
        expect(button).toBeDefined();
        if (button!.getAttribute('role') === 'tab') {
          button!.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        } else button!.click();
      });
    const openAddMcp = async () => {
      const trigger = main().querySelector<HTMLButtonElement>(
        '[aria-label="插件设置"] header button[aria-haspopup="menu"]',
      )!;
      expect(trigger.textContent).toBe('添加');
      await act(async () => {
        trigger!.focus();
        trigger!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () => {
        const add = [...dialog().querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (item) => item.textContent === '添加自定义 MCP',
        )!;
        add.focus();
        add.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      return trigger;
    };
    await openSettings();
    await clickSetting('设置分类', '插件');
    await clickSetting('插件分类', 'MCP');
    expect(main().parentElement?.classList.contains('native-settings-workspace')).toBe(true);
    expect(rail()).toBe(main().parentElement!.lastElementChild!);
    expect(rail().parentElement === main().parentElement).toBe(true);
    expect(main().querySelector('form, .right-sidebar')).toBeNull();
    expect(rail().childElementCount).toBe(0);
    const addTrigger = await openAddMcp();
    expect(rail().querySelector('.right-sidebar form[aria-label="Add MCP source"]')).not.toBeNull();
    expect(main().querySelector('form')).toBeNull();
    expect(f.host.activeElement?.getAttribute('aria-label')).toBe('Name');
    await pressEscape();
    expect(rail().childElementCount).toBe(0);
    expect(f.host.activeElement).toBe(addTrigger);
    expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
    await pressEscape();
    expect(f.host.querySelector('.desktop-settings-dialog') === null).toBe(true);
    await openSettings();
    await clickSetting('设置分类', '插件');
    await openAddMcp();
    await clickSetting('插件分类', '技能');
    expect(rail().childElementCount).toBe(0);
    expect(main().querySelector('[aria-label="Skills 目录"]')).not.toBeNull();
    await f.click('查看 Shell Skill 详情');
    expect(rail().querySelector('.right-sidebar h3')?.textContent).toBe('Shell Skill');
    expect(rail().textContent).toContain('Complete skill summary');
    expect(main().querySelector('.right-sidebar')).toBeNull();
    expect(rail().querySelector('form, input, textarea')).toBeNull();
    expect(f.host.activeElement?.tagName).toBe('H3');
    await pressEscape();
    expect(rail().childElementCount).toBe(0);
    expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
    expect(f.host.activeElement?.getAttribute('aria-label')).toBe('查看 Shell Skill 详情');
    await f.click('查看 Shell Skill 详情');
    await clickSetting('插件分类', 'MCP');
    expect(rail().childElementCount).toBe(0);
    await f.click('管理 server');
    expect(rail().querySelector('.right-sidebar[aria-label="server"]')).not.toBeNull();
    expect(conversationReads()).toEqual([...reads, catchUp]);
    await f.click('关闭设置');
    expect(f.host.querySelector('.settings-editor-panel')).toBeNull();
    expect(f.input('当前会话私有草稿') === draft).toBe(true);
    expect(promptValue(draft)).toBe('unchanged extension-settings draft 雪🙂');
    expect(conversationReads()).toEqual([...reads, catchUp, catchUp]);
    expect(f.selected()).toBe('a');
    expect(
      f.calls.some((input) =>
        ['settings.userMcp.submit', 'settings.userMcp.cancel', 'conversation.send'].includes(
          input.method,
        ),
      ),
    ).toBe(false);
    expect(f.calls.some((input) => input.method === 'settings.userMcp.close')).toBe(true);
    expect(f.calls.filter((input) => input.method === 'settings.skills.open')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'settings.skills.close')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('first accepted input surfaces a later pre-Run rejection once and retries only explicitly', async () => {
  const f = fixture(false, true, 'accept_edits', { firstHumanInput: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    originalRequest = bridge.request.bind(bridge);
  const inputs = new Map<string, NativeState['inputSubmissions'][number]>();
  let rejectReady = false;
  bridge.request = async (input) => {
    if (input.method === 'conversation.send') {
      inputs.set(input.intent.commandId, {
        sessionId: input.creation.sessionId,
        intent: input.intent,
        phase: 'accepted',
        command: {
          id: input.intent.commandId,
          sessionId: input.creation.sessionId,
          kind: 'run.start',
          originStoreId: 'store',
          status: 'accepted',
          receipt: null,
          cancelRequestedAt: null,
        },
      });
    }
    if (input.method === 'lookupInput' || input.method === 'conversation.lookup') {
      f.calls.push(input);
      const row = inputs.get(input.commandId)!;
      if (rejectReady)
        inputs.set(input.commandId, {
          ...row,
          phase: 'rejected',
          error: 'shell_asset_unavailable',
          command: {
            ...row.command!,
            status: 'rejected',
            receipt: { reason: 'shell_asset_unavailable' },
          },
        });
      const observed = inputs.get(input.commandId)!;
      if (input.method === 'conversation.lookup') {
        const send = f.calls.find(
          (call) =>
            call.method === 'conversation.send' && call.intent.commandId === input.commandId,
        ) as Extract<NativeRequest, { method: 'conversation.send' }>;
        return {
          kind: 'conversation',
          commandId: input.commandId,
          stage: 'input',
          phase: observed.phase === 'rejected' ? 'failed' : 'accepted',
          creation: { input: send.creation, phase: 'created' },
          input: observed,
          code: observed.error,
        };
      }
      return observed;
    }
    const value = await originalRequest(input);
    return value && 'generation' in value
      ? { ...value, inputSubmissions: [...inputs.values()] }
      : value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.click('在 Workspace 中新建对话');
    await f.edit('你好');
    await f.chooseModel();
    await f.click('发送首条消息');
    const first = await f.resolve('accepted');
    const saved = f.snapshot();
    await f.publishMessages(
      saved.messages.map((message) => ({ ...message, runId: null })),
      [],
    );
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
    rejectReady = true;
    await f.refreshFacts();
    await f.until(() => !!f.host.querySelector('.native-toast-card'));
    const failure = f.host.querySelector('.native-toast-card');
    expect(f.host.querySelector('.response-status')).toBeNull();
    expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
    expect(failure?.textContent).toContain('本地执行环境尚未就绪，请恢复后重新发送。');
    expect(f.host.body.textContent).not.toContain('shell_asset_unavailable');
    expect(f.host.body.textContent).not.toContain('"reason"');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('你好');
    expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(1);
    expect(
      f.calls.some(
        (input) =>
          ['lookupInput', 'conversation.lookup'].includes(input.method) &&
          'commandId' in input &&
          input.commandId === first.intent.commandId,
      ),
    ).toBe(true);
    await f.click('Other B');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    await act(async () => {
      [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')]
        .find((row) => row.textContent?.includes('新对话'))!
        .click();
      await nextDesktopPresentation(f.dom);
    });
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('你好');
    rejectReady = false;
    await f.click('发送明确的新轮次');
    const retry = [...f.calls]
      .reverse()
      .find((input) => input.method === 'conversation.send') as Extract<
      NativeRequest,
      { method: 'conversation.send' }
    >;
    expect(retry.creation).toEqual(first.creation);
    expect(retry.intent.commandId).not.toBe(first.intent.commandId);
    expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(2);
    await f.resolve('accepted');
    expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test.each([
  true,
  false,
])('cold accepted caller records converge to a pre-Run rejection without replaying it (persisted input: %s)', async (persistedInput) => {
  const commandId = 'cold-accepted-original';
  const f = fixture(false, true, 'accept_edits', {
    messages: persistedInput
      ? [
          {
            id: 'cold-saved-user',
            sessionId: 'a',
            runId: null,
            seq: '1',
            role: 'user',
            status: 'complete',
            content: '你好',
            humanInput: { inputCommandId: 'raw-original', publicCommandId: commandId },
          },
        ]
      : [],
    runs: [],
  });
  const record: NativeCallerMetadata = {
    scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
    subjectId: 'user',
    request: { kind: 'run.start', commandId, expectedStoreId: 'store' },
    target: { kind: 'session', id: 'a' },
    phase: 'accepted',
    bodyDigest: 'a'.repeat(64),
    requestDigest: 'b'.repeat(64),
  };
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    originalRequest = bridge.request.bind(bridge);
  bridge.request = async (input) => {
    if (input.method === 'caller.lookup') {
      f.calls.push(input);
      expect(input.commandId).toBe(commandId);
      record.phase = 'rejected';
      return { ...record };
    }
    const value = await originalRequest(input);
    return value && 'generation' in value
      ? { ...value, callerSubmissions: [{ ...record }] }
      : value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(() => !!f.host.querySelector('.native-toast-card'));
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(persistedInput ? 1 : 0);
    expect(f.host.body.textContent).not.toContain('从一个想法开始');
    const failure = f.host.querySelector('.native-toast-card');
    expect(failure?.textContent).toContain('发送失败，请检查模型和执行环境后重试。');
    expect(f.host.querySelector('.turn-failure')).toBeNull();
    expect(f.host.body.textContent).not.toContain('shell_asset_unavailable');
    expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
    expect(
      f.calls.some((input) =>
        ['conversation.send', 'submit', 'createSession', 'caller.submit'].includes(input.method),
      ),
    ).toBe(false);
    await f.click('Other B');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    await f.click('Original A');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('cold pre-Run rejection stays outside prior history and clears on a later explicit input', async () => {
  const commandId = 'cold-rejected-with-prior-history';
  const priorRun = {
    id: 'prior-successful-run',
    configuration: chatRunConfiguration(),
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'prior-successful-input',
    status: 'completed',
    isActive: false,
    createdAt: 1,
    finishedAt: 2,
    reason: null,
  } as Run;
  const priorMessages: Message[] = [
    {
      id: 'prior-saved-user',
      sessionId: 'a',
      runId: priorRun.id,
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'prior successful request',
      sourceIds: ['prior-successful-input'],
    },
    {
      id: 'prior-saved-reply',
      sessionId: 'a',
      runId: priorRun.id,
      seq: '2',
      role: 'assistant',
      status: 'complete',
      content: 'prior successful reply',
    },
  ];
  const f = fixture(false, true, 'accept_edits', {
    withoutSelection: true,
    messages: priorMessages,
    runs: [priorRun],
  });
  const record: NativeCallerMetadata = {
    scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
    subjectId: 'user',
    request: { kind: 'run.start', commandId, expectedStoreId: 'store' },
    target: { kind: 'session', id: 'a' },
    phase: 'accepted',
    bodyDigest: 'a'.repeat(64),
    requestDigest: 'b'.repeat(64),
  };
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    originalRequest = bridge.request.bind(bridge);
  let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
  bridge.request = async (input) => {
    if (input.method === 'caller.lookup') {
      f.calls.push(input);
      expect(input.commandId).toBe(commandId);
      record.phase = 'rejected';
      return { ...record };
    }
    if (input.method === 'submit') {
      f.calls.push(input);
      submitted = input;
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    }
    const value = await originalRequest(input);
    return value && 'generation' in value
      ? {
          ...value,
          callerSubmissions: [
            { ...record },
            { ...record, scope: { ...record.scope, storeId: 'another-store' } },
          ],
        }
      : value;
  };
  const failure = () => f.host.querySelector('.native-toast-card');
  const expectBefore = (before: Element, after: Element) =>
    expect(
      before.compareDocumentPosition(after) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    f.holdHistory();
    await f.click('Original A');
    await f.releaseHistory();
    await f.until(() => !!failure());
    expect(f.host.querySelectorAll('.native-toast-card')).toHaveLength(1);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    expect(f.host.querySelector('.message.user')?.textContent).toContain(
      'prior successful request',
    );
    const priorReply = [...f.host.querySelectorAll('.message.assistant')].find((message) =>
      message.textContent?.includes('prior successful reply'),
    );
    expect(priorReply).toBeDefined();
    expect(failure()?.closest('.conversation-viewport')).toBeNull();
    expect(f.host.querySelector('.turn-failure')).toBeNull();
    expect(f.host.body.textContent).not.toContain('从一个想法开始');
    expect(
      f.calls.some((input) =>
        ['conversation.send', 'submit', 'createSession', 'caller.submit'].includes(input.method),
      ),
    ).toBe(false);
    await f.click('Other B');
    expect(failure()).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    await f.click('Original A');
    expect(failure()).toBeNull();
    await f.edit('later explicitly submitted request', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(submitted?.intent.kind).toBe('run.start');
    expect(submitted?.intent.commandId).not.toBe(commandId);
    expect(failure()).toBeNull();
    const laterRun = {
      ...priorRun,
      id: 'later-successful-run',
      originCommandId: submitted!.intent.commandId,
    } as Run;
    await f.publishMessages(
      [
        ...priorMessages,
        {
          ...priorMessages[0]!,
          id: 'later-saved-user',
          runId: laterRun.id,
          seq: '3',
          content: submitted!.intent.content!,
          sourceIds: [submitted!.intent.commandId],
        },
        {
          ...priorMessages[1]!,
          id: 'later-saved-reply',
          runId: laterRun.id,
          seq: '4',
          content: 'later successful reply',
        },
      ],
      [priorRun, laterRun],
    );
    const laterInput = [...f.host.querySelectorAll('.message.user')].at(-1)!;
    expect(laterInput.textContent).toContain('later explicitly submitted request');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    expect(f.host.querySelector('.turn-failure')).toBeNull();
    expect(failure()).toBeNull();
    expectBefore(priorReply!, laterInput);
    await f.click('Other B');
    expect(failure()).toBeNull();
    await f.click('Original A');
    expect(failure()).toBeNull();
    expect(f.host.querySelector('.turn-failure')).toBeNull();
    expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
    expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
    expect(
      f.calls.some((input) =>
        ['conversation.send', 'createSession', 'caller.submit'].includes(input.method),
      ),
    ).toBe(false);
  } finally {
    await f.releaseHistory();
    await f.close();
  }
});

for (const [code, message] of [
  ['workspace_not_found', '未找到所选项目，请重新选择。'],
  ['draft_storage_unavailable', '本地数据暂时无法读取或保存，请先查看当前状态。'],
  ['workspace_storage_unavailable', '本地数据暂时无法读取或保存，请先查看当前状态。'],
  ['service_unavailable', '服务处理此操作时遇到问题，请先查看当前状态。'],
])
  test(`ordinary workspace removal reports ${code} once without sending or replacing the draft`, async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      if (input.method === 'workspace.remove') {
        f.calls.push(input);
        throw Error(code);
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('keep this unsent draft');
      const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
      await act(async () => {
        more.focus();
        more.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await f.click('移除 Workspace');
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
      expect(f.dom.window.document.querySelectorAll('.native-toast')).toHaveLength(1);
      expect(f.dom.window.document.querySelector('.native-toast')?.textContent).toContain(message);
      expect(f.dom.window.document.querySelector('.native-toast')?.textContent).not.toContain(code);
      expect(promptValue(f.input())).toBe('keep this unsent draft');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
      await act(async () =>
        f.dom.window.document.querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')!.click(),
      );
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input())).toBe('keep this unsent draft');
    } finally {
      await f.close();
    }
  });

test('an applied workspace removal is not relabelled or resubmitted when its directory refresh fails', async () => {
  const f = fixture(false, true, 'auto', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let failDirectory = false;
  bridge.request = async (input) => {
    if (input.method === 'directory' && failDirectory) {
      f.calls.push(input);
      failDirectory = false;
      throw Error('network_outcome_unknown');
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await f.click('移除 Workspace');
    failDirectory = true;
    await f.finishWorkspaceRemoval('applied');
    expect(failDirectory).toBe(false);
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    expect(f.host.body.textContent).not.toContain('移除结果待确认');
    expect(f.host.body.textContent).not.toContain('移除项目遇到问题');
    await f.until(() => f.calls.filter((call) => call.method === 'directory').length >= 3);
    expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
    expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
  } finally {
    await f.close();
  }
});

test('workspace removal keeps the conversation clear and retains the original lookup in the sidebar', async () => {
  const f = fixture(false, true, 'auto', { withoutSelection: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('保留草稿 雪🙂');
    const editor = f.input()!;
    const row = f.host.querySelector('.workspace-group')!;
    const more = row.querySelector<HTMLButtonElement>('.space-more')!;
    const notices = () => f.host.querySelectorAll('main > [role="status"], main > [role="alert"]');
    const text = () => f.host.body.textContent ?? '';
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(0);
    await f.click('移除 Workspace');
    await f.until(() => f.calls.some((call) => call.method === 'state'));
    expect(more.disabled).toBe(true);
    expect(text()).not.toContain('正在移除');
    expect(notices()).toHaveLength(0);
    expect(f.input()).toBe(editor);
    expect(promptValue(editor)).toBe('保留草稿 雪🙂');
    await f.refreshFacts();
    expect(text()).not.toContain('正在移除');
    expect(notices()).toHaveLength(0);
    expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);

    await f.finishWorkspaceRemoval('unknown');
    const resultTrigger = () =>
      f.host.querySelector<HTMLButtonElement>('.nav-label [aria-label="查询项目移除结果"]');
    await f.until(() => !!resultTrigger());
    expect(notices()).toHaveLength(0);
    expect(f.host.querySelector('main')?.textContent).not.toContain('移除结果待确认');
    expect(f.host.querySelectorAll('.native-toast')).toHaveLength(1);
    expect(f.host.querySelector('.native-toast')?.textContent).toContain('移除结果待确认');
    expect(f.input()).toBe(editor);
    expect(promptValue(editor)).toBe('保留草稿 雪🙂');
    expect(f.calls.filter((call) => call.method === 'workspace.removal.lookup')).toHaveLength(0);
    await act(async () => {
      resultTrigger()!.focus();
      resultTrigger()!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await f.click('查看 Workspace 的移除结果');
    await f.until(() => !resultTrigger());
    expect(f.host.querySelector('.native-toast')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'workspace.removal.lookup')).toEqual([
      { method: 'workspace.removal.lookup', generation: 1, commandId: 'remove-workspace' },
    ]);
    await f.until(() => f.host.querySelectorAll('.workspace-group').length === 1);
  } finally {
    await f.close();
  }
});

test('workspace removal storage and rejection notices are temporary and are not repeated by refresh', async () => {
  const f = fixture(false, true, 'auto', { withoutSelection: true });
  const removal: NativeWorkspaceRemoval = {
    kind: 'workspace.removal',
    storeId: 'store',
    workspaceId: 'w',
    label: 'Workspace',
    commandId: 'remove-workspace',
    phase: 'submitting',
  };
  const text = () => f.host.body.textContent ?? '';
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    for (const phase of ['submitting', 'cancelled', 'applied'] as const) {
      await f.publishWorkspaceRemovals([{ ...removal, phase }]);
      expect(text()).not.toContain('正在移除');
      expect(f.host.querySelectorAll('main > [role="status"], main > [role="alert"]')).toHaveLength(
        0,
      );
    }
    const rejected = { ...removal, phase: 'failed', error: 'permission_denied' } as const;
    await f.publishWorkspaceRemovals([rejected], true);
    await f.until(() => !!f.host.querySelector('.native-toast'));
    expect(text()).not.toContain('当前用户无权移除此项目');
    expect(f.host.querySelector('.native-toast')?.textContent).toContain(
      '暂时无法确认项目移除结果',
    );
    expect(f.host.querySelector('main')?.textContent).not.toContain('暂时无法确认项目移除结果');
    expect(f.host.querySelector('.space-removal-results')).toBeNull();
    await f.click('关闭提示');
    await f.publishWorkspaceRemovals([rejected], true);
    expect(f.host.querySelector('.native-toast')).toBeNull();
    expect(f.calls.some((call) => call.method === 'workspace.remove')).toBe(false);
    const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await f.click('移除 Workspace');
    await f.finishWorkspaceRemoval('failed', 'permission_denied');
    await f.until(() => !!f.host.querySelector('.native-toast'));
    expect(f.host.querySelectorAll('.native-toast')).toHaveLength(1);
    expect(f.host.querySelector('.native-toast')?.textContent).toContain('当前用户无权移除此项目');
    expect(f.host.querySelector('main')?.textContent).not.toContain('当前用户无权移除此项目');
    await f.click('关闭提示');
    await f.publishWorkspaceRemovals([rejected], true);
    expect(f.host.querySelector('.native-toast')).toBeNull();
    expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const page of ['session', 'preparation'] as const) {
  test(`a first unselected ${page} ignores the configured default, blocks button and Enter, and sends only its explicit picker choice`, async () => {
    const f = fixture(false, true, 'accept_edits', {
      withoutSelection: page === 'preparation',
      unselectedModel: true,
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method === 'submit')
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      return result;
    };
    const label = page === 'session' ? '当前会话私有草稿' : '新对话草稿';
    const sendLabel = page === 'session' ? '发送明确的新轮次' : '发送首条消息';
    const mutations = () =>
      f.calls.filter((call) =>
        ['submit', 'conversation.send', 'caller.prepare', 'createSession'].includes(call.method),
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      if (page === 'session') await f.click('Original A');
      await f.edit(`Explicit ${page} choice 雪🙂`, label);
      const input = f.input(label)!;
      const trigger = f.host.querySelector('[data-model-trigger]')!;
      expect(trigger.textContent).toBe('选择模型');
      expect(f.host.querySelector('.model-effort-summary')).toBeNull();
      expect(f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)!.disabled).toBe(
        true,
      );
      await f.click(sendLabel);
      await act(async () => {
        input.focus();
        input.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(mutations()).toHaveLength(0);
      expect(f.input(label)).toBe(input);
      expect(promptValue(input)).toBe(`Explicit ${page} choice 雪🙂`);
      expect(f.host.querySelector('[data-model-trigger]')).toBe(trigger);
      await f.chooseModel();
      expect(f.input(label)).toBe(input);
      expect(promptValue(input)).toBe(`Explicit ${page} choice 雪🙂`);
      expect(f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)!.disabled).toBe(
        false,
      );
      if (page === 'session')
        await act(async () => {
          input.focus();
          input.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      else await f.click(sendLabel);
      const sent = f.calls.filter(
        (call) => call.method === 'submit' || call.method === 'conversation.send',
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]!.intent).toMatchObject({
        kind: 'run.start',
        modelId: 'model',
        content: `Explicit ${page} choice 雪🙂`,
      });
      if (page === 'preparation') await f.resolve('accepted');
    } finally {
      await f.close();
    }
  });
}

test('a saved Session route restores ahead of a different configured default and preserves its unsent draft across Session changes', async () => {
  const f = fixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    const result = await request(input);
    if (input.method === 'input.models.read' && result && 'models' in result)
      return {
        ...result,
        defaultModelId: 'other-default',
        models: [
          ...result.models,
          { ...result.models[0]!, id: 'other-default', model: 'Different Default' },
        ],
      };
    return result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const prompt = f.input('当前会话私有草稿');
    expect(promptValue(prompt)).toBe('saved A');
    expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toMatch(
      /^模型：Model(?:，|$)/,
    );
    await f.edit('unsent saved-route draft 雪🙂', '当前会话私有草稿');
    await f.click('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    await f.click('Original A');
    expect(f.input('当前会话私有草稿')).toBe(prompt);
    expect(promptValue(prompt)).toBe('unsent saved-route draft 雪🙂');
    expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toMatch(
      /^模型：Model(?:，|$)/,
    );
    expect(f.calls.some((call) => ['submit', 'conversation.send'].includes(call.method))).toBe(
      false,
    );
  } finally {
    await f.close();
  }
});

test.each([
  false,
  true,
])('the complete Native send freezes the exact same-name model and displayed effort (new conversation: %s)', async (fresh) => {
  const f = fixture(true);
  Object.defineProperty(f.dom.window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => null,
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'] as const;
  const labels = ['轻度', '中', '高', '极高', 'Max', 'Ultar'];
  const models: NativeModelSettingsFacts['models'] = ['model', 'second', 'global-default'].map(
    (id) => ({
      id,
      provider: 'compatible',
      model: id === 'global-default' ? 'Different Default' : 'Model',
      enabled: true,
      configured: true,
      diagnostics: [],
      reasoningEffort: id === 'second' ? 'medium' : 'low',
      reasoningEffortChoices: [...efforts],
    }),
  );
  bridge.request = async (input) => {
    const result = await request(input);
    if (
      ['input.models.read', 'conversation.models.read'].includes(input.method) &&
      result &&
      'kind' in result &&
      result.kind === 'settings.models'
    )
      return { ...result, defaultModelId: 'global-default', models };
    if (input.method === 'submit')
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    return result;
  };
  async function choose(modelId: string) {
    await act(async () => nextDesktopPresentation(f.dom));
    await f.until(() => {
      const trigger = f.host.querySelector<HTMLButtonElement>('[data-model-trigger]');
      return !!trigger && !trigger.disabled && trigger.dataset.readGated !== 'true';
    });
    await act(async () => f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click());
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]')!.click(),
    );
    await act(async () =>
      f.dom.window.document
        .querySelector<HTMLElement>(`[aria-label="选择模型 ${modelId}"]`)!
        .click(),
    );
  }
  async function closePicker() {
    await act(async () =>
      f.dom.window.document
        .querySelector('[aria-label="模型与思考程度"]')!
        .dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
  }
  const sends = () =>
    f.calls.filter(
      (call): call is Extract<NativeRequest, { method: 'submit' | 'conversation.send' }> =>
        call.method === 'submit' || call.method === 'conversation.send',
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click(fresh ? '在 Workspace 中新建对话' : 'Original A');
    await choose('second');
    expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe('中');
    const values = fresh ? [efforts.length - 1] : efforts.map((_effort, index) => index);
    for (const index of values) {
      if (index > 0 && !fresh)
        await act(async () =>
          f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click(),
        );
      await act(async () =>
        f.dom.window.document.querySelector('[role="slider"]')!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: fresh ? 'End' : index === 0 ? 'Home' : 'ArrowRight',
            bubbles: true,
          }),
        ),
      );
      expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe(labels[index]);
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe(labels[index]);
      await closePicker();
      await f.edit(`send ${efforts[index]}`, fresh ? '新对话草稿' : '当前会话私有草稿');
      await f.click(fresh ? '发送首条消息' : '发送明确的新轮次');
      expect(sends()).toHaveLength(fresh ? 1 : index + 1);
      expect(sends().at(-1)?.intent).toMatchObject({
        kind: 'run.start',
        modelId: 'second',
        reasoningEffort: efforts[index],
      });
      if (!fresh) expect(sends().at(-1)).toMatchObject({ sessionId: 'a' });
    }
    if (fresh) {
      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('Ultar');
    } else {
      await f.click('Other B');
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
      await f.edit('separate Session', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(sends().at(-1)).toMatchObject({ sessionId: 'b', intent: { modelId: 'model' } });
      expect(sends().at(-1)?.intent).toMatchObject({ reasoningEffort: 'low' });
      await f.click('Original A');
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('Ultar');
    }
    await choose('model');
    expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe('轻度');
    await closePicker();
    await f.edit('new model configuration', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(sends().at(-1)?.intent).toMatchObject({ modelId: 'model' });
    expect(sends().at(-1)?.intent).toMatchObject({ reasoningEffort: 'low' });
  } finally {
    await f.close();
  }
});

test('the first Native send includes the displayed medium default without touching the effort control', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('send the visible model default');
    await f.chooseModel();
    expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('中');
    expect(f.host.body.textContent).not.toContain('未指定');
    await f.click('发送首条消息');
    const send = f.calls.find((call) => call.method === 'conversation.send');
    expect(send).toMatchObject({
      method: 'conversation.send',
      intent: { modelId: 'model', reasoningEffort: 'medium' },
    });
    await f.resolve('accepted');
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('中');
    await f.edit('keep that default on the next send', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
      method: 'submit',
      intent: { modelId: 'model', reasoningEffort: 'medium' },
    });
  } finally {
    await f.close();
  }
});

test('a failed attachment-only worktree input stays visible when no attachment could be prepared', () => {
  const [user, tool] = insertWorktreePreparation(
    [{ id: 'original-message', role: 'user', text: '', settled: true }],
    [
      {
        commandId: 'first-input',
        sessionId: 'a',
        workspaceId: 'w',
        branch: 'dev',
        status: 'failed',
      },
    ],
    () => 'original-message',
  );
  expect(user).toMatchObject({ id: 'original-message', text: '附件消息', copyText: null });
  expect(tool?.preparationWorktree?.status).toBe('failed');
});

test('switching directly between failed worktree sessions in one project restores the selected message', async () => {
  const messages: Message[] = ['a', 'b'].map((sessionId) => ({
    id: `input-${sessionId}`,
    sessionId,
    runId: null,
    seq: '1',
    status: 'complete',
    role: 'user',
    content: `Failed input ${sessionId}`,
    originCommandId: `start-${sessionId}`,
    sourceIds: [`start-${sessionId}`],
  }));
  const f = fixture(true, true, 'accept_edits', { messages, withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const worktreePreparations = messages.map(({ sessionId }) => {
    const worktree = { branch: 'dev', status: 'failed' } as const;
    const creation = {
      expectedStoreId: 'store',
      commandId: `create-${sessionId}`,
      sessionId,
      workspaceId: 'w',
      title: '',
    };
    return {
      creation,
      worktree,
      workspaceId: creation.workspaceId,
      result: {
        kind: 'conversation',
        stage: 'create',
        phase: 'failed',
        commandId: `start-${sessionId}`,
        worktree,
        creation: { phase: 'created', input: creation },
        code: 'invalid_base_ref',
      } satisfies NativeConversationResult,
    };
  });
  const conversationWorktrees = worktreePreparations.map(({ creation, result, worktree }) => ({
    workspaceId: creation.workspaceId,
    sessionId: creation.sessionId,
    commandId: result.commandId,
    reason: result.code,
    ...(creation.sessionId === 'a' && { failedImages: [{ name: 'original.png' }] }),
    ...worktree,
  }));
  bridge.request = async (input) => {
    const result = await request(input);
    if (
      (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
      result &&
      'generation' in result
    )
      return { ...result, worktreePreparations, conversationWorktrees };
    return result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    for (const [label, id] of [
      ['Original A', 'a'],
      ['Other B', 'b'],
      ['Original A', 'a'],
    ] as const) {
      await f.click(label);
      const user = () => f.host.querySelector('.message.user');
      await f.until(
        () =>
          user()?.getAttribute('data-message-id') === `input-${id}` &&
          f.host.querySelector('.worktree-preparation')?.textContent?.includes('工作树创建失败') ===
            true,
      );
      expect(user()?.textContent).toContain(`Failed input ${id}`);
      expect(user()?.querySelector('[aria-label="图片预览等待消息保存"]')).toBeNull();
      expect(user()?.textContent?.includes('original.png')).toBe(id === 'a');
      expect(user()?.textContent?.includes('图片未保存')).toBe(id === 'a');
      expect(f.host.querySelector('.worktree-preparation')?.textContent).toContain(
        '工作树创建失败',
      );
    }
  } finally {
    await f.close();
  }
});

for (const outcome of ['cancelled', 'failed'] as const)
  test(`new-conversation worktree ${outcome} keeps its history and reconciles the retry draft across navigation`, async () => {
    const f = fixture(true, true, 'accept_edits', {
      withoutSelection: true,
      provisionalFirst: true,
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    type Send = Extract<NativeRequest, { method: 'conversation.send' }>;
    let attempt: Send | undefined;
    let retry: Send | undefined;
    let receipt: NativeConversationResult | undefined;
    let previous: NonNullable<NativeState['conversationWorktrees']>[number] | undefined;
    let requestSubmitted = false;
    let liveStderr = '';
    const gitCommands = {
      add: ['worktree', 'add', '--no-checkout', '--detach', '--', '/worktrees/dev', 'a'.repeat(40)],
      checkout: ['reset', '--hard', '--no-recurse-submodules', 'a'.repeat(40)],
    };
    const gitError = 'fatal: invalid reference <missing>\n';
    const successfulGitResults = {
      add: { exitCode: 0, stdout: '', stderr: 'Preparing worktree\n', truncated: false },
      checkout: { exitCode: 0, stdout: 'HEAD is now at aaaaaaa\n', stderr: '', truncated: false },
    };
    const failedGitCommands = {
      ...gitCommands,
      verified: false,
      results: { add: { exitCode: 128, stdout: '', stderr: gitError, truncated: true } },
    };
    let consumedFrom: NativeDraft['consumedFrom'];
    let releaseAcceptedDraftRead: (() => void) | undefined;
    let firstAcceptanceObservation: NativeRequest['method'] | undefined;
    const otherCreation = {
      expectedStoreId: 'store',
      workspaceId: 'w',
      sessionId: 'b',
      commandId: 'other-creation',
      title: '',
    };
    const otherResult: NativeConversationResult = {
      kind: 'conversation',
      commandId: 'other-worktree-input',
      stage: 'create',
      phase: 'failed',
      worktree: { branch: 'dev', status: 'failed' },
      creation: { phase: 'created', input: otherCreation },
      code: 'invalid_base_ref',
    };
    const preparationOptions = () => f.host.querySelector('.new-conversation-context');
    const outcomeLabel = outcome === 'cancelled' ? '已取消创建工作树' : '工作树创建失败';
    const staged = (send: Send): Message => ({
      id: `message-${send.intent.commandId}`,
      sessionId: send.creation.sessionId,
      runId: null,
      seq: '1',
      status: 'complete',
      role: 'user',
      content: send.intent.content,
      originCommandId: send.intent.commandId,
      sourceIds: [send.intent.commandId],
    });
    const publish = async (
      status: NonNullable<NativeConversationResult['worktree']>['status'],
      send = attempt!,
    ) => {
      // Main publishes the confirmed outcome even while Service is still cleaning.
      const visibleStatus = status === 'cleaning' ? outcome : status;
      receipt = {
        kind: 'conversation',
        commandId: send.intent.commandId,
        stage: 'create',
        phase: visibleStatus === 'cancelled' || visibleStatus === 'failed' ? 'failed' : 'sending',
        worktree: { branch: 'dev', status: visibleStatus },
        creation: { phase: 'created', input: send.creation },
        code:
          status === 'failed' || (status === 'cleaning' && outcome === 'failed')
            ? 'invalid_base_ref'
            : undefined,
      };
      await f.refreshFacts();
    };
    bridge.request = async (input) => {
      if (input.method === 'conversation.send') {
        if (!attempt) {
          f.calls.push(input);
          attempt = input;
          receipt = {
            kind: 'conversation',
            commandId: input.intent.commandId,
            phase: 'sending',
            stage: 'create',
            worktree: { branch: 'dev', status: 'creating' },
          };
          return receipt;
        }
        retry = input;
        // Main acknowledges the submission before Git settles. A later watcher
        // observation and lookup carry the recorded first Run receipt.
        void request(input).then((result) => {
          if (result && 'kind' in result && result.kind === 'conversation' && 'stage' in result)
            receipt = { ...result, worktree: { status: 'created', branch: 'dev' } };
        });
        receipt = {
          kind: 'conversation',
          commandId: input.intent.commandId,
          phase: 'sending',
          stage: 'create',
          worktree: { branch: 'dev', status: 'creating' },
        };
        return receipt;
      }
      if (input.method === 'conversation.cancel') {
        f.calls.push(input);
        expect(input.commandId).toBe(attempt!.intent.commandId);
        receipt = { ...receipt!, worktree: { branch: 'dev', status: 'cancelling' } };
        return receipt;
      }
      if (input.method === 'conversation.lookup' && input.commandId === receipt?.commandId)
        return receipt;
      if (input.method === 'conversation.lookup' && input.commandId === otherResult.commandId)
        return otherResult;
      const result = await request(input);
      if (
        input.method === 'draft.read' &&
        input.sessionId === retry?.creation.sessionId &&
        consumedFrom &&
        result &&
        'revision' in result &&
        result.revision === consumedFrom.revision + 1
      ) {
        if (
          outcome === 'failed' &&
          firstAcceptanceObservation === 'select' &&
          !releaseAcceptedDraftRead
        )
          await new Promise<void>((resolve) => {
            releaseAcceptedDraftRead = resolve;
          });
        return { ...result, consumedFrom };
      }
      if (input.method === 'conversation.branch' && result && 'repository' in result)
        return { ...result, worktreeAvailable: result.repository };
      if (
        (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
        result &&
        'generation' in result
      ) {
        const first = receipt?.commandId === retry?.intent.commandId ? retry : attempt;
        const worktree = receipt?.worktree;
        const preparation = first &&
          worktree &&
          receipt?.input?.command?.status !== 'applied' && {
            result: receipt!,
            creation: first.creation,
            worktree: first.worktree!,
            workspaceId: first.creation.workspaceId,
          };
        const otherPreparation = retry && {
          creation: otherCreation,
          worktree: { branch: 'dev' },
          workspaceId: 'w',
          result: otherResult,
        };
        const caller =
          retry &&
          receipt?.input?.command?.status === 'applied' &&
          ({
            scope: {
              storeId: retry.creation.expectedStoreId,
              sessionId: retry.creation.sessionId,
              workspaceId: retry.creation.workspaceId,
            },
            subjectId: 'local-user',
            target: { kind: 'session', id: retry.creation.sessionId },
            bodyDigest: '0'.repeat(64),
            requestDigest: '0'.repeat(64),
            request: receipt.input.intent,
            phase: 'applied',
            draft: {
              id: retry.creation.sessionId,
              revision: String(retry.preparationRevision),
              textDigest: '0'.repeat(64),
            },
          } satisfies NativeCallerMetadata);
        if (caller) firstAcceptanceObservation ??= input.method;
        return {
          ...result,
          callerSubmissions: caller ? [caller] : [],
          ...(preparation && first && outcome === 'cancelled'
            ? {
                worktreePreparation: {
                  ...preparation,
                  draft: {
                    storeId: first.creation.expectedStoreId,
                    workspaceId: first.creation.workspaceId,
                    rootSessionId: first.creation.sessionId,
                    revision: first.attachmentSessionId ? first.preparationRevision! : 1,
                    id: first.creation.sessionId,
                    content: first.intent.content,
                  },
                },
              }
            : {}),
          worktreePreparations: [
            ...(preparation ? [preparation] : []),
            ...(otherPreparation ? [otherPreparation] : []),
          ],
          conversationWorktrees: [
            ...(previous ? [previous] : []),
            ...(otherPreparation
              ? [
                  {
                    ...otherResult.worktree!,
                    commandId: otherResult.commandId,
                    workspaceId: 'w',
                    sessionId: 'b',
                  },
                ]
              : []),
            ...(first && worktree && first.intent.commandId !== previous?.commandId
              ? [
                  {
                    ...worktree,
                    ...(worktree.status === 'creating' && requestSubmitted && { requestSubmitted }),
                    ...((worktree.status === 'creating' && requestSubmitted) ||
                    worktree.status === 'created'
                      ? {
                          gitCommands: {
                            ...gitCommands,
                            verified: worktree.status === 'created',
                            ...(worktree.status === 'created' && {
                              results: successfulGitResults,
                            }),
                            ...(worktree.status === 'creating' &&
                              liveStderr && {
                                results: {
                                  add: {
                                    exitCode: null,
                                    stdout: '',
                                    stderr: liveStderr,
                                    truncated: false,
                                    running: true as const,
                                  },
                                },
                              }),
                          },
                        }
                      : worktree.status === 'failed'
                        ? { gitCommands: failedGitCommands }
                        : {}),
                    commandId: first.intent.commandId,
                    sessionId: first.creation.sessionId,
                    workspaceId: first.creation.workspaceId,
                    reason: receipt?.code,
                  },
                ]
              : []),
          ],
        };
      }
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('Original worktree input');
      expect(preparationOptions()).not.toBeNull();
      await f.click('更多设置');
      const toggle = f.host.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="新建工作树"]',
      )!;
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      await act(async () => toggle.click());
      const settingsBranch = (name: string) =>
        f.host.querySelector<HTMLButtonElement>(
          `.new-conversation-settings-popover button[aria-label="${name}"]`,
        )!;
      await act(async () =>
        settingsBranch('起始分支').dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await f.click('dev');
      expect(f.host.querySelector('.new-conversation-worktree-summary')?.textContent).toBe(
        '工作树 · dev',
      );
      await act(async () => toggle.click());
      expect(settingsBranch('分支').textContent).toBe('main');
      await act(async () => toggle.click());
      expect(settingsBranch('起始分支').textContent).toBe('dev');
      await act(async () =>
        settingsBranch('起始分支').dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        ),
      );
      await f.click('发送首条消息');
      await f.until(() => !!receipt);
      expect(attempt!.worktree).toEqual({ branch: 'dev' });
      expect(attempt!.targetBranch).toBeUndefined();
      expect(f.host.querySelector('.worktree-preparation')).toBeNull();
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBeNull();
      expect(f.host.querySelector('.message.user')?.textContent).toContain(
        'Original worktree input',
      );
      // Confirmed reservation transfers the exact first draft to its session.
      f.setDraftFacts(attempt!.creation.sessionId, attempt!.intent.content, 1);
      f.setDraftFacts('new-conversation', '', attempt!.preparationRevision! + 1);
      await publish('creating');
      await f.publishFirstCreation(false, true);
      const stagedFirst = staged(attempt!);
      await f.publishMessages([stagedFirst], []);
      await f.until(
        () =>
          f.host.querySelector('.message.user')?.getAttribute('data-message-id') === stagedFirst.id,
      );
      await f.until(() => !!f.host.querySelector('.session-row[aria-current="page"]'));
      let selectedRow = f.host.querySelector<HTMLButtonElement>(
        '.session-row[aria-current="page"]',
      )!;
      const spinner = (row: Element | null) => row?.querySelector('[data-slot="spinner"]');
      expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在创建工作树');
      expect(selectedRow.getAttribute('aria-description')).toBe('正在创建工作树');
      expect(f.selected()).toBe(attempt!.creation.sessionId);
      expect(f.host.querySelector('.new-conversation-page')).toBeNull();
      expect(preparationOptions()).toBeNull();
      const composerInput = () => f.input('当前会话私有草稿')!;
      let row = f.host.querySelector('.worktree-preparation')!;
      const bubble = f.host.querySelector('.message.user')!;
      expect(bubble.textContent).toContain('Original worktree input');
      expect(bubble.querySelector('.delivery-status')).toBeNull();
      expect(
        bubble.compareDocumentPosition(row) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const details = () => row.querySelector('.worktree-preparation-details');
      const disclosure = () => row.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
      const retryWorktree = () =>
        row.querySelector<HTMLButtonElement>(
          '.tool-activity-content[data-state="open"] button[aria-label="重试创建工作树"]',
        );
      expect(disclosure().textContent).toBe('正在创建工作树');
      expect(disclosure().getAttribute('aria-expanded')).toBe('true');
      expect(row.querySelectorAll('.shell-output')).toHaveLength(1);
      expect(details()?.querySelector('[aria-label="Git 执行日志"]')).not.toBeNull();
      expect(details()?.textContent).toContain('正在准备创建请求。');
      expect(details()?.querySelector('[data-worktree-command]')).toBeNull();
      await act(async () => disclosure().click());
      expect(disclosure().getAttribute('aria-expanded')).toBe('false');
      requestSubmitted = true;
      await f.refreshFacts();
      expect(disclosure().getAttribute('aria-expanded')).toBe('false');
      await act(async () => disclosure().click());
      expect(disclosure().getAttribute('aria-expanded')).toBe('true');
      expect(details()?.textContent).toContain('执行待核实');
      expect(
        [...details()!.querySelectorAll('[data-worktree-command]')].map(
          (command) => command.textContent,
        ),
      ).toEqual([gitCommands.add, gitCommands.checkout].map((args) => ['git', ...args].join(' ')));
      liveStderr = 'Preparing worktree\n';
      const log = details();
      await f.refreshFacts();
      expect(details()).toBe(log);
      expect(details()?.textContent).toContain(liveStderr);
      expect(details()?.textContent).toContain('执行中');
      expect(details()?.textContent).not.toContain('退出码');
      if (outcome === 'failed') {
        const terminal = log!.querySelector<HTMLElement>('[aria-label="Git 执行日志"]')!;
        const document = terminal.ownerDocument;
        const window = document.defaultView!;
        const selection = document.getSelection()!;
        await act(async () => {
          terminal.focus();
          terminal.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'a',
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        expect(selection.toString()).toContain('git worktree add');
        expect(selection.toString()).toContain('Preparing worktree');
        expect(selection.toString()).not.toContain(stagedFirst.content);
        const output = [...terminal.querySelectorAll('.worktree-log-line')].find((line) =>
          line.textContent?.includes('Preparing worktree'),
        )!;
        const range = document.createRange();
        range.selectNodeContents(output);
        selection.removeAllRanges();
        selection.addRange(range);
        liveStderr += 'Receiving content\n';
        await f.refreshFacts();
        expect(selection.toString()).toContain('Preparing worktree');
        expect(terminal.textContent).not.toContain('Receiving content');
        await act(async () => {
          selection.removeAllRanges();
          document.dispatchEvent(new window.Event('selectionchange'));
        });
        expect(terminal.textContent).toContain('Receiving content');
      }
      const stopButton = () =>
        f.host.querySelector<HTMLButtonElement>(
          '.worktree-preparation .tool-activity-content button[aria-label="取消创建工作树"]',
        );
      expect(f.host.querySelector('button[aria-label="停止任务"]')).toBeNull();
      expect(stopButton()?.disabled).toBe(false);
      expect((composerInput() as HTMLTextAreaElement).readOnly).toBe(true);
      if (outcome === 'cancelled') {
        await f.click('Other B');
        await f.until(() => f.selected() === 'b' && !!composerInput());
        expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在创建工作树');
        expect(spinner(f.host.querySelector('.session-row[aria-current="page"]'))).toBeNull();
        expect(stopButton()).toBeNull();
        await act(async () => selectedRow.click());
        await f.until(
          () =>
            f.selected() === attempt!.creation.sessionId &&
            !stopButton()?.disabled &&
            !!stopButton(),
        );
        await f.until(
          () =>
            f.host.querySelector('.message.user')?.getAttribute('data-message-id') ===
            stagedFirst.id,
        );
        selectedRow = f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]')!;
        row = f.host.querySelector('.worktree-preparation')!;
        expect(preparationOptions()).toBeNull();
        const stop = stopButton()!;
        await act(async () => {
          stop.focus();
          stop.click();
        });
        expect(f.calls.filter((call) => call.method === 'conversation.cancel')).toHaveLength(1);
        await f.until(() => !!row.textContent?.includes('正在取消创建工作树'));
        expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在取消创建工作树');
        const stopping = stopButton()!;
        expect(stopping).toBe(stop);
        expect(stopping.disabled).toBe(true);
        expect(
          Array.from(
            row.querySelectorAll<HTMLButtonElement>('.worktree-preparation-actions button'),
          ).map((button) => button.disabled),
        ).toEqual([true, true]);
        await act(async () => stopping.click());
        expect(f.calls.filter((call) => call.method === 'conversation.cancel')).toHaveLength(1);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      }
      await publish('cleaning');
      expect(spinner(selectedRow)).toBeNull();
      expect(f.host.querySelector('.worktree-preparation') === row).toBe(true);
      expect(row.textContent).toContain(outcomeLabel);
      if (outcome === 'failed') {
        expect(row.querySelector('pre')?.textContent).toContain(gitError);
        expect(row.textContent).toContain('退出码 128');
        expect(row.textContent).toContain('输出已截断');
        expect(row.textContent).toContain('检出命令未执行');
        expect(row.querySelectorAll('[data-worktree-command]')).toHaveLength(1);
        const failureSummary = () =>
          row.querySelector('.worktree-preparation-details .worktree-failure-summary');
        expect(failureSummary()?.textContent).toContain(gitError.trim());
        expect(failureSummary()?.querySelector('code')?.textContent).toBe('invalid_base_ref');
        await act(async () => disclosure().click());
        expect(disclosure().getAttribute('aria-expanded')).toBe('false');
        expect(failureSummary()).toBeNull();
        expect(retryWorktree()).toBeNull();
        await act(async () => disclosure().click());
        expect(failureSummary()?.textContent).toContain(gitError.trim());
        expect(failureSummary()?.querySelector('code')?.textContent).toBe('invalid_base_ref');
        expect(retryWorktree()).not.toBeNull();
      } else {
        expect(retryWorktree()).toBeNull();
      }
      expect(row.textContent).not.toContain('正在清理工作树');
      expect(disclosure().textContent).toBe(outcomeLabel);
      const originalBubble = () =>
        f.host.querySelector(`.message.user[data-message-id="${stagedFirst.id}"]`);
      if (outcome === 'failed') {
        expect(originalBubble()).toBe(bubble);
        expect(bubble.querySelector('.delivery-status')).toBeNull();
        expect(
          bubble.compareDocumentPosition(row) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      } else expect(originalBubble()).toBeNull();
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(selectedRow);
      expect(promptValue(composerInput())).toBe('Original worktree input');
      expect((composerInput() as HTMLTextAreaElement).readOnly).toBe(false);
      if (outcome === 'cancelled') expect(f.host.activeElement).toBe(composerInput());
      await f.publishMessages(outcome === 'failed' ? [stagedFirst] : [], []);
      const revised = `Revised after ${outcome}`;
      await f.edit(revised, '当前会话私有草稿');
      const cleaningAction = f.host.querySelector<HTMLButtonElement>('.composer-actions button')!;
      expect(cleaningAction.getAttribute('aria-label')).toBe('发送首条消息');
      expect(cleaningAction.disabled).toBe(false);
      if (outcome === 'cancelled') {
        const independentDraft = 'Independent new conversation draft';
        await act(async () => f.flushDrafts());
        await f.click('在 Workspace 中新建对话');
        await f.until(() => !!f.input());
        expect(promptValue(f.input())).toBe('');
        expect(preparationOptions()).not.toBeNull();
        expect(f.host.querySelector('.worktree-preparation, .message.user')).toBeNull();
        await f.edit(independentDraft);
        expect(promptValue(f.input())).toBe(independentDraft);
        expect(f.host.querySelector('.worktree-preparation, .message.user')).toBeNull();
        await act(async () => selectedRow.click());
        await f.until(() => promptValue(composerInput()) === revised);
        row = f.host.querySelector('.worktree-preparation')!;
        expect(row.textContent).toContain(outcomeLabel);
        expect(preparationOptions()).toBeNull();
        await f.chooseModel();
      } else {
        await act(async () => f.flushDrafts());
        await f.remount();
        await f.until(
          () =>
            !!f.host.querySelector('.worktree-preparation')?.textContent?.includes(outcomeLabel) &&
            originalBubble()?.textContent?.includes('Original worktree input') === true,
        );
        row = f.host.querySelector('.worktree-preparation')!;
        expect(preparationOptions()).toBeNull();
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(promptValue(composerInput())).toBe(revised);
        await f.chooseModel();
      }
      expect(f.host.querySelector('.worktree-preparation') === row).toBe(true);
      expect(row.textContent).toContain(outcomeLabel);
      if (outcome === 'failed') {
        expect(row.textContent).toContain(gitError);
        expect(originalBubble()?.textContent).toContain('Original worktree input');
      }
      expect(preparationOptions()).toBeNull();
      expect(promptValue(composerInput())).toBe(revised);
      expect(
        f.host.querySelector<HTMLButtonElement>('.composer-actions [aria-label="发送首条消息"]')
          ?.disabled,
      ).toBe(false);
      previous = {
        ...receipt!.worktree!,
        ...(outcome === 'failed' && { gitCommands: failedGitCommands }),
        commandId: attempt!.intent.commandId,
        sessionId: attempt!.creation.sessionId,
        workspaceId: 'w',
      };
      await f.refreshFacts();
      if (outcome === 'failed') {
        expect(retryWorktree()?.disabled).toBe(false);
        await act(async () => {
          const button = retryWorktree()!;
          button.click();
          button.click();
        });
        await f.until(
          () => f.calls.filter((call) => call.method === 'conversation.send').length > 1,
        );
        expect(retryWorktree()).toBeNull();
      } else await f.click('发送首条消息');
      const retries = f.calls.filter((call) => call.method === 'conversation.send');
      expect(retries).toHaveLength(2);
      expect(retries[1]!.creation.sessionId).toBe(attempt!.creation.sessionId);
      expect(retries[1]!.attachmentSessionId).toBe(attempt!.creation.sessionId);
      expect(retries[1]!.worktree).toEqual({ branch: 'dev' });
      expect(retries[1]!.intent.commandId).not.toBe(attempt!.intent.commandId);
      expect(retries[1]!.intent.content).toBe(revised);
      expect(f.drafts.get(attempt!.creation.sessionId)).toBe(revised);
      const retryRevision = retries[1]!.preparationRevision!;
      expect(f.draftRevision(attempt!.creation.sessionId)).toBe(retryRevision);
      await publish('creating', retries[1]);
      const stagedRetry = { ...staged(retries[1]!), seq: '2' };
      await f.publishMessages(
        outcome === 'failed' ? [stagedFirst, stagedRetry] : [stagedRetry],
        [],
      );
      const retryBubble = () =>
        f.host.querySelector(`.message.user[data-message-id="${stagedRetry.id}"]`);
      await f.until(() => retryBubble()?.textContent?.includes(revised) === true);
      expect(preparationOptions()).toBeNull();
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(outcome === 'failed' ? 2 : 1);
      expect(
        row.compareDocumentPosition(retryBubble()!) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const openOriginal = () =>
        act(async () =>
          f.host.querySelector<HTMLButtonElement>('.session-row[aria-label="新对话"]')!.click(),
        );
      const originalSessionId = attempt!.creation.sessionId;
      const afterSubmit = f.calls.length;
      await f.click('Other B');
      await f.until(
        () =>
          f.selected() === 'b' &&
          promptValue(composerInput()) === 'saved B' &&
          f.host.querySelector('.worktree-preparation')?.textContent?.includes('工作树创建失败') ===
            true,
      );
      if (outcome === 'cancelled') {
        await openOriginal();
        await f.until(() => f.selected() === originalSessionId && !!retryBubble());
        expect(promptValue(composerInput())).toBe('');
      }
      // The Main journal only consumes the revision submitted by this command.
      expect(f.draftRevision(originalSessionId)).toBe(retryRevision);
      f.setDraftFacts(originalSessionId, '', retryRevision + 1);
      consumedFrom = { commandId: retries[1]!.intent.commandId, revision: retryRevision };
      await f.resolve('accepted');
      if (outcome === 'failed') {
        await f.until(() => f.selected() === 'b' && promptValue(composerInput()) === 'saved B');
        await openOriginal();
        await f.until(() => !!releaseAcceptedDraftRead && !!retryBubble());
        expect(firstAcceptanceObservation).toBe('select');
        expect(promptValue(composerInput())).toBe('');
        await act(async () => releaseAcceptedDraftRead!());
      } else await f.refreshFacts();
      await f.until(
        () =>
          !!f.host
            .querySelectorAll('.worktree-preparation')[1]
            ?.textContent?.includes('已创建工作树'),
      );
      await f.until(
        () => !!f.host.querySelector('.composer-actions [aria-label="发送明确的新轮次"]'),
      );
      await act(async () => f.flushDrafts());
      expect(promptValue(composerInput())).toBe('');
      expect(
        f.calls
          .slice(afterSubmit)
          .some(
            (call) =>
              call.method === 'draft.write' &&
              call.sessionId === attempt!.creation.sessionId &&
              call.content === revised,
          ),
      ).toBe(false);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(outcome === 'failed' ? 2 : 1);
      expect(retryBubble()?.textContent).toContain(revised);
      expect(
        f.host.querySelectorAll('.worktree-preparation')[1]?.querySelector('button')?.textContent,
      ).toBe('已创建工作树');
      const retryLog = f.host.querySelectorAll('.worktree-preparation-details')[1]!;
      expect(retryLog.textContent).not.toContain('工作树已绑定到当前会话。');
      expect(retryLog.querySelectorAll('[data-worktree-command]')).toHaveLength(2);
      expect(retryLog.querySelectorAll('pre')).toHaveLength(1);
      expect(retryLog.textContent).toContain('Preparing worktree\n');
      expect(retryLog.textContent).toContain('HEAD is now at aaaaaaa\n');
      if (outcome === 'failed') {
        expect(f.host.querySelector('.worktree-preparation pre')?.textContent).toContain(gitError);
        expect(f.host.querySelector('[aria-label="重试创建工作树"]')).toBeNull();
      }
      expect(f.host.querySelectorAll('.worktree-preparation')[1]?.textContent).not.toContain(
        '执行待核实',
      );
      expect(f.host.body.textContent).not.toContain('待确认');
      const later = outcome === 'failed' ? revised : `Later draft after ${outcome}`;
      await f.edit(later, '当前会话私有草稿');
      await f.click('Other B');
      await f.until(() => f.selected() === 'b' && promptValue(composerInput()) === 'saved B');
      await openOriginal();
      await f.until(
        () => f.selected() === originalSessionId && promptValue(composerInput()) === later,
      );
      await f.refreshFacts();
      expect(promptValue(composerInput())).toBe(later);
      await act(async () => f.flushDrafts());
      expect(f.drafts.get(originalSessionId)).toBe(later);
      await f.remount();
      await f.until(() => promptValue(composerInput()) === later);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
    } finally {
      await act(async () => releaseAcceptedDraftRead?.());
      await f.close();
    }
  });

test('an unadmitted worktree send resolves its exact receipt automatically and restores the draft', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    if (input.method === 'conversation.send') {
      f.calls.push(input);
      throw Error('fixture_response_loss');
    }
    if (input.method === 'conversation.lookup') {
      f.calls.push(input);
      throw Error('caller_intent_missing');
    }
    const result = await request(input);
    return input.method === 'conversation.branch' && result && 'repository' in result
      ? { ...result, worktreeAvailable: true }
      : result;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.chooseModel();
    await f.edit('Draft with lost worktree send');
    await f.click('更多设置');
    await act(async () => {
      const toggle = f.host.querySelector<HTMLButtonElement>('[role="switch"]')!;
      toggle.click();
      toggle.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await f.click('发送首条消息');
    await f.until(() => !!f.host.body.textContent?.includes('未能启动工作树创建，草稿已保留。'));
    const [send] = f.calls.filter((call) => call.method === 'conversation.send');
    expect(send?.worktree).toEqual({ branch: undefined });
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.find((call) => call.method === 'conversation.lookup')?.commandId).toBe(
      send!.intent.commandId,
    );
    expect(f.host.querySelector('.message.user')).toBeNull();
    expect(f.host.querySelector('.worktree-preparation')).toBeNull();
    expect(promptValue(f.input())).toBe('Draft with lost worktree send');
  } finally {
    await f.close();
  }
});

test('Native restores an animated image as a labeled first-frame derivative without rewriting its saved source', async () => {
  const f = fixture(true);
  const previousBlob = globalThis.Blob;
  const createObjectURL = URL.createObjectURL,
    revokeObjectURL = URL.revokeObjectURL;
  const previews: Blob[] = [];
  globalThis.Blob = f.dom.window.Blob;
  URL.createObjectURL = (blob) => {
    previews.push(blob as Blob);
    return `blob:restored-animation-${previews.length}`;
  };
  URL.revokeObjectURL = () => {};
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const bytes = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 2, 3]);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const saved = {
    kind: 'input.attachments' as const,
    revision: 3,
    attachments: [
      {
        id: 'pending-animation',
        kind: 'image' as const,
        name: 'animation.gif',
        state: 'ready' as const,
        size: bytes.length,
        mediaType: 'image/gif',
        hash,
      },
    ],
  };
  const display = f.dom.window.kiteNativeImageDisplay!;
  const render = display.render;
  const displayedSources: Uint8Array[] = [];
  display.render = async (input) => {
    displayedSources.push(input.bytes.slice());
    const result = await render(input);
    return result.ok
      ? { ok: true, value: { ...result.value, animated: true, frame: 'first' } }
      : result;
  };
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'input.attachments.read')
      return input.sessionId === 'a'
        ? structuredClone(saved)
        : { kind: 'input.attachments', revision: 0, attachments: [] };
    if (input.method === 'input.attachments.preview') {
      expect(input.sessionId).toBe('a');
      expect(input.id).toBe('pending-animation');
      expect(input.offset).toBe(0);
      return {
        kind: 'input.image.chunk',
        readId: input.id,
        offset: 0,
        nextOffset: bytes.length,
        data: btoa(String.fromCharCode(...bytes)),
        done: true,
      };
    }
    if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.until(() => !!f.host.querySelector('form .composer-attachments img'));
    expect(f.host.querySelector('form .composer-attachments')?.textContent).toContain('动画首帧');
    expect(displayedSources.map((source) => [...source])).toEqual([[...bytes]]);
    expect(new TextDecoder().decode(await previews[0]!.arrayBuffer())).toBe('derived');
    await f.click('Other B');
    await f.until(() => f.host.querySelector('form .composer-attachments') === null);
    await f.click('Original A');
    await f.until(() => !!f.host.querySelector('form .composer-attachments img'));
    expect(f.host.querySelector('form .composer-attachments')?.textContent).toContain('动画首帧');
    expect(
      f.calls.filter((call) =>
        [
          'submit',
          'conversation.send',
          'input.images.begin',
          'input.images.append',
          'input.attachments.write',
        ].includes(call.method),
      ),
    ).toEqual([]);
    expect(saved.attachments[0]).toMatchObject({
      size: bytes.length,
      hash,
      mediaType: 'image/gif',
    });

    expect([...bytes]).toEqual([71, 73, 70, 56, 57, 97, 1, 2, 3]);
  } finally {
    await f.close();
    globalThis.Blob = previousBlob;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
});

test('Native restores persisted attachments by Session, never auto-sends, and sends the confirmed attachment revision', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const saved = new Map([
    [
      'a',
      {
        revision: 3,
        attachments: [
          {
            id: 'pending-a',
            kind: 'reference' as const,
            name: 'draft-a.pdf',
            uri: 'file:///original/draft-a.pdf',
            state: 'ready' as const,
          },
        ],
      },
    ],
    [
      'b',
      {
        revision: 7,
        attachments: [
          {
            id: 'pending-b',
            kind: 'reference' as const,
            name: 'draft-b.pdf',
            uri: 'file:///original/draft-b.pdf',
            state: 'ready' as const,
          },
        ],
      },
    ],
  ]);
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'input.attachments.read')
      return {
        kind: 'input.attachments',
        ...(saved.get(input.sessionId) ?? { revision: 0, attachments: [] }),
      };
    if (input.method === 'input.attachments.write') {
      const previous = saved.get(input.sessionId) ?? { revision: 0, attachments: [] };
      expect(input.revision).toBe(previous.revision);
      const next = {
        revision: input.revision + 1,
        attachments: input.attachments.map((item) => ({ ...item, state: 'ready' as const })),
      };
      saved.set(input.sessionId, next as typeof previous);
      return { kind: 'input.attachments', ...next };
    }
    if (input.method === 'submit') {
      expect(input.attachmentRevision).toBe(saved.get(input.sessionId)!.revision);
      saved.set(input.sessionId, { revision: input.attachmentRevision! + 1, attachments: [] });
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    }
    if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-a.pdf',
    );
    expect(
      f.calls.some((call) => call.method === 'submit' || call.method === 'conversation.send'),
    ).toBe(false);
    await f.click('Other B');
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-b.pdf',
    );
    expect(f.host.querySelector('.composer-attachments')?.textContent).not.toContain('draft-a.pdf');
    await f.click('Original A');
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-a.pdf',
    );
    await f.edit('Send this original reference', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    await f.until(() => f.calls.some((call) => call.method === 'submit'));
    expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
      attachmentRevision: 3,
      sessionId: 'a',
      intent: { files: [{ name: 'draft-a.pdf', uri: 'file:///original/draft-a.pdf' }] },
    });
    await f.until(() => f.host.querySelector('form .composer-attachments') === null);
    expect(saved.get('b')!.attachments).toHaveLength(1);
    await f.click('Other B');
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-b.pdf',
    );
    await f.click('移除附件 draft-b.pdf');
    await f.until(() => saved.get('b')!.attachments.length === 0);
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const preparing of [false, true])
  test(`stale prompt references in a cold ${preparing ? 'first message' : 'Session'} preserve text and attachments`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: preparing });
    const bridge = f.dom.window.kiteNative! as NativeBridge & Partial<NativeModelPreferenceBridge>;
    const request = bridge.request;
    const sessionId = preparing ? 'new-conversation' : 'a';
    const editor = preparing ? '新对话草稿' : '当前会话私有草稿';
    const sendLabel = preparing ? '发送首条消息' : '发送明确的新轮次';
    const body =
      '  雪🙂 @review @archive 手写文字  \n\n然后 @review、@archive、@xlsx、@xlsx 和 @context.md  ';
    const ready = [
      { kind: 'skill', id: 'office.xlsx', name: 'xlsx' },
      { kind: 'skill', id: 'user-skill.xlsx', name: 'xlsx' },
    ] as const;
    const draft = joinPromptReferences(body, [
      { kind: 'skill', id: 'old-skill', name: 'review' },
      ...ready,
      { kind: 'plugin', id: 'old-plugin', name: 'archive' },
    ]);
    const expected = joinPromptReferences(body, ready);
    const files = [
      { name: 'context.md', uri: 'file:///workspace/context.md' },
      { name: 'support.pdf', uri: 'file:///workspace/support.pdf' },
    ];
    const attachments: NativePendingAttachments = {
      kind: 'input.attachments',
      revision: 4,
      attachments: [
        { id: 'mention-12345678-1234-1234-1234-123456789012', ...files[0]! },
        { id: 'pending-support', ...files[1]! },
      ].map((file) => ({ ...file, kind: 'reference', state: 'ready' })),
    };
    let catalogue: 'ready' | 'stale' | 'unavailable' = 'ready';
    f.drafts.set(sessionId, draft);
    bridge.readRecommendedModel = async () => ({ modelId: 'model' });
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.references.resolve') {
        if (catalogue === 'unavailable') throw Error('prompt_references_unavailable');
        return {
          kind: 'input.references.resolve',
          unavailableIds: catalogue === 'stale' ? ['skill:old-skill', 'plugin:old-plugin'] : [],
        };
      }
      if (input.method === 'input.attachments.read')
        return input.sessionId === sessionId
          ? attachments
          : { kind: 'input.attachments', revision: 0, attachments: [] };
      if (input.method === 'submit')
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    const sends = () =>
      f.calls.filter((call) => call.method === 'submit' || call.method === 'conversation.send');
    const mentions = () =>
      [...f.host.querySelectorAll('.prompt-editor-ink [data-prompt-mention]')].map(
        (element) => element.textContent,
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => mentions().includes('@review') && mentions().includes('@archive'));
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)?.disabled ===
          false,
      );
      expect(promptValue(f.input(editor))).toBe(body);
      expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('support.pdf');
      expect(f.host.querySelector('.prompt-editor-ink .prompt-inline-file')?.textContent).toBe(
        '@context.md',
      );
      expect(sends()).toHaveLength(0);

      catalogue = 'stale';
      await act(async () => f.dom.window.dispatchEvent(new f.dom.window.Event('focus')));
      await f.until(() => mentions().join(',') === '@xlsx,@xlsx');
      expect(promptValue(f.input(editor))).toBe(body);
      expect(f.drafts.get(sessionId)).toBe(draft);

      catalogue = 'unavailable';
      await f.click(sendLabel);
      await f.until(
        () =>
          f.host
            .querySelector('.native-toast')
            ?.textContent?.includes('暂时无法确认草稿里的技能或插件') === true,
      );
      expect(sends()).toHaveLength(0);
      expect(f.calls.some((call) => call.method === 'draft.write')).toBe(false);
      expect(promptValue(f.input(editor))).toBe(body);
      expect(f.drafts.get(sessionId)).toBe(draft);
      expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('support.pdf');

      catalogue = 'stale';
      const retryStart = f.calls.length;
      await f.click(sendLabel);
      await f.until(() => sends().length === 1);
      const validation = f.calls
        .slice(retryStart)
        .find((call) => call.method === 'input.references.resolve');
      const save = f.calls.slice(retryStart).find((call) => call.method === 'draft.write');
      const [send] = sends();
      expect(validation).toEqual({
        method: 'input.references.resolve',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'w',
        sessionId,
        ids: ['skill:old-skill', 'skill:office.xlsx', 'skill:user-skill.xlsx', 'plugin:old-plugin'],
      });
      expect(save).toMatchObject({ sessionId, content: expected, revision: 1 });
      expect(f.calls.indexOf(validation!)).toBeLessThan(f.calls.indexOf(save!));
      expect(f.calls.indexOf(save!)).toBeLessThan(f.calls.indexOf(send!));
      expect(send).toMatchObject({
        attachmentRevision: 4,
        intent: { expectedStoreId: 'store', content: expected, files },
        ...(preparing
          ? {
              method: 'conversation.send',
              creation: { workspaceId: 'w', expectedStoreId: 'store' },
            }
          : { method: 'submit', sessionId }),
      });
      if (preparing) {
        const first = await f.resolve('accepted');
        await f.until(() => f.selected() === first.creation.sessionId);
      }
      expect(sends()).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

test('a created first-send failure retries attachments from that Session, not a different preparation draft', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  const saved = new Map<string, import('../../src/input-images-bridge').NativePendingAttachments>([
    [
      'new-conversation',
      {
        kind: 'input.attachments',
        revision: 2,
        attachments: [
          {
            id: 'first-pending',
            kind: 'reference',
            name: 'first.pdf',
            uri: 'file:///original/first.pdf',
            state: 'ready',
          },
        ],
      },
    ],
  ]);
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'input.attachments.read')
      return (
        saved.get(input.sessionId) ?? { kind: 'input.attachments', revision: 0, attachments: [] }
      );
    if (input.method === 'input.attachments.move') {
      const source = saved.get('new-conversation')!;
      const target = saved.get(input.sessionId) ?? {
        kind: 'input.attachments' as const,
        revision: 0,
        attachments: [],
      };
      expect(input.revision).toBe(source.revision);
      expect(input.targetRevision).toBe(target.revision);
      const next = {
        ...target,
        revision: target.revision + 1,
        attachments: [...target.attachments, ...source.attachments],
      };
      saved.set(input.sessionId, next);
      saved.set('new-conversation', { ...source, revision: source.revision + 1, attachments: [] });
      return { ...next, sourceRevision: source.revision + 1 };
    }
    if (input.method === 'input.attachments.write') {
      expect(input.revision).toBe(saved.get(input.sessionId)?.revision ?? 0);
      const next = {
        kind: 'input.attachments' as const,
        revision: input.revision + 1,
        attachments: input.attachments.map((item) => ({
          ...item,
          state: item.state ?? ('ready' as const),
        })),
      };
      saved.set(input.sessionId, next);
      return next;
    }
    if (
      input.method === 'conversation.send' &&
      value &&
      'phase' in value &&
      value.phase === 'accepted'
    ) {
      const key = input.attachmentSessionId ?? 'new-conversation',
        previous = saved.get(key)!;
      expect(input.attachmentRevision).toBe(previous.revision);
      saved.set(key, { ...previous, revision: previous.revision + 1, attachments: [] });
    }
    if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.until(
      () => f.host.querySelector('form .composer-attachment-name')?.textContent === 'first.pdf',
    );
    await f.chooseModel();
    await f.edit('First request');
    await f.click('发送首条消息');
    await f.until(() => f.calls.some((call) => call.method === 'conversation.send'));
    const first = f.calls.find((call) => call.method === 'conversation.send')!;
    if (first.method !== 'conversation.send') throw Error('missing_first_send');
    expect(first.attachmentRevision).toBe(2);
    expect(first.attachmentSessionId).toBeUndefined();
    expect(f.host.querySelector('.message.user.sending')?.textContent).toContain('first.pdf');
    expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
    await f.resolve('failed');
    await f.until(() => !!f.input('当前会话私有草稿'));
    await f.until(() => (saved.get(first.creation.sessionId)?.attachments.length ?? 0) === 1);
    expect(f.host.querySelector('form .composer-attachment-name')?.textContent).toBe('first.pdf');
    await f.edit('Explicit retry', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    await f.until(() => f.calls.filter((call) => call.method === 'conversation.send').length === 2);
    const retry = f.calls.filter((call) => call.method === 'conversation.send').at(-1)!;
    expect(retry).toMatchObject({
      attachmentSessionId: first.creation.sessionId,
      attachmentRevision: saved.get(first.creation.sessionId)!.revision,
      intent: { files: [{ name: 'first.pdf', uri: 'file:///original/first.pdf' }] },
    });
    expect(f.host.querySelector('.message.user.sending')?.textContent).toContain('first.pdf');
    expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
    await f.resolve('accepted');
    await f.until(() => f.host.querySelector('form .composer-attachments') === null);
    expect(saved.get(first.creation.sessionId)?.attachments).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('a first attachment save failure retains editable input without inventing an unknown submission', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let rejectSave!: (error: Error) => void;
  bridge.fileReferences = () => [{ name: 'new.txt', uri: 'file:///original/new.txt' }];
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'input.attachments.read')
      return { kind: 'input.attachments', revision: 0, attachments: [] };
    if (input.method === 'input.attachments.write')
      return await new Promise((_, reject) => {
        rejectSave = reject;
      });
    if (value && 'generation' in value)
      return { ...value, pendingAttachmentDrafts: true, localFileReferences: true };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.chooseModel();
    await f.edit('Keep my unsent request');
    await act(async () =>
      f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
    const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
    Object.defineProperty(picker, 'files', {
      value: [new f.dom.window.File(['text'], 'new.txt', { type: 'text/plain' })],
    });
    await act(async () =>
      picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
    );
    await f.until(() => !!rejectSave);
    await f.click('发送首条消息');
    await act(async () => rejectSave(Error('disk_full')));
    await f.until(() => promptValue(f.input()!) === 'Keep my unsent request');
    expect(
      f.calls.some((call) =>
        ['conversation.send', 'conversation.lookup', 'submit'].includes(call.method),
      ),
    ).toBe(false);
    expect(f.host.querySelector('form .composer-attachment-name')?.textContent).toBe('new.txt');
    expect(f.host.querySelector('[aria-label="发送首条消息"]')?.getAttribute('aria-busy')).not.toBe(
      'true',
    );
    expect(f.host.body.textContent).not.toContain('发送结果待确认');
    await f.edit('Still editable after save failure');
    expect(promptValue(f.input()!)).toBe('Still editable after save failure');
  } finally {
    await f.close();
  }
});

for (const prior of ['submitting', 'unknown', 'accepted'] as const)
  test(`a definite unsent receipt removes its bubble despite an older ${prior} metadata snapshot and preserves a later draft`, async () => {
    const f = fixture(true),
      bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
    let release!: () => void;
    bridge.request = async (input) => {
      if (input.method === 'input.attachments.read')
        return {
          kind: 'input.attachments',
          revision: 1,
          attachments: [
            {
              id: 'original-pdf',
              kind: 'file',
              name: 'original.pdf',
              state: 'ready',
              size: 3,
              mediaType: 'application/pdf',
              hash: 'a'.repeat(64),
            },
          ],
        };
      const value = await request(input);
      if (input.method === 'submit') {
        submitted = input;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          sessionId: input.sessionId,
          intent: input.intent,
          phase: 'failed',
          error: 'file_native_unavailable',
        };
      }
      if (value && 'generation' in value)
        return {
          ...value,
          pendingAttachmentDrafts: true,
          ...(submitted
            ? {
                inputSubmissions: [
                  { sessionId: submitted.sessionId, intent: submitted.intent, phase: prior },
                ],
              }
            : {}),
        };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(
        () =>
          f.host.querySelector('form .composer-attachment-name')?.textContent === 'original.pdf',
      );
      await f.edit('Definitely unsent attachment message', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => !!submitted);
      expect(f.host.querySelector('.message.user.sending')?.textContent).toContain('original.pdf');
      expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
      await f.refreshFacts();
      await f.edit('Later draft must stay', '当前会话私有草稿');
      await act(async () => release());
      await f.until(
        () => f.host.querySelector('.composer-action')?.getAttribute('aria-busy') !== 'true',
      );
      expect(
        [...f.host.querySelectorAll('.message.user')].some((node) =>
          node.textContent?.includes('Definitely unsent attachment message'),
        ),
      ).toBe(false);
      const toast = f.host.querySelector('.native-toast-card');
      expect(toast?.textContent).toContain('本地文件处理组件不可用，消息未发送');
      expect(toast?.textContent).toContain('保留草稿和附件，待文件处理恢复后重试');
      expect(toast?.textContent).not.toContain('检查模型');
      expect(toast?.textContent).not.toContain('file_native_unavailable');
      expect(f.host.querySelector('form .composer-attachment-name')?.textContent).toBe(
        'original.pdf',
      );
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('Later draft must stay');
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await act(async () => release?.());
      await f.close();
    }
  });

for (const source of ['input', 'caller'] as const)
  for (const later of [undefined, '', 'Newer edited input'])
    test(`a later ${source} rejection removes an accepted placeholder, while persisted failed-Run history remains (${later ?? 'untouched draft'})`, async () => {
      const f = fixture(true),
        bridge = f.dom.window.kiteNative! as NativeBridge,
        request = bridge.request;
      let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined,
        rejected = false;
      bridge.request = async (input) => {
        const value = await request(input);
        if (input.method === 'submit') {
          submitted = input;
          return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
        }
        if (value && 'generation' in value && submitted && rejected) {
          if (source === 'input')
            return {
              ...value,
              inputSubmissions: [
                { sessionId: submitted.sessionId, intent: submitted.intent, phase: 'rejected' },
              ],
            };
          return {
            ...value,
            callerSubmissions: [
              {
                scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
                request: submitted.intent,
                subjectId: 'owner',
                target: { kind: 'session', id: 'a' },
                bodyDigest: 'digest',
                requestDigest: 'digest',
                phase: 'rejected',
              },
            ],
          };
        }
        return value;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.edit('Accepted but not applied yet', '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        if (later === '') await f.edit('A later draft to clear', '当前会话私有草稿');
        if (later !== undefined) await f.edit(later, '当前会话私有草稿');
        rejected = true;
        await f.refreshFacts();
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
        expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送失败');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(
          later ?? 'Accepted but not applied yet',
        );
        const commandId = submitted!.intent.commandId;
        await f.publishMessages(
          [
            {
              id: 'proven-input',
              sessionId: 'a',
              runId: 'proven-run',
              seq: '1',
              role: 'user',
              status: 'complete',
              content: 'Persisted actual input',
              originCommandId: commandId,
              sourceIds: [commandId],
            },
          ],
          [
            {
              id: 'proven-run',
              sessionId: 'a',
              originStoreId: 'store',
              originCommandId: commandId,
              configuration: chatRunConfiguration(),
              status: 'failed',
              isActive: false,
              createdAt: 1,
              finishedAt: 2,
              reason: 'model_failed',
            } as Run,
          ],
        );
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        expect(f.host.querySelector('.message.user')?.textContent).toContain(
          'Persisted actual input',
        );
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      } finally {
        await f.close();
      }
    });

test('an unknown ordinary send blocks a new command until its exact caller receipt is confirmed', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined,
    confirmed = false;
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'submit') {
      submitted = input;
      return { sessionId: input.sessionId, intent: input.intent, phase: 'unknown' };
    }
    if (value && 'generation' in value && submitted && confirmed)
      return {
        ...value,
        callerSubmissions: [
          {
            scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
            request: submitted.intent,
            subjectId: 'owner',
            target: { kind: 'session', id: 'a' },
            bodyDigest: 'digest',
            requestDigest: 'digest',
            phase: 'accepted',
          },
        ],
      };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('Unknown original must not be duplicated', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送结果尚未确认');
    expect(
      f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
    ).toBe(true);
    await f.click('发送明确的新轮次');
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    await f.edit('Newer text while original is unknown', '当前会话私有草稿');
    confirmed = true;
    await f.refreshFacts();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('Newer text while original is unknown');
    expect(
      f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
    ).toBe(false);
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a rejected attachment recovery remains blocked with a reachable read-only retry and preserves the current draft', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let restored = false;
  const caller: NativeCallerMetadata = {
    scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
    request: { kind: 'run.start', expectedStoreId: 'store', commandId: 'rejected-recovery' },
    subjectId: 'owner',
    target: { kind: 'session', id: 'a' },
    bodyDigest: 'digest',
    requestDigest: 'digest',
    phase: 'rejected',
  };
  bridge.request = async (input) => {
    if (input.method === 'caller.lookup') {
      expect(input.commandId).toBe('rejected-recovery');
      restored = true;
      f.calls.push(input);
      return {
        ...caller,
        attachmentRecovery: {
          phase: 'restored',
          sessionId: 'a',
          workspaceId: 'w',
          revision: 1,
          ids: ['retry-file'],
        },
      };
    }
    if (input.method === 'input.attachments.read') {
      f.calls.push(input);
      return {
        kind: 'input.attachments',
        revision: restored ? 1 : 0,
        attachments: restored
          ? [
              {
                id: 'retry-file',
                kind: 'file',
                name: 'restored-rejected.txt',
                state: 'ready',
                size: 3,
                mediaType: 'text/plain',
                hash: 'a'.repeat(64),
              },
            ]
          : [],
      };
    }
    const value = await request(input);
    if (value && 'generation' in value)
      return {
        ...value,
        pendingAttachmentDrafts: true,
        callerSubmissions: [
          {
            ...caller,
            attachmentRecovery: {
              phase: restored ? 'restored' : 'unavailable',
              sessionId: 'a',
              workspaceId: 'w',
              ...(restored
                ? { revision: 1, ids: ['retry-file'] }
                : { error: 'artifact_unavailable' }),
            },
          },
        ],
      };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('Later text remains mine', '当前会话私有草稿');
    await f.until(
      () =>
        !![...f.host.querySelectorAll('button')].find(
          (node) => node.textContent === '重新恢复附件',
        ),
    );
    expect(f.host.body.textContent).toContain('原附件尚未恢复');
    expect(
      f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
    ).toBe(true);
    await f.click('重新恢复附件');
    await f.until(
      () =>
        !!f.host
          .querySelector('.composer-attachment-name')
          ?.textContent?.includes('restored-rejected.txt'),
    );
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('Later text remains mine');
    expect(f.host.body.textContent).not.toContain('原附件尚未恢复');
    expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
    expect(
      f.calls.some((input) =>
        ['submit', 'conversation.send', 'caller.submit'].includes(input.method),
      ),
    ).toBe(false);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('ordinary private text automatically survives renderer cold restoration and clearing, without a diagnostic save or submission', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('冷恢复 plain text 雪🙂\n  keep indentation', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.drafts.get('a')).toBe('冷恢复 plain text 雪🙂\n  keep indentation');
    await f.remount();
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe(
      '冷恢复 plain text 雪🙂\n  keep indentation',
    );
    await f.edit('', '当前会话私有草稿');
    await act(async () => f.flushDrafts());
    await f.remount();
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(
      f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('quit flush saves the latest synchronous text before debounce, while session switches preserve distinct drafts', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('latest A before debounce', '当前会话私有草稿');
    await f.click('Other B');
    expect(f.drafts.get('a')).toBe('latest A before debounce');
    await f.edit('latest B before quit', '当前会话私有草稿');
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('b')).toBe('latest B before quit');
    await f.remount();
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest A before debounce');
    await f.click('Other B');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest B before quit');
  } finally {
    await f.close();
  }
});

test('quit cannot report saved after a departed Session write failed, and reopening can recover without resending', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && input.sessionId === 'a' && fail)
      throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('A must not disappear', '当前会话私有草稿');
    await f.click('Other B');
    let error: unknown;
    await act(async () => {
      try {
        await f.flushDrafts();
      } catch (cause) {
        error = cause;
      }
    });
    expect(error).toBeDefined();
    expect(f.drafts.get('a')).toBe('saved A');
    fail = false;
    await f.click('Original A');
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('A must not disappear');
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('a')).toBe('A must not disappear');
    expect(
      f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('preparation text cold-restores as one private draft across workspace changes, including no workspace', async () => {
  for (const workspaceIds of [['w', 'empty'], []] as const) {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('one preparation 雪🙂');
      if (workspaceIds.length) await f.click('在 Ordinary directory 中新建对话');
      expect(promptValue(f.input())).toBe('one preparation 雪🙂');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('new-conversation')).toBe('one preparation 雪🙂');
      await f.remount();
      expect(promptValue(f.input())).toBe('one preparation 雪🙂');
      expect(
        f.calls.filter((call) =>
          ['submit', 'conversation.send', 'createSession'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
});

for (const editing of ['append', 'replace'] as const)
  test(`first-send local preparation keeps the original editor until dispatch and preserves a concurrent ${editing}`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let releaseSave: (() => void) | undefined;
    let held = false;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && !held) {
        held = true;
        await new Promise<void>((resolve) => {
          releaseSave = resolve;
        });
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      const original = 'Original first request 雪🙂';
      await f.edit(original);
      const editor = f.input()!;
      await act(async () => editor.focus());
      await f.click('发送首条消息');
      await f.until(() => !!releaseSave);
      expect(f.input()).toBe(editor);
      expect(f.host.activeElement).toBe(editor);
      expect(promptValue(f.input())).toBe(original);
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(false);
      expect((f.input() as HTMLTextAreaElement).disabled).toBe(false);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
      expect(f.host.querySelector('.session-row[aria-current="page"]:disabled')).not.toBeNull();
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      await f.click('发送首条消息');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
      const edited = editing === 'append' ? `${original}\nAdditional detail` : 'Replacement 雪🙂';
      await f.edit(edited);
      await act(async () => releaseSave!());
      await f.until(
        () =>
          !!f.host.querySelector('.native-toast-card')?.textContent?.includes('草稿在发送前已更新'),
      );
      expect(promptValue(f.input())).toBe(edited);
      expect(f.input()).toBe(editor);
      expect(f.host.activeElement).toBe(editor);
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('消息没有发送');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
      expect(f.host.querySelector('.session-row[aria-label="新对话"]')).toBeNull();
      expect(f.host.querySelector('.conversation-turn-notice')).toBeNull();
      expect(
        f.calls.filter((call) =>
          ['conversation.send', 'conversation.lookup', 'submit', 'lookup'].includes(call.method),
        ),
      ).toHaveLength(0);
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('new-conversation')).toBe(edited);
      await f.remount();
      expect(promptValue(f.input())).toBe(edited);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    } finally {
      releaseSave?.();
      await f.close();
    }
  });

test('first-send local preparation clears once at dispatch and then preserves the next editable draft', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let releaseSave: (() => void) | undefined;
  let held = false;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && !held) {
      held = true;
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.chooseModel();
    await f.edit('Exact first message');
    await f.click('发送首条消息');
    await f.until(() => !!releaseSave);
    expect(promptValue(f.input())).toBe('Exact first message');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
    await act(async () => releaseSave!());
    await f.until(() => f.calls.some((call) => call.method === 'conversation.send'));
    expect(promptValue(f.input())).toBe('');
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    const send = f.calls.find((call) => call.method === 'conversation.send')!;
    expect(send.intent.content).toBe('Exact first message');
    expect(send.preparationRevision).toBeGreaterThan(1);
    await f.edit('Next draft after real dispatch');
    await f.resolve('accepted');
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('Next draft after real dispatch');
    await act(async () => f.flushDrafts());
    expect(f.drafts.get(send.creation.sessionId)).toBe('Next draft after real dispatch');
    await f.remount();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('Next draft after real dispatch');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    releaseSave?.();
    await f.close();
  }
});

for (const failure of ['changed', 'storage'] as const)
  test(`a first-send retry retires the old failed delivery before reporting local ${failure} failure`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let saveRetry = false;
    let finishSave: (() => void) | undefined;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && saveRetry) {
        saveRetry = false;
        await new Promise<void>((resolve, reject) => {
          finishSave = () =>
            failure === 'storage' ? reject(Error('draft_storage_unavailable')) : resolve();
        });
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('First rejected request');
      await f.click('发送首条消息');
      await f.resolve('failed', false, 'model_selection_unavailable');
      await f.edit('Explicit retry still in editor');
      saveRetry = true;
      await f.click('发送首条消息');
      await f.until(() => !!finishSave);
      expect(promptValue(f.input())).toBe('Explicit retry still in editor');
      await f.edit('Explicit retry still in editor\nNew detail');
      await act(async () => finishSave!());
      await f.until(
        () => !!f.host.querySelector('.native-toast-card')?.textContent?.includes('消息没有发送'),
      );
      expect(promptValue(f.input())).toBe('Explicit retry still in editor\nNew detail');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(0);
    } finally {
      finishSave?.();
      await f.close();
    }
  });

test('first-send handoff durably moves only the newer preparation edit and does not restore the sent text', async () => {
  const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('original first message');
    await f.chooseModel();
    await f.click('发送首条消息');
    const send = f.calls.find((call) => call.method === 'conversation.send');
    expect(send?.preparationRevision).toBeGreaterThan(1);
    await f.edit('newer draft while first receipt is pending');
    await f.resolve('accepted');
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(promptValue(f.input('当前会话私有草稿'))).toBe(
      'newer draft while first receipt is pending',
    );
    expect(f.drafts.get(send!.creation.sessionId)).toBe(
      'newer draft while first receipt is pending',
    );
    expect(f.drafts.get('new-conversation')).toBe('');
    await act(async () => f.flushDrafts());
    await f.remount();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe(
      'newer draft while first receipt is pending',
    );
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    await f.click('新对话');
    expect(promptValue(f.input())).toBe('');
  } finally {
    await f.close();
  }
});

test('clearing a newly typed empty-baseline draft before debounce does not permanently block quit', async () => {
  const f = fixture(true);
  f.drafts.set('a', '');
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit('temporary input', '当前会话私有草稿');
    await f.edit('', '当前会话私有草稿');
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('a')).toBe('');
    expect(f.calls.filter((call) => call.method === 'draft.write')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('same-Store generation reconnect rehydrates preparation ownership without hiding or dropping its unsaved text', async () => {
  const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('keep through connection generation');
    await f.reconnect();
    await f.until(() =>
      f.calls.some(
        (call) =>
          call.method === 'draft.read' &&
          call.sessionId === 'new-conversation' &&
          call.generation === 2,
      ),
    );
    expect(promptValue(f.input())).toBe('keep through connection generation');
    await f.edit('editable after reconnect');
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('new-conversation')).toBe('editable after reconnect');
    expect(
      f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('an observed attachment receipt before a held submit response reconciles the current owner and permits quit', async () => {
  const f = fixture(true);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const saved: import('../../src/input-images-bridge').NativePendingAttachments = {
    kind: 'input.attachments',
    revision: 1,
    attachments: [{ id: 'sent-file', kind: 'file', name: 'sent.txt', state: 'ready', size: 4 }],
  };
  let caller: NativeCallerMetadata | undefined;
  let release: (() => void) | undefined;
  let sends = 0;
  const conflicts: NativeRequest[] = [];
  bridge.request = async (input) => {
    const value = await request(input);
    if (input.method === 'input.attachments.read')
      return input.sessionId === 'a'
        ? structuredClone(saved)
        : { kind: 'input.attachments', revision: 0, attachments: [] };
    if (input.method === 'input.attachments.write') {
      if (input.revision !== saved.revision) {
        conflicts.push(input);
        throw Error('attachment_revision_conflict');
      }
      saved.revision++;
      saved.attachments = input.attachments.map((item) => ({ ...item, state: 'ready' }));
      return structuredClone(saved);
    }
    if (input.method === 'submit') {
      sends++;
      expect(input.attachmentRevision).toBe(1);
      if (sends === 1)
        return {
          sessionId: 'a',
          intent: input.intent,
          phase: 'failed',
          error: 'input_preparation_failed',
        };
      saved.revision++;
      saved.attachments = [];
      caller = {
        scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
        request: { kind: 'run.start', expectedStoreId: 'store', commandId: input.intent.commandId },
        subjectId: 'owner',
        target: { kind: 'session', id: 'a' },
        bodyDigest: 'digest',
        requestDigest: 'digest',
        phase: 'accepted',
        attachmentDraft: { sessionId: 'a', workspaceId: 'w', revision: 1, ids: ['sent-file'] },
      };
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { sessionId: 'a', intent: input.intent, phase: 'accepted' };
    }
    if (value && 'generation' in value)
      return { ...value, pendingAttachmentDrafts: true, callerSubmissions: caller ? [caller] : [] };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.until(
      () => f.host.querySelector('.composer-attachment-name')?.textContent === 'sent.txt',
    );
    await f.edit('first attempt', '当前会话私有草稿');
    await f.click('发送明确的新轮次');
    await f.until(() => sends === 1);
    expect(saved.revision).toBe(1);
    await f.click('发送明确的新轮次');
    await f.until(() => !!release);
    await f.refreshWhileSelecting();
    await f.until(() => f.host.querySelector('form .composer-attachments') === null);
    await f.edit('NEW EDIT while original receipt pending 雪🙂', '当前会话私有草稿');
    await act(async () => release!());
    await act(async () => f.flushDrafts());
    expect(conflicts).toEqual([]);
    expect(f.host.body.textContent).not.toContain('附件草稿尚未确认保存');
    expect(saved).toEqual({ kind: 'input.attachments', revision: 2, attachments: [] });
    expect(promptValue(f.input('当前会话私有草稿')!)).toBe(
      'NEW EDIT while original receipt pending 雪🙂',
    );
    expect(f.drafts.get('a')).toBe('NEW EDIT while original receipt pending 雪🙂');
    expect(sends).toBe(2);
    await f.remount();
    await f.until(
      () =>
        promptValue(f.input('当前会话私有草稿')!) ===
        'NEW EDIT while original receipt pending 雪🙂',
    );
    expect(f.host.querySelector('form .composer-attachments') === null).toBe(true);
    expect(sends).toBe(2);
  } finally {
    release?.();
    await f.close();
  }
});

for (const hidden of [false, true]) {
  test(`Native quit waits for ${hidden ? 'hidden workspace persistence' : 'file preparation and Composer adoption'} before confirming its latest draft`, async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const saved = new Map<
      string,
      import('../../src/input-images-bridge').NativePendingAttachments
    >();
    let releaseFinish: (() => void) | undefined;
    let releaseWrite: (() => void) | undefined;
    let quit: Promise<void> | undefined;
    let done = false;
    bridge.fileReferences = (files) =>
      files.map((file) => ({ name: file.name, uri: `file:///chosen/${file.name}` }));
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return structuredClone(
          saved.get(input.workspaceId!) ?? {
            kind: 'input.attachments',
            revision: 0,
            attachments: [],
          },
        );
      if (input.method === 'input.files.finish' && !hidden)
        await new Promise<void>((resolve) => {
          releaseFinish = resolve;
        });
      if (input.method === 'input.attachments.write') {
        const old = saved.get(input.workspaceId!) ?? {
          kind: 'input.attachments' as const,
          revision: 0,
          attachments: [],
        };
        expect(input.revision).toBe(old.revision);
        const next = {
          kind: 'input.attachments' as const,
          revision: old.revision + 1,
          attachments: input.attachments.map((item) => ({
            ...item,
            state: 'ready' as const,
            size: 8,
            mediaType: 'text/plain',
          })),
        };
        saved.set(input.workspaceId!, next);
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
        return structuredClone(next);
      }
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('initial preparation text');
      const queuedChange = captureQueuedPromptChange(f.input()!);
      await act(async () =>
        f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
      const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
      Object.defineProperty(picker, 'files', {
        value: [new f.dom.window.File(['complete'], 'chosen.txt', { type: 'text/plain' })],
      });
      await act(async () =>
        picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
      );
      await f.until(() => (hidden ? !!releaseWrite : !!releaseFinish));
      if (hidden) {
        await f.until(
          () => f.host.querySelector('.composer-attachment-name')?.textContent === 'chosen.txt',
        );
        await f.click('在 Ordinary directory 中新建对话');
        expect(f.host.querySelector('.composer-attachment-name') === null).toBe(true);
      }
      await act(async () => {
        quit = f.flushDrafts().then(() => {
          done = true;
        });
      });
      expect(done).toBe(false);
      await act(async () => queuedChange('latest queued preparation 雪🙂'));
      if (!hidden) {
        await act(async () => releaseFinish!());
        await f.until(() => !!releaseWrite);
        expect(done).toBe(false);
      }
      await act(async () => {
        releaseWrite!();
        await quit;
      });
      expect(done).toBe(true);
      expect(f.drafts.get('new-conversation')).toBe('latest queued preparation 雪🙂');
      expect(saved.get('w')?.attachments.map((item) => item.name)).toEqual(['chosen.txt']);
      expect(saved.get('empty')?.attachments ?? []).toEqual([]);
      await f.remount();
      await f.until(() => promptValue(f.input()) === 'latest queued preparation 雪🙂');
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'chosen.txt',
      );
      expect(f.calls.filter((input) => input.method === 'input.attachments.write')).toHaveLength(1);
      expect(
        f.calls.some((input) => input.method === 'submit' || input.method === 'conversation.send'),
      ).toBe(false);
    } finally {
      releaseFinish?.();
      releaseWrite?.();
      await quit?.catch(() => {});
      await f.close();
    }
  });
}

for (const preparation of [false, true])
  test(`draft feedback reports ${preparation ? 'preparation' : 'Session'} autosave failure once without inline errors, and resets only after durable recovery`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: preparation });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    const scope = preparation ? 'new-conversation' : 'a';
    const label = preparation ? '新对话草稿' : '当前会话私有草稿';
    let fail = true;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === scope && fail)
        throw Error('draft_storage_unavailable');
      return request(input);
    };
    const debounce = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
      });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('unsaved first 雪🙂', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      expect(f.host.querySelector('.browser-note-context [role="alert"]')).toBeNull();
      await f.click('关闭提示');
      await f.edit('unsaved latest 雪🙂', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input(label))).toBe('unsaved latest 雪🙂');
      fail = false;
      await f.click(preparation ? 'Original A' : 'Other B');
      await f.click(preparation ? '新对话' : 'Original A');
      await f.until(() => !!f.input(label) && !(f.input(label) as HTMLTextAreaElement).readOnly);
      await act(async () => f.flushDrafts());
      expect(f.drafts.get(scope)).toBe('unsaved latest 雪🙂');
      fail = true;
      await f.edit('a new failure after recovery', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      expect(
        f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

test('draft feedback leaves quit failure to Main and restores future background notifications after cancellation', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && fail) throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('quit must preserve this draft', '当前会话私有草稿');
    let rejected = false;
    await act(async () => {
      f.draftFlushState(true);
      try {
        await f.flushDrafts();
      } catch {
        rejected = true;
      }
      f.draftFlushState(false);
    });
    expect(rejected).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('quit must preserve this draft');
    expect((f.input('当前会话私有草稿') as HTMLTextAreaElement).readOnly).toBe(false);
    await f.edit('still editable after failed quit', '当前会话私有草稿');
    fail = false;
    await f.click('Other B');
    await f.click('Original A');
    await f.until(
      () => f.selected() === 'a' && !(f.input('当前会话私有草稿') as HTMLTextAreaElement)?.readOnly,
    );
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('a')).toBe('still editable after failed quit');
    fail = true;
    await f.edit('later distinct failure', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
  } finally {
    await f.close();
  }
});

test('draft feedback retires a held autosave notice when quit starts, even after timeout cancellation and late failure', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let rejectA: (() => void) | undefined;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && input.sessionId === 'a')
      await new Promise<void>((_resolve, reject) => {
        rejectA = () => reject(Error('draft_storage_unavailable'));
      });
    if (input.method === 'draft.write' && input.sessionId === 'b')
      throw Error('draft_storage_unavailable');
    return request(input);
  };
  let quit: Promise<void> | undefined;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('held A', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(rejectA).toBeDefined();
    await act(async () => {
      f.draftFlushState(true);
      quit = f.flushDrafts().catch(() => {});
    });
    await act(async () => f.draftFlushState(false));
    await act(async () => {
      rejectA!();
      await quit;
    });
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    await f.click('Other B');
    await f.until(
      () => f.selected() === 'b' && !(f.input('当前会话私有草稿') as HTMLTextAreaElement)?.readOnly,
    );
    await f.edit('new B failure must not be muted', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
  } finally {
    rejectA?.();
    await quit;
    await f.close();
  }
});

for (const leave of [false, true])
  test(`draft feedback for a delayed first-send local save rejection ${leave ? 'cannot retarget a later page' : 'appears immediately without sending or lookup'}`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let rejectSave: (() => void) | undefined;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation')
        await new Promise<void>((_resolve, reject) => {
          rejectSave = () => reject(Error('draft_storage_unavailable'));
        });
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('first send remains unsent 雪🙂');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.until(() => !!rejectSave);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      if (leave) await f.click('Original A');
      await act(async () => {
        rejectSave!();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      if (leave) {
        expect(f.host.querySelector('.native-toast-card')).toBeNull();
      } else {
        expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('消息没有发送');
        expect(promptValue(f.input())).toBe('first send remains unsent 雪🙂');
        expect((f.input() as HTMLTextAreaElement).readOnly).toBe(false);
      }
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      expect(
        f.calls.filter((call) =>
          ['conversation.send', 'submit', 'conversation.lookup', 'lookup'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      rejectSave?.();
      await f.close();
    }
  });

test('default preparation waits for its current Main observation without starting either reader or a write', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let offline = true;
  let prematureReads = 0;
  f.drafts.set('new-conversation', 'saved while closed');
  bridge.request = async (input) => {
    if (input.method === 'attach' || input.method === 'state') {
      const value = await request(input);
      if (value && 'generation' in value) return { ...value, backgroundUnavailable: offline };
      return value;
    }
    if (
      offline &&
      (input.method === 'conversation.models.read' ||
        (input.method === 'draft.read' && input.sessionId === 'new-conversation'))
    ) {
      prematureReads++;
      throw Error('native_generation_changed');
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect((f.input() as HTMLTextAreaElement | null)?.readOnly).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) => ['draft.read', 'conversation.models.read'].includes(call.method)),
    ).toHaveLength(0);
    expect(prematureReads).toBe(0);
    offline = false;
    await f.refreshFacts();
    await f.until(
      () =>
        promptValue(f.input()) === 'saved while closed' &&
        (f.input() as HTMLTextAreaElement | null)?.readOnly === false,
    );
    expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(1);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) =>
        ['conversation.send', 'submit', 'draft.write'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

for (const outcome of ['recovers', 'scope stays unavailable', 'other read failure'] as const)
  test(`startup attachment read stays quiet (${outcome}) without moving or clearing the draft`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const reads: {
      resolve: (result: NativeResult) => void;
      reject: (cause: Error) => void;
    }[] = [];
    let directoryUnavailable = true;
    f.drafts.set('new-conversation', 'saved draft');
    f.dom.window.localStorage.setItem(
      'kite.desktop.recommended-model.store',
      '{"modelId":"model"}',
    );
    bridge.request = async (input) => {
      if (input.method === 'input.attachments.read') {
        expect(input.sessionId).toBe('new-conversation');
        if (input.workspaceId === 'empty')
          return { kind: 'input.attachments', revision: 0, attachments: [] };
        expect(input.workspaceId).toBe('w');
        return new Promise<NativeResult>((resolve, reject) => reads.push({ resolve, reject }));
      }
      const result = await request(input);
      return result && 'generation' in result
        ? {
            ...result,
            pendingAttachmentDrafts: true,
            backgroundUnavailable: directoryUnavailable,
            callerSubmissions: [],
          }
        : result;
    };
    const flashes: string[] = [];
    const observer = new f.dom.window.MutationObserver(() => {
      const feedback = f.host.querySelector(
        '.composer-input-error,.native-toast-card',
      )?.textContent;
      if (feedback) flashes.push(feedback);
    });
    observer.observe(f.host.body, { childList: true, subtree: true, characterData: true });
    const toast = () => f.host.querySelector('.native-toast-card');
    const send = () => f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.host.querySelector('[aria-label="项目"]'));
      expect(reads).toHaveLength(0);
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();
      directoryUnavailable = false;
      await f.refreshFacts();
      await f.until(
        () =>
          reads.length === 1 &&
          promptValue(f.input()) === 'saved draft' &&
          !!f.host.querySelector('[data-model-trigger][aria-label^="模型：Model"]'),
      );
      const editor = f.input()!;
      await act(async () => editor.focus());
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();

      const retryable = outcome !== 'other read failure';
      await act(async () =>
        reads[0]!.reject(
          Error(retryable ? 'attachment_scope_unavailable' : 'attachment_storage_unavailable'),
        ),
      );
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();
      if (retryable) await f.until(() => reads.length === 2);
      expect(f.host.activeElement === editor).toBe(true);
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();

      if (outcome !== 'recovers') {
        if (retryable)
          await act(async () => reads[1]!.reject(Error('attachment_scope_unavailable')));
        expect(toast()).toBeNull();
        expect(send().disabled).toBe(true);
        const failedReads = retryable ? 2 : 1;
        for (const unavailable of [false, true, false]) {
          directoryUnavailable = unavailable;
          await f.refreshFacts();
          expect(reads).toHaveLength(failedReads);
          expect(toast()).toBeNull();
          expect(send().disabled).toBe(true);
        }
        if (outcome === 'scope stays unavailable') {
          await f.click('在 Ordinary directory 中新建对话');
          expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe(
            'Ordinary directory',
          );
          expect(reads).toHaveLength(failedReads);
          await f.click('在 Workspace 中新建对话');
        } else await f.click('新对话');
        await f.until(() => reads.length === failedReads + 1);
        expect(toast()).toBeNull();
        expect(send().disabled).toBe(true);
      }

      await act(async () =>
        reads.at(-1)!.resolve({
          kind: 'input.attachments',
          revision: 1,
          attachments: [
            {
              kind: 'reference',
              id: 'saved-file',
              name: 'saved.txt',
              uri: 'file:///saved.txt',
              state: 'ready',
            },
          ],
        }),
      );
      await f.until(() => !send().disabled);
      expect(f.input() === editor).toBe(true);
      expect(promptValue(f.input())).toBe('saved draft');
      expect(f.host.querySelector('.composer-attachments')?.textContent).toContain('saved.txt');
      expect(toast()).toBeNull();
      expect(flashes).toEqual([]);
      expect(
        f.calls.filter((call) =>
          ['conversation.send', 'submit', 'draft.write', 'input.attachments.write'].includes(
            call.method,
          ),
        ),
      ).toHaveLength(0);
    } finally {
      observer.disconnect();
      await f.close();
    }
  });

test('a temporary preparation association miss waits and keeps the cold draft even with no project', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let attempts = 0;
  f.drafts.set('new-conversation', 'keep saved text');
  bridge.request = async (input) => {
    if (input.method === 'draft.read' && input.sessionId === 'new-conversation' && ++attempts === 1)
      throw Error('draft_association_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(attempts).toBe(1);
    expect((f.input() as HTMLTextAreaElement | null)?.readOnly).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    await f.until(
      () =>
        promptValue(f.input()) === 'keep saved text' &&
        (f.input() as HTMLTextAreaElement | null)?.readOnly === false,
    );
    expect(attempts).toBe(2);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.drafts.get('new-conversation')).toBe('keep saved text');
    expect(
      f.calls.filter((call) =>
        ['conversation.send', 'submit', 'draft.write'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

for (const replaceGeneration of [false, true])
  test(`dirty preparation retains both copies across ${replaceGeneration ? 'replacement generation' : 'observation recovery'} instead of rebasing onto a competing save`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let offline = false;
    f.drafts.set('new-conversation', 'original at r1');
    const outsideWrite = (revision: number, content: string) =>
      request({
        method: 'draft.write',
        generation: 1,
        sessionId: 'new-conversation',
        revision,
        content,
      });
    let ownWrites = 0;
    bridge.request = async (input) => {
      if (input.method === 'draft.write') ownWrites++;
      const reply = await request(input);
      if ((input.method === 'attach' || input.method === 'state') && reply && 'generation' in reply)
        return { ...reply, backgroundUnavailable: offline };
      return reply;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('my pending edit');
      offline = true;
      await f.refreshFacts();
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      await outsideWrite(1, 'different saved revision');
      offline = false;
      if (replaceGeneration) await f.reconnect();
      else await f.refreshFacts();
      const conflict = () =>
        f.host.querySelector('.native-toast-card')?.textContent?.includes('未覆盖任何内容');
      await f.until(() => !!conflict());
      expect(promptValue(f.input())).toBe('my pending edit');
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      await f.click('发送首条消息');
      await expect(f.flushDrafts()).rejects.toThrow();
      await f.click('新对话');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 550));
      });
      expect(ownWrites).toBe(0);
      expect(f.drafts.get('new-conversation')).toBe('different saved revision');
      expect(promptValue(f.input())).toBe('my pending edit');
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      expect(
        f.calls.filter((call) => ['conversation.send', 'submit'].includes(call.method)),
      ).toHaveLength(0);
      // A matching, confirmed durable copy (e.g. a lost save ACK) safely resolves
      // the conflict. Re-opening the *same* new page must retry the actual read.
      await outsideWrite(2, 'my pending edit');
      await f.click('新对话');
      await f.until(() => !(f.input() as HTMLTextAreaElement).readOnly);
      expect(promptValue(f.input())).toBe('my pending edit');
      await act(async () => f.flushDrafts());
      expect(ownWrites).toBe(0);
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
    } finally {
      await f.close();
    }
  });

test('draft feedback reports preparation read failure as a Toast without an inline placeholder and clears after confirmed recovery', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'draft.read' && input.sessionId === 'new-conversation' && fail)
      throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认读取');
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
    fail = false;
    await f.click('新对话');
    await f.until(() => !!f.input() && !(f.input() as HTMLTextAreaElement).readOnly);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) => ['conversation.send', 'submit'].includes(call.method)),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('draft feedback preserves existing annotation validation recovery after a confirmed save', async () => {
  const { BrowserAnnotationDrafts } = await import('../../src/browser-annotation-drafts');
  const capture = BrowserAnnotationDrafts.prototype.capture;
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('validation does not remove this text', '当前会话私有草稿');
    BrowserAnnotationDrafts.prototype.capture = () => {
      throw Error('browser_notes_not_ready');
    };
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.composer-input-error')?.textContent).toContain(
      '注释快照尚未就绪',
    );
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    BrowserAnnotationDrafts.prototype.capture = capture;
    await act(async () => f.flushDrafts());
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('validation does not remove this text');
    expect(f.drafts.get('a')).toBe('validation does not remove this text');
  } finally {
    BrowserAnnotationDrafts.prototype.capture = capture;
    await f.close();
  }
});

test('draft feedback does not replay an earlier autosave Toast after the explicit send failure is dismissed', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  bridge.request = async (input) => {
    if (input.method === 'draft.write') throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('unsaved text remains', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('消息没有发送');
    await f.click('关闭提示');
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved text remains');
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('projectless selection preserves the draft, retries its original first conversation and opens the ungrouped history', async () => {
  const f = fixture(true, true, 'accept_edits', { projectless: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('独立工作目录里的首条消息');
    await f.chooseModel();
    await f.until(
      () =>
        f.host.activeElement === f.input() ||
        f.host.activeElement?.getAttribute('data-model-trigger') === 'true',
    );
    const project = () => f.host.querySelector('button[aria-label="项目"]');
    const paths = (icon?: Element | null) =>
      Array.from(icon?.querySelectorAll('path') ?? [], (path) => path.getAttribute('d'));
    const leading = () => paths(project()?.querySelector('.pill-select-leading svg'));
    const folder = leading();
    expect(folder.length).toBeGreaterThan(0);
    await f.click('项目');
    const option = [...f.host.querySelectorAll('.project-search-option')].find(
      (item) => item.textContent === '不关联项目',
    );
    const computer = paths(option?.querySelector('svg'));
    expect(computer.length).toBeGreaterThan(0);
    expect(computer).not.toEqual(folder);
    await f.click('不关联项目');
    expect(project()?.textContent).toBe('不关联项目');
    expect(leading()).toEqual(computer);
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(promptValue(f.input())).toBe('独立工作目录里的首条消息');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);

    await f.click('发送首条消息');
    const failed = await f.resolve('failed', false, 'projectless_workspace_unavailable');
    expect(failed.creation.workspaceId).toBe(sharedProjectlessWorkspaceId);
    expect(promptValue(f.input())).toBe('独立工作目录里的首条消息');
    await f.click('发送首条消息');
    const accepted = await f.resolve('accepted');
    expect(accepted.creation).toEqual(failed.creation);
    expect(accepted.intent.commandId).not.toBe(failed.intent.commandId);
    await f.until(() => f.selected() === accepted.creation.sessionId);
    const sessionRows = '[aria-label="不关联项目的会话"] .session-row';
    await f.until(() => !!f.host.querySelector(sessionRows));
    expect(f.host.querySelectorAll(`${sessionRows}.selected`).length).toBe(1);
    expect(
      f.host.querySelector('.workspace-group[data-workspace-id="projectless"] .space-row')
        ?.textContent,
    ).toBe('不关联项目');
    expect(f.host.body.textContent).toContain('独立工作目录里的首条消息');

    await f.reconnect();
    await f.until(
      () => f.selected() === accepted.creation.sessionId && !!f.host.querySelector(sessionRows),
    );
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('an empty desktop project list makes projectless preparation the default', async () => {
  const f = fixture(false, true, 'accept_edits', {
    projectless: true,
    workspaceIds: [],
    withoutSelection: true,
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(f.host.querySelector('button[aria-label="项目"]')?.textContent).toBe('不关联项目');
    expect(f.host.querySelector('.new-conversation-welcome h1')?.textContent).toBe(
      '今天想完成什么？',
    );
    await f.edit('空项目列表也能直接发消息');
    await f.chooseModel();
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      false,
    );
    expect(
      f.calls.some(
        (call) => call.method === 'conversation.branch' || call.method === 'conversation.send',
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});
