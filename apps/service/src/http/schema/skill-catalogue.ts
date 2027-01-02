import { z } from 'zod';

const id = z.string().min(1).max(128);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const SkillCatalogueQuerySchema = z.strictObject({
  storeId: id,
  afterId: id.optional(),
  revision: digest.optional(),
  limit: positive.optional(),
  byteLimit: positive.max(1048576).optional(),
});
export const PluginReadinessQuerySchema = z.strictObject({
  storeId: id,
  warmOnly: z.literal('true').optional(),
  refreshServerId: z
    .string()
    .regex(/^mcp-[a-f0-9]{64}$/)
    .optional(),
});
export const PluginReadinessSchema = z.strictObject({
  storeId: id,
  workspaceId: id,
  readyServerIds: z.array(z.string().regex(/^mcp-[a-f0-9]{64}$/)).max(4096),
});
export const UserSkillCatalogueQuerySchema = SkillCatalogueQuerySchema;
export const userSkillEnablementPath = '/internal/desktop/user-skill-enablement';
export const userSkillEnablementSchema = z.strictObject({
  expectedStoreId: id,
  skillId: id.regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u),
  revision: digest,
  enabled: z.boolean(),
});
export type UserSkillEnablement = z.infer<typeof userSkillEnablementSchema>;
export const userSkillEnablementErrors: readonly string[] = [
  'store_identity_mismatch',
  'skill_catalogue_changed',
  'skill_unavailable',
  'skill_enablement_overridden',
  'computer_access_required',
  'configuration_conflict',
  'configuration_busy',
  'configuration_unavailable',
  'service_draining',
];
export const UserSkillDocumentQuerySchema = z.strictObject({
  storeId: id,
  skillId: id,
  skillVersion: digest,
  revision: digest,
});
export const UserSkillDocumentSchema = z.strictObject({
  storeId: id,
  skillId: id,
  skillVersion: digest,
  revision: digest,
  body: z.string().max(1048576),
});
export const skillUnavailableReasons = [
  'invalid_skill_configuration',
  'skill_path_denied',
  'unsupported_skill_options',
  'skill_unavailable',
  'skill_version_changed',
  'duplicate_skill_location',
  'skill_capability_missing',
  'skill_metadata_limit',
  'skill_text_limit',
  'skill_text_invalid',
  'skill_path_changed',
] as const;
export const SkillCatalogueEntrySchema = z.strictObject({
  id,
  source: z
    .strictObject({
      scope: z.enum(['project', 'user']),
      origin: z.enum(['.agents', '.kite-code', 'profile', 'configured']),
    })
    .nullable()
    .optional(),
  name: z.string().max(256).nullable(),
  description: z.string().max(4096).nullable(),
  version: digest.nullable(),
  enabled: z.boolean(),
  state: z.enum(['available', 'disabled', 'unavailable']),
  reason: z.enum(skillUnavailableReasons).nullable(),
  requiredCapabilities: z.array(z.string().min(1).max(256)),
  missingCapabilities: z.array(z.string().min(1).max(256)),
});
export const SkillCataloguePageSchema = z.strictObject({
  version: z.literal(1),
  storeId: id,
  workspaceId: id,
  revision: digest,
  availability: z.enum(['available', 'unavailable']),
  reason: z
    .enum([
      'configuration_unavailable',
      'workspace_configuration_unavailable',
      'skill_catalogue_source_unavailable',
    ])
    .nullable(),
  entries: z.array(SkillCatalogueEntrySchema),
  nextAfterId: id.nullable(),
  complete: z.boolean(),
});
export const UserSkillCataloguePageSchema = SkillCataloguePageSchema.omit({
  workspaceId: true,
}).extend({
  scope: z.literal('user'),
  reason: z.enum(['configuration_unavailable', 'skill_catalogue_source_unavailable']).nullable(),
  entries: z.array(
    SkillCatalogueEntrySchema.omit({ source: true }).extend({
      source: z
        .strictObject({
          scope: z.literal('user'),
          origin: z.enum(['.agents', '.kite-code', 'profile', 'configured']),
        })
        .nullable()
        .optional(),
    }),
  ),
});
