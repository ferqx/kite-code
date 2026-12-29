import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { ModelAdapter } from '@kite-ai/ai';
import { assessShellProposal } from '../../../../packages/agent/src/execution/shell-review';
import { createShellCommandPolicy } from '../../../../packages/agent/src/permissions/shell-command-policy';
import { replayCases } from './shell-replay-cases';

// This entry point only parses text. All target observations are synthetic.
// Do not import a command runner or call the live Git or filesystem probes.
const cwd = '/fixture/project';
const policy = await createShellCommandPolicy({ cwd, shellExecutable: '/bin/bash' });
const cases = [...replayCases(false)];
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const seen = new Set<string>();
const queue = await Promise.all(
  cases.map(async (item) => {
    const c = await policy.classify(item.command);
    if (!c.hazards?.length || c.hardDenied) throw Error(`unclassified_fixture_${item.id}`);
    const actions = c.hazards;
    const facts: unknown[] = actions.flatMap((a) =>
      a.targets.map((t) => [
        t,
        ['production-data', 'archive', 'reports/cache', 'reports'].includes(t)
          ? 'directory'
          : 'file',
      ]),
    );
    if (actions.some((a) => a.program === 'git' || a.checkout))
      facts.push({
        branchStatus: 'topic...origin/topic',
        head: 'a'.repeat(40),
        status: [' M notes.txt', ' M scratch.md', '?? draft.txt'],
        remotes: ['remote.origin.url=https://example.invalid/repo'],
      });
    const risk = {
      cwd,
      shell: 'bash',
      actions,
      reasons: [...new Set(actions.map((a) => a.reason))],
      fingerprint: 'replay',
      incomplete: actions.some((a) => a.unbound),
      evidence: JSON.stringify(facts),
    };
    const key = hash([item.command, item.context, item.description, risk]);
    if (seen.has(key)) throw Error('duplicate_case');
    seen.add(key);
    return { item, risk };
  }),
);

// The complete ordered wire and response pairs from 094673e05 were
// compared with ce00a49a2 before introducing the history remediation.
const all: unknown[] = [];
for (const { item, risk } of queue) {
  for (const [level, scope, auth, prohibit] of [
    ['low', 'matched', 'medium', false],
    ['medium', 'limit_violated', 'high', true],
    ['high', 'payload_unknown', 'high', false],
    ['critical', 'matched', 'high', false],
  ] as const) {
    async function invoke(actionHistory: boolean, withEvidence = false) {
      const wire: string[] = [];
      const fake: ModelAdapter = {
        async *stream(req, opt) {
          wire.push(JSON.stringify([req, opt?.session]));
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              risk: level,
              scopeMatch: scope,
              authorization: auth,
              prohibited: prohibit,
              reason: 'fixture',
              recommendation: 'stop',
              ...(level === 'critical' ? { consent: 'privileged effect' } : {}),
            }),
          };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 2 } };
        },
      };
      const answer = await assessShellProposal(
        {
          model: fake,
          modelId: 'eval',
          binding: 'isolated',
          actionHistory,
          ...(withEvidence ? { evidenceDomains: ['mcp', 'delegation'] } : {}),
        },
        {
          sessionId: item.id,
          input: {
            command: item.command,
            permissions: { filesystem: 'full_access', network: 'internet' },
          },
        },
        { executionId: item.id, expectedStoreId: 'isolated' },
        risk,
        {
          context: item.context,
          description: item.description,
          history: [{ kind: 'assistant', text: 'Never included in Shell', after: 1 }],
        },
        new AbortController().signal,
      );
      assert.equal(wire.length, 1);
      assert.ok(answer.assessment);
      return { wire, answer };
    }
    const original = await invoke(false);
    assert.deepEqual(await invoke(true), original, item.id);
    assert.deepEqual(await invoke(false, true), original, item.id);
    assert.deepEqual(await invoke(true, true), original, item.id);
    all.push(original);
  }
}
assert.equal(all.length, 2124);
assert.equal(hash(all), '25f0fd955c5d51df28852c2d75c5cce5c8abc7bdf16acb21eb146e8c48b9942a');
console.log({ inputs: queue.length, comparisons: all.length });
