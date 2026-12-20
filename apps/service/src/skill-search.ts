import { createHash } from 'node:crypto';
import type { ToolDefinition } from '@kite-ai/agent/extensions';
import { UnconfirmedSkillRead } from '@kite-ai/agent/mcp';

interface Entry {
  id: string;
  name: string;
  description: string;
  source: 'plugin' | 'project' | 'user' | 'mcp';
  server?: string;
  dynamic?: boolean;
  version: string;
  directory?: string;
  requiredCapabilities?: readonly string[];
}

export function skillSearch(
  catalogue: () => Promise<readonly Entry[]>,
  unavailable: (id: string) => Promise<unknown>,
  remote?: import('./mcp-skills').McpSkills,
): ToolDefinition {
  return {
    id: 'skills.search',
    version: '1',
    model: { name: 'search_skills', snakeCase: true },
    description:
      'Find available project, personal and plugin Skills by ID, name or description. Omit query to browse. Use next_cursor with the same query for another page. Pass an exact returned skill_id to load_skill for instructions. Built-in Skills are listed separately.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 256 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string', maxLength: 80, minLength: 1 },
      },
    },
    async execute(input, context) {
      const {
        query = '',
        limit = 20,
        cursor,
      } = input as { query?: string; limit?: number; cursor?: string };
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const local = await catalogue();
      let shared: Awaited<ReturnType<NonNullable<typeof remote>['list']>> | undefined;
      try {
        shared = await remote?.list(context);
      } catch (error) {
        if (error instanceof UnconfirmedSkillRead) return error.result;
        if (context.signal.aborted)
          return { outcome: 'cancelled', content: 'cancelled_skill_search' };
        throw error;
      }
      const matches: Entry[] = [
        ...local,
        ...(shared?.entries ?? []).filter((item) => !local.some((entry) => entry.id === item.id)),
      ]
        .filter(({ id, name, description, server }) => {
          const text = [id, name, description, server].join(' ').toLowerCase();
          return words.every((word) => text.includes(word));
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      const key = createHash('sha256')
        .update(JSON.stringify([words, matches.map(({ id, version }) => [id, version])]))
        .digest('hex');
      let offset = 0;
      if (cursor !== undefined) {
        offset = Number(cursor.split('.')[1]);
        if (
          cursor !== key + '.' + offset ||
          !Number.isSafeInteger(offset) ||
          offset < 1 ||
          offset >= matches.length
        )
          return { outcome: 'failed', content: 'skill_search_cursor_invalid' };
      }
      const items = [];
      let nextCursor: string | null = null;
      for (let index = offset; index < matches.length; index++) {
        if (context.signal.aborted)
          return { outcome: 'cancelled', content: 'cancelled_skill_search' };
        const { id, name, description, source, server, dynamic, directory, requiredCapabilities } =
          matches[index]!;
        if (await unavailable(id)) continue;
        if (items.length === limit) {
          nextCursor = key + '.' + index;
          break;
        }
        items.push({
          skill_id: id,
          server,
          dynamic,
          name,
          description,
          source,
          directory,
          required_capabilities: requiredCapabilities,
        });
      }
      if (context.signal.aborted)
        return { outcome: 'cancelled', content: 'cancelled_skill_search' };
      if (
        shared &&
        !shared.publish(items.filter((item) => item.source === 'mcp').map((item) => item.skill_id))
      )
        return { outcome: 'failed', content: 'mcp_skill_listing_changed' };
      const guide = context.mcpSearch?.type === 'skill';
      return {
        outcome: 'succeeded',
        content: JSON.stringify({
          ...(guide ? { source: 'skill_guides', query } : {}),
          items,
          next_cursor: nextCursor,
          ...(shared?.unavailable.length
            ? { complete: false, unavailable_servers: shared.unavailable }
            : {}),
          ...(guide
            ? {
                deferred_builtin_functions: context.discovery?.local
                  .filter((t) => t.source === 'builtin' && t.deferred && !t.available)
                  .map((t) => t.tool.id),
                next_step:
                  (items.length
                    ? 'Use load_skill with a returned skill_id to read instructions.'
                    : 'No matching SKILL.md guide. This says nothing about function availability.') +
                  ' For an action, use search_tools again with type=tool, not skill. Deferred built-ins need a lookup by name before use. For apps use server_name. Omit the previous cursor and limit (tool limit is 1–20).',
              }
            : {}),
        }),
      };
    },
  };
}
