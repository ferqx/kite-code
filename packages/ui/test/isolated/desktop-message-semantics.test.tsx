import { expect, test } from 'bun:test';
import { act } from 'react';
import type { Message } from '../../src/desktop/types';
import { withConversation } from './desktop-tool-aggregation/fixture';

test('localized conversation rows retain sender, uncertainty and token order across language changes', async () => {
  await withConversation(async ({ host, render }) => {
    const members = [
      { identity: 'a', executionId: 'a', childSessionId: 'a', name: 'Alice', outcome: 'succeeded' },
      {
        identity: 'b',
        executionId: 'b',
        childSessionId: 'b',
        name: 'Bob',
        outcome: 'outcome_unknown',
      },
    ] as const;
    const rows: Message[] = [
      {
        id: 'compact',
        role: 'system',
        systemKind: 'compaction',
        settled: true,
        status: 'completed',
        text: '',
        compressionAccounting: {
          basis: 'local-context-estimate-v1',
          beforeTokens: 102400,
          afterTokens: 20480,
        },
      },
      {
        id: 'mail',
        turnId: 'run',
        role: 'system',
        systemKind: 'agent_message',
        text: '',
        settled: true,
        agentMessage: {
          messageId: 'mail',
          sourceExecutionId: 'a',
          sourceSessionId: 'a',
          name: 'Alice',
          contentComplete: false,
        },
      },
      {
        id: 'result',
        turnId: 'run',
        role: 'system',
        systemKind: 'agent_result',
        text: '',
        settled: true,
        agentResult: {
          ...members[0],
          sourceId: 'result',
          resultRevision: '1',
          childRunId: null,
          contentComplete: true,
          members,
        },
      },
    ];
    await render(rows);
    const compact = host.querySelector('.context-compression-result');
    expect(compact).not.toBeNull();
    for (const [locale, sender, report, comparison] of [
      [
        'en-US',
        'Message from Alice · Message partially loaded',
        'Alice, Bob · Some subagent results are unconfirmed',
        '100K → 20K tokens',
      ],
      [
        'ja-JP',
        'Alice からのメッセージ · 本文の一部を読み込めませんでした',
        'Alice、Bob · 一部のサブエージェントの結果は未確認です',
        '約 100K → 20K トークン',
      ],
      [
        'ko-KR',
        'Alice의 메시지 · 본문 일부를 불러오지 못했습니다',
        'Alice, Bob · 일부 하위 에이전트 결과 미확인',
        '약 100K → 20K 토큰',
      ],
      [
        'zh-TW',
        'Alice Agent 來信 · 正文未完整讀取',
        'Alice、Bob · 部分子 Agent 結果待確認',
        '約 100K → 20K tokens',
      ],
      [
        'zh-CN',
        'Alice Agent 来信 · 正文未完整读取',
        'Alice、Bob · 部分子 Agent 结果待核实',
        '约 100K → 20K tokens',
      ],
    ] as const) {
      await act(async () => {
        window.localStorage.setItem('kite.ui.language', locale);
        window.dispatchEvent(new window.Event('kite:languagechange'));
      });
      expect(host.querySelector('.context-compression-result')).toBe(compact);
      expect(compact?.querySelector('strong')?.textContent).toBe(comparison);
      expect(host.querySelector('.agent-message')?.getAttribute('aria-label')).toBe(sender);
      expect(host.querySelector('.agent-result')?.getAttribute('aria-label')).toBe(report);
    }
  });
});
