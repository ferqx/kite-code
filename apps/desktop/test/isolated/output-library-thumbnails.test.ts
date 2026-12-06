import { expect, test } from 'bun:test';
import type { AgentClient, OutputLibraryPage } from '@kite-ai/client';
import { OutputLibraryThumbnails } from '../../electron/output-library-thumbnails';

test('a catalog refresh keeps its previous image admission until the full new catalog takes over', async () => {
  const thumbnails = new OutputLibraryThumbnails();
  const file = (id: string): OutputLibraryPage['items'][number] => ({
    storeId: 'store',
    sessionId: 'session',
    rootSessionId: 'session',
    sessionTitle: 'Test images',
    fileId: id,
    locator: { kind: 'delivery', key: `delivery/${id}` },
    ownerRunId: 'run',
    name: `${id}.png`,
    mediaType: 'image/png',
    size: '1',
    publishedAt: '',
  });
  const old = file('old');
  const next = file('next');
  const last = file('last');
  const page = (items: OutputLibraryPage['items'], next?: OutputLibraryPage['next']) => ({
    storeId: 'store',
    items,
    next,
  });
  const read = (target: typeof old) =>
    thumbnails.read({} as AgentClient, target, () => {
      throw Error('connection_required');
    });
  thumbnails.remember(thumbnails.beginPage('images', undefined), page([old]));
  await expect(read(old)).rejects.toThrow('connection_required');
  const stale = thumbnails.beginPage('images', undefined);
  const refresh = thumbnails.beginPage('images', undefined);
  thumbnails.remember(stale, page([]));
  thumbnails.remember(refresh, page([next], ['next-cursor']));
  await expect(read(old)).rejects.toThrow('connection_required');
  expect(await read(next)).toBeUndefined();
  expect(thumbnails.beginPage('images', ['wrong-cursor'])).toBeUndefined();
  thumbnails.remember(thumbnails.beginPage('images', ['next-cursor']), page([last]));
  expect(await read(old)).toBeUndefined();
  await expect(read(next)).rejects.toThrow('connection_required');
  await expect(read(last)).rejects.toThrow('connection_required');
  thumbnails.beginPage('other search', undefined);
  expect(await read(next)).toBeUndefined();
});
