import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import type { OwnedDocumentPort } from '../../src/browser-script/page-driver';
import { pageOutput } from '../../src/browser-script/page-outputs';

const source = { url: 'https://files.invalid/', navigation: 4, title: 'Files' };
const input = {
  op: 'pageTransfer',
  kind: 'upload',
  expectedNavigation: 4,
  backendNodeId: 15,
} as const;
function upload(value: Json) {
  const port: OwnedDocumentPort = {
    async read() {
      return source;
    },
    async send(method, _params, _signal, navigation) {
      expect(method).toBe('Accessibility.getFullAXTree');
      expect(navigation).toBe(4);
      return { nodes: [{ nodeId: 'root', role: { value: 'RootWebArea' } }] };
    },
    async evidence(operation) {
      expect(operation).toEqual(input);
      return { url: source.url, navigation: 4, value };
    },
  };
  return pageOutput(port, source, input, new AbortController().signal);
}

test('verified single and multiple upload receipts expose only dispatch, never local file metadata', async () => {
  expect(await upload({ selected: true, bytes: 1, mediaType: 'text/plain' })).toEqual({
    inputDispatched: true,
  });
  for (const count of [2, 3, 4])
    expect(await upload({ selected: true, count, bytes: 4194304 })).toEqual({
      inputDispatched: true,
    });
});

test('inconsistent or oversized upload receipts remain dispatched and unconfirmed', async () => {
  for (const count of [null, 0, 1, 2.5, 5, '2']) {
    await expect(upload({ selected: true, count, bytes: 100 })).rejects.toMatchObject({
      dispatched: true,
      message: 'browser_page_upload_unconfirmed',
    });
  }
  for (const bytes of [0, 3, 4.5, 4194305]) {
    await expect(upload({ selected: true, count: 4, bytes })).rejects.toMatchObject({
      dispatched: true,
    });
  }
  await expect(
    upload({ selected: true, count: 2, bytes: 10, name: 'private.txt' }),
  ).rejects.toMatchObject({ dispatched: true });
});
