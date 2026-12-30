import { startupWorktreeGitOutputLimit } from '@kite-ai/agent/permissions/shell';
import { z } from 'zod';
import { schemas } from './http/schema';

export const desktopStartupWorktreePath = '/internal/desktop/startup-worktree';
const id = schemas.CreateSessionRequest.shape.expectedStoreId;
const scope = { expectedStoreId: id };
const command = { commandId: id };
const run = schemas.StartCommandRequest.omit({ expectedStoreId: true, commandId: true });
const failureCode = z.string().regex(/^[a-z][a-z0-9_]{1,80}$/);
const gitResult = z.strictObject({
  exitCode: z.number().int().nullable(),
  stdout: z.string().max(startupWorktreeGitOutputLimit),
  stderr: z.string().max(startupWorktreeGitOutputLimit),
  truncated: z.boolean(),
  running: z.literal(true).optional(),
});
export const startupWorktreeGitResultsSchema = z.strictObject({
  add: gitResult.optional(),
  checkout: gitResult.optional(),
});
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const cursor = z.string().regex(/^(0|[1-9][0-9]{0,18}|disk-[1-9][0-9]{0,9})$/);
const storageTree = z.strictObject({
  workspaceId: id.optional(),
  project: z.string().max(4096).optional(),
  title: z.string().max(4096).optional(),
  commandId: id,
  path: z.string().min(1).max(16384),
  status: z.enum([
    'checking',
    'unmanaged',
    'removing',
    'ready',
    'occupied',
    'dirty',
    'unavailable',
    'unknown',
  ]),
  fingerprint: fingerprint.optional(),
});
export const startupWorktreeRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('storageList'), ...scope, afterSeq: cursor }),
  z.strictObject({ operation: z.literal('storageInspect'), ...scope, ...command }),
  z.strictObject({
    operation: z.literal('storageRemove'),
    notAfter: z.number().int().positive().safe().optional(),
    deleteLinkedSession: z.literal(true).optional(),
    ...scope,
    ...command,
    fingerprint,
  }),
  z.strictObject({
    operation: z.literal('reserve'),
    ...scope,
    ...command,
    workspaceId: id,
    sessionId: id,
    creationCommandId: id,
    title: schemas.CreateSessionRequest.shape.title.optional(),
    content: schemas.StartCommandRequest.shape.content.optional(),
    startBranch: z.string().min(1).max(1024).optional(),
  }),
  z.strictObject({
    operation: z.literal('submit'),
    ...scope,
    ...command,
    request: run,
  }),
  z.strictObject({
    operation: z.literal('lookup'),
    ...scope,
    commandId: id.optional(),
    sessionId: id.optional(),
  }),
  z.strictObject({ operation: z.literal('changes'), ...scope, sessionId: id, workspaceId: id }),
  z.strictObject({
    operation: z.literal('cancel'),
    ...scope,
    ...command,
    continuationCommandId: id.optional(),
  }),
  z.strictObject({
    operation: z.literal('continueInWorkspace'),
    ...scope,
    ...command,
    continuationCommandId: id,
    request: run.optional(),
  }),
  z.strictObject({
    operation: z.literal('failPreparation'),
    ...scope,
    ...command,
    reason: failureCode,
  }),
]);
const changeRoot = z.strictObject({
  rootUri: z.string().min(1),
  state: z.enum(['ready', 'missing', 'changed', 'unavailable']),
  revision: z.string().min(1).optional(),
  identity: z.string().min(1).optional(),
});
const startupWorktreeChangesSchema = z.strictObject({
  storeId: id,
  workspaceId: id,
  sessionId: id,
  current: z.enum(['source', 'worktree']),
  commonDir: z.string().min(1),
  commonIdentity: z.string().min(1),
  source: changeRoot,
  worktree: changeRoot,
});
export const startupWorktreeReceiptSchema = z.strictObject({
  storage: z
    .strictObject({
      storeId: id,
      rows: z.array(storageTree).max(50),
      next: cursor.optional(),
      removed: id.optional(),
      deletedSession: z.strictObject({ id, workspaceId: id }).optional(),
    })
    .optional(),
  attempts: z
    .array(
      z.strictObject({
        storeId: id,
        workspaceId: id,
        sessionId: id,
        creationCommandId: id,
        commandId: id,
        continuationCommandId: id.optional(),
        startBranch: z.string().min(1).max(1024).optional(),
        branch: z.string().min(1).max(1024).optional(),
        gitProgressRevision: z.number().int().positive().optional(),
        gitCommands: z
          .strictObject({
            add: z.array(z.string().min(1)).min(1).max(9),
            checkout: z.array(z.string().min(1)).min(1).max(9),
            verified: z.boolean(),
            results: startupWorktreeGitResultsSchema.optional(),
          })
          .optional(),
        phase: z.enum([
          'reserved',
          'creating',
          'cancelling',
          'cleaning',
          'accepted',
          'failed',
          'cancelled',
        ]),
        revision: z
          .string()
          .regex(/^(0|[1-9][0-9]*)$/)
          .max(19),
        code: failureCode.optional(),
      }),
    )
    .max(512),
  changes: startupWorktreeChangesSchema.optional(),
});

export type StartupWorktreeRequest = z.infer<typeof startupWorktreeRequestSchema>;
export type StartupWorktreeReceipt = z.infer<typeof startupWorktreeReceiptSchema>;
export type StartupWorktreeAttemptView = StartupWorktreeReceipt['attempts'][number];
export type StartupWorktreeChanges = z.infer<typeof startupWorktreeChangesSchema>;
export type StartupWorktreePort = (
  input: StartupWorktreeRequest,
) => Promise<StartupWorktreeReceipt>;
