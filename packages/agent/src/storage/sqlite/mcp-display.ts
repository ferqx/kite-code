import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { mcpToolTitle } from '../../mcp/tool-title';
import type { SessionStateExecution } from '../types';

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const unique = (rows: unknown, key: string, value: string) => {
  if (!Array.isArray(rows)) return;
  const matches = rows.map(record).filter((row) => row?.[key] === value);
  return matches.length === 1 ? matches[0] : undefined;
};

// Preserve the bounded adapter label even when large inputs/results are deferred.
export const mcpLabelSql = `CASE WHEN kind='tool' AND adapter_id LIKE 'mcp.%'
  AND json_valid(decision_source_json) AND length(CAST(decision_source_json -> '$.mcpLabel' AS BLOB)) <= 4096
  THEN decision_source_json -> '$.mcpLabel' END AS mcp_label`;

/** Only project names for the exact proxy in this observation. No current registry lookup. */
export function projectMcpDisplay(
  executions: SessionStateExecution[],
  runs: readonly {
    id: string;
    sessionId: string;
    originStoreId: string;
    configuration?: unknown;
  }[],
  boundLabels: ReadonlyMap<string, string>,
) {
  const byId = new Map(runs.map((run) => [run.id, run]));
  for (const execution of executions) {
    if (execution.kind !== 'tool' || !execution.runId) continue;
    const proxy = /^mcp\.([A-Za-z0-9_-]{1,128})\.([a-f0-9]{32})$/.exec(execution.definitionId);
    const run = byId.get(execution.runId);
    if (
      !proxy ||
      !run ||
      run.sessionId !== execution.sessionId ||
      run.originStoreId !== execution.originStoreId
    )
      continue;
    const snapshot = record(record(run.configuration)?.snapshot);
    if (!snapshot) continue;
    const role = ['roleId', 'roleVersion', 'roleModelId', 'roleToolIds'].some(
      (key) => key in snapshot,
    );
    if (
      role &&
      (!snapshot.roleId ||
        typeof snapshot.roleId !== 'string' ||
        !snapshot.roleVersion ||
        typeof snapshot.roleVersion !== 'string' ||
        (snapshot.roleModelId !== null && typeof snapshot.roleModelId !== 'string') ||
        (snapshot.roleToolIds !== null &&
          (!Array.isArray(snapshot.roleToolIds) ||
            snapshot.roleToolIds.some((id) => typeof id !== 'string'))) ||
        Object.keys(snapshot).some(
          (key) =>
            ![
              'roleId',
              'roleVersion',
              'roleModelId',
              'roleToolIds',
              'configuration',
              'skillSelection',
            ].includes(key),
        ))
    )
      continue;
    const mcp = record((role ? record(snapshot.configuration) : snapshot)?.mcp);
    const id = proxy[1]!;
    const labels = unique(mcp?.toolLabels, 'serverId', id);
    const raw = boundLabels.get(execution.id);
    const bound = raw ? record(JSON.parse(raw)) : undefined;
    const digest = bound?.configDigest ?? labels?.configDigest;
    if (
      typeof digest !== 'string' ||
      !digest ||
      unique(mcp?.servers, 'id', id)?.configDigest !== digest
    )
      continue;
    const sources = record(mcp?.sources);
    const selected = record(sources?.selection)?.serverIds;
    const source = unique(sources?.servers, 'id', id);
    const server = source?.name;
    if (
      sources?.version !== 1 ||
      !Array.isArray(selected) ||
      selected.filter((x) => x === id).length !== 1 ||
      source?.configDigest !== digest ||
      typeof server !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(server) ||
      /^(invalid|mcp)-[a-f0-9]{64}$/.test(server)
    )
      continue;
    if (bound && bound.version !== execution.definitionVersion) continue;
    const tool = bound ?? unique(labels?.tools, 'version', execution.definitionVersion);
    const name = tool?.name;
    if (
      typeof name !== 'string' ||
      createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32) !== proxy[2]
    )
      continue;
    const chars = [
      ...stripVTControlCharacters(name)
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim(),
    ];
    if (!chars.length) continue;
    execution.mcpDisplay = {
      server,
      tool:
        mcpToolTitle({ title: tool?.title }) ??
        chars.slice(0, 256).join('') + (chars.length > 256 ? '…' : ''),
      ...(labels?.configDigest === digest && labels.appId === 'kite-apps:' + server
        ? { appId: labels.appId }
        : {}),
    };
  }
}
