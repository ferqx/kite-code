import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../electron/native-ipc';

test('file actions accept a built-in intent or opaque associated app and exact source identity', () => {
  const local = {
    method: 'localPreview.action',
    generation: 1,
    handleId: 'handle-1',
    action: 'github',
  } as const;
  const output = {
    method: 'outputs.openWith',
    generation: 1,
    target: {
      storeId: 'store',
      sessionId: 'session',
      fileId: 'file',
      locator: { kind: 'delivery', key: 'delivery/file' },
    },
    action: 'vscode',
  } as const;
  expect(decodeNativeRequest(local)).toEqual(local);
  expect(decodeNativeRequest(output)).toEqual(output);
  const associated = 'app:0123456789abcdef0123456789abcdef';
  expect(decodeNativeRequest({ ...local, action: associated })).toEqual({
    ...local,
    action: associated,
  });
  expect(decodeNativeRequest({ ...output, action: associated })).toEqual({
    ...output,
    action: associated,
  });
  for (const invalid of [
    { ...local, path: '/private/file' },
    { ...local, action: 'launch' },
    { ...local, action: 'antigravity' },
    { ...local, action: 'app:/Applications/Preview.app' },
    { ...local, destination: '/private/file' },
    { ...output, action: 'github' },
    { ...output, action: 'antigravity' },
    { ...output, executable: 'code.exe' },
  ])
    expect(() => decodeNativeRequest(invalid)).toThrow('invalid_native_request');
  const listRequests = [
    { method: 'localPreview.openApplications', generation: 1, handleId: local.handleId },
    { method: 'outputs.openApplications', generation: 1, target: output.target },
  ] as const;
  for (const request of listRequests) {
    expect(decodeNativeRequest(request)).toEqual(request);
    expect(() => decodeNativeRequest({ ...request, extension: 'pdf' })).toThrow(
      'invalid_native_request',
    );
  }
});

test('local preview IPC accepts only opaque handle and bounded rectangle, never path/output authority', () => {
  const valid = {
    method: 'localPreview.open' as const,
    generation: 1,
    handleId: 'handle-1',
    previewId: 'view-1',
    bounds: { x: 0.5, y: 2, width: 0, height: 100 },
  };
  expect(decodeNativeRequest(valid)).toEqual(valid);
  for (const bad of [
    { ...valid, path: '/private/file' },
    { ...valid, target: { storeId: 's', sessionId: 's', fileId: 'f', locator: 'l' } },
    { ...valid, handleId: '../file' },
    { ...valid, bounds: { ...valid.bounds, width: -1 } },
    { ...valid, bounds: { ...valid.bounds, width: Infinity } },
    { ...valid, bounds: { ...valid.bounds, width: 16385 } },
  ])
    expect(() => decodeNativeRequest(bad)).toThrow();
  expect(
    decodeNativeRequest({ method: 'localPreview.check', generation: 1, handleId: 'handle-1' })
      .method,
  ).toBe('localPreview.check');
});

test('local selection submit cannot carry renderer path, selection, or attachments', () => {
  const valid = {
    method: 'localPreview.submit' as const,
    generation: 1,
    handleId: 'handle-1',
    previewId: 'view-1',
    requestId: 'request-1',
    sessionId: 'session-1',
    intent: {
      kind: 'run.start' as const,
      expectedStoreId: 'store',
      commandId: 'command-1',
      content: 'ignored',
    },
  };
  expect(decodeNativeRequest(valid)).toEqual(valid);
  for (const bad of [
    { ...valid, path: '/private/file' },
    { ...valid, selection: { kind: 'pdf' } },
    { ...valid, intent: { ...valid.intent, files: [] } },
    { ...valid, intent: { ...valid.intent, images: [] } },
    { ...valid, requestId: '../invalid' },
    { ...valid, handleId: '../invalid' },
    { ...valid, intent: { ...valid.intent, kind: 'run.cancel' } },
  ])
    expect(() => decodeNativeRequest(bad)).toThrow();
  expect(
    decodeNativeRequest({
      method: 'localPreview.interaction',
      generation: 1,
      handleId: 'handle-1',
      previewId: 'view-1',
      consumeRequest: false,
    }).method,
  ).toBe('localPreview.interaction');
});
