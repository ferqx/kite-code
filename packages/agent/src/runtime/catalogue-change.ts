import { canonicalJson } from '../json';
import type { Json } from '../storage/types';
import type { readRunCapabilities } from './run-binding';

export type CapabilityFacts = NonNullable<Awaited<ReturnType<typeof readRunCapabilities>>>['facts'];

const record = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

function catalogue(facts: CapabilityFacts) {
  const snapshot = record(facts.snapshot);
  const data = record(snapshot?.catalogue);
  if (!snapshot || !data || !Array.isArray(data.selected) || !Array.isArray(data.cached)) return;
  const sources = new Map<string, string>();
  for (const value of data.selected) {
    const item = record(value);
    if (
      typeof item?.id !== 'string' ||
      typeof item.configDigest !== 'string' ||
      sources.has(item.id)
    )
      return;
    sources.set(item.id, item.configDigest);
  }
  const entries = new Map<string, Json>();
  for (const value of data.cached) {
    const item = record(value);
    if (
      typeof item?.serverId !== 'string' ||
      entries.has(item.serverId) ||
      !sources.has(item.serverId) ||
      sources.get(item.serverId) !== item.configDigest ||
      !(
        typeof item.connectionExecutionId === 'string' ||
        typeof item.profileConnectionId === 'string'
      )
    )
      return;
    entries.set(item.serverId, value);
  }
  const { cached: _cached, ...binding } = data;
  return { sources, entries, stable: { ...snapshot, catalogue: binding } };
}

// Compare the original Step facts only on a cache miss. Remove exactly the
// publications that changed, never a selected source, a call's own binding,
// or any other host capability. Dispatch still validates policy and context.
export function independentCatalogueChange(
  before: CapabilityFacts,
  after: CapabilityFacts,
  toolId: string,
  input: Json,
) {
  const original = catalogue(before);
  const current = catalogue(after);
  if (!original || !current || canonicalJson(original.stable) !== canonicalJson(current.stable))
    return false;
  const changed = new Set<string>();
  for (const [id] of original.sources)
    if (
      canonicalJson(original.entries.get(id) ?? null) !==
      canonicalJson(current.entries.get(id) ?? null)
    )
      changed.add(id);
  if (!changed.size) return false;
  const owner = before.tools.find((tool) => tool.id === toolId)?.extensionId;
  if (!owner) return false;
  const target = record(input)?.serverId;
  if (
    owner === 'builtin.mcp' &&
    (typeof target !== 'string' || !original.sources.has(target) || changed.has(target))
  )
    return false;
  if (owner === 'builtin.mcp.discovery' && typeof target === 'string' && changed.has(target))
    return false;
  const omitted = new Set([...changed].map((id) => 'builtin.mcp.remote.' + id));
  if (omitted.has(owner)) return false;
  function remaining(facts: CapabilityFacts) {
    const removed = new Set(facts.tools.filter((t) => omitted.has(t.extensionId)).map((t) => t.id));
    return {
      extensions: facts.extensions.filter((e) => !omitted.has(e.id)),
      tools: facts.tools.filter((t) => !removed.has(t.id)),
      toolBehaviors: facts.toolBehaviors.filter(
        ({ capability }) => capability.kind !== 'tool' || !removed.has(capability.definitionId),
      ),
      jobs: facts.jobs,
    };
  }
  return canonicalJson(remaining(before)) === canonicalJson(remaining(after));
}
