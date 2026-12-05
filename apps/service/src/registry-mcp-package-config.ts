import { createHmac, randomBytes } from 'node:crypto';
import { AgentError } from '@kite-ai/agent';
import { z } from 'zod';
import type { RegistryPackageArgumentInput } from './agent-plugin-package';
import {
  type RegistryEnvironmentTarget,
  registryEnvironmentInput,
} from './registry-package-environment';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const argumentId = z.string().regex(/^argument-(?:0|[1-9]\d{0,2})$/u);
const observation = z.string().regex(/^[a-f0-9]{64}$/u);
const values = z
  .record(argumentId, z.string().min(1).max(2048))
  .refine((record) => Buffer.byteLength(JSON.stringify(record)) <= 12 * 1024);
const scope = {
  expectedStoreId: id,
  workspaceId: id,
  sessionId: id,
  pluginId: z.string().regex(/^plugin-[a-f0-9]{64}$/u),
  serverId: z.string().regex(/^mcp-[a-f0-9]{64}$/u),
};

export const registryPackageConfigurationPath = '/internal/desktop/registry-mcp-package-config';
export const registryPackageConfigurationRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...scope, operation: z.literal('status') }),
  z.strictObject({
    ...scope,
    operation: z.literal('save'),
    observation,
    values: values.refine((record) => Object.keys(record).length > 0),
  }),
  z.strictObject({ ...scope, operation: z.literal('clear'), observation }),
  z.strictObject({
    ...scope,
    operation: z.literal('saveEnvironment'),
    observation,
    values: registryEnvironmentInput.refine((record) => Object.keys(record).length > 0),
  }),
  z.strictObject({ ...scope, operation: z.literal('clearEnvironment'), observation }),
]);
export const registryPackageConfigurationResponseSchema = z.strictObject({
  fields: z
    .array(
      z.strictObject({
        id: argumentId,
        name: z.string().max(128).optional(),
        valueHint: z.string().max(128).optional(),
        format: z.enum(['string', 'number', 'boolean']),
        choices: z.array(z.string().max(2048)).max(64).optional(),
      }),
    )
    .max(64),
  configured: z.boolean(),
  values,
  observation,
  environment: z
    .strictObject({
      fields: z
        .array(z.strictObject({ name: z.string().max(64), secret: z.boolean() }))
        .min(1)
        .max(8),
      configured: z.boolean(),
    })
    .optional(),
});
export const registryPackageConfigurationErrors: readonly string[] = [
  'store_identity_mismatch',
  'mcp_registry_package_config_scope_changed',
  'mcp_registry_package_config_changed',
  'mcp_registry_package_config_invalid',
  'mcp_registry_package_config_unavailable',
  'mcp_registry_package_config_outcome_unknown',
];

export type RegistryPackageConfigurationRequest = z.infer<
  typeof registryPackageConfigurationRequestSchema
>;
export type RegistryPackageConfigurationResponse = z.infer<
  typeof registryPackageConfigurationResponseSchema
>;
export type RegistryPackageConfigurationPort = (
  input: RegistryPackageConfigurationRequest,
  signal: AbortSignal,
) => Promise<RegistryPackageConfigurationResponse>;
export type RegistryPackageConfigurationTarget = {
  fields: readonly RegistryPackageArgumentInput[];
  configured: boolean;
  values: Readonly<Record<string, string>>;
  revision: string;
  environment?: RegistryEnvironmentTarget;
};

export function createRegistryPackageConfiguration() {
  const observationKey = randomBytes(32);
  return {
    async manage(
      input: RegistryPackageConfigurationRequest,
      context: {
        workspaceIdentity: string;
        signal: AbortSignal;
        confirmSession(): Promise<void>;
        read(): RegistryPackageConfigurationTarget;
        write(
          revision: string,
          values: Readonly<Record<string, string>>,
        ): RegistryPackageConfigurationTarget;
        writeEnvironment?(
          target: RegistryPackageConfigurationTarget,
          values: Readonly<Record<string, string>>,
          assertCurrent: () => void,
        ): Promise<RegistryPackageConfigurationTarget>;
      },
    ): Promise<RegistryPackageConfigurationResponse> {
      const observe = (target: RegistryPackageConfigurationTarget) =>
        createHmac('sha256', observationKey)
          .update(
            JSON.stringify([
              input.expectedStoreId,
              input.workspaceId,
              input.sessionId,
              input.pluginId,
              input.serverId,
              context.workspaceIdentity,
              target.revision,
            ]),
          )
          .digest('hex');
      const view = (target: RegistryPackageConfigurationTarget) =>
        registryPackageConfigurationResponseSchema.parse({
          fields: target.fields,
          configured: target.configured,
          values: target.values,
          observation: observe(target),
          ...(target.environment
            ? {
                environment: {
                  fields: target.environment.fields,
                  configured: target.environment.head?.configured === true,
                },
              }
            : {}),
        });
      context.signal.throwIfAborted();
      const selected = context.read();
      const intent =
        input.operation === 'save' || input.operation === 'saveEnvironment'
          ? { ...input.values }
          : {};
      await context.confirmSession();
      context.signal.throwIfAborted();
      const current = context.read();
      if (current.revision !== selected.revision)
        throw new AgentError('mcp_registry_package_config_changed');
      if (input.operation === 'status') return view(current);
      if (input.observation !== observe(current))
        throw new AgentError('mcp_registry_package_config_changed');
      if (input.operation === 'saveEnvironment' || input.operation === 'clearEnvironment') {
        if (!current.environment || !context.writeEnvironment)
          throw new AgentError('mcp_registry_package_config_scope_changed');
        return view(
          await context.writeEnvironment(current, intent, () => {
            context.signal.throwIfAborted();
            if (context.read().revision !== current.revision)
              throw new AgentError('mcp_registry_package_config_changed');
          }),
        );
      }
      return view(context.write(current.revision, intent));
    },
  };
}
