import { expect, test } from 'bun:test';
import { createClient, type ServerInfo } from '../../src';
import type { ContextEstimate } from '../../src/generated/api';

const profile = { dataRoot: '/fixture', name: 'context', accessKey: 'fixture' };
const serverInfo: ServerInfo = {
  apiMajor: 1,
  profile,
  instanceId: 'instance',
  buildId: 'context',
  capabilities: ['context'],
  dataAvailability: 'available',
  storeId: 'store',
};
const live: ContextEstimate = {
  storeId: 'store',
  sessionId: 's',
  runId: 'run',
  modelId: 'model',
  modelInputExecutionId: 'current',
  contextSelectionId: 'selection',
  highWaterSeq: '1',
  snapshotCursor: '2',
  source: 'reported_baseline',
  measuredInputTokens: 1000,
  estimatedInputTokens: 100,
  totalInputTokens: 1100,
  baselineExecutionId: 'prior',
  lastActualInput: { executionId: 'prior', inputTokens: 1000 },
  cumulativeUsage: {
    executionCount: 1,
    inputTokens: 1000,
    outputTokens: 50,
    missingInputCount: 0,
    missingOutputCount: 0,
  },
  contextWindowTokens: 256000,
};
test('context SDK admits a separate prior actual receipt only with internally consistent active scope', async () => {
  let value: ContextEstimate = live;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      return Response.json(new URL(request.url).pathname === '/v1/server' ? serverInfo : value);
    },
  });
  const client = createClient({
    endpoint: server.url.href,
    token: 'fixture',
    expected: { apiMajor: 1, profile, requiredCapabilities: ['context'] },
  });
  try {
    await client.connect();
    const get = () => client.getContextEstimate('s', { storeId: 'store', executionId: 'current' });
    expect(await get()).toEqual(live);
    for (const bad of [
      { ...live, storeId: 'other' },
      { ...live, sessionId: 'other' },
      { ...live, modelInputExecutionId: 'other' },
      { ...live, lastActualInput: undefined },
      { ...live, baselineExecutionId: undefined, lastActualInput: undefined },
      { ...live, lastActualInput: { executionId: 'different', inputTokens: 1000 } },
      { ...live, lastActualInput: { executionId: 'prior', inputTokens: 999 } },
      { ...live, forecastUnavailable: true as const },
      { ...live, source: 'local_estimate' as const },
    ]) {
      value = bad;
      await expect(get()).rejects.toMatchObject({ code: 'invalid_response' });
    }
    value = { ...live, estimatedInputTokens: 0, totalInputTokens: 1000, forecastUnavailable: true };
    expect(await get()).toEqual(value);
    value = { ...value, utilization: 1 };
    expect((await get()).utilization).toBeUndefined();
    value = {
      ...live,
      cumulativeUsage: { ...live.cumulativeUsage, cachedInputTokens: 99999 },
      utilization: 1,
      modelBindingDigest: 'a'.repeat(64),
    };
    const cleaned = await get();
    expect(cleaned.cumulativeUsage.cachedInputTokens).toBeUndefined();
    expect(cleaned.utilization).toBeUndefined();
    expect(cleaned.modelBindingDigest).toBeUndefined();
    expect(cleaned.lastActualInput).toEqual(live.lastActualInput);
    value = live;
    await expect(
      client.getContextEstimate('s', {
        storeId: 'store',
        executionId: 'current',
        atTurnEnd: 'true',
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    value = { ...live, baselineExecutionId: 'current', lastActualInput: undefined };
    expect(
      await client.getContextEstimate('s', {
        storeId: 'store',
        executionId: 'current',
        atTurnEnd: 'true',
      }),
    ).toEqual(value);
  } finally {
    client.disposeNetwork();
    server.stop(true);
  }
});
