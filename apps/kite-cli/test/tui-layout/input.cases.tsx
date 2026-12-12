import { describe, expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { useState } from 'react';
import stringWidth from 'string-width';
import ApprovalBlock from '../../src/tui/components/ApprovalBlock';
import InputBlock from '../../src/tui/components/InputBlock';
import InputLine from '../../src/tui/components/InputLine';
import PlanReviewBlock from '../../src/tui/components/PlanReviewBlock';
import TaskProgressBlock from '../../src/tui/components/TaskProgressBlock';
import OutputArea, {
  aggregateConcurrentSubagents,
  concurrentSubagentStepLimit,
} from '../../src/tui/OutputArea';
import type { OutputBlock } from '../../src/tui/types';
import {
  fakeClientApproval,
  fakeClientPendingApproval,
  fakePlan,
  fakeProvider,
  fakeQuestion,
  noop,
  OutputAreaTestWrap,
  onResolved,
  waitForFrameText,
} from './fixture';

export function registerInputTests() {
  // ── ApprovalBlock ──

  describe('ApprovalBlock', () => {
    test('renders the original approval command without a manual-approval label', () => {
      const approval = fakeClientApproval({
        title: 'Approval required',
        summary: 'Runtime requests confirmation.',
        command: 'git status --short --branch',
      });
      const { lastFrame } = render(
        <ApprovalBlock approval={approval} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('── General tool · Tool approval');
      expect(frame).toContain('git status --short --branch');
      expect(frame).not.toContain('Runtime requests confirmation.');
      expect(frame).not.toContain('User approval');
      expect(frame).not.toContain('人工审批');
      expect(frame).not.toContain('/tmp');
      expect(frame).not.toContain('shell_execute');
    });

    test('renders exact grant options from the closed interaction', () => {
      const approval = fakeClientApproval({ grants: ['approve_once'] });
      const { lastFrame } = render(
        <ApprovalBlock approval={approval} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Allow once');
      expect(frame).not.toContain('Allow for this session');
      expect(frame).toContain('Deny');
    });

    test('hides durable queue identity while retaining user-facing approval status', () => {
      const approval = fakeClientApproval({ interactionId: 'approval-queue-7', generation: 3 });
      const { lastFrame } = render(
        <ApprovalBlock
          approval={approval}
          provider={fakeProvider()}
          onResolved={onResolved}
          queueEntry={fakeClientPendingApproval(approval, {
            sequence: 7,
            route: 'auto',
          })}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Auto review');
      expect(frame).not.toContain('Queue #7');
      expect(frame).not.toContain('Generation 3');
      expect(frame).not.toContain('approval-queue-7');
      expect(frame).not.toContain('workspace_write');
    });

    test('submits the exact interaction identity and generation', async () => {
      const resolved: Array<{ action: string; grant?: string }> = [];
      const approval = fakeClientApproval({ interactionId: 'approval-keyed', generation: 9 });
      const provider = fakeProvider();
      const received: unknown[] = [];
      provider.setActionSink((action) => {
        received.push(action);
      });
      const { stdin } = render(
        <ApprovalBlock
          approval={approval}
          provider={provider}
          onResolved={(action, grant) => resolved.push({ action, grant })}
          queueEntry={fakeClientPendingApproval(approval)}
        />,
      );

      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));
      stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(resolved).toEqual([{ action: 'approve', grant: 'same_command' }]);
      expect(received).toContainEqual({
        type: 'approve',
        interactionId: 'approval-keyed',
        generation: 9,
        grant: 'same_command',
      });
    });

    test('only shows confirmation feedback when the Runtime receipt is slow', async () => {
      const approval = fakeClientApproval({ interactionId: 'approval-slow', generation: 2 });
      const provider = fakeProvider();
      let accept!: () => void;
      provider.setActionSink(
        () =>
          new Promise<void>((resolve) => {
            accept = resolve;
          }),
      );
      const view = render(
        <ApprovalBlock
          approval={approval}
          provider={provider}
          onResolved={() => undefined}
          queueEntry={fakeClientPendingApproval(approval)}
        />,
      );

      view.stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(view.lastFrame()).not.toContain('Sending confirmation…');
      expect(view.lastFrame()).toContain('Allow once');
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (view.lastFrame()?.includes('Sending confirmation…')) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(view.lastFrame()).toContain('Sending confirmation…');
      expect(view.lastFrame()).not.toContain('Allow once');
      accept();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    test('keeps a failed confirmation visible and retries the same choice', async () => {
      const resolved: string[] = [];
      const approval = fakeClientApproval({ interactionId: 'approval-retry', generation: 4 });
      const provider = fakeProvider();
      let attempts = 0;
      provider.setActionSink(() => {
        attempts += 1;
        if (attempts === 1) throw new Error('connection unavailable');
      });
      const view = render(
        <ApprovalBlock
          approval={approval}
          provider={provider}
          onResolved={(action) => resolved.push(action)}
          queueEntry={fakeClientPendingApproval(approval)}
        />,
      );

      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (view.lastFrame()?.includes('Confirmation was not accepted. Retry the confirmation.')) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(view.lastFrame()).toContain('Confirmation was not accepted. Retry the confirmation.');
      expect(resolved).toEqual([]);

      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toEqual(['approve']);
      expect(attempts).toBe(2);
    });

    test('renders an external Escape failure inside the approval footer', () => {
      const approval = fakeClientApproval({
        interactionId: 'approval-escape-retry',
        generation: 5,
      });
      const { lastFrame } = render(
        <ApprovalBlock
          approval={approval}
          provider={fakeProvider()}
          onResolved={() => undefined}
          queueEntry={fakeClientPendingApproval(approval)}
          externalSubmissionFailure="state_changed"
        />,
      );

      expect(lastFrame()).toContain(
        'The session changed while confirming. The latest interaction state could not be applied.',
      );
    });
  });

  // ── InputBlock ──

  describe('InputBlock', () => {
    test('renders question text', () => {
      const question = fakeQuestion({ question: 'What now?' });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      expect(lastFrame()).toContain('What now?');
    });

    test('shows options list when options provided', () => {
      const question = fakeQuestion({
        options: [
          { id: 'a', label: 'Proceed', description: 'Continue forward' },
          { id: 'b', label: 'Abort', description: 'Stop here' },
        ],
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('Proceed');
      expect(frame).toContain('Abort');
      const lines = (frame ?? '').split('\n');
      const titleRow = lines.findIndex((line) =>
        line.includes('── Your answer is needed · Which approach do you prefer?'),
      );
      const firstOption = lines.findIndex((line) => line.includes('❯ 1. Proceed'));
      expect(firstOption).toBe(titleRow + 2);
      expect(lines[titleRow + 1]?.trim()).toBe('');
      expect(frame).not.toContain('? Which approach do you prefer?');
    });

    test('shows the recommended marker only once when an option label already has it', () => {
      const question = fakeQuestion({
        options: [
          { id: 'restart', label: '下次启动生效（推荐）', description: '在重启后应用。' },
          { id: 'now', label: '立即生效', description: '立即应用。' },
        ],
        recommended: 'restart',
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );

      expect(lastFrame()).toContain('下次启动生效（推荐）');
      expect(lastFrame()).not.toContain('下次启动生效（推荐）（推荐）');
    });

    test('keeps the options list while rendering inline input for Other', async () => {
      const question = fakeQuestion({ allow_free_text: true });
      let resolved: string | undefined;
      const { lastFrame, stdin } = render(
        <InputBlock
          interactionId="input-custom-answer"
          question={question}
          provider={fakeProvider()}
          onResolved={(answer) => {
            resolved = answer;
          }}
        />,
      );

      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));
      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(lastFrame()).toContain('Option A');
      expect(lastFrame()).toContain('Option B');
      expect(lastFrame()).toContain('Other (custom input)');

      stdin.write('my custom answer');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('my custom answer');
      expect(lastFrame()).toContain('Option A');
      expect(lastFrame()).toContain('Option B');

      stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved === undefined; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toBe('my custom answer');
    });

    test('keeps a failed answer visible and retries only after a receipt', async () => {
      const provider = fakeProvider();
      let attempts = 0;
      let resolved: string | undefined;
      provider.setActionSink(() => {
        attempts += 1;
        if (attempts === 1) throw new Error('connection unavailable');
      });
      const view = render(
        <InputBlock
          interactionId="input-retry"
          question={fakeQuestion({ options: [], allow_free_text: true })}
          provider={provider}
          onResolved={(answer) => {
            resolved = answer;
          }}
        />,
      );

      view.stdin.write('retryable answer');
      await new Promise((resolve) => setTimeout(resolve, 10));
      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (view.lastFrame()?.includes('Confirmation was not accepted. Retry the confirmation.')) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toBeUndefined();
      expect(view.lastFrame()).toContain('Confirmation was not accepted. Retry the confirmation.');

      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved === undefined; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toBe('retryable answer');
      expect(attempts).toBe(2);
    });

    test('shows free text input when no options', () => {
      const question = fakeQuestion({ options: [], allow_free_text: true });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      expect(lastFrame()).toContain('>');
    });

    test('shows context when provided', () => {
      const question = fakeQuestion({ context: 'Here is some context' });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      expect(lastFrame()).toContain('Here is some context');
    });

    test('shows Tab hint when free text is allowed', () => {
      const question = fakeQuestion({ allow_free_text: true });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      expect(lastFrame()).toContain('Tab Custom input');
    });

    test('uses the shared borderless interaction frame and choice marker', () => {
      const question = fakeQuestion({ allow_free_text: true });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('── Your answer is needed');
      expect(frame).toContain('❯ 1.');
      expect(frame).not.toContain('╭');
      expect(frame).not.toContain('╰');
    });

    test('moves the inline custom input selection with Tab', async () => {
      const question = fakeQuestion({ allow_free_text: true });
      const { lastFrame, stdin } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );

      stdin.write('\t');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('Tab Back to options');
      expect(lastFrame()).toContain('Other (custom input)');
      expect(lastFrame()).toContain('Option A');

      stdin.write('\t');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('Tab Custom input');
      expect(lastFrame()).toContain('❯ 1. Option A');
    });

    test('renders a single structured question without a step bar', () => {
      const question = fakeQuestion({
        questions: [
          {
            id: 'scope',
            question: 'Choose a scope',
            options: [{ id: 'small', label: 'Small' }],
            allow_free_text: true,
          },
        ],
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('── Your answer is needed · Choose a scope');
      expect(frame).toContain('❯ 1. Small');
      expect(frame).not.toContain('1/1');
      expect(frame).not.toContain('✔ Submit');
      expect(frame.match(/Choose a scope/g)).toHaveLength(1);
    });

    test('submits option ids for validation and semantic text for Agent context', async () => {
      const submitted: unknown[] = [];
      let resolved: { answer: string; answers?: Record<string, string> } | undefined;
      const provider = fakeProvider();
      provider.setActionSink((action) => {
        submitted.push(action);
      });
      const question = fakeQuestion({
        questions: [
          {
            id: 'scope',
            question: 'Choose a scope',
            options: [{ id: 'small', label: 'Small' }],
            allow_free_text: true,
          },
        ],
      });
      const { stdin } = render(
        <InputBlock
          interactionId="ask-scope"
          question={question}
          provider={provider}
          onResolved={(answer, answers) => {
            resolved = { answer, answers };
          }}
        />,
      );

      stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved === undefined; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(submitted).toContainEqual({
        type: 'input',
        interactionId: 'ask-scope',
        text: 'Choose a scope: Small',
        answers: { scope: 'small' },
      });
      expect(resolved).toEqual({
        answer: 'Choose a scope: Small',
        answers: { scope: 'Small' },
      });
    });

    test('hides the multi-question test prefix from the current title', () => {
      const question = fakeQuestion({
        questions: [
          {
            id: 'purpose',
            question: '多问题测试 2：当前项目 kite-code 的主要用途是什么？',
            options: [
              { id: 'dev', label: '软件开发', description: '用于开发软件。' },
              { id: 'docs', label: '文档管理', description: '用于管理文档。' },
            ],
            allow_free_text: true,
          },
        ],
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('── Your answer is needed · 当前项目 kite-code 的主要用途是什么？');
      expect(frame).not.toContain('多问题测试 2：');
    });

    test('puts the current multi-question title in the frame and omits the step bar', () => {
      const question = fakeQuestion({
        question: 'Batch questions',
        questions: [
          {
            id: 'language',
            question: 'Choose language',
            options: [
              { id: 'ts', label: 'TypeScript', description: 'Use TypeScript.' },
              { id: 'py', label: 'Python', description: 'Use Python.' },
            ],
            allow_free_text: true,
          },
          {
            id: 'framework',
            question: 'Choose framework',
            options: [
              { id: 'react', label: 'React', description: 'Use React.' },
              { id: 'vue', label: 'Vue', description: 'Use Vue.' },
            ],
            allow_free_text: true,
          },
        ],
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('── Your answer is needed · Choose language');
      expect(frame).toContain('1 / 2');
      expect(frame).not.toContain('? Batch questions');
      expect(frame).not.toContain('← ☐');
      expect(frame.match(/Choose language/g)).toHaveLength(1);
    });

    test('does not duplicate the recommended marker in a multi-question option', () => {
      const question = fakeQuestion({
        questions: [
          {
            id: 'restart',
            question: '何时生效？',
            options: [
              { id: 'next', label: '下次启动生效（推荐）', description: '重启后应用。' },
              { id: 'now', label: '立即生效', description: '立即应用。' },
            ],
            recommended: 'next',
          },
        ],
      });
      const { lastFrame } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );

      expect(lastFrame()).not.toContain('下次启动生效（推荐）（推荐）');
    });

    test('keeps the multi-question options list while entering inline custom input', async () => {
      const question = fakeQuestion({
        questions: [
          {
            id: 'first',
            question: 'First question',
            options: [{ id: 'one', label: 'First option' }],
            allow_free_text: true,
          },
          {
            id: 'second',
            question: 'Second question',
            options: [{ id: 'two', label: 'Second option' }],
            allow_free_text: true,
          },
        ],
      });
      const { lastFrame, stdin } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );

      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('First option');
      expect(lastFrame()).toContain('Other (custom input)');

      stdin.write('custom first answer');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('First option');
      expect(lastFrame()).toContain('custom first answer');

      stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('Your answer is needed · Second question');
      expect(lastFrame()).toContain('Second option');
    });

    test('returns from single-question free-text mode to options with Tab', async () => {
      const question = fakeQuestion({
        questions: [
          {
            id: 'scope',
            question: 'Choose a scope',
            options: [{ id: 'small', label: 'Small' }],
            allow_free_text: true,
          },
        ],
      });
      const { lastFrame, stdin } = render(
        <InputBlock question={question} provider={fakeProvider()} onResolved={onResolved} />,
      );

      expect(lastFrame()).toContain('── Your answer is needed · Choose a scope');
      expect(lastFrame()).not.toContain('1/1');
      expect(lastFrame()).not.toContain('✔ Submit');

      stdin.write('\t');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('Tab Back to options');

      stdin.write('\t');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lastFrame()).toContain('Tab Custom input');
    });
  });

  describe('TaskProgressBlock', () => {
    test('renders nothing when steps is empty', () => {
      const plan = fakePlan({ steps: [] });
      const { lastFrame } = render(<TaskProgressBlock plan={plan} />);
      const frame = lastFrame();
      // 组件应返回 null — 输出中不存在任何步骤图标或步骤名称
      expect(frame).not.toContain('Step one');
      expect(frame).not.toContain('✓');
      expect(frame).not.toContain('●');
      expect(frame).not.toContain('○');
    });

    test('renders step icons matching status', () => {
      const plan = fakePlan({
        steps: [
          { step: 'Done step', status: 'completed' },
          { step: 'Active step', status: 'in_progress' },
          { step: 'Waiting step', status: 'pending' },
        ],
      });
      const { lastFrame } = render(<TaskProgressBlock plan={plan} />);
      const frame = lastFrame();
      expect(frame).toContain('✓');
      expect(frame).toContain('●');
      expect(frame).toContain('○');
    });

    test('renders step names in order', () => {
      const plan = fakePlan({
        steps: [
          { step: 'First step', status: 'completed' },
          { step: 'Second step', status: 'pending' },
        ],
      });
      const { lastFrame } = render(<TaskProgressBlock plan={plan} />);
      const frame = lastFrame() ?? '';
      const firstIdx = frame.indexOf('First step');
      const secondIdx = frame.indexOf('Second step');
      expect(firstIdx).toBeGreaterThan(-1);
      expect(secondIdx).toBeGreaterThan(firstIdx);
    });
  });

  describe('PlanReviewBlock', () => {
    test('renders three options with recommended tag', () => {
      const plan = fakePlan();
      const { lastFrame } = render(
        <PlanReviewBlock plan={plan} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('Start execution in Auto mode');
      expect(frame).toContain('Start execution in Accept edits mode');
      expect(frame).toContain('(recommended)');
      expect(frame).toContain('Continue planning with feedback');
    });

    test('shows option descriptions', () => {
      const plan = fakePlan();
      const { lastFrame } = render(
        <PlanReviewBlock plan={plan} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('Automatically review non-destructive actions');
      expect(frame).toContain('Provide feedback to revise the plan');
    });

    test('shows quick key hint', () => {
      const plan = fakePlan();
      const { lastFrame } = render(
        <PlanReviewBlock plan={plan} provider={fakeProvider()} onResolved={onResolved} />,
      );
      expect(lastFrame()).toContain('↑↓ Navigate');
      expect(lastFrame()).toContain('Enter Confirm');
      expect(lastFrame()).toContain('Esc Cancel');
    });

    test('notifies the UI when a review option is selected', async () => {
      const resolved: string[] = [];
      const { stdin } = render(
        <PlanReviewBlock
          interactionId="plan-select"
          plan={fakePlan()}
          provider={fakeProvider()}
          onResolved={(action) => resolved.push(action)}
        />,
      );

      stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toEqual(['approved_auto']);
    });

    test('keeps a failed plan choice visible and retries the same decision', async () => {
      const provider = fakeProvider();
      let attempts = 0;
      const resolved: string[] = [];
      provider.setActionSink(() => {
        attempts += 1;
        if (attempts === 1) throw new Error('connection unavailable');
      });
      const view = render(
        <PlanReviewBlock
          interactionId="plan-retry"
          plan={fakePlan()}
          provider={provider}
          onResolved={(action) => resolved.push(action)}
        />,
      );

      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (view.lastFrame()?.includes('Confirmation was not accepted. Retry the confirmation.')) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toEqual([]);
      expect(view.lastFrame()).toContain('Confirmation was not accepted. Retry the confirmation.');

      view.stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(resolved).toEqual(['approved_auto']);
      expect(attempts).toBe(2);
    });

    test('submits plan feedback exactly once', async () => {
      const resolved: Array<{ action: string; feedback?: string }> = [];
      const { stdin } = render(
        <PlanReviewBlock
          interactionId="plan-feedback"
          plan={fakePlan()}
          provider={fakeProvider()}
          onResolved={(action, feedback) => resolved.push({ action, feedback })}
        />,
      );

      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));
      stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 10));
      stdin.write('\r');
      for (let attempt = 0; attempt < 50 && resolved.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      stdin.write('Please revise');
      await new Promise((resolve) => setTimeout(resolve, 10));
      stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(resolved).toEqual([{ action: 'supplemented', feedback: 'Please revise' }]);
    });

    test('renders plan review confirmation bar', () => {
      const plan = fakePlan();
      const { lastFrame } = render(
        <PlanReviewBlock
          plan={plan}
          artifact={{
            artifactId: 'artifact-1',
            taskId: 'task-1',
            planId: 'plan-1',
            version: 1,
            fileName: 'v1.md',
            relativePath: '.kite-code/plans/task-1/plan-1/v1.md',
            displayPath: '/Users/test/.kite-code/plans/task-1/plan-1/v1.md',
            structuralDigest: 'digest-1',
            byteLength: 100,
          }}
          provider={fakeProvider()}
          onResolved={onResolved}
        />,
      );
      const frame = lastFrame();
      // 方案内容移至 OutputArea tool_card Markdown 渲染，Footer 仅显示确认操作条
      // Plan content moved to OutputArea tool_card Markdown; Footer only shows confirmation bar
      expect(frame).toContain('Review the plan above');
      expect(frame).toContain('Start execution in Auto mode');
      expect(frame).toContain('Start execution in Accept edits mode');
      expect(frame).toContain('Continue planning with feedback');
      expect(frame).not.toContain('Plan document:');
    });

    test('uses the shared borderless frame and choice list', () => {
      const { lastFrame } = render(
        <PlanReviewBlock plan={fakePlan()} provider={fakeProvider()} onResolved={onResolved} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('── Plan review');
      expect(frame).toContain('❯ 1.');
      expect(frame).not.toContain('╭');
      expect(frame).not.toContain('╰');
    });
  });

  // ── InputLine plan mode ──

  describe('InputLine plan mode', () => {
    test('shows plan name in top separator when planMode=true', () => {
      const { lastFrame } = render(
        <InputLine mode="prompt" planMode={true} onSubmit={noop} workspace="/test" />,
      );
      const frame = lastFrame();
      // Plan name is embedded at the right of the top separator (lowercase)
      expect(frame).toContain('plan');
      // Bottom separator and prompt remain normal
      expect(frame).not.toContain('Shift+Tab');
    });

    test('shows custom planName in top separator', () => {
      const { lastFrame } = render(
        <InputLine
          mode="prompt"
          planMode={true}
          planName="my-feature"
          onSubmit={noop}
          workspace="/test"
        />,
      );
      const frame = lastFrame();
      expect(frame).toContain('my-feature');
    });

    test('shows normal prompt when planMode=false', () => {
      const { lastFrame } = render(
        <InputLine mode="prompt" planMode={false} onSubmit={noop} workspace="/test" />,
      );
      const frame = lastFrame();
      expect(frame).toContain('❯');
      // No plan text in separators
      expect(frame).not.toContain('plan');
    });
  });

  // ── InputLine ──

  describe('InputLine', () => {
    test('renders prompt for prompt mode', () => {
      const { lastFrame } = render(
        <InputLine mode="prompt" onSubmit={noop} workspace={process.cwd()} />,
      );
      expect(lastFrame()).toContain('❯');
    });

    test('renders [A/S/F/D] for approval mode', () => {
      const { lastFrame } = render(
        <InputLine mode="approval" onSubmit={noop} workspace={process.cwd()} />,
      );
      expect(lastFrame()).toContain('select');
    });

    test('renders ? for question mode', () => {
      const { lastFrame } = render(
        <InputLine mode="question" onSubmit={noop} workspace={process.cwd()} />,
      );
      expect(lastFrame()).toContain('?');
    });

    test('shows disabled message when disabled', () => {
      const { lastFrame } = render(
        <InputLine mode="prompt" onSubmit={noop} disabled workspace={process.cwd()} />,
      );
      expect(lastFrame()).toContain('Waiting for response...');
    });

    test('shows placeholder text', () => {
      const { lastFrame } = render(
        <InputLine
          mode="prompt"
          onSubmit={noop}
          placeholder="Type here..."
          workspace={process.cwd()}
        />,
      );
      expect(lastFrame()).toContain('Type here...');
    });

    test('submits consecutive exact slash commands once each without suggestion routing', async () => {
      const submitted: string[] = [];
      const view = render(
        <InputLine
          mode="prompt"
          onSubmit={(value) => submitted.push(value)}
          workspace={process.cwd()}
        />,
      );

      view.stdin.write('/help');
      await Promise.resolve();
      view.stdin.write('\r');
      await Promise.resolve();
      view.stdin.write('/clear');
      await Promise.resolve();
      view.stdin.write('\r');
      await Promise.resolve();

      expect(submitted).toEqual(['/help', '/clear']);
      view.unmount();
    });

    test('restores a submitted prompt when asynchronous steering rejects it', async () => {
      let restore!: () => void;
      const view = render(
        <InputLine
          mode="prompt"
          onSubmit={(_value, restoreSubmittedInput) => {
            restore = restoreSubmittedInput;
          }}
          workspace={process.cwd()}
        />,
      );

      view.stdin.write('keep this guidance');
      await Promise.resolve();
      view.stdin.write('\r');
      await Promise.resolve();
      expect(view.lastFrame()).not.toContain('keep this guidance');

      restore();
      await waitForFrameText(view.lastFrame, 'keep this guidance');
      view.unmount();
    });

    test('restores rejected guidance without overwriting a newer draft', async () => {
      let restore!: () => void;
      const view = render(
        <InputLine
          mode="prompt"
          onSubmit={(_value, restoreSubmittedInput) => {
            restore = restoreSubmittedInput;
          }}
          workspace={process.cwd()}
        />,
      );

      view.stdin.write('first guidance');
      await Promise.resolve();
      view.stdin.write('\r');
      await Promise.resolve();
      view.stdin.write('new draft');
      await Promise.resolve();
      restore();
      await waitForFrameText(view.lastFrame, 'first guidance');

      expect(view.lastFrame()).toContain('new draft');
      view.unmount();
    });

    test('parent-owned draft restoration preserves submitted input history', async () => {
      const props = {
        mode: 'prompt' as const,
        onSubmit: () => {},
        workspace: process.cwd(),
      };
      const view = render(<InputLine {...props} />);
      view.stdin.write('history item');
      await Promise.resolve();
      view.stdin.write('\r');
      await Promise.resolve();

      view.rerender(
        <InputLine
          {...props}
          restoreRequest={{ revision: 1, value: 'restored rejected guidance' }}
        />,
      );
      await waitForFrameText(view.lastFrame, 'restored rejected guidance');
      view.stdin.write('\u001B[A');
      await waitForFrameText(view.lastFrame, 'history item');
      expect(view.lastFrame()).not.toContain('restored rejected guidance');
      view.unmount();
    });
  });

  describe('concurrent subagent dynamic height', () => {
    const childBlocks = Array.from(
      { length: 4 },
      (_, childIndex): OutputBlock => ({
        id: childIndex + 1,
        kind: 'subagent',
        subagentId: `sub-${childIndex + 1}`,
        role: 'explore',
        task: `inspect area ${childIndex + 1}`,
        status: 'running',
        summary: '',
        toolCallCount: 10,
        durationMs: 0,
        startedAt: Date.now(),
        concurrencyGroupId: 'batch-1',
        steps: Array.from({ length: 10 }, (_, stepIndex) => ({
          stepId: `child-${childIndex + 1}-step-${stepIndex + 1}`,
          toolCallId: `child-${childIndex + 1}-tool-${stepIndex + 1}`,
          toolName: `child_${childIndex + 1}_step_${String(stepIndex + 1).padStart(2, '0')}`,
          toolArgs: {},
          status: 'success' as const,
        })),
      }),
    );

    test('keeps the normal five-step tail for one live child', () => {
      expect(concurrentSubagentStepLimit(childBlocks.slice(0, 1), 24)).toBe(5);
    });

    test('does not guess the height of arbitrary blocks in a mixed mutable tail', () => {
      const mixedBlocks: OutputBlock[] = [
        ...childBlocks.slice(0, 2),
        { id: 99, kind: 'text', content: 'mutable response', streaming: true },
      ];
      expect(concurrentSubagentStepLimit(mixedBlocks, 24)).toBe(0);
    });

    test('keeps child identities visible when Delegating shares the mutable tail', () => {
      const mixedBlocks: OutputBlock[] = [
        { id: 99, kind: 'text', content: 'mutable response', streaming: true },
        ...childBlocks,
      ];
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={mixedBlocks}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Delegating · 4 agents');
      expect(frame.match(/Explore · inspect area/g)).toHaveLength(4);
    });

    test('renders concurrent children as one compact Thought-like activity block', () => {
      expect(concurrentSubagentStepLimit(childBlocks, 24)).toBe(1);
      const grouped = aggregateConcurrentSubagents(childBlocks);
      expect(grouped).toHaveLength(1);
      expect(grouped[0]?.kind).toBe('concurrent_subagents');

      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={childBlocks}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Delegating · 4 agents');
      expect(frame.match(/Explore · inspect area/g)).toHaveLength(4);
      expect(frame.match(/└─ Explore/g)).toHaveLength(1);
      expect(frame).not.toContain('├─ Explore');
      expect(frame.match(/进行中 \(\d+s\)/g)).toHaveLength(4);
      expect(frame).not.toContain('等待下一步');
      expect(frame.match(/child_[1-4]_step_10/g)).toHaveLength(4);
      expect(frame.endsWith('\n')).toBe(true);
      // The production App adds the four-row running Footer/prompt below OutputArea.
      expect(frame.split('\n').length + 4).toBeLessThan(24);
    });

    test('animates a live concurrent group without Runtime events', async () => {
      const view = render(
        <OutputArea
          activeDynamicBlocks={childBlocks}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const initialWriteCount = view.frames.length;

      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(view.frames.length).toBeGreaterThan(initialWriteCount);
      view.unmount();
    });

    test('shows Working for a newly started child without tool output', () => {
      const newlyStarted = childBlocks.map((block) =>
        block.kind === 'subagent' ? { ...block, steps: [] } : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={newlyStarted}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );

      expect((lastFrame() ?? '').match(/Working/g)).toHaveLength(4);
    });

    test("shows each child's unresolved tool on its reserved compact activity row", () => {
      const runningWithTools = childBlocks.map((block, index) => {
        if (block.kind !== 'subagent') throw new Error('expected subagent fixture');
        return {
          ...block,
          steps: [
            {
              stepId: `child-${index + 1}-step-1`,
              toolCallId: `child-${index + 1}-tool-1`,
              toolName: 'read_file',
              toolArgs: { path: `/workspace/child-${index + 1}.ts` },
              status: 'pending' as const,
            },
          ],
        } satisfies OutputBlock;
      });
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={runningWithTools}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame.match(/Read child-[1-4]\.ts/g)).toHaveLength(4);
    });

    test('keeps sequential children as independent cards without a Runtime batch identity', () => {
      const sequential = childBlocks
        .slice(0, 2)
        .map((block) =>
          block.kind === 'subagent' ? { ...block, concurrencyGroupId: undefined } : block,
        );
      expect(aggregateConcurrentSubagents(sequential)).toHaveLength(2);
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={sequential}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).not.toContain('Delegating · 2 agents');
      expect(frame).toContain('inspect area 1');
      expect(frame).toContain('inspect area 2');
    });

    test('expands the aggregate through the existing child toggle state', () => {
      const expanded = childBlocks.map((block, index) =>
        block.kind === 'subagent' && index === childBlocks.length - 1
          ? { ...block, expanded: true }
          : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={expanded}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Delegating · 4 agents');
      for (let childIndex = 1; childIndex <= 4; childIndex++) {
        expect(frame).toContain(`child_${childIndex}_step_10`);
        expect(frame).not.toContain(`child_${childIndex}_step_09`);
      }
    });

    test('toggles the aggregate open and closed through Enter', async () => {
      const toggledIds: number[] = [];
      function Harness() {
        const [blocks, setBlocks] = useState(childBlocks);
        return (
          <OutputArea
            activeDynamicBlocks={blocks}
            mergedStaticBlocks={[]}
            onToggleReason={noop}
            onToggleSubagentExpand={(id) =>
              setBlocks((current) => {
                toggledIds.push(id);
                return current.map((block) =>
                  block.kind === 'subagent' && block.id === id
                    ? { ...block, expanded: !block.expanded }
                    : block,
                );
              })
            }
            columns={80}
            rows={24}
          />
        );
      }

      const view = render(<Harness />);
      expect(view.lastFrame()).toContain('child_1_step_10');
      view.stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(toggledIds).toEqual([4]);
      expect(view.lastFrame()).toContain('child_1_step_10');
      view.stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(toggledIds).toEqual([4, 4]);
      expect(view.lastFrame()).toContain('child_1_step_10');
    });

    test.each([8, 12, 16])('keeps the compact group below a %i-row viewport', (rows) => {
      const expanded = childBlocks.map((block, index) =>
        block.kind === 'subagent' && index === childBlocks.length - 1
          ? { ...block, expanded: true }
          : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={expanded}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={20}
          rows={rows}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame.split('\n').length + 4).toBeLessThan(rows);
      expect(frame).not.toContain('child_1_step_10');
      for (const line of frame.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(20);
    });

    test('bounds folded child summaries on a narrow terminal', () => {
      const manyChildren = Array.from({ length: 12 }, (_, index) => {
        const template = childBlocks[index % childBlocks.length];
        if (template?.kind !== 'subagent') throw new Error('expected subagent fixture');
        return {
          ...template,
          id: index + 1,
          subagentId: `many-${index + 1}`,
          task: `inspect narrow area ${index + 1}`,
        } satisfies OutputBlock;
      });
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={manyChildren}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={20}
          rows={12}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('agents fold');
      expect(frame.split('\n').length + 4).toBeLessThan(12);
      for (const line of frame.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(20);
    });

    test('budgets the Static-to-dynamic gap on the smallest supported viewport', () => {
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={childBlocks}
          mergedStaticBlocks={[{ id: 99, kind: 'text', content: 'settled prefix' }]}
          onToggleReason={noop}
          columns={20}
          rows={8}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame.split('\n').length + 4).toBeLessThan(8);
      for (const line of frame.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(20);
    });

    test('bounds expanded child fold markers and long step names on a narrow terminal', () => {
      const expanded = childBlocks.map((block, index) =>
        block.kind === 'subagent' && index === childBlocks.length - 1
          ? { ...block, expanded: true }
          : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={expanded}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={20}
          rows={24}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('child_');
      expect(frame.split('\n').length + 4).toBeLessThan(24);
      for (const line of frame.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(20);
    });

    test('settles a concurrent batch to one aggregate summary line', () => {
      const settled = childBlocks.map((block) =>
        block.kind === 'subagent' ? { ...block, status: 'done' as const, durationMs: 1200 } : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={settled}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Delegated · 4 agents · 4 succeeded');
      expect(frame).not.toContain('inspect area');
    });

    test('keeps group elapsed monotonic for staggered child starts', () => {
      const settled = childBlocks.map((block, index) =>
        block.kind === 'subagent'
          ? {
              ...block,
              status: 'done' as const,
              startedAt: index === 0 ? 1_000 : 10_000,
              durationMs: 10_000,
            }
          : block,
      );
      const { lastFrame } = render(
        <OutputArea
          activeDynamicBlocks={settled}
          mergedStaticBlocks={[]}
          onToggleReason={noop}
          columns={80}
        />,
      );
      expect(lastFrame()).toContain('19s');
    });

    test('refreshes queued, automatic, and human approval phases through useStaticContent', () => {
      const suspended = childBlocks.map((block, index) =>
        block.kind === 'subagent' && index === 0
          ? {
              ...block,
              status: 'suspended' as const,
              awaitingApproval: true,
              approvalState: 'queued_auto_review' as const,
            }
          : block,
      );
      const view = render(
        <OutputAreaTestWrap running={true} turns={[{ blocks: suspended }]} onToggleReason={noop} />,
      );
      expect(view.lastFrame()).toContain('等待自动审查');

      const autoReviewing = suspended.map((block, index) =>
        block.kind === 'subagent' && index === 0
          ? { ...block, approvalState: 'auto_reviewing' as const }
          : block,
      );
      view.rerender(
        <OutputAreaTestWrap
          running={true}
          turns={[{ blocks: autoReviewing }]}
          onToggleReason={noop}
        />,
      );
      expect(view.lastFrame()).toContain('自动审查中');

      const awaitingUser = autoReviewing.map((block, index) =>
        block.kind === 'subagent' && index === 0
          ? { ...block, approvalState: 'awaiting_user' as const }
          : block,
      );
      view.rerender(
        <OutputAreaTestWrap
          running={true}
          turns={[{ blocks: awaitingUser }]}
          onToggleReason={noop}
        />,
      );
      expect(view.lastFrame()).toContain('等待你的批准');

      const queuedUser = awaitingUser.map((block, index) =>
        block.kind === 'subagent' && index === 0
          ? { ...block, approvalState: 'queued_user_approval' as const }
          : block,
      );
      view.rerender(
        <OutputAreaTestWrap
          running={true}
          turns={[{ blocks: queuedUser }]}
          onToggleReason={noop}
        />,
      );
      expect(view.lastFrame()).toContain('人工审批排队中');
    });
  });

  describe('successor turn rendering', () => {
    test('keeps a successor shell card dynamic after the previous turn was cancelled', () => {
      const cancelled: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'cancelled-shell',
        name: 'shell_execute',
        args: { command: 'curl old' },
        status: 'cancelled',
        summary: 'Cancelled',
      };
      const successor: OutputBlock = {
        id: 3,
        kind: 'tool_card',
        callId: 'successor-shell',
        name: 'shell_execute',
        args: { command: 'curl new' },
        status: 'running',
        summary: '',
        preview: 'curl new',
        startedAt: Date.now(),
        liveOutput: 'first live line',
      };
      const view = render(
        <OutputAreaTestWrap
          running={false}
          turns={[{ blocks: [cancelled] }]}
          onToggleReason={noop}
        />,
      );

      view.rerender(
        <OutputAreaTestWrap
          running={true}
          turns={[
            { blocks: [cancelled] },
            { blocks: [{ id: 2, kind: 'user', content: '请继续' }, successor] },
          ]}
          onToggleReason={noop}
        />,
      );

      expect(view.lastFrame()).toContain('first live line');

      view.rerender(
        <OutputAreaTestWrap
          running={true}
          turns={[
            { blocks: [cancelled] },
            {
              blocks: [
                { id: 2, kind: 'user', content: '请继续' },
                { ...successor, liveOutput: 'second live line' },
              ],
            },
          ]}
          onToggleReason={noop}
        />,
      );

      expect(view.lastFrame()).toContain('second live line');
      expect(view.lastFrame()).not.toContain('first live line');
    });
  });
}
