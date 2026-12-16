import { createHash } from 'node:crypto';
import type { ToolDefinition } from '@kite-ai/agent/extensions';

interface Entry {
  id: string;
  name: string;
  description: string;
  source: 'plugin' | 'project' | 'user';
  version: string;
  directory?: string;
  requiredCapabilities?: readonly string[];
}

export function skillSearch(
  catalogue: () => Promise<readonly Entry[]>,
  unavailable: (id: string) => Promise<unknown>,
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
      const matches = (await catalogue())
        .filter(({ id, name, description }) => {
          const text = [id, name, description].join(' ').toLowerCase();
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
        const { id, name, description, source, directory, requiredCapabilities } = matches[index]!;
        if (await unavailable(id)) continue;
        if (items.length === limit) {
          nextCursor = key + '.' + index;
          break;
        }
        items.push({
          skill_id: id,
          name,
          description,
          source,
          directory,
          required_capabilities: requiredCapabilities,
        });
      }
      return { outcome: 'succeeded', content: JSON.stringify({ items, next_cursor: nextCursor }) };
    },
  };
}
