const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Validate the small replay descriptor before using persisted data to project model history. */
export function isToolCallModel(value: unknown): boolean {
  if (
    !object(value) ||
    typeof value.name !== 'string' ||
    Object.keys(value).some(
      (key) => !['name', 'parameters', 'error', 'mcpEnvelope'].includes(key),
    ) ||
    (value.mcpEnvelope !== undefined &&
      (typeof value.mcpEnvelope !== 'string' ||
        !['search_mcp', 'call_mcp', 'search_tools', 'call_tool'].includes(value.name) ||
        value.error !== undefined ||
        value.parameters !== undefined)) ||
    (value.error !== undefined &&
      !['invalid_tool_arguments', 'tool_not_available'].includes(String(value.error)) &&
      !(
        value.name === 'search_tools' &&
        ['source_not_found', 'ambiguous_source'].includes(String(value.error))
      ))
  )
    return false;
  return (
    value.parameters === undefined ||
    (Array.isArray(value.parameters) &&
      value.parameters.every(
        (rule) =>
          object(rule) &&
          Object.keys(rule).every((key) => ['path', 'name'].includes(key)) &&
          typeof rule.name === 'string' &&
          Array.isArray(rule.path) &&
          rule.path.length > 0 &&
          rule.path.every((part) => typeof part === 'string'),
      ))
  );
}
