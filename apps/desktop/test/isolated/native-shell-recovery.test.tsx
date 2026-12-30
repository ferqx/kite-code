import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { recoveryApproval } from '../../../../packages/agent/src/execution-runtime/recovery-approval';
import { NativeApproval } from '../../src/native-approval';

test('a recovery displays the real scope and offers only the exact launch', () => {
  for (const [kind, exitCode, text] of [
    ['native', null, '首次运行将使用当前用户权限'],
    ['native', 1, '重新运行将使用当前用户权限'],
    ['seatbelt', 1, '局域网设备可能访问监听端口'],
  ] as const) {
    const request = recoveryApproval(
      {
        grant:
          kind === 'native'
            ? { kind, filesystem: 'full_access', network: 'internet' }
            : { kind, filesystem: 'workspace_write', network: 'local_ip', executableTemp: false },
        signals: [],
        exitCode,
        projectCopy: false,
      },
      { command: 'echo test', recovery: 'untrusted-scope' },
    )!;
    const card: Interaction = {
      id: 'shell-recovery-example',
      originStoreId: 'store',
      sessionId: 's',
      runId: null,
      executionId: 'job',
      presentationSessionId: 's',
      ancestry: ['s'],
      attempt: 1,
      kind: 'approval',
      definitionId: 'shell.command',
      definitionVersion: '1',
      inputDigest: 'd',
      policyRevision: 'p',
      requiredRefs: [],
      request,
      answer: null,
      revision: '1',
      acceptedDecisionRevision: null,
      state: 'pending',
    };
    const view = renderToStaticMarkup(
      <NativeApproval interaction={card} disabled={false} embedded />,
    );
    expect(view).toContain(text);
    expect(view).toContain('echo test');
    expect(view).not.toContain('untrusted-scope');
    expect(view).not.toContain('aria-haspopup="menu"');
  }
});
