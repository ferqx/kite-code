import type { Json } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const proxy = /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/;

// Match exact scalar values only. Never include prior result bodies or their field names.
function visit(value: unknown, accept: (value: string | number, path: string) => void) {
  let remaining = 2048;
  function walk(item: unknown, path: string, depth: number) {
    if (--remaining < 0 || depth > 8) return;
    if (typeof item === 'string' || (typeof item === 'number' && Number.isSafeInteger(item))) {
      accept(item, path);
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        if (remaining <= 0) break;
        walk(child, path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), depth + 1);
      }
    }
  }
  walk(value, '', 0);
}

export function mcpArgumentMatches(
  db: SqliteOperations,
  target: Row,
  model: Row,
  sources: string,
): Json[] {
  const server = proxy.exec(String(target.adapter_id))?.[1];
  if (!server || target.kind !== 'tool') return [];
  if (typeof target.intent_json !== 'string' || target.intent_json.length > 128 * 1024) return [];
  const pending = new Map<string | number, string>();
  visit(JSON.parse(String(target.intent_json)), (value, path) => {
    if (
      pending.size < 32 &&
      path.length <= 128 &&
      String(value).length >= 4 &&
      String(value).length <= 512 &&
      !/\s/.test(String(value))
    )
      pending.set(value, path);
  });
  if (!pending.size) return [];
  const matches: Json[] = [];
  // Only selected, completed effects from this exact task and service, before the issuing model.
  const rows = db.rows(
    `SELECT e.id,e.adapter_id,json_extract(e.result_json,'$.content') AS body
    FROM execution e WHERE e.id IN (SELECT value FROM json_each(?) WHERE type='text')
    AND e.origin_store_id=? AND e.session_id=? AND e.run_id=? AND e.root_work_command_id=?
    AND e.root_work_seq=? AND e.origin_command_id=? AND e.completed_cursor<?
    AND e.kind='tool' AND e.state='succeeded' AND e.dispatched=1 AND e.cancel_requested=0
    AND e.adapter_id GLOB ? AND length(CAST(e.result_json AS BLOB))<=131072
    AND json_extract(e.result_json,'$.outcome')='succeeded'
    ORDER BY e.completed_cursor DESC,e.id LIMIT 8`,
    sources,
    model.origin_store_id!,
    model.session_id!,
    model.run_id!,
    model.root_work_command_id!,
    model.root_work_seq!,
    model.origin_command_id!,
    model.completed_cursor!,
    `mcp.${server}.*`,
  );
  for (const row of rows) {
    if (typeof row.body !== 'string' || proxy.exec(String(row.adapter_id))?.[1] !== server)
      continue;
    const collect = (value: string | number) => {
      const argumentPath = pending.get(value);
      if (argumentPath === undefined || matches.length >= 8) return;
      pending.delete(value);
      matches.push({ argumentPath, sourceExecutionId: String(row.id), trustedAsAuthority: false });
    };
    try {
      const result = JSON.parse(row.body.slice(row.body.lastIndexOf('\n') + 1));
      const blocks = Array.isArray(result) ? result : result?.content;
      if (!Array.isArray(blocks) || result.isError) continue;
      visit(result.structuredContent, collect);
      for (const block of blocks.slice(0, 64)) {
        if (block?.type !== 'text' || typeof block.text !== 'string') continue;
        const text = block.text.trim();
        if (text.startsWith('{') || text.startsWith('[')) {
          try {
            visit(JSON.parse(text), collect);
          } catch {
            /* Free prose is not a structured reference. */
          }
        } else collect(text);
      }
    } catch {
      /* An unreadable receipt provides no evidence. */
    }
    if (!pending.size || matches.length >= 8) break;
  }
  return matches;
}
