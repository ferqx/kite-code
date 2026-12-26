import { strict as assert } from 'node:assert';
import type { ElectronApplication } from 'playwright';
import {
  type ObservedNativeRequest,
  unexpectedSessionWrites,
} from './native-request-observation.fixture';

/** Observe the actual SDK in Main without changing the request or the returned response. */
export async function observeRestoredRequests(app: ElectronApplication, storeId: string) {
  await app.evaluate((_, expectedStoreId) => {
    const audit = {
      expectedStoreId,
      requests: [] as ObservedNativeRequest[],
      outputs: [] as unknown[],
      executions: [] as unknown[],
    };
    Reflect.set(globalThis, '__restoredAudit', audit);
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      const request = new Request(input instanceof Request ? input.clone() : input, init);
      const path = new URL(request.url).pathname;
      const { method } = request;
      const row: ObservedNativeRequest = { method, path };
      if (method === 'POST' && path === '/internal/desktop/startup-worktree') {
        const { operation, expectedStoreId } = await request.json();
        row.startup = { operation, expectedStoreId };
      }
      audit.requests.push(row);
      const response = await original(...args);
      if (response.ok && method === 'GET') {
        if (path.includes('/model-output')) audit.outputs.push(await response.clone().json());
        else if (path.startsWith('/v1/executions/'))
          audit.executions.push(await response.clone().json());
      }
      return response;
    }, original);
  }, storeId);
}

export async function restoredRequests(app: ElectronApplication): Promise<ObservedNativeRequest[]> {
  return app.evaluate('globalThis.__restoredAudit.requests');
}

export async function assertNoReplay(
  app: ElectronApplication,
  forkId: string,
  sourceRunId?: string,
) {
  const requests = await restoredRequests(app);
  const storeId = (await app.evaluate('globalThis.__restoredAudit.expectedStoreId')) as string;
  assert.deepEqual(unexpectedSessionWrites(requests, storeId, ['s', 'other', forkId]), []);
  if (sourceRunId)
    assert.deepEqual(
      requests.filter(
        ({ method, path }) =>
          path.startsWith('/v1/runs/') && (method !== 'GET' || path !== `/v1/runs/${sourceRunId}`),
      ),
      [],
    );
}
