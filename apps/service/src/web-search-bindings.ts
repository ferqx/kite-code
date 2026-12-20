import { isDeepStrictEqual } from 'node:util';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import {
  ConfigurationError,
  type JsonObject,
  type ModelConfiguration,
} from '@kite-ai/agent/config';
import {
  createWebSearchExtension,
  type SearchPort,
  type WebSearchUsage,
} from '@kite-ai/agent/tools/web-search';
import { openAIWebSearchModelCapability, runOpenAIWebSearch } from '@kite-ai/ai/sdk';
import { CODEX_BASE_URL, type createCodexLocalSource } from './codex-auth';
import { parseModelPreset } from './model-options';
import { providerModelFetch, safeProviderEndpoint } from './model-providers';
import { type CompressionSession, modelRequestCompression } from './model-request-compression';
import { resolveModelTransport } from './model-transport';
import {
  automaticWebSearchConfiguration,
  freezeWebSearchProvider,
  manualWebSearchConfiguration,
  parseWebSearchConfiguration,
  webSearchPreference,
} from './web-search-configuration';
import {
  createWebSearchProviderPort,
  WebSearchProviderError,
  type WebSearchProviderOptions,
} from './web-search-providers';
import {
  codexSearchRoute,
  inheritedSearchRoute,
  nativeSearchIdentity,
  responsesSearchRoute,
  type SearchRoute,
  selectSearchRoute,
} from './web-search-route';

import { isDirectSearchAdapter } from './web-search-services';

type Vaults = Omit<Parameters<typeof freezeWebSearchProvider>[1], 'user'>;
type Scope = { expectedStoreId: string; subjectId: string; sessionId: string; workspaceId: string };
type PortBinding = Pick<
  WebSearchProviderOptions,
  'adapter' | 'baseURL' | 'modelId' | 'maxResults' | 'resolveApiKey'
>;

const usesResponses = (model: ModelConfiguration) =>
  model.provider === 'codex' || model.protocol === 'responses';

/** Only the user layer can assign a paid connection. The unchanged resolver owns its credential. */
export function createSearchBindings(
  options: Vaults & {
    compressionSession?: (id: string) => CompressionSession;
    runtime(): AgentRuntime;
    fetch?: typeof fetch;
    localCodex?: ReturnType<typeof createCodexLocalSource>;
    allowNative(scope: Scope): Promise<boolean>;
    qualified(scope: Scope & { bindingDigest: string }): Promise<boolean>;
  },
) {
  function candidates(
    user: JsonObject,
    model: ModelConfiguration | undefined,
    scope: Scope,
    selectedModelId?: string,
    original?: SearchRoute,
  ) {
    const selectedUserModel =
      model &&
      typeof model.providerName === 'string' &&
      Array.isArray(user.models) &&
      user.models.some(
        (row) =>
          row &&
          typeof row === 'object' &&
          !Array.isArray(row) &&
          row.enabled !== false &&
          row.id === model.id &&
          row.providerName === model.providerName &&
          row.credentialRef === model.credentialRef &&
          row.baseURL === model.baseURL &&
          row.provider === model.provider &&
          (row.protocol ?? 'chat-completions') === (model.protocol ?? 'chat-completions') &&
          row.model === model.model,
      )
        ? model.providerName
        : undefined;
    const preference = webSearchPreference(user);
    // A frozen route takes precedence over a new selection, subject to the original digest
    // and current permissions. A missing manual binding never falls back to another account.
    const current = !original
      ? selectedUserModel
      : original.kind === 'provider' && isDirectSearchAdapter(original.adapter)
        ? original.providerId
        : undefined;
    const preferred = original || model?.id === selectedModelId ? current : undefined;
    const named =
      original?.kind === 'provider' && Array.isArray(user.searchProviders)
        ? user.searchProviders.find(
            (row) =>
              row &&
              typeof row === 'object' &&
              !Array.isArray(row) &&
              row.id === original.providerId,
          )
        : undefined;
    const { webSearch: settings, searchProviders } =
      named && original?.kind === 'provider'
        ? parseWebSearchConfiguration({
            searchProviders: [named],
            webSearch: { mode: 'provider', providerId: original.providerId },
          })
        : !original && preference.mode === 'provider'
          ? manualWebSearchConfiguration(user, preference.providerId)
          : automaticWebSearchConfiguration(user, preferred, current);
    if (settings.mode === 'disabled') return { settings };
    const provider = searchProviders.find((entry) => settings.providerId === entry.id);
    const freeze = (item: Parameters<typeof freezeWebSearchProvider>[0]) => {
      try {
        return freezeWebSearchProvider(item, { ...options, user });
      } catch (error) {
        if (error instanceof ConfigurationError) return undefined;
        throw error;
      }
    };
    const configured = provider && freeze(provider);
    const external =
      configured && provider
        ? {
            kind: 'provider' as const,
            providerId: provider.id,
            adapter: provider.adapter,
            bindingDigest: configured.bindingDigest,
          }
        : undefined;
    const candidate =
      settings.mode === 'auto' &&
      model &&
      openAIWebSearchModelCapability(
        model.model,
        parseModelPreset(model.options).reasoningEffort,
      ) === 'supported'
        ? nativeSearchIdentity(model, options.profileAccessKey, scope.subjectId)
        : undefined;
    // An official URL alone cannot authorize an arbitrary user-model credential reference.
    const owner =
      candidate && model && selectedUserModel
        ? freeze({
            id: 'native-test',
            name: 'OpenAI',
            adapter: 'openai-search',
            modelId: model.model,
            connection: { kind: 'provider', providerAlias: selectedUserModel },
          })
        : undefined;
    return {
      settings,
      external,
      configured,
      native: owner ? candidate : undefined,
      owner,
      selectedUserModel,
    };
  }
  async function codexCandidate(
    model: ModelConfiguration,
    scope: Scope,
    modelFetch?: typeof fetch,
  ) {
    const { localCodex } = options;
    const alias = model.providerName;
    if (!localCodex || model.baseURL !== CODEX_BASE_URL || typeof alias !== 'string') return;
    const identity = (await localCodex.binding(alias, modelFetch)).continuationIdentity.value;
    const route = codexSearchRoute(model, options.profileAccessKey, scope.subjectId, identity);
    const { reasoningEffort } = parseModelPreset(model.options);
    const searchPort: SearchPort = {
      async search(query, context) {
        context.signal.throwIfAborted();
        const credentials = await localCodex.binding(alias, modelFetch).catch(() => {
          throw new WebSearchProviderError('search_credential_unavailable');
        });
        if (credentials.continuationIdentity.value !== identity)
          throw new WebSearchProviderError('search_credential_unavailable');
        return port(
          {
            adapter: route.adapter,
            baseURL: CODEX_BASE_URL,
            modelId: model.model,
            resolveApiKey: async () => credentials.apiKey,
          },
          (request) =>
            runOpenAIWebSearch({
              ...request,
              preset: { reasoningEffort },
              codex: credentials,
            }),
        ).search(query, context);
      },
    };
    return { route, port: searchPort };
  }
  async function modelSearchCandidate(
    model: ModelConfiguration,
    userAlias: string | undefined,
    scope: Scope,
    modelFetch: typeof fetch = globalThis.fetch,
  ) {
    if (model.provider === 'codex') return codexCandidate(model, scope, modelFetch);
    const provider = model.provider;
    const credentialRef = model.credentialRef;
    if (
      !userAlias ||
      !model.baseURL ||
      (provider !== 'openai' && provider !== 'compatible') ||
      (provider === 'openai' && !credentialRef)
    )
      return;
    let baseURL: string;
    try {
      baseURL = safeProviderEndpoint(model.baseURL);
    } catch {
      return;
    }
    const official = provider === 'openai' && baseURL === 'https://api.openai.com/v1';
    const preset = parseModelPreset(model.options);
    if (
      official &&
      openAIWebSearchModelCapability(model.model, preset.reasoningEffort) === 'unsupported'
    )
      return;
    const route = responsesSearchRoute(
      model,
      options.profileAccessKey,
      scope.subjectId,
      official ? 'OpenAI' : userAlias,
    );
    return {
      route,
      port: port(
        {
          adapter: route.adapter,
          baseURL,
          modelId: model.model,
          resolveApiKey: async () => {
            if (!credentialRef) return;
            const key = await options.modelVault.resolve(credentialRef);
            if (!key) throw new WebSearchProviderError('search_credential_unavailable');
            return key;
          },
        },
        (request) =>
          runOpenAIWebSearch({
            ...request,
            provider,
            preset,
            fetch: modelRequestCompression(
              { provider, protocol: 'responses', baseURL },
              providerModelFetch(baseURL, scope.sessionId, options.fetch ?? modelFetch),
              options.compressionSession?.(scope.sessionId),
            ),
          }),
      ),
    };
  }
  function port(
    frozen: PortBinding,
    openaiSearch: WebSearchProviderOptions['openaiSearch'] = (request) =>
      runOpenAIWebSearch({ ...request, fetch: options.fetch }),
  ): SearchPort {
    return {
      async search(input, context) {
        let usage: WebSearchUsage | undefined;
        const onUsage: NonNullable<WebSearchProviderOptions['onUsage']> = (report) => {
          const tokens = report.searchModelTokens;
          usage = {
            providerRequests: report.requests,
            ...(tokens?.inputTokens != null ? { searchModelInputTokens: tokens.inputTokens } : {}),
            ...(tokens?.outputTokens != null
              ? { searchModelOutputTokens: tokens.outputTokens }
              : {}),
          };
        };
        const client = createWebSearchProviderPort({
          ...frozen,
          fetch: options.fetch,
          onUsage,
          openaiSearch,
        });
        try {
          const answer = await client.search(input, context);
          return { ...answer, ...(usage ? { usage } : {}) };
        } catch (error) {
          if (usage && error instanceof Error) Object.assign(error, { usage });
          throw error;
        }
      },
    };
  }
  return {
    async bind(input: {
      user: JsonObject;
      model: ModelConfiguration;
      selectedModelId?: string;
      scope: Scope;
      enabled: boolean;
      parent?: SearchRoute | null;
      restore?: { route: SearchRoute | null };
      nativeAllowed: boolean;
      modelFetch?: typeof fetch;
    }) {
      // An old manifest had no search permission. A frozen off route persists across restarts.
      if (input.restore && (!input.restore.route || input.restore.route.kind === 'none'))
        return {
          route: input.restore.route ?? { kind: 'none' as const, reason: 'disabled' as const },
        };
      const frozen = input.restore?.route;
      const original = frozen ?? input.parent ?? undefined;
      // A recovery already owns an exact route. Revalidate that provider and its complete digest below.
      const c = candidates(input.user, input.model, input.scope, input.selectedModelId, original);
      const useModelSearch =
        c.settings.mode === 'auto' &&
        usesResponses(input.model) &&
        !(original?.kind === 'provider' && isDirectSearchAdapter(original.adapter));
      const native =
        original?.kind !== 'provider' &&
        c.native &&
        input.enabled &&
        input.nativeAllowed &&
        (await options.allowNative(input.scope)) &&
        (await options.qualified({ ...input.scope, bindingDigest: c.native.bindingDigest }))
          ? c.native
          : undefined;
      const modelSearch =
        useModelSearch && frozen?.kind !== 'native' && input.enabled && input.parent !== null
          ? await modelSearchCandidate(
              input.model,
              c.selectedUserModel,
              input.scope,
              input.modelFetch,
            )
          : undefined;
      const route = selectSearchRoute({
        settings: c.settings,
        enabled: input.enabled,
        parent: input.parent,
        native,
        provider: useModelSearch ? modelSearch?.route : c.external,
      });
      if (frozen && !isDeepStrictEqual(frozen, route))
        throw new AgentError('recovery_configuration_changed', 'Original binding changed: search.');
      const searchPort =
        route.kind === 'provider' && (modelSearch?.port ?? (c.configured && port(c.configured)));
      if (route.kind === 'provider' && searchPort) {
        const extension = createWebSearchExtension({
          provider: route.providerId,
          port: searchPort,
          publishEvidence: (block, ctx) =>
            options.runtime().publishWebSearchEvidence(
              {
                expectedStoreId: input.scope.expectedStoreId,
                subjectId: input.scope.subjectId,
                sessionId: ctx.sessionId,
                executionId: ctx.executionId,
              },
              block,
            ),
        });
        return { route, extension };
      }
      if (route.kind === 'native') {
        const runtime = options.runtime();
        const accountDigest = route.accountDigest;
        async function authorizeDescendant(next: {
          sessionId: string;
          runId: string;
          executionId: string;
          modelId: string;
          signal: AbortSignal;
        }) {
          next.signal.throwIfAborted();

          const execution = await runtime.getExecution(next.executionId);
          const run = await runtime.getRun(next.runId);
          const session = await runtime.getSession(next.sessionId);
          const command = execution && (await runtime.getCommand(execution.originCommandId));
          const principal = await runtime.getSession(input.scope.sessionId);
          const stored = inheritedSearchRoute(run?.configuration);
          if (
            !command ||
            !principal ||
            session?.rootSessionId !== principal.rootSessionId ||
            stored?.kind !== 'native' ||
            stored.accountDigest !== accountDigest ||
            !run ||
            !session ||
            !execution ||
            execution.kind !== 'model' ||
            execution.runId !== run.id ||
            run.sessionId !== session.id ||
            execution.sessionId !== session.id ||
            session.workspaceId !== input.scope.workspaceId ||
            execution.originStoreId !== input.scope.expectedStoreId ||
            command.subjectId !== input.scope.subjectId
          )
            return false;
          return options.allowNative({ ...input.scope, sessionId: next.sessionId });
        }
        const nativeWebSearch = {
          accountDigest,
          bindingDigest: route.bindingDigest,
          dialect: 'openai-web-search' as const,
          authorizeDescendant,
          authorize: async (next: Parameters<typeof authorizeDescendant>[0]) =>
            next.modelId === input.model.id && authorizeDescendant(next),
        };
        return { route, nativeWebSearch };
      }
      return { route };
    },
    async test(
      user: JsonObject,
      model: ModelConfiguration | undefined,
      scope: Scope,
      selectedModelId?: string,
    ) {
      const c = candidates(user, model, scope, selectedModelId);
      if (model && usesResponses(model) && c.settings.mode === 'auto' && !c.native) {
        const original = await modelSearchCandidate(model, c.selectedUserModel, scope);
        if (!original) throw new AgentError('web_search_route_unavailable');
        return {
          route: 'provider' as const,
          provider: original.route.providerId,
          bindingDigest: original.route.bindingDigest,
          async search(query: string, signal: AbortSignal, executionId: string) {
            const transport = await resolveModelTransport();
            try {
              const actual = await modelSearchCandidate(
                model,
                c.selectedUserModel,
                scope,
                transport.fetch,
              );
              if (actual?.route.bindingDigest !== original.route.bindingDigest)
                throw new AgentError('web_search_route_unavailable');
              const result = await actual.port.search({ query }, { signal, executionId });
              return {
                observed: result.kind === 'results' || result.searchPerformed,
                sources: result.kind === 'results' ? result.items : result.sources,
              };
            } finally {
              await transport.close();
            }
          },
        };
      }
      const choice =
        c.native && c.owner
          ? {
              route: 'native' as const,
              provider: 'openai',
              bindingDigest: c.native.bindingDigest,
              frozen: c.owner,
            }
          : c.external && c.configured
            ? {
                route: 'provider' as const,
                provider: c.external.providerId,
                bindingDigest: c.external.bindingDigest,
                frozen: c.configured,
              }
            : undefined;
      if (!choice) throw new AgentError('web_search_route_unavailable');
      return {
        route: choice.route,
        provider: choice.provider,
        bindingDigest: choice.bindingDigest,
        async search(query: string, signal: AbortSignal, executionId: string) {
          const probe =
            choice.route === 'native' && model
              ? async (request: Parameters<typeof runOpenAIWebSearch>[0]) => {
                  const transport = await resolveModelTransport();
                  try {
                    return await runOpenAIWebSearch({
                      ...request,
                      preset: parseModelPreset(model.options),
                      fetch: modelRequestCompression(
                        { provider: 'openai', protocol: 'responses', baseURL: request.baseURL },
                        options.fetch ?? transport.fetch,
                        options.compressionSession?.(scope.sessionId),
                      ),
                    });
                  } finally {
                    await transport.close();
                  }
                }
              : undefined;
          const result = await port(choice.frozen, probe).search(
            { query },
            { signal, executionId },
          );
          return {
            observed: result.kind === 'results' || result.searchPerformed,
            sources: result.kind === 'results' ? result.items : result.sources,
          };
        },
      };
    },
  };
}
