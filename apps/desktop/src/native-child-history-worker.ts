import { ClientError } from '@kite-ai/client';
import { decodeNativeChildHistory } from './native-child-history-decode';

self.onmessage = async (event: MessageEvent<{ bytes: ArrayBuffer; hash: string }>) => {
  try {
    const history = await decodeNativeChildHistory(event.data.bytes, event.data.hash);
    self.postMessage({ history });
  } catch (error) {
    self.postMessage({
      error: error instanceof ClientError ? error.code : 'background_child_invalid',
    });
  }
};
