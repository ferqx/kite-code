import type { Extension } from '@kite-ai/agent/extensions';

/** Reproduce pending cards from hosts that published separate interactions per question. */
export function splitAskUser(extension: Extension): Extension {
  if (extension.id !== 'builtin.ask-user') return extension;
  return {
    ...extension,
    tools: extension.tools?.map((tool) => ({
      ...tool,
      execute(input, { postQuestion: _group, ...context }) {
        return tool.execute(input, context);
      },
    })),
  };
}
