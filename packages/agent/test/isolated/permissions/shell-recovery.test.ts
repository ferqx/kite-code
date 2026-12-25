import { expect, test } from 'bun:test';
import { readAssessment } from '../../../src/execution/shell-assessment';
import {
  DenialEvidence,
  markTemporaryRoot,
  offerShellRecovery,
  type RecoveryHost,
  takeShellRecovery,
} from '../../../src/execution-runtime/diagnosis';

const host: RecoveryHost = {
  cwd: '/workspace',
  projectCopy: false,
  nativeAvailable: true,
  verify() {},
  async prepare() {
    throw Error('unexpected launch');
  },
};
const failure = {
  outcome: 'failed',
  details: { exitCode: 1, groupStopped: true, processTreeStopped: true },
};
function scan(...chunks: string[]) {
  const handle = { reference: null };
  markTemporaryRoot(handle, '/private/job');
  const evidence = new DenialEvidence(handle);
  for (const chunk of chunks) evidence.add('stderr', chunk);
  return evidence;
}
test('runtime denial hints are bound to one live handle and one stream', () => {
  const first = { reference: null };
  offerShellRecovery(first, host);
  expect(takeShellRecovery(first)).toBeUndefined();
  markTemporaryRoot(first, '/private/host');
  offerShellRecovery(first, host);
  expect(takeShellRecovery({ ...first })).toBeUndefined();
  expect(takeShellRecovery(first)).toBe(host);
  expect(takeShellRecovery(first)).toBeUndefined();
  const evidence = scan('sandbox-exec: sandbox_apply: Opera');
  evidence.add('stdout', 'tion not permitted');
  expect(evidence.proposal(host, failure)).toBeUndefined();
  evidence.add('stderr', 'tion not permitted');
  expect(evidence.proposal(host, failure)?.grant.kind).toBe('native');
  expect(evidence.proposal({ ...host, nativeAvailable: false }, failure)).toBeUndefined();
});
test('only a confirmed stopped failure is eligible', () => {
  const e = scan('listen EPERM');
  const changes: Record<string, boolean | number | string>[] = [
    { exitCode: 0 },
    { exitCode: -1 },
    { forced: true },
    { signal: 'SIGTERM' },
    { groupStopped: false },
    { supervisorFailure: 'timeout' },
    { processTreeStopped: false },
  ];
  for (const change of changes) {
    expect(
      e.proposal(host, { ...failure, details: { ...failure.details, ...change } }),
    ).toBeUndefined();
  }
  for (const outcome of ['succeeded', 'cancelled', 'outcome_unknown'])
    expect(e.proposal(host, { ...failure, outcome })).toBeUndefined();
});
test('a diagnostic proposes only the applicable network or temporary capability', () => {
  const g = (...text: string[]) => scan(...text).proposal(host, failure)?.grant;
  expect(g('connect EPERM 127.0.0.1:3241')).toMatchObject({
    kind: 'seatbelt',
    network: 'localhost',
    executableTemp: false,
  });
  expect(g('connect EACCES https://example.invalid')).toMatchObject({
    kind: 'seatbelt',
    network: 'public_https',
  });
  expect(g('listen EPERM 127.0.0.1:0\nconnect EACCES https://example.invalid')).toBeUndefined();
  expect(g('spawn /private/job/helper EPERM')).toMatchObject({
    network: 'none',
    executableTemp: true,
  });
  expect(g('spawn /private/job-other/helper EPERM')).toBeUndefined();
  expect(g('open /private/job/helper EPERM')).toBeUndefined();
  expect(g('Permission denied')).toBeUndefined();
  expect(g('listen EADDRINUSE 127.0.0.1:2121')).toBeUndefined();
  expect(g('error: Failed to start server. Is port 9000 in use?')).toBeUndefined();
  expect(g('error: Failed to start server. Is port 0 in use?')).toMatchObject({
    network: 'local_ip',
  });
  expect(
    g('  socket.bind(("127.0.0.1",0))\nPermissionError: [Errno 1] Oper', 'ation not permitted'),
  ).toMatchObject({ network: 'local_ip' });
  expect(g('sandbox-exec: sandbox_apply: invalid profile\nopen EPERM')).toBeUndefined();
  expect(g('listen EPERM\nspawn /private/job/exec EPERM')).toMatchObject({
    network: 'local_ip',
    executableTemp: true,
  });
});
test('runtime verdict is required exclusively on an independent recovery assessment', () => {
  const answer = {
    risk: 'medium',
    authorization: 'medium',
    prohibited: false,
    scopeMatch: 'matched',
    reason: 'Local test',
    recommendation: 'Inspect test result',
  };
  const repeat = JSON.stringify({ ...answer, recovery: 'safe_to_repeat' });
  expect(() => readAssessment(repeat)).toThrow();
  expect(() => readAssessment(JSON.stringify(answer), true)).toThrow();
  expect(readAssessment(repeat, true)).toMatchObject({ recovery: 'safe_to_repeat' });
  expect(() => readAssessment(JSON.stringify({ ...answer, recovery: 'retry' }), true)).toThrow();
});
