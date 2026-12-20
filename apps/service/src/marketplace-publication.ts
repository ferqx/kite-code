import { z } from 'zod';
import type {
  MarketplacePluginPublication,
  MarketplacePluginWithdrawal,
} from './agent-plugin-store';

export const marketplacePublicationPath = '/internal/desktop/marketplace-publication';

const objectRevision = z.string().regex(/^[a-f0-9]{40}$/u);
const content = z.string().regex(/^[a-f0-9]{64}$/u);
const previous = z.strictObject({
  expectedStoreId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/u),
  pluginId: z.string().regex(/^plugin-[a-f0-9]{64}$/u),
  previousRevision: objectRevision,
  previousContent: content,
  previousActivation: z.uuid().nullable(),
});
export const marketplacePublicationRequestSchema = z.discriminatedUnion('kind', [
  previous.extend({
    kind: z.enum(['update', 'rollback']),
    candidateRevision: objectRevision,
    candidateContent: content,
  }),
  previous.extend({ kind: z.literal('disable'), previousRecord: content }),
  previous.extend({
    kind: z.literal('component'),
    previousRecord: content,
    component: z.enum(['mcp', 'skill']),
    name: z.string().min(1).max(128),
    enabled: z.boolean(),
  }),
  previous.extend({
    kind: z.literal('remove'),
    previousRecord: content,
    keepData: z.boolean(),
    removalId: z.uuid(),
  }),
]);

export type MarketplaceMutation = MarketplacePluginPublication | MarketplacePluginWithdrawal;
export type MarketplacePublicationRequest = MarketplaceMutation & {
  expectedStoreId: string;
};
export type MarketplacePublicationPort = (
  input: MarketplacePublicationRequest,
  signal: AbortSignal,
) => Promise<void>;

export const marketplacePublicationErrors: readonly string[] = [
  'store_identity_mismatch',
  'plugin_update_changed',
  'plugin_rollback_unavailable',
  'plugin_store_current_damaged',
  'plugin_store_current_unsupported',
  'plugin_files_in_use',
  'plugin_data_location_conflict',
  'plugin_disk_full',
  'plugin_store_write_denied',
  'plugin_update_active_work',
  'plugin_update_busy',
  'plugin_update_outcome_unknown',
  'plugin_update_previous_connection_unconfirmed',
  'plugin_change_connection_unconfirmed',
  'plugin_disabled_connection_unconfirmed',
  'plugin_component_unavailable',
  'plugin_store_limit',
  'plugin_update_unavailable',
  'service_draining',
];
