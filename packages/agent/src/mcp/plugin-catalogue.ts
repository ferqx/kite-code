import { createHash } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { McpAdapterError } from './errors';

export type PluginCatalogueQuery =
  | { operation: 'tools'; snapshot?: string; start?: number }
  | { operation: 'skills'; snapshot: string }
  | { operation: 'skill'; snapshot: string; skillId: string };

export type PluginCatalogueResult =
  | {
      kind: 'tools';
      snapshot: string | null;
      protocol?: string;
      supportsSkills: boolean;
      total: number;
      tools: { name: string; description?: string; access: 'read' | 'write' | 'unknown' }[];
      next: number | null;
    }
  | {
      kind: 'skills';
      snapshot: string;
      skills: { id: string; name: string; description: string; dynamic: boolean }[];
      invalid: number;
    }
  | { kind: 'skill'; snapshot: string; skillId: string; body: string; verified: boolean };

export type PluginCatalogueScope = {
  expectedStoreId: string;
  workspaceId: string;
  sessionId: string;
  pluginId: string;
  serverId: string;
  query: PluginCatalogueQuery;
};

export function missingPluginCatalogue(): PluginCatalogueResult {
  return { kind: 'tools', snapshot: null, supportsSkills: false, total: 0, tools: [], next: null };
}

function digest(value: unknown) {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.keys(item)
                .sort()
                .map((key) => [key, item[key]]),
            )
          : item,
      ),
    )
    .digest('hex');
}
const unavailable = (): never => {
  throw new McpAdapterError('mcp_plugin_catalogue_unavailable');
};

// Capabilities for a single live adapter. The model never receives these
// previews. A renderer can only select opaque IDs returned by this connection.
export function createPluginCatalogue(maxItems: number) {
  const skillLimit = Math.min(1024, maxItems);
  type Selection = { uri: string; digest: string; snapshot: string };
  let listing = new Map<string, Selection>();
  let epoch = 0;
  return {
    clear() {
      listing.clear();
      epoch++;
    },
    async read(
      client: Client,
      tools: readonly Tool[],
      snapshot: string,
      query: PluginCatalogueQuery,
      options: { timeout: number; signal: AbortSignal; assertCurrent(): void },
    ): Promise<PluginCatalogueResult> {
      const { signal, timeout, assertCurrent } = options;
      const request = { signal, timeout };
      signal.throwIfAborted();
      assertCurrent();
      if (query.snapshot !== undefined && query.snapshot !== snapshot) return unavailable();
      const skills = new SkillsClient(client, { skipInvalid: true });
      const supportsSkills =
        client.getProtocolEra() === 'modern' &&
        !!client.getServerCapabilities()?.resources &&
        skills.supported;
      if (query.operation === 'tools') {
        const start = query.start ?? 0;
        if (
          !Number.isSafeInteger(start) ||
          start < 0 ||
          start > tools.length ||
          (start > 0 && !query.snapshot)
        )
          return unavailable();
        const page = tools.slice(start, start + 32);
        const next = start + page.length;
        return {
          kind: 'tools',
          snapshot,
          protocol: client.getNegotiatedProtocolVersion(),
          supportsSkills,
          total: tools.length,
          next: next < tools.length ? next : null,
          tools: page.map(({ name, description, annotations }) => ({
            name,
            ...(description && {
              description:
                description.length > 4096 ? `${description.slice(0, 4095)}…` : description,
            }),
            access:
              annotations?.readOnlyHint === true
                ? 'read'
                : annotations?.readOnlyHint === false
                  ? 'write'
                  : 'unknown',
          })),
        };
      }
      if (!supportsSkills) return unavailable();
      if (query.operation === 'skills') {
        const read = ++epoch;
        listing.clear();
        const result = await skills.list({}, request);
        assertCurrent();
        if (epoch !== read || result.skills.length + result.invalid.length > skillLimit)
          return unavailable();
        const entries = new Map<string, Selection>();
        const rows = result.skills.map((skill) => {
          const { name, description } = skill.frontmatter;
          const fingerprint = digest(skill);
          const id = digest([snapshot, skill.uri, fingerprint]);
          entries.set(id, { uri: skill.uri, digest: fingerprint, snapshot });
          return { id, name, description, dynamic: skill.resources === 'dynamic' };
        });
        listing = entries;
        return { kind: 'skills', snapshot, skills: rows, invalid: result.invalid.length };
      }
      const selected = listing.get(query.skillId);
      if (selected?.snapshot !== snapshot) return unavailable();
      // Bind the user's choice to the exact listing. Never read a changed
      // manifest, a free-form resource URI or any supporting files.
      const { skill } = await skills.get(selected.uri, request);
      assertCurrent();
      if (listing.get(query.skillId) !== selected || digest(skill) !== selected.digest)
        throw new McpAdapterError('mcp_plugin_skill_changed');
      const file = await skills.read(skill, undefined, request);
      assertCurrent();
      if (
        listing.get(query.skillId) !== selected ||
        file.body === undefined ||
        file.bytes.byteLength > 1024 * 1024
      )
        return unavailable();
      return {
        kind: 'skill',
        snapshot,
        skillId: query.skillId,
        body: file.body,
        verified: file.verified,
      };
    },
  };
}
