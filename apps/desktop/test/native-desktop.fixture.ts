import { JSDOM } from 'jsdom';

/** React and Radix choose their DOM effects at import time. Never leak the bootstrap
 * window into a test, even if one of the dynamic imports fails. */
export async function loadNativeDesktop() {
  const { window } = new JSDOM('<!doctype html><div></div>', { pretendToBeVisual: true });
  const previous = (['window', 'document', 'navigator'] as const).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  try {
    Object.assign(globalThis, { window, document: window.document, navigator: window.navigator });
    const { createRoot } = await import('react-dom/client');
    const { NativeDesktop } = await import('../src/native');
    return { createRoot, NativeDesktop };
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  }
}
