import { displayText } from '@kite-ai/ui/desktop/messages';

import type {
  NativeExtensionHead,
  NativeExtensionScope,
  NativeExtensionsRequest,
} from './extensions-bridge';
import { readNativeBodyChunks } from './native-body-chunks';
import type { NativeBridge } from './native-bridge';

export class ExtensionReadError extends Error {
  constructor(key: ExtensionReadErrorKey) {
    super(displayText('activity', key));
    this.key = key;
  }
  readonly key: ExtensionReadErrorKey;
}
type ExtensionReadErrorKey =
  | 'extensionViewChanged'
  | 'extensionContentIdentityMismatch'
  | 'invalidExtensionChunk'
  | 'incompleteExtensionContent'
  | 'extensionVerificationFailed'
  | 'invalidExtensionFormat';

/** One complete immutable body; closing its read retains the panel's observation. */
export async function readNativeExtensionBody<T>(
  bridge: NativeBridge,
  request: NativeExtensionsRequest & { readId: string },
  scope: NativeExtensionScope,
  content: 'catalogue' | 'views',
  isCurrent: () => boolean,
): Promise<{ head: NativeExtensionHead; value: T[] }> {
  const check = () => {
    if (!isCurrent()) throw new ExtensionReadError('extensionViewChanged');
  };
  try {
    check();
    const head = await bridge.request(request);
    check();
    if (
      !head ||
      !('scope' in head) ||
      !('kind' in head) ||
      head.kind !== 'extensions.head' ||
      head.readId !== request.readId ||
      head.content !== content ||
      !Number.isSafeInteger(head.observationId) ||
      head.observationId < 1 ||
      !Number.isSafeInteger(head.bodyBytes) ||
      head.bodyBytes < 0 ||
      !/^[a-f0-9]{64}$/.test(head.sha256) ||
      Object.entries(scope).some(
        ([key, value]) => head.scope[key as keyof NativeExtensionScope] !== value,
      )
    )
      throw new ExtensionReadError('extensionContentIdentityMismatch');
    const bytes = await readNativeBodyChunks({
      byteLength: head.bodyBytes,
      readId: request.readId,
      kind: 'extensions.chunk',
      read: (offset, limit) =>
        bridge.request({
          method: 'extensions.read',
          generation: scope.generation,
          readId: request.readId,
          offset,
          limit,
        }),
      check,
      invalid: () => new ExtensionReadError('invalidExtensionChunk'),
      incomplete: () => new ExtensionReadError('incompleteExtensionContent'),
    });
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      (value) => value.toString(16).padStart(2, '0'),
    ).join('');
    check();
    if (digest !== head.sha256) throw new ExtensionReadError('extensionVerificationFailed');
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(value)) throw new ExtensionReadError('invalidExtensionFormat');
    return { head, value: value as T[] };
  } finally {
    await bridge
      .request({ method: 'extensions.close', generation: scope.generation, readId: request.readId })
      .catch(() => {});
  }
}
