import { expect, test } from 'bun:test';
import { hostResourceBudget } from '../../../src/execution/resources';
import { processImage, processViewImage } from '../../../src/tools/images/processor';

test.skipIf(hostResourceBudget().process < 2)(
  'independent view sources overlap before decode without exposing any real images',
  async () => {
    const both = Promise.withResolvers<void>();
    let readers = 0,
      overlapped = false;
    const controller = new AbortController();
    const read = async () => {
      if (++readers === 2) {
        overlapped = true;
        both.resolve();
      }
      await both.promise;
      readers--;
      return { bytes: new Uint8Array() };
    };
    const timer = setTimeout(() => both.resolve(), 1000);
    try {
      const results = await Promise.allSettled([
        processViewImage(read, controller.signal),
        processViewImage(read, controller.signal),
      ]);
      expect(results.map((r) => (r.status === 'rejected' ? r.reason.code : 'unexpected'))).toEqual([
        'image_invalid',
        'image_invalid',
      ]);
      expect(overlapped).toBeTrue();
    } finally {
      clearTimeout(timer);
    }
  },
);

test.skipIf(hostResourceBudget().process < 2)(
  'a queued conversion receives exclusive access before a later view',
  async () => {
    const firstStarted = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const releaseConversion = Promise.withResolvers<void>();
    const nextStarted = Promise.withResolvers<void>();
    const controller = new AbortController();
    const empty = { bytes: new Uint8Array() };
    const order: string[] = [];
    const first = processViewImage(async () => {
      firstStarted.resolve();
      await releaseFirst.promise;
      return empty;
    }, controller.signal).catch((error: { code: string }) => error.code);
    const timeout = setTimeout(() => controller.abort(new Error('image queue stalled')), 1000);
    const stalled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
        once: true,
      });
    });
    const results: Promise<unknown>[] = [first];
    try {
      await Promise.race([firstStarted.promise, stalled]);
      results.push(
        processImage(async () => {
          order.push('conversion');
          nextStarted.resolve();
          await releaseConversion.promise;
          return empty;
        }, controller.signal).catch((error: { code: string }) => error.code),
        processViewImage(async () => {
          order.push('view');
          nextStarted.resolve();
          return empty;
        }, controller.signal).catch((error: { code: string }) => error.code),
      );
      releaseFirst.resolve();
      await Promise.race([nextStarted.promise, stalled]);
      expect(order).toEqual(['conversion']);
      releaseConversion.resolve();
      expect(await Promise.all(results)).toEqual([
        'image_invalid',
        'image_invalid',
        'image_invalid',
      ]);
      expect(order).toEqual(['conversion', 'view']);
    } finally {
      releaseFirst.resolve();
      releaseConversion.resolve();
      clearTimeout(timeout);
      await Promise.allSettled(results);
    }
  },
);
