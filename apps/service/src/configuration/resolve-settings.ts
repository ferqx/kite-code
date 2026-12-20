import {
  type JsonObject,
  type NamedConfiguration,
  type ResourceSelector,
  resolveConfiguration,
  resourceFilter,
} from '@kite-ai/agent/config';
import { type ConfigurationLayer, projectDocument } from '../configuration-document';

// Resolve one observation. Callers that recheck admission must obtain fresh layers.
export function resolveSettings(input: {
  defaults: JsonObject;
  user: ConfigurationLayer;
  project: JsonObject;
  explicit: JsonObject;
}) {
  const { defaults, user, explicit } = input;
  const workspace = projectDocument(input.project);
  const effective = resolveConfiguration({
    defaults,
    user: user.value,
    workspace: workspace.value,
    explicit,
  });
  const allowedTool = resourceFilter(user.resources.tools, workspace.resources.tools);
  const allowedSkill = resourceFilter(user.resources.skills, workspace.resources.skills);
  const userSelection = user.resources.mcp;
  const workspaceSelection = workspace.resources.mcp;
  const sourceSelection = {
    userSelection,
    workspaceSelection,
    present: [user.value, workspace.value, explicit].some((layer) => Object.hasOwn(layer, 'mcp')),
    configurations: effective.mcp ?? [],
  };
  const requested = user.resources.tools;
  const optIn = requested?.mode === 'selected' ? requested.include : undefined;
  return {
    effective,
    workspace: workspace.value,
    allowedTool,
    allowedSkill,
    sourceSelection,
    explicitlyRequestsTool: (id: string) => !!optIn && allowedTool(id),
    // A project may restrict registered tools, but only the user can opt in.
    runTools(registered: () => Iterable<string>) {
      const tools = effective.tools?.filter((tool) => allowedTool(tool.id));
      if (!optIn) return tools;
      const result = tools ?? [];
      const available = new Set(registered());
      const existing = new Set(result.map((tool) => tool.id));
      for (const id of optIn)
        if (allowedTool(id) && available.has(id) && !existing.has(id)) result.push({ id });
      return result;
    },
    programmaticMcp(registry: readonly { id: string }[]) {
      return selectRegisteredMcp(
        sourceSelection.configurations,
        registry,
        userSelection,
        workspaceSelection,
      );
    },
  };
}

function selectRegisteredMcp(
  explicit: readonly NamedConfiguration[],
  registry: readonly { id: string }[],
  ...rules: (ResourceSelector | undefined)[]
) {
  const registered = new Set(registry.map((server) => server.id));
  // File-backed IDs belong to source selection unless the host registered that exact ID.
  const result = explicit.filter(
    (server) => registered.has(server.id) || !/^mcp-[a-f0-9]{64}$/.test(server.id),
  );
  if (!rules.some(Boolean)) return result;
  const configured = new Set(result.map((server) => server.id));
  const allows = resourceFilter(...rules);
  for (const id of registered) if (!configured.has(id)) result.push({ id, enabled: allows(id) });
  return result;
}
