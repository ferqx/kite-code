import { expect, test } from 'bun:test';
import type { AgentRuntime } from '@kite-ai/agent';
import type { ToolContext } from '@kite-ai/agent/extensions';
import type { McpSkillSource } from '@kite-ai/agent/mcp';
import { createMcpSkills } from '../../src/mcp-skills';
import { skillSearch } from '../../src/skill-search';

function fixture() {
  const owner = {
    sessionId: 's',
    runId: 'r',
    storeId: 'db',
    subjectId: 'user',
    runtime: {} as AgentRuntime,
  };
  const context = { ...owner, signal: AbortSignal.timeout(5000) } as unknown as ToolContext;
  const source = {
    serverId: 'docs',
    label: 'Docs',
    identity: 'one',
    async assertFresh() {},
  } as McpSkillSource;
  const sources = new Map([['docs', source]]);
  const rows = ['alpha', 'beta'].map((name) => ({
    uri: `skill://docs/${name}/SKILL.md`,
    description: 'test',
    name,
    version: '1',
    dynamic: false,
  }));
  let hold: Promise<void> | undefined;
  let reads = 0;
  const remote = createMcpSkills(async (_source, _scope, selection) => {
    const wait = hold;
    hold = undefined;
    await wait;
    if (selection) reads++;
    return {
      executionId: 'j',
      result: selection
        ? { text: 'body', verified: true, uri: selection.skill.uri, resources: [] }
        : rows,
    };
  });
  remote.bind({ ...owner }, sources);
  const hidden = new Set<string>();
  const search = skillSearch(
    async () => [],
    async (id) => hidden.has(id),
    remote,
  );
  return {
    rows,
    hidden,
    hold(value: Promise<void>) {
      hold = value;
    },
    reset() {
      owner.runId += 'x';
      remote.bind({ ...owner }, sources);
      Object.assign(context, { runId: owner.runId });
    },
    get reads() {
      return reads;
    },
    load: (id: string) => remote.load(id, context),
    async search(query: string, limit = 20, cursor?: string) {
      const result = await search.execute({ query, limit, ...(cursor ? { cursor } : {}) }, context);
      return result.outcome === 'succeeded' ? JSON.parse(result.content) : result.content;
    },
  };
}
test('only returned remote IDs are loadable across query, paging, invalid cursor and disabled filters', async () => {
  const f = fixture();
  const beta = (await f.search('beta')).items[0].skill_id;
  f.reset();
  await f.search('alpha');
  expect((await f.load(beta)).outcome).toBe('failed');
  const page = await f.search('', 1);
  expect((await f.load(beta)).outcome).toBe('failed');
  expect(await f.search('', 1, 'bad')).toBe('skill_search_cursor_invalid');
  expect((await f.load(beta)).outcome).toBe('failed');
  f.hidden.add(beta);
  await f.search('beta');
  expect((await f.load(beta)).outcome).toBe('failed');
  expect(f.reads).toBe(0);
  f.hidden.clear();
  expect((await f.search('', 1, page.next_cursor)).items[0].skill_id).toBe(beta);
  expect((await f.load(beta)).outcome).toBe('succeeded');
  f.rows.pop();
  await f.search('alpha');
  expect((await f.load(beta)).outcome).toBe('failed');
});
test('overlapping searches each publish their own results', async () => {
  const f = fixture();
  const gate = Promise.withResolvers<void>();
  f.hold(gate.promise);
  const first = f.search('alpha');
  const second = await f.search('beta');
  gate.resolve();
  const page = await first;
  expect(page.items[0]?.name).toBe('alpha');
  expect(second.items[0]?.name).toBe('beta');
  for (const match of [page, second])
    expect((await f.load(match.items[0].skill_id)).outcome).toBe('succeeded');
});
