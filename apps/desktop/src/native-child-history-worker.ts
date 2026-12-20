import { ClientError } from '@kite-ai/client';
import { decodeNativeChildHistory } from './native-child-history-decode';

self.onmessage = async (event: MessageEvent<{ id: number; bytes: ArrayBuffer; hash: string }>) => {
  const { id, bytes, hash } = event.data;
  try {
    const history = await decodeNativeChildHistory(bytes, hash);
    self.postMessage({ id, history });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof ClientError ? error.code : 'background_child_invalid',
    });
  }
};
