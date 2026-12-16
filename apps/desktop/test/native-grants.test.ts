import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../electron/native-ipc';

test('desktop IPC rejects retired grant management requests', () => {
  for (const request of [
    { method: 'grants.read', sessionId: 's' },
    { method: 'grants.clear', observationId: 1 },
    { method: 'lookupGrant', commandId: 'original-clear' },
  ]) {
    expect(() => decodeNativeRequest({ ...request, generation: 1 })).toThrow();
  }
});
