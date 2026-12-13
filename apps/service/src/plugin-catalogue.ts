import type { PluginCatalogueResult, PluginCatalogueScope } from '@kite-ai/agent/mcp';
import { z } from 'zod';

// Paired desktop only. No free-form URI, arbitrary resource path or tool
// arguments are accepted by this port.
export const pluginCataloguePath = '/internal/desktop/plugin-catalogue';
export type PluginCataloguePort = (
  input: PluginCatalogueScope,
  signal: AbortSignal,
) => Promise<PluginCatalogueResult>;
const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const position = z.number().int().min(1).max(16383);
export const pluginCatalogueRequest = z.strictObject({
  expectedStoreId: identity,
  workspaceId: identity,
  sessionId: identity,
  pluginId: z.string().regex(/^plugin-[a-f0-9]{64}$/),
  serverId: z.string().regex(/^mcp-[a-f0-9]{64}$/),
  query: z.union([
    z.strictObject({ operation: z.literal('tools') }),
    z.strictObject({ operation: z.literal('tools'), snapshot: digest, start: position }),
    z.strictObject({ operation: z.literal('skills'), snapshot: digest }),
    z.strictObject({ operation: z.literal('skill'), snapshot: digest, skillId: digest }),
  ]),
});
export const pluginCatalogueResponse = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('tools'),
    snapshot: digest.nullable(),
    protocol: z.string().max(32).optional(),
    supportsSkills: z.boolean(),
    total: z.number().int().min(0).max(16384),
    next: position.nullable(),
    tools: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(8192),
          description: z.string().max(4096).optional(),
          access: z.enum(['read', 'write', 'unknown']),
        }),
      )
      .max(32),
  }),
  z.strictObject({
    kind: z.literal('skills'),
    snapshot: digest,
    invalid: z.number().int().nonnegative(),
    skills: z
      .array(
        z.strictObject({
          id: digest,
          name: z.string().min(1).max(128),
          description: z.string().max(2048),
          dynamic: z.boolean(),
        }),
      )
      .max(1024),
  }),
  z.strictObject({
    kind: z.literal('skill'),
    snapshot: digest,
    skillId: digest,
    body: z.string().max(1024 * 1024),
    verified: z.boolean(),
  }),
]);
