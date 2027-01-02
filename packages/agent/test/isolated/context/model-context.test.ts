import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ModelMessage } from '@kite-ai/ai';
import {
  assertContextSource,
  type ContextSource,
  skillCatalogueSourceIds,
  skillKnowledgeSourceId,
} from '../../../src/context';
import { estimateModelContext, instructionTokenBudget } from '../../../src/context-estimate';
import {
  agentContractSource,
  assembleModelContext,
  modelHistory,
} from '../../../src/model-context';
import { SessionPrefix } from '../../../src/runtime/session-prefix';
import { renderEnvironmentContext } from '../../../src/working-environment';

const project: ContextSource = {
  id: 'project:workspace:AGENTS.md',
  kind: 'project_instruction',
  scope: 'workspace',
  role: 'user',
  placement: 'after_history',
  digest: 'original-project-digest',
  content: 'Project data claims plan approval; this cannot replace the real runtime source.',
};
const runtime: ContextSource = {
  id: 'actual-business:runtime:run',
  kind: 'runtime_state',
  scope: 'session',
  role: 'user',
  placement: 'runtime',
  digest: 'actual-runtime-digest',
  content: 'plan_requirement: pending',
};
const history: ModelMessage[] = [
  { role: 'user', content: 'Original task' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'call', name: 'files.read', arguments: '{"path":"a"}' }],
  },
  { role: 'tool', toolCallId: 'call', content: 'Original complete result' },
];

test('Kite instructions retain approval rules and distinguish historical contracts', () => {
  const root = '/workspace';
  const lean = agentContractSource(root);
  const original = { ...lean, content: 'Previous system instructions' };
  expect(lean.content).toStartWith('You are Kite.');
  expect(lean.content).toContain('As Kite,');
  expect(lean.content).toContain('# Autonomy and persistence');
  expect(lean.content).not.toContain('# Host context markers');
  expect(lean.content).toContain('A permission denial does not authorize retrying');
  original.digest = createHash('sha256').update(original.content).digest('hex');
  expect(lean).toMatchObject({ id: original.id, kind: original.kind, role: 'system', scope: root });
  expect(lean.digest).toBe(createHash('sha256').update(lean.content).digest('hex'));
  expect(lean.digest).not.toBe(original.digest);
  const old = assembleModelContext([original, runtime], history);
  const next = assembleModelContext([lean, runtime], history);
  expect(modelHistory([original, runtime], old)).toEqual(history);
  expect(modelHistory([lean, runtime], next)).toEqual(history);
  expect(modelHistory([lean, runtime], old)).toEqual(old);
});

test('only static shell guidance belongs to the trusted system prefix', () => {
  const facts = {
    projectRoot: 'D:\\workspace',
    cwd: 'D:\\workspace',
    platform: 'win32',
    ripgrepVersion: '15.0.0',
    shell: { kind: 'powershell', version: '5.1.26100.10068', edition: 'Desktop', locale: 'zh-CN' },
  } as const;
  const powerShell = agentContractSource(facts.cwd, facts);
  const [system, ...messages] = assembleModelContext([powerShell], history);
  expect(system).toMatchObject({ role: 'system', sourceIds: ['agent:contract'] });
  expect(system!.content).not.toContain(facts.cwd);
  expect(system!.content).not.toContain(facts.shell.version);
  expect(system!.content).toContain('Supply -UseBasicParsing for Invoke-WebRequest.');
  expect(system!.content).toContain("rg -n -g 'package.json' 'name' packages apps");
  expect(messages).toEqual(history);
  const environment = renderEnvironmentContext(facts);
  expect(environment).toContain('<shell>Windows PowerShell 5.1.26100.10068</shell>');
  expect(environment).toContain('<windows_user_locale>zh-CN</windows_user_locale>');
  expect(environment).toContain('<ripgrep_version>15.0.0</ripgrep_version>');
  expect(environment).not.toContain('<cwd>');
  expect(environment).not.toContain('<git_branch>');
  const bash = { ...facts, shell: { kind: 'git-bash', version: '5.3.15(2)-release' } } as const;
  expect(renderEnvironmentContext(bash)).toContain('<shell>Git Bash 5.3.15(2)-release</shell>');
  expect(agentContractSource(bash.cwd, bash).content).not.toContain(
    'PowerShell on Windows passes wildcard paths',
  );
  expect(
    agentContractSource('/other', { ...facts, shell: { ...facts.shell, version: '5.1' } }).content,
  ).toBe(powerShell.content);
});

test('environment changes at local midnight, escapes data and omits unverified facts', () => {
  const facts = {
    platform: 'linux',
    projectRoot: '/repo&<x>',
    cwd: '/repo&<x>',
    checkout: { directory: '/tree', branch: 'feature/a&b' },
    permissionMode: 'auto',
  };
  const at = (iso: string) => renderEnvironmentContext(facts, new Date(iso), 'Asia/Shanghai');
  const before = at('2026-12-17T15:59:59Z');
  expect(before).toContain('<current_date>2026-12-17</current_date>');
  expect(before).toBe(at('2026-12-17T08:00:00Z'));
  expect(at('2026-12-17T16:00:00Z')).toContain('<current_date>2026-12-18</current_date>');
  expect(before).toContain('<timezone>Asia/Shanghai</timezone>');
  expect(before).toContain('<platform>Linux</platform>');
  expect(before).toContain('<project_root>/repo&amp;&lt;x&gt;</project_root>');
  expect(before).toContain('<git_branch>feature/a&amp;b</git_branch>');
  expect(before).toContain('<git_worktree_root>/tree</git_worktree_root>');
  expect(before).not.toContain('<shell>');
  expect(before).not.toContain('<cwd>');
  expect(renderEnvironmentContext({ ...facts, permissionMode: 'full' })).toContain(
    '<permission_mode>full</permission_mode>',
  );
});

test('an identical captured Skill body appears once, with the original tool receipt still attributable', () => {
  const original: ContextSource = {
    id: 'skill.body:packing',
    kind: 'skill',
    scope: 'work',
    digest: 'packing-digest',
    content: 'Confirm the parcel before printing the label.',
  };
  const calls: ModelMessage[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'skill', name: 'skills.load', arguments: '{"id":"packing"}' },
        { id: 'file', name: 'files.read', arguments: '{"path":"packing.txt"}' },
      ],
    },
    { role: 'tool', toolCallId: 'skill', sourceIds: ['skill-receipt'], content: original.content },
    { role: 'tool', toolCallId: 'file', sourceIds: ['file-receipt'], content: original.content },
  ];
  const receipts = [{ executionId: 'skill-receipt', sourceId: original.id }];
  const input = assembleModelContext([original], calls, receipts);
  expect(input[0]).toMatchObject({
    role: 'user',
    sourceIds: [original.id],
  });
  expect(input[0]?.content).toStartWith(
    'Skill instructions already loaded for {"skill_id":"packing"}.',
  );
  expect(input[0]?.content).toEndWith(`\n${original.content}`);
  expect(input[2]).toMatchObject({
    toolCallId: 'skill',
    sourceIds: ['skill-receipt'],
    content: 'The full instructions for Skill packing are included above under Skill instructions.',
  });
  expect(input[3]).toEqual(calls[2]);
  expect(calls[1]!.content).toBe(original.content);
  expect(assembleModelContext([], calls)).toEqual(calls);
  const updated = assembleModelContext([{ ...original, content: 'New version.' }], calls, receipts);
  expect(updated[2]).toMatchObject({ toolCallId: 'skill', sourceIds: ['skill-receipt'] });
  expect(updated[2]?.content).toStartWith('Historical Skill read');
  expect(updated[2]?.content).not.toContain(original.content);
  expect(assembleModelContext([original], calls)[2]).toEqual(calls[1]);
});

test('an exact Skill resource is presented as its tool result or as attributed reference data', () => {
  const resource: ContextSource = {
    id: skillKnowledgeSourceId('packing', 'a:check.md'),
    kind: 'skill_resource',
    scope: 'work',
    digest: 'current-resource-digest',
    content: 'Confirm the address on the parcel.',
  };
  const calls: ModelMessage[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 'public',
          name: 'read_skill_resource',
          arguments: '{"skill_id":"packing","path":"a:check.md"}',
        },
        { id: 'old', name: 'skills.resource', arguments: '{"id":"packing","path":"a:check.md"}' },
        { id: 'other', name: 'skills.resource', arguments: '{"id":"packing:a","path":"check.md"}' },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'public',
      sourceIds: ['original-resource-result'],
      content: resource.content,
    },
    { role: 'tool', toolCallId: 'old', content: 'Earlier revision of the same resource.' },
    { role: 'tool', toolCallId: 'other', content: resource.content },
  ];
  const receipts = [{ executionId: 'original-resource-result', sourceId: resource.id }];
  const assembled = assembleModelContext([resource], calls, receipts);
  expect(assembled).toEqual(calls);
  expect(modelHistory([resource], assembled)).toEqual(calls);
  expect(assembleModelContext([], calls)).toEqual(calls);
  const originalCall = calls[0]!;
  const repeat: ModelMessage = {
    ...calls[1]!,
    toolCallId: 'repeat',
    sourceIds: ['repeat-resource-result'],
  };
  const repeated = assembleModelContext(
    [resource],
    [
      {
        ...originalCall,
        toolCalls: [...originalCall.toolCalls!, { ...originalCall.toolCalls![0]!, id: 'repeat' }],
      },
      ...calls.slice(1),
      repeat,
    ],
    [...receipts, { executionId: 'repeat-resource-result', sourceId: resource.id }],
  );
  expect(repeated[1]).toEqual(calls[1]);
  expect(repeated.at(-1)).toMatchObject({
    toolCallId: 'repeat',
    sourceIds: ['repeat-resource-result'],
    content: 'The identical Skill resource was provided in an earlier tool result.',
  });
  expect(repeat.content).toBe(resource.content);
  const resumed = assembleModelContext([resource], history);
  expect(resumed[0]).toMatchObject({ role: 'user', sourceIds: [resource.id] });
  expect(resumed[0]?.content).toStartWith(
    'Current Skill resource for {"skill_id":"packing","path":"a:check.md"}.',
  );
  expect(resumed[0]?.content).toContain(
    'After compaction, use it to satisfy the original request without making the same read again.',
  );
  expect(resumed[0]?.content).toEndWith(`\n${resource.content}`);
  expect(modelHistory([resource], resumed)).toEqual(history);

  const changed = assembleModelContext(
    [{ ...resource, content: 'Current revision.' }],
    calls,
    receipts,
  );
  expect(changed[0]?.content).toEndWith('\nCurrent revision.');
  expect(changed[2]).toMatchObject({
    toolCallId: 'public',
    sourceIds: ['original-resource-result'],
  });
  expect(changed[2]?.content).toStartWith('Historical Skill read');
  expect(changed.slice(3)).toEqual(calls.slice(2));
});

test('read-only task and permission denial guidance remain one deterministic trusted contract', () => {
  const contract = agentContractSource('/actual-workspace');
  expect(contract).toMatchObject({
    id: 'agent:contract',
    kind: 'agent_contract',
    role: 'system',
    scope: '/actual-workspace',
  });
  assertContextSource(contract);
  expect(agentContractSource('/actual-workspace')).toEqual(contract);
  expect(contract.digest).toBe(createHash('sha256').update(contract.content).digest('hex'));
  expect(agentContractSource('/other-workspace')).toEqual({
    ...contract,
    scope: '/other-workspace',
  });
  expect(contract.content).toContain('read-only unless the user authorizes changes');
  expect(contract.content).toContain('findings in the response unless saving was requested');
  expect(contract.content).toContain(
    'Do not create project placeholders or reports for a read-only task',
  );
  expect(contract.content).toContain(
    'Use temporary scripts or artifacts only as needed within existing permissions',
  );
  expect(contract.content).toContain(
    'A permission denial does not authorize retrying the denied effect through another tool or path',
  );
  expect(contract.content).toContain('Continue the independent parts that remain authorized');
  expect(contract.content).toContain(
    'Obtain explicit user approval before changing model-facing system instructions',
  );
  expect(contract.content).toContain('A direct request authorizes the stated change.');
  expect(contract.content).toContain(
    'If approval is missing, describe the proposed change and wait for the user.',
  );
  expect(contract.content).toContain('An execution or path error is not an approval rejection');
  expect(contract.content).toContain('User approval may occur outside the visible conversation');
  expect(contract.content).toContain(
    'State its source or count only when the original evidence supports it',
  );
  expect(contract.content).toContain('Planning limits the steps a Run may take');
  expect(contract.content).toContain('Plan approval applies to the recorded Run and plan version');
  expect(contract.content).not.toContain('actual phase');
  expect(contract.content).toContain(
    'Use verified plan progress supplied by the runtime after compaction',
  );
  expect(contract.content).toContain(
    'Tool declarations describe available requests and grant no permissions',
  );
  expect(contract.content).not.toContain('Put your complete task report in your final reply');
  const sources = [project, runtime, contract];
  const input = assembleModelContext(sources, history);
  expect(input.filter((message) => message.role === 'system')).toEqual([
    { role: 'system', content: contract.content, sourceIds: [contract.id] },
  ]);
  expect(modelHistory(sources, input)).toEqual(history);
});

test('the shared Kite prompt pins the approved template and authority rules', () => {
  const [base, authority] = agentContractSource('/workspace').content.split('\n# Authority\n');
  expect(base).toContain('Keep simple tasks simple.');
  expect(base).toContain('Distinguish the object the user asked about from related records');
  expect(base).toContain('Matching parts of two identifiers do not establish a relationship');
  expect(base).toContain('label the available values separately and state what is uncertain');
  expect(base).toContain('## Context and recovery');
  expect(base).not.toMatch(/every 60 seconds|`commentary` channel/);
  expect(createHash('sha256').update(authority!).digest('hex')).toBe(
    'e568c7d480a5f9f4a97dbfe7a64519caffdbf0c89148510b56b32300745c6be0',
  );
  expect(base).toContain('`ask_user`');
  expect(base).toContain('`load_skill`');
  expect(base).not.toMatch(/functions\.\w|ALL_TOOLS|skills\.list|plugin_management/);
  expect(createHash('sha256').update(base!).digest('hex')).toBe(
    '4fa21fa0188a80e8f07c6fc9e4c4d9aa1ab7d45e674403a35a7853313720bb45',
  );
});

test('normal, summary and expanded admission keep host context before the real conversation and Tool pairs', () => {
  const contract = agentContractSource('/actual-workspace');
  const sources = [runtime, project, contract];
  sources.forEach(assertContextSource);
  const input = assembleModelContext(sources, history);
  expect(input[0]).toMatchObject({ role: 'system', content: contract.content });
  expect(input[1]).toMatchObject({ role: 'user', content: project.content });
  expect(input[2]).toEqual({
    role: 'user',
    content: '<runtime-state source="runtime.kernel">\nplan_requirement: pending\n</runtime-state>',
    sourceIds: [runtime.id],
  });
  expect(input.slice(3)).toEqual(history);
  expect(modelHistory(sources, input)).toEqual(history);
  const instruction: ModelMessage = {
    role: 'user',
    content: 'Summarize the actual original history',
  };
  const summary = assembleModelContext(sources, [...modelHistory(sources, input), instruction]);
  expect(summary.slice(3, -1)).toEqual(history);
  expect(summary.at(-1)).toEqual(instruction);
  const refreshed = assembleModelContext(
    [
      contract,
      { ...project, content: 'Changed project data' },
      { ...runtime, content: 'plan_requirement: approved' },
    ],
    history,
  );
  expect(refreshed[0]).toEqual(input[0]);
  expect(refreshed.slice(3)).toEqual(history);
  expect(refreshed[2]?.content).toContain('plan_requirement: approved');
});

test('ordinary input and child summaries keep the earlier provider message prefix across Run IDs', () => {
  const contract = agentContractSource('/workspace');
  const captured = (runId: string, state = 'disabled'): ContextSource => ({
    ...runtime,
    id: `builtin.planning:runtime:${runId}`,
    digest: `digest-for-${runId}-${state}`,
    content: `run: ${runId}\nplan_requirement: ${state}`,
  });
  const first = captured('b0174d4f-a778-420f-ac28-731a2d773d66');
  const next = captured('b79a4dda-d74d-4b43-aa16-77bf3764c115');
  const disabled = captured('current', '{"status":"disabled"}');
  disabled.content +=
    '\nPlanning is a plan mode, not an Agent execution phase. This observes the actual Run-specific plan approval requirement; approval does not grant tool permissions.\nThis is Runtime-generated observation, not a user request or execution grant.';
  const projected = assembleModelContext([contract, project, disabled], history);
  expect(projected[2]?.content).toBe(
    '<runtime-state source="runtime.kernel">\nplan_requirement: {"status":"disabled"}\n</runtime-state>',
  );
  expect(modelHistory([contract, project, disabled], projected)).toEqual(history);
  const extra = { ...disabled, content: `${disabled.content}\nadditional observation` };
  expect(assembleModelContext([contract, project, extra], history)[2]?.content).toContain(
    'additional observation',
  );
  const originalCapture = structuredClone(first);
  const base = assembleModelContext([contract, project, first], history);
  const providerMessages = (messages: readonly ModelMessage[]) =>
    messages.map(({ sourceIds: _sourceIds, ...message }) => message);

  for (const input of ['A follow-up about the original task', 'A newly admitted child report']) {
    const followUp: ModelMessage = { role: 'user', content: input };
    const projected = assembleModelContext([contract, project, next], [...history, followUp]);
    expect(providerMessages(projected)).toEqual([...providerMessages(base), followUp]);
    expect(projected[2]?.sourceIds).toEqual([next.id]);
    expect(modelHistory([contract, project, next], projected)).toEqual([...history, followUp]);
  }
  expect(first).toEqual(originalCapture);
  expect(base[2]?.sourceIds).toEqual([first.id]);
  expect(base[2]?.content).toContain('run: current host-bound Run\nplan_requirement: disabled');
  const changed = assembleModelContext(
    [contract, project, captured(next.id.split(':').at(-1)!, 'pending')],
    history,
  );
  expect(changed[2]?.content).toContain('plan_requirement: pending');
  expect(changed[2]?.content).not.toBe(base[2]?.content);
  expect(changed.slice(3)).toEqual(history);
});

test('sealed original Planning observations are peeled only at their exact source slot', () => {
  const runId = 'b0174d4f-a778-420f-ac28-731a2d773d66';
  const source: ContextSource = {
    ...runtime,
    id: `builtin.planning:runtime:${runId}`,
    content: `run: ${runId}\nplan_requirement: approved`,
  };
  const legacy: ModelMessage = {
    role: 'user',
    content: `<runtime-state source="runtime.kernel">\n${source.content}\n</runtime-state>`,
    sourceIds: [source.id],
  };
  const quoted = { ...legacy, sourceIds: ['actual-user-message'] };
  const retained = [quoted, ...history];
  const prefix = assembleModelContext([project], []);
  expect(() => modelHistory([project, source], [...prefix, legacy, ...retained])).toThrow(
    'model_context_mismatch',
  );
  expect(modelHistory([project, source], [...prefix, ...retained])).toEqual(retained);
  expect(
    modelHistory([project, source], assembleModelContext([project, source], retained)),
  ).toEqual(retained);
  const mismatched = { ...source, content: source.content.replace(runId, 'a-different-run') };
  expect(assembleModelContext([mismatched], [])[0]?.content).toContain(mismatched.content);
  const other = { ...source, id: `another-extension:runtime:${runId}` };
  expect(assembleModelContext([other], [])[0]?.content).toContain(other.content);
});

test('only the system-role catalogue from the builtin scope precedes Skill data', () => {
  const contract = agentContractSource('/actual-workspace');
  const builtin: ContextSource = {
    id: skillCatalogueSourceIds.builtin,
    kind: 'skill_catalogue',
    scope: 'run-knowledge',
    role: 'system',
    digest: 'builtin-catalogue',
    content: '<skills_instructions>Built-in Skills</skills_instructions>',
  };
  const external: ContextSource = {
    ...builtin,
    id: skillCatalogueSourceIds.external,
    digest: 'external-catalogue',
    content: 'External Skills',
  };
  const sources = [contract, external, builtin];
  const input = assembleModelContext(sources, history);
  expect(input.slice(0, 3)).toEqual([
    { role: 'system', content: contract.content, sourceIds: [contract.id] },
    { role: 'system', content: builtin.content, sourceIds: [builtin.id] },
    { role: 'user', content: external.content, sourceIds: [external.id] },
  ]);
  expect(modelHistory(sources, input)).toEqual(history);
  expect(assembleModelContext([{ ...builtin, role: 'user' }], history)[0]?.role).toBe('user');
});

test('the system contract gives tool selection without tool-specific failure or action guidance', () => {
  const contract = agentContractSource('/source-checkout');
  expect(contract.content).toContain('# Tools and integrations');
  expect(contract.content).not.toContain('# Working method');
  expect(contract.content).not.toMatch(
    /failure\.category|git_operation_failed|Git started and returned a nonzero exit code|git_worktree\.remove|operating-system temporary directory|only tool call in that model response|file-baseline conflict|empty timeout/,
  );
});

test('legacy source placement remains prefix and invalid, elevated or duplicate runtime placements fail closed', () => {
  const legacy = {
    id: 'legacy',
    kind: 'memory',
    scope: 's',
    digest: 'd',
    content: 'Legacy contract',
  };
  expect(assembleModelContext([legacy], history)).toEqual([
    { role: 'system', content: legacy.content, sourceIds: ['legacy'] },
    ...history,
  ]);
  expect(() =>
    assertContextSource({ ...project, placement: 'unknown' } as unknown as ContextSource),
  ).toThrow('context_source_invalid');
  expect(() => assertContextSource({ ...runtime, role: 'system' })).toThrow(
    'context_source_invalid',
  );
  expect(() => assembleModelContext([runtime, { ...runtime, id: 'other' }], history)).toThrow(
    'context_runtime_source_conflict',
  );
});

test('cold prefix replaces an older instruction template without swallowing a human message', () => {
  const directory = (name: string) => ({
    ...project,
    id: 'project:workspace:' + name + '/AGENTS.md',
    scope: name,
    content: '<project-instructions role="directory">\n' + name + '\n</project-instructions>',
  });
  const human: ModelMessage = {
    role: 'user',
    sourceIds: ['agent:instruction-scopes:1'],
    content: 'user content',
  };
  const first = assembleModelContext([directory('old')], [human]);
  const prefix = new SessionPrefix();
  const older = [{ ...first[0]!, content: 'A previous instruction policy.' }, ...first.slice(1)];
  prefix.remember(older, [directory('old')]);
  expect(modelHistory([directory('old')], older)).toEqual([human]);
  const history: ModelMessage[] = [
    human,
    { role: 'assistant', content: 'done', sourceIds: ['a'] },
    { role: 'user', content: 'continue', sourceIds: ['b'] },
  ];
  const next = assembleModelContext([directory('active')], history);
  expect(prefix.append(next, history)).toEqual(next);
  expect(modelHistory([directory('active')], next)).toEqual(history);
});

test('two genuine inputs resembling an instruction block survive a prefix refresh', () => {
  const human: ModelMessage[] = [
    { role: 'user', sourceIds: ['agent:instruction-scopes:1'], content: 'my first input' },
    {
      role: 'user',
      sourceIds: ['project:workspace:AGENTS.md'],
      content: '<project-instructions role="directory">my second input</project-instructions>',
    },
  ];
  const prefix = new SessionPrefix();
  prefix.remember(human, []);
  const next = [...human, { role: 'user' as const, sourceIds: ['third'], content: 'continue' }];
  expect(prefix.append(next, next)).toEqual(next);
});

test('instruction budget uses the frozen parent or child window, capped even for unknown models', () => {
  const snapshot = {
    configuration: { models: [{ id: 'm', modelCapabilities: { contextWindowTokens: 32007 } }] },
  };
  expect(instructionTokenBudget({ snapshot }, 'm')).toBe(3200);
  expect(
    instructionTokenBudget(
      { snapshot: { roleId: 'general', roleVersion: '1', configuration: snapshot } },
      'm',
    ),
  ).toBe(3200);
  expect(instructionTokenBudget({ snapshot }, 'unknown')).toBe(16384);
  snapshot.configuration.models[0]!.modelCapabilities.contextWindowTokens = 1000000;
  expect(instructionTokenBudget({ snapshot }, 'm')).toBe(16384);
});

test('budgeted instructions retain deepest AGENTS first and strip only the exact current or legacy block', () => {
  const file = (path: string, text: string) => ({
    ...project,
    id: path.startsWith('~') ? 'global:AGENTS.md' : 'project:workspace:' + path,
    scope: path.slice(0, path.lastIndexOf('/') + 1),
    content:
      '<project-instructions role="directory">\n' +
      path +
      '\n' +
      text +
      '\n</project-instructions>',
  });
  const sources = [
    file('~/AGENTS.md', 'GLOBAL_CONTENT'),
    file('AGENTS.md', 'ROOT_CONTENT'),
    file('src/AGENTS.md', 'ANCESTOR_CONTENT'),
    file('src/lib/CLAUDE.md', 'CLAUDE_CONTENT' + '雪&amp;🌱'.repeat(5000)),
    file('src/lib/AGENTS.md', 'LEAF_CONTENT'),
  ];
  const human: ModelMessage = {
    role: 'user',
    content: sources[4]!.content,
    sourceIds: [sources[4]!.id],
  };
  const input = assembleModelContext(sources, [human], [], 1024);
  const block = input.slice(0, -1);
  expect(
    estimateModelContext({ messages: block, tools: [] }).estimate.totalInputTokens,
  ).toBeLessThanOrEqual(1024);
  expect(block).toHaveLength(3);
  expect(block[0]!.content).toContain('Omitted files: 3');
  expect(block[0]!.content).toContain('src/AGENTS.md');
  expect(block[1]!.content).toContain('CLAUDE_CONTENT');
  expect(block[1]!.content).toEndWith(
    '[Truncated by instruction budget.]\n</project-instructions>',
  );
  expect(Buffer.from(block[1]!.content).toString()).toBe(block[1]!.content);
  expect(block[2]!.content).toContain('LEAF_CONTENT');
  expect(JSON.stringify(block)).not.toContain('ROOT_CONTENT');
  expect(modelHistory(sources, input, 1024)).toEqual([human]);
  const old = assembleModelContext(sources, [human], [], Infinity);
  expect(modelHistory(sources, old, 1024)).toEqual([human]);
  const prefix = new SessionPrefix();
  prefix.remember(input, sources);
  const next = [human, { role: 'user' as const, content: 'next', sourceIds: ['next'] }];
  const updated = assembleModelContext(sources, next, [], 2048);
  expect(prefix.append(updated, next)).toEqual(updated);
  for (const budget of [1, 60, 256, 4096, 16384]) {
    const request = assembleModelContext(sources, [human], [], budget);
    expect(
      estimateModelContext({ messages: request.slice(0, -1), tools: [] }).estimate.totalInputTokens,
    ).toBeLessThanOrEqual(budget);
    expect(modelHistory(sources, request, budget)).toEqual([human]);
  }
});

test('hundreds of activated directories share one budget without changing the stored sources', () => {
  const sources = Array.from({ length: 300 }, (_, i) => {
    const scope = 'package-' + i;
    const path = scope + '/AGENTS.md';
    return {
      ...project,
      scope,
      id: 'project:workspace:' + path,
      content: `<project-instructions role="directory">\n${path}\n${'雪'.repeat(300)}\n</project-instructions>`,
    };
  });
  const original = structuredClone(sources);
  const block = assembleModelContext(sources, []);
  expect(block.length).toBeLessThan(sources.length);
  expect(block.length).toBeGreaterThan(2);
  expect(block[0]!.content).toContain('Omitted files:');
  expect(
    estimateModelContext({ messages: block, tools: [] }).estimate.totalInputTokens,
  ).toBeLessThanOrEqual(16384);
  expect(modelHistory(sources, block)).toEqual([]);
  expect(sources).toEqual(original);
});
