import type { ModelRequest, ModelTool, ModelToolCall } from '@kite-ai/ai';
import type Ajv from 'ajv';
import type { ScopedBindings } from './execution';
import type { ToolDefinition } from './extensions';
import { isAgentCreationTaskTool } from './extensions/task/roles';
import { canonicalJson } from './json';
import { compileModelSchema } from './model-schema';
import { AgentError, type Json, type JsonSchema, type ToolCall } from './storage/types';

type Rename = NonNullable<ToolCall['model']>['parameters'];
const object = (value: unknown): value is Record<string, Json> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const snake = (value: string) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** Rename only schema-declared properties. Schema keywords, defaults and user JSON are data. */
function schemaProjection(schema: JsonSchema, model: NonNullable<ToolDefinition['model']>) {
  const parameters: NonNullable<Rename> = [];
  if (
    !model.snakeCase &&
    !Object.keys(model.parameterNames ?? {}).length &&
    !model.omitParameters?.length &&
    !model.requiredParameters?.length &&
    !model.inputSchema
  )
    return { inputSchema: structuredClone(schema), parameters };
  const seen = new Map<string, string>();
  const publicName = (path: string[], key: string) =>
    model.parameterNames?.[[...path, key].join('.')] ?? (model.snakeCase ? snake(key) : key);
  // Compare declaration provenance without enumerating combinations of alternative branches.
  type Choices = ReadonlyMap<number, number>;
  const declarations = new Map<string, { key: string; choices: Choices }[]>();
  let branchGroup = 0;
  const choose = (choices: Choices, group: number, branch: number): Choices =>
    new Map([...choices, [group, branch]]);
  const compatible = (left: Choices, right: Choices) =>
    [...left].every(([group, branch]) => !right.has(group) || right.get(group) === branch);
  function visit(
    value: Json,
    path: string[],
    predicate = false,
    choices: Choices = new Map(),
  ): Json {
    if (!object(value)) return value;
    if (value.$ref !== undefined && (model.snakeCase || model.parameterNames))
      throw new AgentError('model_tool_schema_reference_unsupported');
    const result = structuredClone(value);
    if (object(value.properties)) {
      const properties: Record<string, Json> = Object.create(null);
      for (const [key, property] of Object.entries(value.properties)) {
        if (!path.length && model.omitParameters?.includes(key)) continue;
        const name = publicName(path, key);
        const location = JSON.stringify([...path, name]);
        const priorDeclarations = declarations.get(location) ?? [];
        if (
          !name ||
          priorDeclarations.some((prior) => prior.key !== key && compatible(prior.choices, choices))
        )
          throw new AgentError('model_tool_parameter_collision');
        priorDeclarations.push({ key, choices });
        declarations.set(location, priorDeclarations);
        if (name !== key) {
          if (predicate) throw new AgentError('model_tool_schema_predicate_unsupported');
          const location = [...path, key].join('.');
          const prior = seen.get(location);
          if (prior !== undefined && prior !== name)
            throw new AgentError('model_tool_parameter_collision');
          if (prior === undefined) parameters.push({ path: [...path, key], name });
          seen.set(location, name);
        }
        properties[name] = visit(property, [...path, key], predicate, choices);
      }
      result.properties = properties;
    }
    if (Array.isArray(value.required))
      result.required = value.required
        .filter((key) => predicate || path.length || !model.omitParameters?.includes(String(key)))
        .map((key) => (typeof key === 'string' ? publicName(path, key) : key));
    for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
      if (!Array.isArray(value[key])) continue;
      const group = branchGroup++;
      result[key] = value[key].map((entry, index) =>
        visit(entry, path, predicate, key === 'allOf' ? choices : choose(choices, group, index)),
      );
    }
    const conditionalGroup = branchGroup++;
    for (const key of ['not', 'if', 'then', 'else'] as const)
      if (object(value[key]))
        result[key] = visit(
          value[key],
          path,
          predicate || key === 'not' || key === 'if',
          key === 'then' || key === 'else'
            ? choose(choices, conditionalGroup, key === 'then' ? 0 : 1)
            : choices,
        );
    if (object(value.items)) result.items = visit(value.items, [...path, '*'], predicate, choices);
    if (Array.isArray(value.prefixItems))
      result.prefixItems = value.prefixItems.map((entry, index) =>
        visit(entry, [...path, String(index)], predicate, choices),
      );
    return result;
  }
  const inputSchema = visit(schema, []) as Record<string, Json>;
  if (model.requiredParameters) {
    if (
      model.requiredParameters.some(
        (key) =>
          !object(schema.properties) ||
          !Object.hasOwn(schema.properties, key) ||
          model.omitParameters?.includes(key),
      )
    )
      throw new AgentError('model_tool_parameter_unknown');
    inputSchema.required = [
      ...new Set([
        ...((inputSchema.required as string[]) ?? []),
        ...model.requiredParameters.map((key) => publicName([], key)),
      ]),
    ];
  }
  for (const path of Object.keys(model.parameterNames ?? {}))
    if (!seen.has(path) && model.parameterNames?.[path] !== path.split('.').at(-1))
      throw new AgentError('model_tool_parameter_unknown');
  // Each tool owns its schema registry. Remote/name-only tools need no second validator.
  const transformed =
    parameters.length > 0 ||
    !!model.omitParameters?.length ||
    !!model.requiredParameters?.length ||
    !!model.inputSchema;
  if (!transformed) return { inputSchema, parameters };
  const validate = compileModelSchema(inputSchema);
  const branches = new WeakMap<object, ReturnType<Ajv['compile']>>();
  const matches = (branch: Json, value: Json): boolean => {
    if (typeof branch === 'boolean') return branch;
    if (!object(branch)) return false;
    let check = branches.get(branch);
    if (!check) {
      check = compileModelSchema(branch);
      branches.set(branch, check);
    }
    return !!check(value);
  };
  function active(
    original: Json,
    projected: Json,
    value: Json,
    path: string[],
    schemaPath: string[] = [],
  ): NonNullable<Rename> {
    if (!object(original) || !object(projected)) return [];
    const rules: NonNullable<Rename> = [];
    if (object(original.properties) && object(projected.properties) && object(value)) {
      for (const [key, child] of Object.entries(original.properties)) {
        const name = publicName(schemaPath, key);
        if (name !== key && Object.hasOwn(value, key) && !Object.hasOwn(projected.properties, key))
          throw new AgentError('model_tool_parameter_collision');
        if (!Object.hasOwn(projected.properties, name) || !Object.hasOwn(value, name)) continue;
        if (name !== key) rules.push({ path: [...path, key], name });
        rules.push(
          ...active(
            child,
            projected.properties[name]!,
            value[name]!,
            [...path, key],
            [...schemaPath, key],
          ),
        );
      }
    }
    for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
      const originals = original[keyword],
        projections = projected[keyword];
      if (!Array.isArray(originals) || !Array.isArray(projections)) continue;
      const selected = projections.flatMap((branch, index) =>
        keyword === 'allOf' || matches(branch, value)
          ? [active(originals[index]!, branch, value, path, schemaPath)]
          : [],
      );
      if (
        keyword === 'anyOf' &&
        selected.length > 1 &&
        selected.some((entry) => JSON.stringify(entry) !== JSON.stringify(selected[0]))
      )
        throw new AgentError('model_tool_parameter_ambiguous');
      rules.push(...selected.flat());
    }
    if (object(projected.if)) {
      const key = matches(projected.if, value) ? 'then' : 'else';
      if (original[key] !== undefined && projected[key] !== undefined)
        rules.push(...active(original[key]!, projected[key]!, value, path, schemaPath));
    }
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const prefix = Array.isArray(projected.prefixItems) && index < projected.prefixItems.length;
        const child = prefix ? (original.prefixItems as Json[])[index] : original.items;
        const projection = prefix ? (projected.prefixItems as Json[])[index] : projected.items;
        if (child !== undefined && projection !== undefined)
          rules.push(
            ...active(
              child,
              projection,
              item,
              [...path, String(index)],
              [...schemaPath, prefix ? String(index) : '*'],
            ),
          );
      }
    }
    return [...new Map(rules.map((rule) => [JSON.stringify(rule.path), rule])).values()];
  }
  return {
    inputSchema,
    parameters,
    validate,
    active: (value: Json) => active(schema, inputSchema, value, []),
  };
}

function rename(value: Json, path: string[], target: string): void {
  if (!path.length) return;
  const [key, ...rest] = path;
  if (key === '*') {
    if (Array.isArray(value)) for (const entry of value) rename(entry, rest, target);
    return;
  }
  if (!object(value) && !Array.isArray(value)) return;
  if (!Object.hasOwn(value, key!)) return;
  const record = value as Record<string, Json>;
  if (rest.length) rename(record[key!]!, rest, target);
  else if (target !== key) {
    if (Object.hasOwn(record, target)) throw new AgentError('model_tool_parameter_collision');
    Object.defineProperty(record, target, {
      value: record[key!],
      enumerable: true,
      writable: true,
      configurable: true,
    });
    delete record[key!];
  }
}
function argumentsProjection(text: string, parameters: Rename, outward: boolean): string {
  if (!parameters?.length) return text;
  const value = JSON.parse(text) as Json;
  const rules = [...parameters].sort((a, b) =>
    outward ? b.path.length - a.path.length : a.path.length - b.path.length,
  );
  for (const rule of rules) {
    const path = [...rule.path];
    const original = path.at(-1)!;
    if (!outward) path[path.length - 1] = rule.name;
    rename(value, path, outward ? rule.name : original);
  }
  return JSON.stringify(value);
}

/** Restore the exact public shape of a recorded call without consulting today's tool registry. */
export function modelToolCall(call: ModelToolCall): ModelToolCall {
  const saved = (call as ToolCall).model;
  if (!saved) return { id: call.id, name: call.name, arguments: call.arguments };
  return {
    id: call.id,
    name: saved.name,
    arguments:
      saved.mcpEnvelope ??
      (saved.error ? call.arguments : argumentsProjection(call.arguments, saved.parameters, true)),
  };
}
export function modelToolMessages(messages: ModelRequest['messages']): ModelRequest['messages'] {
  return messages.map((message) => ({
    ...message,
    ...(message.toolCalls ? { toolCalls: message.toolCalls.map(modelToolCall) } : {}),
  }));
}

/** Diagnose an already rejected call against its selected public schema, never its values. */
export function modelToolArgumentError(
  definition: ToolDefinition,
  call: ToolCall,
  extensionId?: string,
): string | undefined {
  try {
    const schema = definition.model
      ? schemaProjection(definition.model.inputSchema ?? definition.inputSchema, definition.model)
          .inputSchema
      : definition.inputSchema;
    const validate = compileModelSchema(schema);
    const isValid: (input: Json) => boolean = validate;
    const input = JSON.parse(modelToolCall(call).arguments) as Json;
    if (isValid(input)) return;
    const errors = validate.errors;
    if (
      isAgentCreationTaskTool({ extensionId, id: definition.id, version: definition.version }) &&
      object(input) &&
      !Object.hasOwn(input, 'message') &&
      object(input.parameters)
    ) {
      const { parameters, ...topLevel } = input;
      const message = parameters.message;
      // Probe the exact mistake against the schema. Execution keeps the rejected input.
      if (
        typeof message === 'string' &&
        message.trim() &&
        Object.entries(parameters).every(
          ([key, value]) =>
            key === 'message' || (Object.hasOwn(topLevel, key) && topLevel[key] === value),
        ) &&
        isValid({ ...topLevel, message })
      )
        return 'The required message field belongs at the top level. Move it out of parameters and omit the parameters object.';
    }
    // Use only the selected public schema. Instance paths and params can contain arbitrary input.
    return errors
      ?.map(({ keyword, schemaPath, message }) => {
        const error = `${schemaPath}: ${message}`;
        if (keyword !== 'additionalProperties' || !schemaPath.startsWith('#/')) return error;
        const path = schemaPath.slice(2).split('/').slice(0, -1);
        let parent: Json | undefined = schema;
        for (const segment of path) {
          const key = decodeURIComponent(segment).replaceAll('~1', '/').replaceAll('~0', '~');
          if ((!object(parent) && !Array.isArray(parent)) || !Object.hasOwn(parent, key))
            return error;
          parent = (parent as Record<string, Json>)[key];
        }
        if (!object(parent) || parent.patternProperties || !object(parent.properties)) return error;
        const fields = Object.keys(parent.properties);
        if (
          !fields.length ||
          fields.length > 12 ||
          fields.some((field) => !/^[\w-]{1,64}$/.test(field))
        )
          return error;
        return `${error}. Allowed fields at this location: ${fields.join(', ')}.`;
      })
      .join('\n');
  } catch {
    // A diagnostic must never replace the original refusal or make a call executable.
    return;
  }
}

/** One exact selected catalogue. No builtin IDs or authority are inferred from public names. */
export function createModelToolSurface(
  request: ModelRequest,
  definitions: ReadonlyMap<string, ToolDefinition>,
  reserveWebSearch = false,
) {
  const catalogue = new Map<
    string,
    {
      id: string;
      parameters: Rename;
      validate?: ReturnType<Ajv['compile']>;
      active?: (value: Json) => NonNullable<Rename>;
    }
  >();
  const tools: ModelTool[] = [];
  const selection = request.tools
    .map((tool) => {
      const definition = definitions.get(tool.id);
      const presentation =
        definition?.version === tool.definitionVersion ? definition.model : undefined;
      return { tool, presentation, name: presentation?.name ?? tool.id };
    })
    .filter(({ presentation }) => !presentation?.hidden);
  const localSearch = selection.some(
    ({ tool, name }) => tool.id === 'web.search' && name === 'web_search',
  );
  if (reserveWebSearch && localSearch) throw new AgentError('conflicting_search_routes');
  const aliases = new Map<string, string>();
  if (reserveWebSearch || localSearch) {
    // Reserve the provider/builtin literal and every already selected wire name.
    // Sort by original identity so catalogue order cannot change dispatch or replay.
    const declared = new Set(selection.map(({ name }) => name));
    const occupied = new Set(declared);
    const previous = new Map<string, string>();
    const conflicts = new Set(
      selection
        .filter(({ tool, name }) => name === 'web_search' && tool.id !== 'web.search')
        .map(({ tool }) => tool.id),
    );
    for (const message of request.messages) {
      for (const call of message.toolCalls ?? []) {
        const name = modelToolCall(call).name;
        occupied.add(name);
        if (/^web_search_[0-9]+$/.test(name) && call.name !== name) previous.set(call.name, name);
        if (name === 'web_search' && (reserveWebSearch || call.name !== 'web.search'))
          conflicts.add(call.name);
      }
    }
    let suffix = 1;
    for (const id of [...conflicts].sort()) {
      const prior = previous.get(id);
      if (prior && !declared.has(prior)) {
        aliases.set(id, prior);
        declared.add(prior);
        continue;
      }
      let alias = `web_search_${suffix++}`;
      while (occupied.has(alias)) alias = `web_search_${suffix++}`;
      occupied.add(alias);
      aliases.set(id, alias);
    }
  }
  function messages(history: ModelRequest['messages']): ModelRequest['messages'] {
    if (!aliases.size) return modelToolMessages(history);
    return history.map((message) => ({
      ...message,
      ...(message.toolCalls
        ? {
            toolCalls: message.toolCalls.map((call) => {
              const projected = modelToolCall(call);
              return aliases.has(call.name)
                ? { ...projected, name: aliases.get(call.name)! }
                : projected;
            }),
          }
        : {}),
    }));
  }
  let changed = request.messages.some((message) =>
    message.toolCalls?.some((call) => (call as ToolCall).model !== undefined),
  );
  changed ||= aliases.size > 0 || selection.length !== request.tools.length;
  for (const { tool, presentation, name: declaredName } of selection) {
    changed ||= presentation !== undefined;
    const name = aliases.get(tool.id) ?? declaredName;
    if (presentation && !/^[a-z][a-z0-9_]{0,63}$/.test(name))
      throw new AgentError('model_tool_name_invalid');
    if (catalogue.has(name)) throw new AgentError('model_tool_name_collision');
    const projected = presentation
      ? schemaProjection(presentation.inputSchema ?? tool.inputSchema, presentation)
      : {
          inputSchema: tool.inputSchema,
          parameters: [],
        };
    catalogue.set(name, {
      id: tool.id,
      parameters: projected.parameters,
      ...('validate' in projected
        ? { validate: projected.validate, active: projected.active }
        : {}),
    });
    tools.push({ ...tool, id: name, inputSchema: projected.inputSchema });
  }
  return {
    changed,
    declarations: request.tools,
    bindingIds: tools.map((tool) => catalogue.get(tool.id)!.id),
    tools,
    messages,
    request: { ...request, tools, messages: messages(request.messages) },
    decode(call: ModelToolCall): ToolCall {
      const entry = catalogue.get(call.name);
      if (!entry)
        return {
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          model: { name: call.name, error: 'tool_not_available' },
        };
      const model: NonNullable<ToolCall['model']> = {
        name: call.name,
      };
      try {
        const value = entry.validate ? (JSON.parse(call.arguments) as Json) : undefined;
        if (entry.validate && !entry.validate(value)) model.error = 'invalid_tool_arguments';
        const parameters = model.error ? undefined : (entry.active?.(value!) ?? entry.parameters);
        if (parameters?.length) model.parameters = parameters;
        return {
          id: call.id,
          name: entry.id,
          arguments: model.error
            ? call.arguments
            : argumentsProjection(call.arguments, parameters, false),
          ...(changed ? { model } : {}),
        };
      } catch {
        return {
          id: call.id,
          name: entry.id,
          arguments: call.arguments,
          model: { name: call.name, error: 'invalid_tool_arguments' },
        };
      }
    },
  };
}

type Surface = ReturnType<typeof createModelToolSurface>;
type FrozenTools = {
  originals: ReadonlyMap<string, ModelTool>;
  owners: ReadonlyMap<string, string>;
  advertised: ReadonlyMap<string, ModelTool>;
};

function sameContract(first: ModelTool, current: ModelTool, guidanceOnly: boolean) {
  const saved = guidanceOnly ? { ...first, description: current.description } : first;
  return canonicalJson(saved as unknown as Json) === canonicalJson(current as unknown as Json);
}

/** Only the registered Shell pair permits a guidance change. Its saved internal
 * and public declarations must agree before either is compared to today's tools. */
function shellGuidance(
  id: string,
  owner: string,
  original: ModelTool,
  advertised: ModelTool | undefined,
) {
  return (
    id === 'shell.execute' &&
    owner === 'builtin.shell' &&
    advertised?.id === 'exec_command' &&
    advertised.definitionVersion === original.definitionVersion &&
    advertised.description === original.description
  );
}

// Sessions frozen with the short-lived v1 reply flag can still send ordinary
// mail. Match both exact former declarations before projecting today's surface.
function previousMessageMatches(saved: ModelTool, current: ModelTool, field: string) {
  const properties = current.inputSchema.properties;
  if (!object(properties)) return false;
  return sameContract(
    saved,
    {
      ...current,
      description:
        'Queue a factual update, handoff, or blocking question. A child can provide just message to reach its direct parent. A main agent specifies the direct child as target. Ordinary messages do not start a new turn. Queueing does not confirm receipt. Use follow_up_agent to assign work, not to relay information. A child’s final reply delivers its completed work separately.',
      inputSchema: {
        ...current.inputSchema,
        properties: {
          ...properties,
          [field]: {
            type: 'boolean',
            description:
              'For a child blocked on a decision from its direct parent only. Request a reply even if the parent turn is idle. Omit for status updates.',
          },
        },
      },
    },
    false,
  );
}

/** A projection can display a frozen declaration even when no live binding
 * authorizes its use. Budget, discovery and decoding use this same lookup. */
export function currentToolBindings(live: Surface, bindings: ScopedBindings, frozen?: FrozenTools) {
  const owners = new Map<string, string>();
  for (const extension of bindings.extensions)
    for (const tool of extension.tools ?? []) {
      if (tool.version === bindings.tools.get(tool.id)?.version) owners.set(tool.id, extension.id);
    }
  const publicTools = new Map(live.bindingIds.map((id, i) => [id, live.tools[i]!]));
  const available = new Set<string>();
  const updates = new Map<string, ModelTool>();
  for (const declaration of live.declarations) {
    const { id } = declaration;
    const owner = owners.get(id);
    const active = bindings.tools.get(id);
    if (!owner || !active || active.version !== declaration.definitionVersion) continue;
    if (
      active.inputSchema !== declaration.inputSchema &&
      canonicalJson(active.inputSchema as Json) !== canonicalJson(declaration.inputSchema as Json)
    )
      continue;
    if (frozen && owner !== 'builtin.planning') {
      const original = frozen.originals.get(id);
      if (!original || frozen.owners.get(id) !== owner) continue;
      const advertised = frozen.advertised.get(id);
      const guidanceOnly = shellGuidance(id, owner, original, advertised);
      if (owner === 'builtin.shell' && id === 'shell.execute' && !guidanceOnly) continue;
      const current = publicTools.get(id);
      if (!sameContract(original, declaration, guidanceOnly)) {
        if (
          id !== 'task.message' ||
          owner !== 'builtin.task' ||
          active.version !== '1' ||
          current?.id !== 'send_agent_message' ||
          !advertised ||
          !previousMessageMatches(original, declaration, 'needsReply') ||
          !previousMessageMatches(advertised, current, 'needs_reply')
        )
          continue;
        updates.set(id, current);
      } else if (advertised && (!current || !sameContract(advertised, current, guidanceOnly)))
        continue;
    }
    available.add(id);
  }
  return { owners, available, updates };
}
