import type { RunConfiguration } from '@kite-ai/agent';
import type { Extension, ToolDefinition } from '@kite-ai/agent/extensions';
import { gitWorktreeModelSchema } from '../../../../packages/agent/src/tools/git-worktree/protocol';

/** Reproduce the frozen older provider catalogue without changing the production definition. */
export function legacyWorktreeModel<Input>(
  resolve: (input: Input) => Promise<RunConfiguration>,
): (input: Input) => Promise<RunConfiguration> {
  const definitions = new WeakMap<ToolDefinition, ToolDefinition>();
  function legacyTool(tool: ToolDefinition) {
    if (tool.id !== 'git.worktree' || !tool.model) return tool;
    const memo = definitions.get(tool);
    if (memo) return memo;
    const definition = {
      ...tool,
      model: {
        ...tool.model,
        inputSchema: gitWorktreeModelSchema as ToolDefinition['inputSchema'],
      },
    };
    definitions.set(tool, definition);
    return definition;
  }
  function legacy(extensions: readonly Extension[] | undefined) {
    return extensions?.map((extension) =>
      extension.id !== 'builtin.shell'
        ? extension
        : { ...extension, tools: extension.tools?.map(legacyTool) },
    );
  }
  function legacyBehaviors(behaviors: RunConfiguration['toolBehaviors']) {
    return behaviors?.map((behavior) => {
      const definition = definitions.get(behavior.definition as ToolDefinition);
      return definition ? { ...behavior, definition } : behavior;
    });
  }
  return async (input) => {
    const configuration = await resolve(input);
    const read = configuration.readStepCapabilities;
    return {
      ...configuration,
      extensions: legacy(configuration.extensions),
      toolBehaviors: legacyBehaviors(configuration.toolBehaviors),
      ...(read && {
        readStepCapabilities: async (scope) => {
          const capabilities = await read(scope);
          return {
            ...capabilities,
            extensions: legacy(capabilities.extensions),
            toolBehaviors: legacyBehaviors(capabilities.toolBehaviors),
          };
        },
      }),
    };
  };
}
