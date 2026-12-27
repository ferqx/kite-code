import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import {
  type AgentClient,
  ClientError,
  type Execution,
  type HostMutation,
  type ModelSettingsRequest,
  type ModelSettingsView,
  type Message as NativeMessage,
  type ProviderSettingsRequest,
  type ProviderSettingsView,
  type Run,
} from '@kite-ai/client';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
import { NativeConfiguration } from '../electron/configuration';
import {
  type NativeConfigurationData,
  type NativeConfigurationRecord,
  parseConfigurationRecord,
} from '../electron/configuration-journal';
import { NativeProviderSettings } from '../electron/provider-settings';
import { NativeToolMessages } from '../electron/tool-messages';
import type { NativeRequest } from '../src/native-bridge';
import type { NativeToolMessageRequest, NativeToolMessageScope } from '../src/tool-messages-bridge';

export type Sample = {
  phase: string;
  cause: 'raf' | 'task' | 'mutation';
  time: number;
  activities: {
    node: number;
    text: string;
    expanded: string | null;
    box: number[];
    titleWidth: number;
    chevronBox: number[] | null;
    titleNode: number | null;
    titleBox: number[] | null;
    statusNode: number | null;
    statusText: string;
    statusBox: number[] | null;
    chevronNode: number | null;
  }[];
  messages: { node: number; role: string; text: string; box: number[] }[];
  shells: {
    node: number;
    expanded: boolean;
    commandLength: number;
    viewportNode: number | null;
    scrollTop: number | null;
    headerBox: number[] | null;
  }[];
  selection: string;
  outsideTools: number;
  footer: number[] | null;
  scrollTop: number | null;
  scrollHeight: number | null;
  width: number;
  overflow: boolean;
  conversationOverflow: boolean;
  raw: boolean;
  steps: number;
  nestedButtons: number;
  summaryExtras: number;
  mutations: number;
  settings: {
    models: { label: string | null; node: number; checked: boolean; disabled: boolean }[];
    default: string;
    defaultControls: number;
    defaultBadges: number;
    headerRefreshControls: number;
    recoveryControls: number;
    errors: number;
    readOnly: boolean;
    busy: boolean;
    navigation: string[];
    focus: { tag: string | null; label: string | null; body: boolean; inModelList: boolean };
  } | null;
};
declare global {
  interface Window {
    liveAggregationSamples: Sample[];
    liveAggregationPhase: string;
  }
}
const directory = import.meta.dir;
export const handoff = process.env.KITE_AGGREGATION_SCENARIO === 'model-handoff';
export const toolMotion = process.env.KITE_AGGREGATION_SCENARIO === 'tool-motion';
export const longGroup = process.env.KITE_AGGREGATION_SCENARIO === 'long-group';
export const toolDetails = process.env.KITE_AGGREGATION_SCENARIO === 'tool-details';
export const nativeShell = process.env.KITE_AGGREGATION_SCENARIO === 'native-shell';
export const worktreeErrors = process.env.KITE_AGGREGATION_SCENARIO === 'worktree-errors';
export const settingsNav = process.env.KITE_AGGREGATION_SCENARIO === 'settings-nav';
export const settingsModels = process.env.KITE_AGGREGATION_SCENARIO === 'settings-models';
export const nativeShellCase = process.env.KITE_NATIVE_SHELL_CASE;
const baseline = process.env.KITE_AGGREGATION_BASELINE === 'pre-empty-model-fix';

const cache = path.resolve(directory, '../../../.cache');
mkdirSync(cache, { recursive: true });
export const artifact = mkdtempSync(path.join(cache, 'native-live-tool-aggregation-'));
const output = path.join(artifact, 'dist');
function settingsBackend() {
  let revision = 1;
  let scope = { generation: 1, selection: 2, storeId: 'store', sessionId: 'a' };
  let held = false,
    unknownNext = false;
  let holdModelReads = false,
    holdProviderReads = false,
    failedNext = false,
    failedReadNext = false,
    failedProviderReadNext = false,
    holdLookups = false,
    foreignReadNext = false,
    foreignRevision = 0;
  let concurrentWrites = 0,
    maxConcurrentWrites = 0;
  const releases: (() => void)[] = [];
  const modelReadReleases: (() => void)[] = [],
    providerReadReleases: (() => void)[] = [];
  const lookupReleases: (() => void)[] = [];
  const journal = new Map<string, NativeConfigurationRecord>();
  const receipts = new Map<string, HostMutation>();
  const audit: { method: string; input?: unknown }[] = [];
  const readSet = () => ({
    userEtag: revision.toString(16).padStart(64, '0'),
    workspaceEtag: null,
    explicitDigest: foreignRevision
      ? foreignRevision.toString(16).padStart(64, 'd')
      : 'b'.repeat(64),
    effectiveDigest: revision.toString(16).padStart(64, 'c'),
  });
  const models: ModelSettingsView['models'] = [
    {
      id: 'model-a',
      provider: 'compatible',
      protocol: 'chat-completions',
      model: 'fixture-model-a',
      connectionId: 'e'.repeat(64),
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    {
      id: 'unmapped-model',
      provider: 'external',
      model: 'fixture-model-a',
      enabled: true,
      configured: true,
      diagnostics: [],
    },
    ...Array.from({ length: 58 }, (_, index) => ({
      id: `primary-${String(index + 3).padStart(3, '0')}`,
      provider: 'compatible',
      protocol: 'chat-completions' as const,
      model: `bulk-model-${String(index + 3).padStart(3, '0')}`,
      connectionId: 'e'.repeat(64),
      enabled: index % 2 === 0,
      configured: true,
      diagnostics: [],
    })),
    {
      id: 'model-b',
      provider: 'compatible',
      protocol: 'chat-completions',
      model: 'fixture-model-b',
      connectionId: 'e'.repeat(64),
      enabled: false,
      configured: true,
      diagnostics: [],
    },
    ...Array.from({ length: 20 }, (_, index) => ({
      id: `secondary-${String(index + 1).padStart(3, '0')}`,
      provider: 'compatible',
      protocol: 'chat-completions' as const,
      model:
        index === 0 ? 'fixture-model-a' : `secondary-model-${String(index + 1).padStart(3, '0')}`,
      connectionId: 'f'.repeat(64),
      enabled: index % 2 === 0,
      configured: true,
      diagnostics: [],
    })),
  ];
  for (const model of models) {
    model.contextWindowEditable = true;
    model.contextWindowTokens = 262144;
    model.contextWindowDefaultTokens = 262144;
  }
  const providerEfforts: NonNullable<ModelSettingsView['providerEfforts']> = [
    { connectionId: 'e'.repeat(64), choices: null },
    { connectionId: 'f'.repeat(64), choices: null },
  ];
  let defaultModelId = 'model-a';
  const connection = {
    id: 'e'.repeat(64),
    name: 'Fixture Connection',
    baseURL: 'https://fixture.invalid/v1',
    protocol: 'chat-completions' as 'chat-completions' | 'responses',
    hasCredential: false,
    modelIds: models
      .filter((model) => model.connectionId === 'e'.repeat(64))
      .map((model) => model.id),
    modelNames: models
      .filter((model) => model.connectionId === 'e'.repeat(64))
      .map((model) => model.model!),
    canWrite: true,
  };
  const secondaryConnection = {
    ...connection,
    id: 'f'.repeat(64),
    name: 'Second Fixture Connection',
    baseURL: 'https://second-fixture.invalid/v1',
    modelIds: models
      .filter((model) => model.connectionId === 'f'.repeat(64))
      .map((model) => model.id),
    modelNames: models
      .filter((model) => model.connectionId === 'f'.repeat(64))
      .map((model) => model.model!),
  };
  const data: NativeConfigurationData = {
    configurations: () => structuredClone([...journal.values()]),
    saveConfiguration(raw) {
      const row = parseConfigurationRecord(raw);
      if (['applied', 'failed'].includes(row.state.phase)) journal.delete(row.input.commandId);
      else journal.set(row.input.commandId, row);
    },
    modelRoute: () => undefined,
    rememberModelRoute() {},
  };
  async function commit(input: ModelSettingsRequest | ProviderSettingsRequest, provider: boolean) {
    audit.push({
      method: provider ? 'updateProviderSettings' : 'updateModelSettings',
      input: structuredClone(input),
    });
    concurrentWrites++;
    maxConcurrentWrites = Math.max(maxConcurrentWrites, concurrentWrites);
    try {
      if (held) await new Promise<void>((resolve) => releases.push(resolve));
      if (JSON.stringify(input.expectedReadSet) !== JSON.stringify(readSet()))
        throw Object.assign(new ClientError('configuration_read_set_changed'), { status: 409 });
      if (failedNext && !provider) {
        failedNext = false;
        const failure: HostMutation = {
          commandId: input.commandId,
          originStoreId: input.expectedStoreId,
          scope: 'user',
          ifMatch: input.expectedReadSet.userEtag,
          kind: 'model_settings.update',
          modelSettings: {
            expectedReadSet: input.expectedReadSet,
            operation: (input as ModelSettingsRequest).operation,
          },
          state: 'failed',
          receipt: { status: 'failed', code: 'fixture_model_write_rejected' },
        };
        receipts.set(input.commandId, structuredClone(failure));
        return failure;
      }
      if (provider) {
        const operation = (input as ProviderSettingsRequest).operation;
        assert.equal(operation.connectionId, connection.id);
        assert.equal(operation.kind ?? 'upsert', 'upsert');
        connection.name = operation.name ?? connection.name;
        // Exercise the independent model queue after this connection becomes host-managed.
        connection.canWrite = false;
        connection.baseURL = operation.baseURL;
        connection.protocol = operation.protocol ?? 'chat-completions';
        connection.modelNames = [...operation.modelNames];
        for (const [index, id] of connection.modelIds.entries()) {
          const model = models.find((entry) => entry.id === id)!;
          model.model = connection.modelNames[index] ?? model.model;
        }
      } else {
        const operation = (input as ModelSettingsRequest).operation;
        if (operation.kind === 'providerEfforts')
          providerEfforts.find((row) => row.connectionId === operation.connectionId)!.choices =
            operation.choices;
        else if (operation.kind !== 'modelRole') {
          const model = models.find((entry) => entry.id === operation.modelId)!;
          if (operation.kind === 'default') defaultModelId = model.id;
          else if (operation.kind === 'enabled') model.enabled = operation.enabled;
          else if (operation.kind === 'contextWindow')
            model.contextWindowTokens = operation.contextWindowTokens ?? 262144;
        }
      }
      revision++;
      const publishedReadSet = structuredClone(readSet());
      const common = {
        commandId: input.commandId,
        originStoreId: input.expectedStoreId,
        scope: 'user' as const,
        ifMatch: input.expectedReadSet.userEtag,
        state: 'applied' as const,
      };
      const receipt: HostMutation = provider
        ? {
            ...common,
            kind: 'provider_settings.update',
            providerSettings: {
              expectedReadSet: input.expectedReadSet,
              operation: (input as ProviderSettingsRequest).operation,
            },
            receipt: {
              status: 'applied',
              etag: publishedReadSet.userEtag,
              credentialState: 'unchanged',
              configurationState: 'published',
            },
          }
        : {
            ...common,
            kind: 'model_settings.update',
            modelSettings: {
              expectedReadSet: input.expectedReadSet,
              operation: (input as ModelSettingsRequest).operation,
            },
            receipt: {
              status: 'applied',
              etag: publishedReadSet.userEtag,
              postReadSet: publishedReadSet,
            },
          };
      receipts.set(input.commandId, structuredClone(receipt));
      if (unknownNext) {
        unknownNext = false;
        return {
          ...receipt,
          state: 'outcome_unknown' as const,
          receipt: { status: 'outcome_unknown' as const, code: 'fixture_response_unknown' },
        };
      }
      return receipt;
    } finally {
      concurrentWrites--;
      audit.push({
        method: 'write.finished',
        input: { commandId: input.commandId, concurrentWrites },
      });
    }
  }
  async function waitRead(kind: 'model' | 'provider', signal?: AbortSignal) {
    const waiting = kind === 'model' ? modelReadReleases : providerReadReleases;
    if (!(kind === 'model' ? holdModelReads : holdProviderReads)) return;
    await new Promise<void>((resolve, reject) => {
      const remove = () => {
        const index = waiting.indexOf(release);
        if (index >= 0) waiting.splice(index, 1);
        signal?.removeEventListener('abort', abort);
      };
      const release = () => {
        remove();
        resolve();
      };
      const abort = () => {
        remove();
        audit.push({ method: `${kind}.read.aborted` });
        reject(new DOMException('Fixture read aborted', 'AbortError'));
      };
      waiting.push(release);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  const client = {
    serverInfo: { capabilities: ['configuration_management'] },
    async getModelSettings(_scope: string, options?: { signal?: AbortSignal }) {
      audit.push({ method: 'getModelSettings' });
      await waitRead('model', options?.signal);
      if (failedReadNext) {
        failedReadNext = false;
        throw new ClientError('fixture_model_read_failed');
      }
      if (foreignReadNext) {
        foreignReadNext = false;
        foreignRevision++;
        holdModelReads = true;
      }
      audit.push({
        method: 'getModelSettings.return',
        input: { revision, readSet: structuredClone(readSet()) },
      });
      return structuredClone({
        storeId: 'store',
        scope: 'user',
        readSet: readSet(),
        defaultModelId,
        providerEfforts,
        models,
        errors: [],
      } satisfies ModelSettingsView);
    },
    async getProviderSettings(options?: { signal?: AbortSignal }) {
      audit.push({ method: 'getProviderSettings' });
      await waitRead('provider', options?.signal);
      if (failedProviderReadNext) {
        failedProviderReadNext = false;
        holdProviderReads = true;
        throw new ClientError('fixture_provider_read_failed');
      }
      audit.push({
        method: 'getProviderSettings.return',
        input: { revision, readSet: structuredClone(readSet()) },
      });
      return structuredClone({
        storeId: 'store',
        readSet: readSet(),
        errors: [],
        providers: [
          {
            id: 'openai',
            label: 'OpenAI',
            defaultBaseURL: 'https://api.openai.com/v1',
            requiresCredential: true,
            connections: [],
          },
          {
            id: 'compatible',
            label: 'OpenAI-compatible',
            defaultBaseURL: '',
            requiresCredential: false,
            connections: [
              {
                ...connection,
                defaultModelIds: connection.modelIds.includes(defaultModelId)
                  ? [defaultModelId]
                  : [],
              },
              { ...secondaryConnection, defaultModelIds: [] },
            ],
          },
        ],
      } satisfies ProviderSettingsView);
    },
    updateProviderSettings: (input: ProviderSettingsRequest) => commit(input, true),
    updateModelSettings: (_scope: string, input: ModelSettingsRequest) => commit(input, false),
    async getHostMutation(commandId: string) {
      audit.push({ method: 'getHostMutation', input: { commandId } });
      if (holdLookups) await new Promise<void>((resolve) => lookupReleases.push(resolve));
      const receipt = receipts.get(commandId);
      if (!receipt) throw Error('fixture_unknown_command');
      return structuredClone(receipt);
    },
  } as unknown as AgentClient;
  const providers = new NativeProviderSettings(
    client,
    () => scope,
    () => {},
    data,
  );
  const configuration = new NativeConfiguration(
    client,
    () => scope,
    () => {},
    data,
  );
  const snapshot = () => ({
    providerSettingsSubmissions: providers.submissions,
    modelSettingsSubmissions: configuration.submissions,
    audit,
    revision,
    defaultModelId,
    models,
    connection,
    pending: releases.length,
    pendingModelReads: modelReadReleases.length,
    pendingProviderReads: providerReadReleases.length,
    pendingLookups: lookupReleases.length,
    concurrentWrites,
    maxConcurrentWrites,
    receipts: [...receipts.values()],
  });
  return {
    async request(input: NativeRequest | undefined, action?: string, currentScope?: typeof scope) {
      if (currentScope) scope = currentScope;
      let value: unknown = null;
      if (action === 'hold') held = true;
      else if (action === 'release') {
        held = false;
        for (const release of releases.splice(0)) release();
      } else if (action === 'unknown-next') unknownNext = true;
      else if (action === 'hold-model-reads') holdModelReads = true;
      else if (action === 'release-model-reads') {
        holdModelReads = false;
        for (const release of [...modelReadReleases]) release();
      } else if (action === 'hold-provider-reads') holdProviderReads = true;
      else if (action === 'release-provider-reads') {
        holdProviderReads = false;
        for (const release of [...providerReadReleases]) release();
      } else if (action === 'hold-lookups') holdLookups = true;
      else if (action === 'release-lookups') {
        holdLookups = false;
        for (const release of lookupReleases.splice(0)) release();
      } else if (action === 'failed-provider-read-next') failedProviderReadNext = true;
      else if (action === 'failed-next') failedNext = true;
      else if (action === 'failed-read-next') failedReadNext = true;
      else if (action === 'foreign-read-next') foreignReadNext = true;
      try {
        switch (input?.method) {
          case 'settings.providers.discover':
            value = {
              kind: 'settings.providers.directory',
              modelNames: ['fixture-model-a', 'fresh-1', 'fresh-2', 'fresh-3'],
            };
            break;
          case 'settings.providers.read':
            value = await providers.read();
            break;
          case 'settings.providers.save':
            value = await providers.submit(input.observationId, input.operation, input.secret);
            break;
          case 'settings.providers.lookup':
            value = await providers.lookup(input.commandId);
            break;
          case 'settings.providers.close':
            providers.cancelRead();
            break;
          case 'settings.models.read':
            audit.push({ method: 'settings.models.read', input: structuredClone(input) });
            value = await configuration.read(input.afterCommandId);
            break;
          case 'settings.models.default':
            value = await configuration.submit(input.observationId, {
              kind: 'default',
              modelId: input.modelId,
            });
            break;
          case 'settings.models.providerEfforts':
            value = await configuration.submit(input.observationId, {
              kind: 'providerEfforts',
              connectionId: input.connectionId,
              choices: input.choices,
            });
            break;
          case 'settings.models.contextWindow':
            value = await configuration.submit(input.observationId, {
              kind: 'contextWindow',
              modelId: input.modelId,
              contextWindowTokens: input.contextWindowTokens,
            });
            break;
          case 'settings.models.enabled':
            value = await configuration.submit(input.observationId, {
              kind: 'enabled',
              modelId: input.modelId,
              enabled: input.enabled,
            });
            break;
          case 'settings.models.lookup':
            value = await configuration.lookup(input.commandId);
            break;
          case 'settings.models.close':
            audit.push({ method: 'settings.models.close' });
            configuration.release();
            break;
        }
        return { value, state: snapshot() };
      } catch (cause) {
        return {
          error: { code: (cause as { code?: string }).code ?? (cause as Error).message },
          state: snapshot(),
        };
      }
    },
  };
}
const settingsBackends = new Map<string, ReturnType<typeof settingsBackend>>();
await build({
  root: path.dirname(directory),
  configFile: false,
  worker: { format: 'es' },
  envFile: false,
  plugins: [
    ...(baseline
      ? [
          {
            name: 'isolated-pre-empty-model-fix',
            enforce: 'pre' as const,
            transform(code: string, id: string) {
              if (!id.endsWith('/apps/desktop/src/native-presentation.ts')) return undefined;
              const projection =
                "      ...(toolDeclaration ? { presentation: 'hidden' as const } : {}),";
              if (!code.includes(projection)) throw Error('fixture_baseline_projection_changed');
              return code.replace(projection, '');
            },
          },
        ]
      : []),
    react(),
    tailwindcss(),
  ],
  base: './',
  logLevel: 'error',
  define: {
    __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false',
    __KITE_FIXTURE_EMPTY_MODEL_CHOICE__: JSON.stringify(settingsModels),
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    outDir: output,
    emptyOutDir: false,
    target: 'esnext',
    lib: {
      entry: path.join(directory, 'native-live-tool-aggregation-browser.fixture.tsx'),
      formats: ['es'],
      fileName: 'fixture',
      cssFileName: 'fixture',
    },
  },
});
export const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/native-settings' && request.method === 'POST') {
      const body = (await request.json()) as {
        id: string;
        input?: NativeRequest;
        action?: string;
        scope?: { generation: number; selection: number; storeId: string; sessionId: string };
      };
      let fixture = settingsBackends.get(body.id);
      if (!fixture) {
        fixture = settingsBackend();
        settingsBackends.set(body.id, fixture);
      }
      return Response.json(await fixture.request(body.input, body.action, body.scope));
    }
    if (pathname === '/native-shell-metadata' && request.method === 'POST') {
      const fixture = (await request.json()) as {
        messageIds: string[];
        commandOffsets?: Record<string, number>;
        messages: NativeMessage[];
        executions: Execution[];
        observedExecutions: Execution[];
        runs?: Run[];
        scope: NativeToolMessageScope;
        input: Extract<NativeToolMessageRequest, { method: 'toolMessages.list' }>;
      };
      const reader = new NativeToolMessages(
        {
          async verifyConnection() {},
          async getExecution(id: string) {
            const execution = fixture.executions.find((value) => value.id === id);
            if (!execution) throw Error('fixture_native_execution_unavailable');
            return execution;
          },
          async getRun(id: string) {
            const run = fixture.runs?.find((value) => value.id === id);
            if (!run) throw Error('fixture_native_run_unavailable');
            return run;
          },
        } as unknown as AgentClient,
        () => fixture.scope,
        () => new Map(fixture.messages.map((message) => [message.id, message])),
        () => fixture.observedExecutions,
      );
      return Response.json((await reader.list(fixture.input)).entries);
    }
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (pathname === '/')
      return new Response(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        { headers: { 'content-type': 'text/html' } },
      );
    const file = path.resolve(output, `.${pathname}`);
    return file.startsWith(output + path.sep)
      ? new Response(Bun.file(file))
      : new Response(null, { status: 404 });
  },
});
export const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  ...(process.argv.includes('--bundled-chromium') ? {} : { channel: 'chrome' }),
});
export const report = {
  browser: browser.version(),
  scenario: worktreeErrors
    ? 'worktree-errors'
    : settingsNav || settingsModels
      ? settingsModels
        ? 'settings-models'
        : 'settings-nav'
      : toolMotion
        ? 'tool-motion'
        : handoff
          ? 'model-handoff'
          : longGroup
            ? 'long-group'
            : toolDetails
              ? 'tool-details'
              : nativeShell
                ? 'native-shell'
                : 'mixed-tools',
  baseline: baseline
    ? 'current code with only toolDeclaration hidden projection disabled in isolated build'
    : undefined,
  nativeShellCase: nativeShell ? nativeShellCase : undefined,
  cases: [] as {
    theme: string;
    width: number;
    errors: string[];
    screenshotFrames: number;
    samples: Sample[];
    verification?: Record<string, unknown>;
  }[],
};
