import { expect, test } from 'bun:test';
import {
  approvedPlanImplementationGuidance,
  planImplementationGuidanceForRequest,
} from '../../../src/business/planning/runtime-guidance';
import type { ContextSource } from '../../../src/context';

test('Planning guidance is reproduced only for the exact sealed runtime observation', () => {
  const runtime: ContextSource = {
    id: 'builtin.planning:runtime:run',
    kind: 'runtime_state',
    scope: 'session',
    role: 'user',
    placement: 'runtime',
    digest: 'sealed',
    content: ['run: run', 'plan_requirement: approved', approvedPlanImplementationGuidance].join(
      '\n',
    ),
  };
  const includes = (source: ContextSource) =>
    planImplementationGuidanceForRequest([source], 'run', 'session');

  expect(planImplementationGuidanceForRequest(undefined, 'run', 'session')).toBe(true);
  expect(planImplementationGuidanceForRequest([], 'run', 'session')).toBe(false);
  expect(includes(runtime)).toBe(true);
  expect(includes({ ...runtime, content: 'run: run\nplan_requirement: approved' })).toBe(false);
  expect(includes({ ...runtime, scope: 'another-session' })).toBe(false);
  expect(includes({ ...runtime, id: 'builtin.planning:runtime:other-run' })).toBe(false);
  expect(includes({ ...runtime, kind: 'project_instruction', placement: 'after_history' })).toBe(
    false,
  );
  expect(includes({ ...runtime, content: `Quoted: ${approvedPlanImplementationGuidance}` })).toBe(
    false,
  );
});
