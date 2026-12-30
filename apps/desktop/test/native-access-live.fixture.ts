import assert from 'node:assert/strict';
import { createUserConfiguration } from '../../service/src/user-configuration';
import { verifyAccessRun } from './native-access-evidence.fixture';
import { runBrowserHarness } from './native-browser-harness.fixture';

if (process.env.KITE_RUN_LIVE_ACCESS !== '1') throw Error('live_access_opt_in_required');
const models = createUserConfiguration().read().value.models as Record<string, unknown>[];
const routes = models.filter(
  (m) =>
    m.enabled &&
    m.provider === 'openai' &&
    m.protocol === 'responses' &&
    m.baseURL === 'https://api.openai.com/v1' &&
    m.model === 'gpt-6-luna',
);
assert.equal(routes.length, 1, 'environment_limited: expected one enabled OpenAI Responses route');
const route = routes[0]?.id;
assert(typeof route === 'string' && route);
const recoveryOnly = process.argv.includes('--site-recovery');
const visits: string[] = [];
const root = await runBrowserHarness({
  openAIModelId: route,
  driver: 'native-access-driver.fixture.ts',
  timeoutMs: 480000,
  sessions: [
    ['access', 'Access A'],
    ['other', 'Access B'],
  ],
  serve() {
    const sites = ['A', 'B'].map((tag) =>
      Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          if (!/^\/(one|two|three|four|child|denied|recovered)$/.test(path))
            return new Response(null, { status: 404 });
          visits.push(tag + path);
          const marker = tag + path.slice(1) + '-' + crypto.randomUUID().slice(0, 6);
          console.log('visit', marker);
          return new Response('<title>' + marker + '</title><h1>' + marker + '</h1>', {
            headers: { 'Content-Type': 'text/html' },
          });
        },
      }),
    );
    return {
      origin: sites[0]!.url.origin,
      args: [sites[1]!.url.origin, ...(recoveryOnly ? ['--site-recovery'] : [])],
      unblock() {},
      stop() {
        for (const s of sites) s.stop(true);
      },
    };
  },
});

await verifyAccessRun(root, recoveryOnly);
assert.deepEqual(
  visits,
  recoveryOnly
    ? ['A/recovered']
    : ['A/one', 'A/two', 'B/three', 'A/four', 'A/child', 'A/recovered'],
  'product_failure: unexpected site visits',
);
