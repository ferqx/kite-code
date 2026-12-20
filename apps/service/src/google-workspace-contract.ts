import { googleWorkspaceServices } from '@kite-ai/plugins/google-workspace';
import { z } from 'zod';

export const googleWorkspacePath = '/internal/desktop/google-workspace';
export { googleWorkspaceTargets } from '@kite-ai/plugins/google-workspace';
export const googleWorkspaceService = z.enum(googleWorkspaceServices);
const clientId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/)
  .max(2048);
const clientSecret = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[\x21-\x7e]+$/);
export const googleDesktopCredential = z.strictObject({
  installed: z.strictObject({
    client_id: clientId,
    client_secret: clientSecret,
    project_id: z.string().min(1).max(256),
    auth_uri: z
      .literal('https://accounts.google.com/o/oauth2/auth')
      .or(z.literal('https://accounts.google.com/o/oauth2/v2/auth')),
    token_uri: z.literal('https://oauth2.googleapis.com/token'),
    auth_provider_x509_cert_url: z.literal('https://www.googleapis.com/oauth2/v1/certs'),
    redirect_uris: z
      .array(z.string())
      .min(1)
      .max(16)
      .refine((urls) =>
        urls.every((value) => {
          try {
            const url = new URL(value);
            return (
              url.protocol === 'http:' &&
              ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
              !url.username &&
              !url.password &&
              !url.search &&
              !url.hash
            );
          } catch {
            return false;
          }
        }),
      ),
  }),
});
const expectedStoreId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const googleWorkspaceRequest = z.discriminatedUnion('action', [
  z.strictObject({ expectedStoreId, action: z.literal('read') }),
  z.strictObject({
    expectedStoreId,
    action: z.literal('import'),
    desktopCredential: z.string().min(1).max(8192),
  }),
  z.strictObject({
    expectedStoreId,
    action: z.literal('connect'),
    service: googleWorkspaceService,
  }),
  z.strictObject({
    expectedStoreId,
    action: z.literal('disconnect'),
    service: googleWorkspaceService,
  }),
]);
export const googleWorkspaceResponse = z.strictObject({
  kind: z.literal('settings.googleWorkspace'),
  configured: z.boolean(),
  services: z
    .array(
      z.strictObject({
        service: googleWorkspaceService,
        state: z.enum(['not_connected', 'connecting', 'connected', 'failed']),
        toolCount: z.number().int().min(0).max(8192).optional(),
        message: z.string().max(240).optional(),
      }),
    )
    .length(googleWorkspaceServices.length)
    .refine(
      (services) =>
        new Set(services.map(({ service }) => service)).size === googleWorkspaceServices.length,
    ),
});
export type GoogleWorkspaceInput = z.infer<typeof googleWorkspaceRequest>;
export type GoogleWorkspaceResult = z.infer<typeof googleWorkspaceResponse>;
export type GoogleWorkspaceService = z.infer<typeof googleWorkspaceService>;
export type GoogleWorkspacePort = (
  input: GoogleWorkspaceInput,
  signal: AbortSignal,
) => Promise<GoogleWorkspaceResult>;
