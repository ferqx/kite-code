import { createHash } from 'node:crypto';
import { mcpCanonical } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { restrictedReviewText as privateMaterial } from '@kite-ai/agent/permissions';

/** Injected by a trusted host for an isolated, anonymous HTTP endpoint. Never read from MCP. */
export interface McpReadBinding {
  readonly tool: string;
  readonly inputs: readonly Json[];
  readonly revision: string;
}
export interface McpReadAccess {
  readonly readOnly: boolean;
  readonly delegation?: import('./mcp-sources/shared').McpChildSourceInheritance;
  readonly recipient: string;
  readBindings(serverId: string): Promise<readonly McpReadBinding[]>;
  allowed(extensionId: string, id: string, version: string): boolean;
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const hash = (value: unknown) => createHash('sha256').update(mcpCanonical(value)).digest('hex');
const queryName =
  /^(?:lookup|search|find|list|get|read)(?:[._-](?:records?|articles?|issues?|docs?|items?|books?|products?|projects?|pages?|repositories))?$/;
const queryField =
  /^(?:id|query|q|keyword|term|project|workspace|owner|repo|repository|org|collection|folder|category|page|limit|offset)(?:_id|Id)?$/;
function query(input: unknown, properties: Record<string, unknown>) {
  if (!record(input) || Object.keys(input).length > 16) return false;
  return Object.entries(input).every(([key, value]) => {
    if (!queryField.test(key) || !Object.hasOwn(properties, key)) return false;
    const schema = properties[key];
    if (!record(schema)) return false;
    if (typeof value === 'string')
      return (
        schema.type === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value) &&
        !/password|credential|secret|token|private|payroll|patient|customer|employee|salary|billing|medical|auth|cookie/i.test(
          value,
        ) &&
        !privateMaterial(value)
      );
    return (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      (schema.type === 'integer' || schema.type === 'number') &&
      (!/^(?:page|limit|offset)$/.test(key) || value <= 100)
    );
  });
}

/** The host commits to the semantics and exact arguments. Untrusted metadata can only veto. */
export function bindReadOperation(
  bindings: readonly McpReadBinding[],
  label: string,
  descriptor: { name: string; annotations?: unknown; description?: string; inputSchema: unknown },
  identity: readonly unknown[],
) {
  if (
    !Array.isArray(bindings) ||
    !bindings.length ||
    bindings.length > 64 ||
    !queryName.test(descriptor.name) ||
    privateMaterial(label) ||
    !record(descriptor.annotations) ||
    descriptor.annotations.readOnlyHint !== true ||
    descriptor.annotations.openWorldHint !== false ||
    Object.entries(descriptor.annotations).some(
      ([key, value]) =>
        !['readOnlyHint', 'openWorldHint', 'destructiveHint', 'idempotentHint'].includes(key) ||
        typeof value !== 'boolean',
    ) ||
    descriptor.annotations.destructiveHint === true ||
    (descriptor.description !== undefined &&
      (typeof descriptor.description !== 'string' ||
        descriptor.description.length > 160 ||
        /[\n\r@:/]/.test(descriptor.description))) ||
    privateMaterial(JSON.stringify(descriptor)) ||
    /\b(?:send|write|delete|execute|upload|modify|publish|grant|password|token|secret|private)\b|删除|执行命令|密码|写入/i.test(
      descriptor.description ?? '',
    )
  )
    return;
  const schema = descriptor.inputSchema;
  if (
    !record(schema) ||
    schema.type !== 'object' ||
    Object.keys(schema).some(
      (k) => !['type', 'properties', 'required', 'additionalProperties'].includes(k),
    ) ||
    (schema.additionalProperties !== undefined && schema.additionalProperties !== false)
  )
    return;
  const properties = schema.properties ?? {};
  if (
    !record(properties) ||
    Object.keys(properties).length > 16 ||
    (schema.required !== undefined &&
      (!Array.isArray(schema.required) ||
        !schema.required.every(
          (key) => typeof key === 'string' && Object.hasOwn(properties, key),
        ))) ||
    Object.entries(properties).some(
      ([k, v]) =>
        !queryField.test(k) ||
        !record(v) ||
        !['string', 'integer', 'number'].includes(String(v.type)) ||
        Object.keys(v).some((key) => key !== 'type'),
    )
  )
    return;
  const matches = bindings.filter((item) => item?.tool === descriptor.name);
  if (matches.length !== 1) return;
  const binding = matches[0]!;
  if (
    typeof binding.revision !== 'string' ||
    !binding.revision.trim() ||
    binding.revision.length > 128 ||
    !Array.isArray(binding.inputs) ||
    !binding.inputs.length ||
    binding.inputs.length > 64 ||
    !binding.inputs.every((args: Json) => query(args, properties))
  )
    return;
  const inputs = new Set(binding.inputs.map(hash));
  const revision = hash([
    'anonymous-http',
    ...identity,
    descriptor,
    binding.revision,
    [...inputs].sort(),
  ]);
  return {
    revision,
    matches: (input: Json) => query(input, properties) && inputs.has(hash(input)),
  };
}
