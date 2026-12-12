import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ModelMessage } from '@kite-ai/ai';
import {
  assertContextSource,
  type ContextSource,
  skillCatalogueSourceIds,
  skillKnowledgeSourceId,
} from '../../../src/context';
import {
  agentContractSource,
  assembleModelContext,
  modelHistory,
} from '../../../src/model-context';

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

test('optional guidance changes only the captured contract, never the old history boundary', () => {
  const root = '/workspace';
  const original = agentContractSource(root);
  const lean = agentContractSource(root, undefined, { collaboration: false, shellSearch: false });
  expect(original.content).toContain('# Collaboration');
  expect(original.content).toContain('When using Shell to search');
  expect(lean.content).not.toContain('Use send_agent_message');
  expect(lean.content).not.toContain('# Collaboration');
  expect(lean.content).not.toContain('When using Shell to search');
  expect(lean.content).toContain('# Evidence');
  expect(lean.content).toContain('# Continuity');
  expect(lean.content).toContain('Create Git worktrees only with git_worktree');
  expect(lean.content).toContain('An automatic rejection does not authorize retrying');
  expect(lean).toMatchObject({ id: original.id, kind: original.kind, role: 'system', scope: root });
  expect(lean.digest).toBe(createHash('sha256').update(lean.content).digest('hex'));
  expect(lean.digest).not.toBe(original.digest);
  const old = assembleModelContext([original, runtime], history);
  const next = assembleModelContext([lean, runtime], history);
  expect(modelHistory([original, runtime], old)).toEqual(history);
  expect(modelHistory([lean, runtime], next)).toEqual(history);
  expect(modelHistory([lean, runtime], old)).toEqual(old);
});

test('the trusted system context separates base instructions from the selected Shell and platform', () => {
  const powerShell = agentContractSource('D:\\workspace', {
    platform: 'win32',
    ripgrepVersion: '15.0.0',
    shell: { kind: 'powershell', version: '5.1.26100.10068', edition: 'Desktop', locale: 'zh-CN' },
  });
  const [system, ...messages] = assembleModelContext([powerShell], history);
  expect(system).toMatchObject({ role: 'system', sourceIds: ['agent:contract'] });
  const environmentHeading = '\n\n# Working environment\n';
  const [instructions, environment] = system!.content.split(environmentHeading);
  expect(instructions).toContain('## Changes to system instructions');
  expect(instructions).not.toContain('Shell:');
  expect(environment).toContain('Workspace root: D:\\workspace');
  expect(environment).toContain('Shell: Windows PowerShell 5.1.26100.10068');
  expect(environment).toContain('Windows user locale: zh-CN');
  expect(environment).toContain('Bundled ripgrep (rg) version: 15.0.0');
  expect(environment).toContain('Supply -UseBasicParsing for Invoke-WebRequest.');
  expect(environment).toContain("rg -n -g 'package.json' 'name' packages apps");
  expect(
    system?.content.match(/prefer rg for text and rg --files for file discovery/g),
  ).toHaveLength(1);
  expect(messages).toEqual(history);

  const bash = agentContractSource('D:\\workspace', {
    platform: 'win32',
    shell: { kind: 'git-bash', version: '5.3.15(2)-release' },
  });
  expect(bash.content.split(environmentHeading)[0]).toBe(instructions);
  expect(bash.content).toContain('Shell: Git Bash 5.3.15(2)-release on Windows');
  expect(bash.content).not.toContain('PowerShell on Windows passes wildcard paths');
  expect(bash.digest).not.toBe(powerShell.digest);

  const posix = agentContractSource('/workspace', {
    platform: 'linux',
    shell: { kind: 'posix', executable: '/bin/sh' },
  });
  expect(posix.content).toContain('Operating system: Linux\nShell: /bin/sh (POSIX)');
  const shellUnavailable = agentContractSource('/workspace', { platform: 'linux' });
  expect(shellUnavailable.content).toContain('Operating system: Linux');
  expect(shellUnavailable.content).not.toContain('Shell:');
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

test('read-only task and automatic rejection guidance remain one deterministic trusted contract', () => {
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
  expect(agentContractSource('/other-workspace').digest).not.toBe(contract.digest);
  expect(contract.content).toContain(
    'When using Shell to search, prefer rg for text and rg --files for file discovery. If the rg command is unavailable, use an appropriate alternative for the current shell.',
  );
  expect(contract.content).toContain('read-only unless the user authorizes changes');
  expect(contract.content).toContain('findings in the response unless saving was requested');
  expect(contract.content).toContain(
    'Do not create project placeholders or reports for a read-only task',
  );
  expect(contract.content).toContain(
    'Use temporary scripts or artifacts only as needed within existing permissions',
  );
  expect(contract.content).toContain(
    'An automatic rejection does not authorize retrying the denied effect through another tool or path',
  );
  expect(contract.content).toContain('Continue the independent parts that remain authorized');
  expect(contract.content).toContain(
    'Obtain explicit user approval before changing model-facing system instructions',
  );
  expect(contract.content).toContain('A direct request authorizes the stated change.');
  expect(contract.content).toContain(
    'If approval is missing, describe the proposed change and wait for the user.',
  );
  expect(contract.content).toContain('The child receives the assignment and its own context.');
  expect(contract.content).toContain('use follow_up_agent on the same child');
  expect(contract.content).toContain('preserve successful effects and once-only limits');
  expect(contract.content).toContain('Recover missing evidence through permitted readers');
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
  expect(contract.content).toContain('Do not restart an operation to recover its result');
  expect(contract.content).toContain(
    'Current files or an accumulated git diff alone cannot attribute earlier changes',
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

test('completion guidance leaves methods flexible but preserves required sequencing and evidence', () => {
  const content = agentContractSource('/workspace').content;
  expect(content).toContain('Choose the method and resolve routine decisions yourself');
  expect(content).toContain('Follow required steps when their order or completeness matters');
  expect(content).toContain('Follow applicable project guidance');
  expect(content).toContain('widen the investigation only when the evidence calls for it');
  expect(content).toContain('Verify completion against the requested outcome');
  expect(content).toContain('Use confirmed, relevant results when they already prove it');
  expect(content).toContain(
    'An accepted request, terminal Run, or child report alone does not establish the outcome',
  );
  expect(content).toContain('Do not restart an operation to recover its result');
  expect(content).not.toContain('Trace imports, registrations, and calls');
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
  expect(modelHistory([project, source], [...prefix, legacy, ...retained])).toEqual(retained);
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
  expect(contract.content).toContain('Create Git worktrees only with git_worktree');
  expect(contract.content).toContain('Do not fall back to Shell or scripts');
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
