import { registryApplicationStageVariable } from '@kite-ai/agent/config';
import {
  McpAdapterError,
  type McpHostTransportBinding,
  type McpHostTransportPort,
  type McpStdioPortOptions,
  type McpTransportConfiguration,
  registryLocalStartupFailure,
} from '@kite-ai/agent/mcp';
import { mcpStdioEnvironment } from '../mcp-launch-configuration';
import type { RegistryRuntime } from '../registry-python-runtime';
import type { createSourceContext } from './create-source-context';
import type { McpSourceConfigurationOptions, SourceEntry } from './shared';

type Context = ReturnType<typeof createSourceContext>;

export async function prepareSourceStdio(
  options: McpSourceConfigurationOptions,
  workspaceId: string,
  entry: SourceEntry,
  signal: AbortSignal,
) {
  if (!entry.managedPlugin) return;
  try {
    if (!options.preparePluginStdio) throw Error('plugin_mcp_source_unavailable');
    await options.preparePluginStdio(workspaceId, entry.managedPlugin, entry.server.id, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'mcp_registry_python_verification_failed')
      throw new McpAdapterError('mcp_registry_python_verification_failed');
    throw new McpAdapterError('plugin_mcp_stdio_preparation_failed');
  }
}

// Both owners use the same verified launcher, private environment, startup
// stage and process-tree stop evidence. Each supplies its own admission proof.
export function sourceStdioPort<B extends McpHostTransportBinding>(
  { options, profile, registryEnvironment }: Context,
  source: ReturnType<Context['workspaceScope']>,
  entry: SourceEntry,
  transport: Extract<McpTransportConfiguration, { type: 'stdio' }>,
  factory: (options: McpStdioPortOptions<B>) => McpHostTransportPort<B>,
  admit: McpStdioPortOptions<B>['admit'],
  fresh: (context: { signal: AbortSignal }) => void,
  pin: (verify: () => void, revision: string) => void,
  recordEnvironment?: (values: Record<string, string>) => void,
): McpHostTransportPort<B> {
  if (!options.stdio) throw new McpAdapterError('mcp_stdio_asset_unavailable');
  const stdioEnvironment = mcpStdioEnvironment(
    entry.transport!,
    options.environment,
    recordEnvironment,
  );
  const managed = entry.managedPlugin;
  const application =
    managed &&
    options.registryPackageEnvironment?.(
      source.workspace.id,
      managed.pluginId,
      entry.server.id,
      managed.revision,
    );
  const appOwner = application &&
    managed && {
      storeId: source.sourceScope.storeId,
      pluginId: managed.pluginId,
      serverId: entry.server.id,
      instance: application.instance,
      content: application.content,
    };
  const stdio = options.stdio;
  const wireName = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name);
  const makePort = (ownStage?: () => string) =>
    factory({
      ...stdio,
      controlBase: stdio.controlBase ?? profile.coordinationPath,
      servers: [
        {
          id: entry.server.id,
          configuration: { ...transport, args: [...transport.args], env: { ...transport.env } },
          ...(entry.server.source.kind === 'user' || entry.managedPlugin
            ? {
                environment:
                  application && appOwner && ownStage
                    ? {
                        names: [
                          ...stdioEnvironment.names,
                          ...application.fields.map(({ name }) => wireName(name)),
                          registryApplicationStageVariable,
                        ],
                        async resolve(_binding, context) {
                          const base = stdioEnvironment.resolve();
                          return registryEnvironment.read(
                            appOwner,
                            application,
                            (values, verify) => {
                              fresh({ signal: context.signal });
                              verify();
                              pin(verify, application.head!.revision);
                              return {
                                ...base,
                                ...Object.fromEntries(
                                  Object.entries(values).map(([name, value]) => [
                                    wireName(name),
                                    value,
                                  ]),
                                ),
                                [registryApplicationStageVariable]: ownStage(),
                              };
                            },
                          );
                        },
                      }
                    : stdioEnvironment,
              }
            : {}),
        },
      ],
      allowedEnvNames: Object.keys(transport.env),
      admit,
      assertFresh: (_binding, { signal }) => fresh({ signal }),
    });
  if (application) {
    const registryRuntime = options.registryRuntime;
    if (!registryRuntime || !appOwner) throw new McpAdapterError('mcp_stdio_asset_unavailable');
    return {
      async open(binding, context) {
        let stage: ReturnType<RegistryRuntime['ownApplicationStage']> | undefined;
        const owned = await makePort(() => {
          stage = registryRuntime.ownApplicationStage();
          return stage.name;
        }).open(binding, context);
        return {
          ...owned,
          readStartupFailure() {
            const evidence = owned.readProcessEvidence?.();
            if (!evidence) return;
            let exit: number | null | undefined;
            if (evidence.coverage === 'windows-job-members') exit = evidence.server?.exitCode;
            else if ('server' in evidence) exit = evidence.server?.exit?.code;
            const failure = Object.values(registryLocalStartupFailure).find(
              (candidate) => candidate.exit === exit,
            );
            return failure ? new McpAdapterError(failure.code) : undefined;
          },
          stopped: owned.stopped.then((proof) => {
            if (proof.supervision === 'ended') {
              try {
                stage?.reclaim();
              } catch {
                // Filesystem cleanup can fail independently of the exact process stop proof.
              }
            }
            return proof;
          }),
        };
      },
    };
  }
  return makePort();
}
