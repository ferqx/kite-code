import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TrajectorySnapshot, trajectoryEventSchema } from '@kite-ai/trajectory';
import {
  openNativeTrajectoryBundle,
  writeNativeTrajectoryBundle,
} from '../electron/trajectory-bundle';
import { diagnosticExport } from '../electron/trajectory-diagnostic-export';
import { decodeNativeTrajectoryFileRequest } from '../electron/trajectory-file-ipc';

const secret = 'PRIVATE_CANARY_秘密';
const integrity = {
  facts: 'complete' as const,
  identityConfidence: 'verified_origin' as const,
  reasons: [],
};
const snapshot: TrajectorySnapshot = {
  storeId: secret + 'store',
  sessionId: secret + 'session',
  upperCursor: '2',
  formatVersion: 1,
  historyCoverage: { enabledAfterCursor: '0', upperCursor: '2', status: 'retained', integrity },
};
const event = trajectoryEventSchema.parse({
  schema: 'kite.trajectory',
  schemaVersion: 1,
  eventId: 'te_' + 'a'.repeat(64),
  sequence: '1',
  origin: { storeId: snapshot.storeId, cursor: '1' },
  sessionId: snapshot.sessionId,
  workspaceId: secret,
  runId: secret + 'run',
  executionId: secret + 'job',
  parentExecutionId: secret + 'parent',
  sourceEventType: secret,
  sourceRecordRevision: '1',
  kind: 'job',
  phase: 'failed',
  recordedStatus: secret,
  occurredAt: 1797393112345,
  identityConfidence: 'verified_origin',
  attributes: {
    definitionId: 'shell.command',
    definitionVersion: secret,
    deliveryReasonCode: secret,
    display: {
      kind: 'shell',
      title: secret,
      summary: '/Users/' + secret,
      operation: 'execute',
      targetExecutionId: secret + 'job',
    },
    diagnostic: {
      adapter: 'desktop',
      platform: 'darwin',
      arch: 'arm64',
      authorization: 'reused',
      stage: 'validate',
      reason: 'interface_changed',
      attempted: false,
    },
  },
  evidenceRefs: [
    {
      evidenceId: secret,
      kind: 'job_output',
      contentVersion: secret,
      availability: 'available',
      mediaType: secret,
    },
  ],
});
test('diagnostics and raw evidence are mutually exclusive', () => {
  const request = {
    method: 'export',
    generation: 1,
    snapshot,
    includeEvidence: false,
    diagnostics: true,
  } as const;
  expect(decodeNativeTrajectoryFileRequest(request)).toEqual(request);
  expect(() => decodeNativeTrajectoryFileRequest({ ...request, includeEvidence: true })).toThrow();
});
test('diagnostic bundle removes sensitive values, preserves relations across pages and reopens offline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'diagnostic-package-'));
  try {
    const path = join(root, 'diagnostic.kite-trajectory');
    const input = diagnosticExport(snapshot, async ({ afterCursor, limit, ...scope }) => {
      expect(scope.storeId).toBe(snapshot.storeId);
      const first = afterCursor === '0';
      const seq = first ? '1' : '2';
      return {
        ...scope,
        afterCursor,
        scannedThrough: seq,
        exhausted: !first,
        events: [
          {
            ...event,
            sequence: seq,
            origin: { ...event.origin, cursor: seq },
            occurredAt: event.occurredAt! + (first ? 0 : 230),
          },
        ],
        integrity,
      };
    });
    await writeNativeTrajectoryBundle(path, input);
    const raw = await readFile(path, 'utf8');
    for (const s of [secret, '/Users/', '1797393112345', 'evidence/', 'te_' + 'a'.repeat(64)])
      expect(raw).not.toContain(s);
    const file = await openNativeTrajectoryBundle(path);
    try {
      expect(file.diagnostics).toBe(true);
      const { storeId, sessionId, upperCursor } = file.bundle.snapshot;
      const page = await file.bundle.readEvents({
        storeId,
        sessionId,
        upperCursor,
        afterCursor: '0',
      });
      const first = page.events[0]!;
      const second = (page.events[1] ??
        (await file.bundle.readEvents({ storeId, sessionId, upperCursor, afterCursor: '1' }))
          .events[0])!;
      // Retain valid diagnostic UUIDs and frame hashes, but leak data on the last page.
      for (const variant of ['summary', 'reference', 'evidence'] as const) {
        const forgedPath = join(root, variant + '.kite-trajectory');
        await writeNativeTrajectoryBundle(forgedPath, {
          snapshot: input.snapshot,
          readEvents: async ({ limit, ...query }) => {
            const leaked = trajectoryEventSchema.parse({
              ...second,
              ...(variant === 'summary'
                ? {
                    attributes: {
                      ...second.attributes,
                      display: { kind: 'shell', summary: secret },
                    },
                  }
                : { evidenceRefs: event.evidenceRefs }),
            });
            return {
              ...query,
              scannedThrough: '2',
              exhausted: true,
              events: [first, leaked],
              integrity,
            };
          },
          ...(variant === 'evidence'
            ? { readEvidence: async () => new TextEncoder().encode(secret) }
            : {}),
        });
        const forged = await openNativeTrajectoryBundle(forgedPath);
        try {
          expect(forged.diagnostics).toBeUndefined();
        } finally {
          await forged.close();
        }
      }
      expect(second.executionId).toBe(first.executionId);
      expect(second.occurredAt).toBe(230);
      expect(first).toMatchObject({
        occurredAt: 0,
        evidenceRefs: [],
        attributes: {
          diagnostic: { reason: 'interface_changed', attempted: false },
          display: { targetExecutionId: first.executionId },
        },
      });
    } finally {
      await file.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
