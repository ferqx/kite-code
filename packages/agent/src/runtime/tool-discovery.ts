import type { ModelTool } from '@kite-ai/ai';
import type { Json } from '../storage/types';

export interface DiscoveryCatalogue {
  local: { tool: ModelTool; source: 'builtin' | 'plugin'; available: boolean; deferred: boolean }[];
  plugins: Set<string>;
  toolSearchAvailable?: boolean;
  loaded?: ReadonlyMap<string, boolean>;
  loadedDescriptions?: ReadonlyMap<string, string>;
}
// Keep a whole result page in either pool. Only names and remote/local membership
// participate; no executable definitions are taken from historical receipts.
export function evictedTools(loaded: ReadonlyMap<string, boolean>, page: ReadonlySet<string>) {
  const removed: string[] = [];
  for (const remote of [false, true]) {
    const pool = [...loaded].filter(([, isRemote]) => isRemote === remote);
    let excess = pool.length - 20;
    for (const [name] of pool) {
      if (excess <= 0) break;
      if (!page.has(name)) {
        removed.push(name);
        excess--;
      }
    }
  }
  return removed;
}

export interface ToolFilter {
  source?: 'builtin' | 'plugin' | 'mcp';
  name?: string;
  query?: string;
  limit?: number;
  cursor?: string;
  serverId?: string;
}
export interface Candidate {
  modelName: string;
  remoteName?: string;
  serverName?: string;
  serverId?: string;
  source?: string;
  available?: boolean;
  description: string;
  inputSchema: Json;
  definitionId: string;
  definitionVersion: string;
}

// Only defer groups with an explicit discovery route. Keep core and role-specific tools direct.
export function deferred(owner: string, name: string) {
  return (
    owner.startsWith('plugin.') ||
    (owner.startsWith('builtin.') && ['git_worktree', 'generate_image', 'visualize'].includes(name))
  );
}

function terms(text: string) {
  const tokens =
    text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.flatMap((token) => {
    if (/^[a-z]{3,}ies$/.test(token)) return [token.slice(0, -3) + 'y'];
    if (!/^\p{Script=Han}{3,}$/u.test(token)) return [token];
    return Array.from(token.slice(1), (_, i) => token.slice(i, i + 2));
  });
}

export function localCandidates(
  catalogue: DiscoveryCatalogue | undefined,
  filter: ToolFilter,
): Candidate[] {
  if (!catalogue || filter.serverId || filter.source === 'mcp') return [];
  return catalogue.local.flatMap(({ tool, source, available }) =>
    filter.source && filter.source !== source
      ? []
      : [
          {
            source,
            available,
            modelName: tool.id,
            definitionId: tool.id,
            definitionVersion: tool.definitionVersion,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema as Json,
          },
        ],
  );
}

// BM25 over the current step only. Exact names take priority over prose matches.
export function rankTools(rows: Candidate[], filter: ToolFilter) {
  const candidates = filter.name
    ? rows.filter((row) => row.modelName === filter.name || row.remoteName === filter.name)
    : rows;
  if (!filter.query || !candidates.length) return candidates;
  const query = filter.query.trim().toLowerCase();
  const exactNames = candidates.filter((row) =>
    [row.modelName, row.remoteName].some((name) => name?.toLowerCase() === query),
  );
  if (exactNames.length) return exactNames;
  const tokens = new Set(query.split(/\s+/));
  const explicit = candidates.filter((row) =>
    [row.modelName, row.remoteName].some(
      (name) => name?.includes('_') && tokens.has(name.toLowerCase()),
    ),
  );
  if (explicit.length === 1) return explicit;
  // A read-only qualifier is not a request for the read operation, and
  // matching "only" in a write tool's restrictions would skew the ranking.
  const intent = query.replace(/\bread[- ]only\b/g, ' ').trim();
  const words = new Set(terms(intent || query));
  const frequencies = new Map<string, number>();
  let total = 0;
  const docs = (explicit.length ? explicit : candidates).map((row) => {
    const names = [row.modelName, row.remoteName, row.serverName].filter((n): n is string => !!n);
    const schema = row.inputSchema;
    const props =
      schema && typeof schema === 'object' && !Array.isArray(schema) ? schema.properties : null;
    const fields = props && typeof props === 'object' ? Object.keys(props) : [];
    const title = terms(names.join(' '));
    const alias =
      row.definitionId.toLowerCase().includes(query) ||
      names.some((name) => name.toLowerCase().includes(query));
    const body = terms(
      row.description.replace(/^External MCP tool: /, '') + ' ' + fields.join(' '),
    );
    const counts = new Map<string, number>();
    for (const token of [...title, ...title, ...title, ...body]) {
      if (words.has(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    if (alias && !counts.size) counts.set(query, 1);
    for (const word of counts.keys()) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    const length = title.length + body.length;
    total += length;
    return {
      row,
      length,
      counts,
      exact:
        names.some((n) => n.toLowerCase() === query) ||
        (!!explicit.length && !!row.serverName && tokens.has(row.serverName.toLowerCase())),
    };
  });
  const average = total / docs.length || 1;
  const ranked = docs
    .map(({ row, length, counts, exact }) => {
      let score = 0;
      for (const [term, count] of counts) {
        const df = frequencies.get(term)!;
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
        score += (idf * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * length) / average));
      }
      return { row, score, exact, matches: counts.size };
    })
    .filter((hit) => hit.score > 0 || hit.exact)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
  const best = ranked[0];
  if (!best) return [];
  // Retain explicit service matches and avoid loading unrelated tools on one shared word.
  return ranked
    .filter(
      (hit) =>
        hit.exact || (hit.score >= best.score * 0.2 && (best.matches < 3 || hit.matches > 1)),
    )
    .map((hit) => hit.row);
}

// Closed diagnostics for pre-dispatch errors, without copying untrusted argument values.
export function searchArgumentError(input: Json) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return 'Expected a search object.';
  if (input.type === 'resource' || input.type === 'prompt')
    return 'For resource or prompt search, use type, connection_ref and optional query. If not connected, use type, server_id and optional query instead. Do not combine connection_ref with server_id, server_name, source or name.';
  if (input.server_id !== undefined && input.server_name !== undefined)
    return 'Use either server_name or server_id, never both.';
  if (
    input.query !== undefined &&
    (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 256)
  )
    return 'query must contain 1 to 256 nonblank characters.';
  if (input.type === 'source' && input.source === 'builtin')
    return 'type source lists MCP servers. Use type tool with source builtin to search built-in tools.';
  if (
    input.source === 'builtin' &&
    (input.server_name !== undefined || input.server_id !== undefined)
  )
    return 'Remove the server selector for builtin tools or use source mcp or plugin.';
  const max = input.type === 'source' || input.type === 'skill' ? 100 : 20;
  if (
    input.limit !== undefined &&
    (typeof input.limit !== 'number' ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > max)
  )
    return `limit must be an integer between 1 and ${max}.`;
  if (input.type === 'skill')
    return 'Skill guides accept only query, limit and a skill cursor. For functions, service selectors or tools_ cursors use type=tool.';
  if (input.server_name !== undefined)
    return 'To find tools from a known service, use type="tool" with its exact server_name. To list services, use type="source" with an optional query. For duplicate names, select the exact server_id from that list.';
  return 'Provide query, name, source or a server selector for tools. Check the parameters allowed for the selected type.';
}
