import { expect, test } from 'bun:test';
import {
  managedPluginMcpServerId,
  managedPluginMcpSourcePathDigest,
} from '@kite-ai/agent/mcp-entry';
import type { Interaction } from '@kite-ai/client';
import { act } from 'react';
import { nativeDraftProof } from '../../../electron/caller-journal';
import { NativeInputImages } from '../../../electron/input-images';
import type { BrowserSavedAnnotation } from '../../../src/browser-annotation-content';
import { composeBrowserDraft } from '../../../src/browser-annotation-content';
import { BrowserAnnotationDrafts } from '../../../src/browser-annotation-drafts';
import type {
  NativeCallerMetadata,
  NativeDraft,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../../src/native-bridge';
import { annotationFixture } from '../../browser-annotation.fixture';
import { promptValue, setPromptText } from '../../native-page-dom.fixture';
import { deferred, fixture, until } from './fixture';

export function registerObservationTests() {
  test('a retained managed source review waits for fresh Session admission before its exact answer', async () => {
    const sha = 'a'.repeat(64);
    const name = 'owned-target-mcp';
    const pluginId = `plugin-${'b'.repeat(64)}`;
    const revision = `${'c'.repeat(40)}:${sha}:00000000-0000-4000-8000-000000000001`;
    const identities = { kind: 'workspace', pathDigest: sha, rootIdentity: sha };
    const decisions = ['approved', 'rejected', 'cancel'];
    const card: Interaction = {
      id: 'original-source-review',
      sessionId: 'a',
      presentationSessionId: 'a',
      ancestry: ['a'],
      originStoreId: 'store',
      kind: 'question',
      executionId: 'source-execution',
      runId: null,
      attempt: 1,
      definitionId: 'builtin.mcp.sources/mcp.source.approve',
      definitionVersion: '1',
      inputDigest: sha,
      policyRevision: 'information-1',
      requiredRefs: [],
      revision: '7',
      state: 'pending',
      acceptedDecisionRevision: null,
      answer: null,
      request: {
        kind: 'mcp_source_approval',
        executionId: 'source-execution',
        originalStoreId: 'store',
        sessionId: 'a',
        server: {
          id: managedPluginMcpServerId(pluginId, name),
          name,
          source: {
            ...identities,
            pathDigest: managedPluginMcpSourcePathDigest(pluginId, revision),
          },
          rawEntryDigest: sha,
          transportDigest: sha,
          transport: 'stdio',
          enabled: true,
          admitted: false,
          reason: null,
        },
        readSet: {
          scopeDigest: sha,
          user: { identity: { ...identities, kind: 'user' }, etag: sha, error: null },
          workspace: { identity: identities, etag: sha, error: null },
          approvalEtag: sha,
          bindingEtag: sha,
          variablesDigest: sha,
        },
        choices: decisions,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['decision'],
          properties: { decision: { type: 'string', enum: decisions } },
        },
        managedPlugin: { pluginId, revision },
        instruction: 'Authorize the exact source',
      },
    };
    let view: () => NativeState | undefined = () => undefined;
    let blocked:
      | keyof Pick<
          NonNullable<NativeState['selection']>,
          'viewLoading' | 'permissionUnavailable' | 'workspaceUnavailable'
        >
      | undefined;
    let answered = false;
    let followupReadFailed = false;
    const f = fixture((request) => {
      if (request.method === 'state') {
        if (answered && !followupReadFailed) {
          followupReadFailed = true;
          throw Error('fixture_followup_read_unavailable');
        }
        return view();
      }
      if (request.method === 'interaction.answer') {
        answered = true;
        return {
          id: 'confirmed-answer',
          sessionId: 'a',
          kind: 'interaction.answer',
          status: 'applied',
          receipt: null,
          originStoreId: 'store',
          subjectId: 'owner',
          requestDigest: sha,
          cancelRequestedAt: null,
        };
      }
      return undefined;
    });
    view = () => {
      const state = f.snapshot();
      const selection = state.selection!;
      if (selection.session.id !== 'a') return state;
      return {
        ...state,
        selection: {
          ...selection,
          interactions: answered ? [] : [card],
          ...(blocked ? { [blocked]: true } : {}),
        },
      };
    };
    const review = () => f.dom.window.document.querySelector('section[aria-label="MCP 来源审阅"]');
    const allow = () =>
      [...(review()?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent === '允许来源',
      );
    const requests = () => f.calls.filter((request) => request.method === 'interaction.answer');
    try {
      await f.render();
      await f.click('Other B');
      await f.click('Original A');
      await f.notify();
      await until(() => allow()?.disabled === false);
      const original = review();
      const button = allow();

      for (const flag of [
        'viewLoading',
        'permissionUnavailable',
        'workspaceUnavailable',
      ] as const) {
        blocked = flag;
        await f.notify();
        await until(() => allow()?.disabled === true);
        expect(review()).toBe(original);
        expect(allow()).toBe(button);
        await act(async () => allow()!.click());
        expect(requests()).toEqual([]);
      }

      blocked = undefined;
      await f.notify();
      await until(() => allow()?.disabled === false);
      expect(review()).toBe(original);
      await act(async () => allow()!.click());
      await until(() => followupReadFailed);
      expect(review()).toBe(original);
      expect(review()?.querySelector('[role="alert"]')).toBeNull();
      expect(allow()).toBe(button);
      expect(button?.disabled).toBe(true);
      expect(requests()).toHaveLength(1);
      await act(async () => button!.click());
      expect(requests()).toHaveLength(1);
      await f.notify();
      await until(() => !review());
      expect(requests()).toEqual([
        {
          method: 'interaction.answer',
          generation: 1,
          interactionId: card.id,
          revision: card.revision,
          answer: { kind: 'question', answers: { decision: 'approved' } },
        },
      ]);
    } finally {
      await f.close();
    }
  });

  for (const method of ['select', 'draft.read'] as const) {
    test(`superseded A ${method} rejection cannot replace B or open its failure dialog`, async () => {
      const held = deferred<NativeResult>();
      const f = fixture((request) =>
        request.method === method && request.sessionId === 'a' ? held.promise : undefined,
      );
      try {
        await f.render();
        await f.click('Original A');
        expect(
          f.calls.filter((request) => request.method === method && request.sessionId === 'a'),
        ).toHaveLength(1);
        await f.click('Other B');
        f.assertOther();
        await act(async () => held.reject(Error('native_selection_changed')));
        f.assertOther();
        expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(0);
      } finally {
        await f.close();
      }
    });
  }

  test('an old event state rejection in the same generation cannot open a dialog in B', async () => {
    const held = deferred<NativeResult>();
    let hold = false;
    const f = fixture((request) => (request.method === 'state' && hold ? held.promise : undefined));
    try {
      await f.render();
      await f.click('Original A');
      hold = true;
      await f.notify();
      expect(f.calls.filter((request) => request.method === 'state')).toHaveLength(1);
      await f.click('Other B');
      f.assertOther();
      await act(async () => held.reject(Error('connection_superseded')));
      f.assertOther();
    } finally {
      await f.close();
    }
  });

  test('100 changed notifications retain one in-flight state read and one latest successor', async () => {
    const held: ReturnType<typeof deferred<NativeResult>>[] = [];
    let active = 0,
      peak = 0,
      hold = false;
    const f = fixture((request) => {
      if (request.method !== 'state' || !hold) return undefined;
      const next = deferred<NativeResult>();
      held.push(next);
      active++;
      peak = Math.max(peak, active);
      return next.promise.finally(() => {
        active--;
      });
    });
    try {
      await f.render();
      await f.click('Original A');
      hold = true;
      for (let index = 0; index < 100; index++) await f.notify();
      expect(held).toHaveLength(1);
      expect(active).toBe(1);
      await act(async () => held[0]!.resolve(null));
      expect(held).toHaveLength(2);
      expect(active).toBe(1);
      await act(async () => held[1]!.resolve(null));
      expect(active).toBe(0);
      expect(peak).toBe(1);
      expect(f.calls.filter((request) => request.method === 'state')).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  test('a current event state failure recovers in the background without a dialog or another event', async () => {
    let fail = false;
    const f = fixture((request) => {
      if (request.method === 'state' && fail) throw Error('network_outcome_unknown');
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      const priorStateReads = f.calls.filter((request) => request.method === 'state').length;
      fail = true;
      await f.notify();
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
        true,
      );
      expect(f.dom.window.document.body.textContent).not.toContain('network_outcome_unknown');
      fail = false;
      await until(
        () => f.calls.filter((request) => request.method === 'state').length >= priorStateReads + 2,
      );
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('original text');
      expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('a current select rejection retries its exact target without an external error', async () => {
    const held = deferred<NativeResult>();
    let failed = false;
    const f = fixture((request) =>
      request.method === 'select' && request.sessionId === 'a' && !failed
        ? held.promise
        : undefined,
    );
    try {
      await f.render();
      await f.click('Original A');
      expect(f.calls.filter((request) => request.method === 'select')).toHaveLength(1);
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
        true,
      );
      failed = true;
      await act(async () => held.reject(Error('network_outcome_unknown')));
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
        true,
      );
      await until(() => f.calls.filter((request) => request.method === 'select').length === 2);
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('original text');
      expect(
        f.calls
          .filter((request) => request.method === 'select')
          .every((request) => request.sessionId === 'a'),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('a diagnostic directory failure recovers after a same-generation session switch without a toast', async () => {
    const held = deferred<NativeResult>();
    let hold = false;
    const f = fixture((request) =>
      request.method === 'directory' && hold ? held.promise : undefined,
    );
    try {
      await f.render(true);
      await f.click('Original A');
      hold = true;
      await f.click('重新读取目录');
      expect(f.calls.filter((request) => request.method === 'directory')).toHaveLength(2);
      await f.click('Other B');
      f.assertOther();
      await act(async () => held.resolve(null));
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      hold = false;
      await until(() => f.calls.filter((request) => request.method === 'directory').length >= 3);
      f.assertOther();
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('other text');
    } finally {
      await f.close();
    }
  });

  test('a mutation transport failure automatically checks the original intent without another POST', async () => {
    let submitted: Extract<NativeRequest, { method: 'conversation.send' }> | undefined;
    const f = fixture((request) => {
      if (request.method === 'conversation.send') {
        submitted = request;
        throw Error('network_outcome_unknown');
      }
      if (request.method === 'conversation.lookup')
        return {
          kind: 'conversation',
          commandId: request.commandId,
          phase: 'unknown',
          stage: 'create',
        };
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      await f.chooseModel();
      await act(async () => {
        await setPromptText(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="新对话草稿"]')!,
          'first prepared message',
        );
      });
      await f.click('发送首条消息');
      expect(submitted).toBeDefined();
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(
        [...f.dom.window.document.querySelectorAll('.native-toast [role="status"]')].map(
          (status) => status.textContent,
        ),
      ).toEqual(['发送结果尚未确认，稍后将自动核对原提交。']);
      const pending = f.dom.window.document.querySelector('.conversation .message.user');
      expect(pending?.textContent).toContain('first prepared message');
      await until(() => f.calls.some((request) => request.method === 'conversation.lookup'));
      const lookups = f.calls.filter((request) => request.method === 'conversation.lookup');
      expect(lookups).toHaveLength(1);
      expect(lookups[0]!.commandId).toBe(submitted!.intent.commandId);
      expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(1);
      expect(
        [...f.dom.window.document.querySelectorAll('button')].some(
          (button) => button.textContent === '查询原首次提交',
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  for (const [code, detail] of [
    ['startup_access_denied', '访问被拒绝'],
    ['owner_busy', '正在使用'],
    ['startup_file_busy', '正在使用'],
    ['windows_path_security_denied', '所有者'],
  ] as const) {
    test(`startup shows actionable ${code} and only reconnects on explicit retry`, async () => {
      let attempts = 0;
      const f = fixture((request) => {
        if (request.method === 'attach' && ++attempts === 1) throw Error(code);
        return undefined;
      });
      const doc = f.dom.window.document;
      try {
        await f.render(false, true);
        expect(doc.querySelector('[role="alert"]')?.textContent).toContain(detail);
        expect(doc.querySelector('.shell')).toBeNull();
        expect(f.calls.map((request) => request.method)).toEqual(['attach']);
        await f.click('重新尝试');
        await until(() => !!doc.querySelector('.shell'));
        expect(attempts).toBe(2);
        expect(doc.body.textContent).not.toContain('启动未完成');
      } finally {
        await f.close();
      }
    });
  }

  test('a real initial attach failure retains startup failure and retry instead of entering the product', async () => {
    const f = fixture((request) => {
      if (request.method === 'attach') throw Error('required_capability_missing');
      return undefined;
    });
    try {
      await f.render(false, true);
      expect(f.dom.window.document.querySelector('[role="alert"]')?.textContent).toContain(
        '启动未完成：required_capability_missing',
      );
      expect(f.dom.window.document.querySelector('.shell')).toBeNull();
      expect(
        [...f.dom.window.document.querySelectorAll('button')].some(
          (button) => button.textContent === '重新尝试',
        ),
      ).toBe(true);
      expect(f.calls.map((request) => request.method)).toEqual(['attach']);
    } finally {
      await f.close();
    }
  });

  for (const method of ['state', 'directory'] as const)
    test(`normal quit retires the pending ${method} display, pauses refresh and cancel restores the same draft without mutation`, async () => {
      const held = deferred<NativeResult>();
      let hold = false;
      const f = fixture((request) =>
        request.method === method && hold ? held.promise : undefined,
      );
      try {
        await f.render(method === 'directory');
        await f.click('Original A');
        hold = true;
        if (method === 'state') await f.notify();
        else await f.click('重新读取目录');
        const callsBeforeQuit = f.calls.filter((request) => request.method === 'state').length;
        await f.notify({ kind: 'lifecycle', phase: 'quitting' });
        await act(async () => held.reject(Error('native_draining')));
        expect(
          f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
        ).toBeNull();
        expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
          true,
        );
        expect(
          promptValue(
            f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
          ),
        ).toBe('original text');
        await f.notify();
        expect(f.calls.filter((request) => request.method === 'state')).toHaveLength(
          callsBeforeQuit,
        );
        hold = false;
        await f.notify({ kind: 'lifecycle', phase: 'active' });
        expect(f.calls.filter((request) => request.method === 'state').length).toBeGreaterThan(
          callsBeforeQuit,
        );
        expect(
          f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
        ).toBeNull();
        expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
          true,
        );
        expect(
          promptValue(
            f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
          ),
        ).toBe('original text');
        expect(f.calls.filter((request) => request.method === 'attach')).toHaveLength(1);
        expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(0);
        expect(f.calls.filter((request) => request.method === 'draft.write')).toHaveLength(0);
      } finally {
        await f.close();
      }
    });

  test('a temporary native_draining observation automatically retries without a failure dialog', async () => {
    let fail = false;
    const f = fixture((request) => {
      if (request.method === 'state' && fail) throw Error('native_draining');
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      const priorStateReads = f.calls.filter((request) => request.method === 'state').length;
      fail = true;
      await f.notify();
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
        true,
      );
      fail = false;
      await until(
        () => f.calls.filter((request) => request.method === 'state').length >= priorStateReads + 2,
      );
      expect(f.calls.filter((request) => request.method === 'attach')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const method of ['select', 'draft.read'] as const)
    test(`cancelled quit resumes the retired ${method} read without clearing the original private draft`, async () => {
      const held = deferred<NativeResult>();
      let hold = false;
      const f = fixture((request) =>
        request.method === method && request.sessionId === 'a' && hold ? held.promise : undefined,
      );
      try {
        await f.render();
        await f.click('Original A');
        await f.click('Other B');
        hold = true;
        await f.click('Original A');
        expect(
          f.calls.filter((request) => request.method === method && request.sessionId === 'a'),
        ).toHaveLength(2);
        await f.notify({ kind: 'lifecycle', phase: 'quitting' });
        await act(async () => held.reject(Error('native_draining')));
        expect(
          f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
        ).toBeNull();
        expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
          true,
        );
        hold = false;
        await f.notify({ kind: 'lifecycle', phase: 'active' });
        expect(
          promptValue(
            f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
          ),
        ).toBe('original text');
        expect(
          f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
        ).toBeNull();
        expect(f.dom.window.document.querySelector('.native-toast [role="status"]') === null).toBe(
          true,
        );
        expect(f.calls.filter((request) => request.method === 'attach')).toHaveLength(1);
        expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(0);
        expect(f.calls.filter((request) => request.method === 'draft.write')).toHaveLength(0);
      } finally {
        await f.close();
      }
    });

  test('an already submitted mutation keeps its unknown receipt through quit and cancel without another POST', async () => {
    const held = deferred<NativeResult>();
    let submitted: Extract<NativeRequest, { method: 'conversation.send' }> | undefined;
    const f = fixture((request) => {
      if (request.method === 'conversation.send') {
        submitted = request;
        return held.promise;
      }
      if (request.method === 'conversation.lookup')
        return {
          kind: 'conversation',
          commandId: request.commandId,
          phase: 'unknown',
          stage: 'create',
        };
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      await f.chooseModel();
      await act(async () => {
        await setPromptText(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="新对话草稿"]')!,
          'first prepared message',
        );
      });
      await f.click('发送首条消息');
      expect(submitted).toBeDefined();
      await f.notify({ kind: 'lifecycle', phase: 'quitting' });
      await act(async () => held.reject(Error('network_outcome_unknown')));
      expect(
        f.dom.window.document.querySelector('[role="alertdialog"], [role="dialog"]'),
      ).toBeNull();
      expect(
        [...f.dom.window.document.querySelectorAll('.native-toast [role="status"]')].map(
          (status) => status.textContent,
        ),
      ).toEqual(['发送结果尚未确认，稍后将自动核对原提交。']);
      const pending = f.dom.window.document.querySelector('.conversation .message.user');
      expect(pending?.textContent).toContain('first prepared message');
      expect(f.calls.filter((request) => request.method === 'conversation.lookup')).toHaveLength(0);
      await f.notify({ kind: 'lifecycle', phase: 'active' });
      await until(() => f.calls.some((request) => request.method === 'conversation.lookup'));
      const lookups = f.calls.filter((request) => request.method === 'conversation.lookup');
      expect(lookups).toHaveLength(1);
      expect(lookups[0]!.commandId).toBe(submitted!.intent.commandId);
      expect(f.calls.filter((request) => request.method === 'conversation.send')).toHaveLength(1);
      expect(
        [...f.dom.window.document.querySelectorAll('button')].some(
          (button) => button.textContent === '查询原首次提交',
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('private draft save is test-only and retains its original scope and CAS while history is still reading', async () => {
    const history = deferred<NativeResult>();
    const savedReply = deferred<NativeResult>();
    const raw = '  原私有草稿🙂\r\n保留 空格  ';
    const saves: Extract<NativeRequest, { method: 'draft.write' }>[] = [];
    const f = fixture((request) => {
      if (request.method === 'messages' && request.sessionId === 'a') return history.promise;
      if (request.method === 'draft.read' && request.sessionId === 'a')
        return {
          id: 'a',
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: 'a',
          revision: 7,
          content: raw,
        };
      if (request.method === 'draft.write') {
        saves.push(request);
        if (request.sessionId === 'a') return savedReply.promise;
        return {
          id: 'b',
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: 'b',
          revision: 2,
          content: request.content,
        };
      }
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      expect(
        f.calls.some((request) => request.method === 'messages' && request.sessionId === 'a'),
      ).toBe(true);
      expect(f.dom.window.document.body.textContent).not.toContain(
        '历史已完整读取至固定高水位；当前执行事实仍须核实。',
      );
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe(raw.replaceAll('\r\n', '\n'));
      expect(
        [...f.dom.window.document.querySelectorAll('button')].some(
          (candidate) => candidate.textContent === '保留草稿',
        ),
      ).toBe(false);
      expect(saves).toEqual([]);
      await f.render(true);
      const button = [...f.dom.window.document.querySelectorAll('button')].find(
        (candidate) => candidate.textContent === '保留草稿',
      )!;
      expect(button.disabled).toBe(false);
      await f.click('保留草稿');
      expect(saves).toEqual([
        {
          method: 'draft.write',
          generation: 1,
          sessionId: 'a',
          revision: 7,
          content: raw,
          references: [],
          outputFiles: [],
          browserAnnotations: [],
          annotationImageOffset: 0,
        },
      ]);
      await f.click('Other B');
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('other text');
      await act(async () =>
        savedReply.resolve({
          id: 'a',
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: 'a',
          revision: 8,
          content: raw,
        }),
      );
      f.assertOther();
      await f.click('保留草稿');
      expect(saves[1]).toEqual({
        method: 'draft.write',
        generation: 1,
        sessionId: 'b',
        revision: 1,
        content: 'other text',
        references: [],
        outputFiles: [],
        browserAnnotations: [],
        annotationImageOffset: 0,
      });
      expect(
        f.calls.some((request) =>
          ['submit', 'conversation.send', 'interaction.answer', 'cancelInput'].includes(
            request.method,
          ),
        ),
      ).toBe(false);
    } finally {
      history.resolve({ messages: [], nextAfterSeq: null, highWaterSeq: '0' });
      savedReply.resolve({
        id: 'a',
        storeId: 'store',
        workspaceId: 'w',
        rootSessionId: 'a',
        revision: 8,
        content: raw,
      });
      await f.close();
    }
  });

  for (const outcome of [
    'text with reference',
    'not written',
    'lost reply',
    'different reference',
    'missing reference',
  ] as const) {
    test(`reference-only draft retries after autosave: ${outcome}`, async () => {
      const key = JSON.stringify(['store', 'a']);
      let saved: NativeDraft = {
        id: 'a'.repeat(64),
        storeId: 'store',
        workspaceId: 'w',
        rootSessionId: 'a',
        revision: 1,
        content: '',
      };
      const ref = {
        id: 'quote',
        comment: '',
        after: [],
        source: {
          kind: 'message' as const,
          messageId: 'msg',
          quote: '原文',
          start: 0,
          end: 2,
          before: '',
          after: '',
        },
      };
      const restore = BrowserAnnotationDrafts.prototype.restore;
      let owner: BrowserAnnotationDrafts | undefined;
      BrowserAnnotationDrafts.prototype.restore = function (scope, notes, refs) {
        restore.call(this, scope, notes, refs);
        if (scope === key) owner = this;
      };
      let writes = 0;
      const submitted: Extract<NativeRequest, { method: 'submit' }>[] = [];
      const f = fixture((request) => {
        if (request.method === 'draft.read' && request.sessionId === 'a') return saved;
        if (request.method === 'draft.write' && request.sessionId === 'a') {
          writes++;
          if (request.revision !== saved.revision) throw Error('draft_revision_conflict');
          if (writes === 1 && outcome === 'not written') throw Error('draft_storage_unavailable');
          saved = {
            ...saved,
            revision: saved.revision + 1,
            content: request.content,
            references:
              outcome === 'different reference'
                ? [{ ...ref, comment: '别处的修改' }]
                : outcome === 'missing reference'
                  ? undefined
                  : request.references,
          };
          if (writes === 1 && outcome !== 'missing reference' && outcome !== 'text with reference')
            throw Error('draft_storage_unavailable');
          return saved;
        }
        if (request.method === 'submit') {
          submitted.push(request);
          return {
            sessionId: request.sessionId,
            intent: {
              kind: request.intent.kind,
              commandId: request.intent.commandId,
              expectedStoreId: request.intent.expectedStoreId,
            },
            phase: 'failed',
          };
        }
        return undefined;
      }, true);
      try {
        await f.render();
        await f.click('Original A');
        await f.chooseModel();
        if (outcome === 'text with reference')
          await act(async () =>
            setPromptText(
              f.dom.window.document.querySelector(
                '[role="textbox"][aria-label="当前会话私有草稿"]',
              )!,
              '这个是什么意思',
            ),
          );
        await act(async () => owner!.replaceReferences(key, [ref]));
        await until(() => writes === 1);
        expect(submitted).toHaveLength(0);
        await f.click('发送明确的新轮次');
        if (outcome === 'text with reference') {
          await until(() => submitted.length === 1);
          expect(saved.content).toBe('这个是什么意思');
          expect(saved.references).toEqual([ref]);
          expect(submitted[0]!.intent.content).toBe(
            '这个是什么意思\n\n<reference source="message">\n  <quote>原文</quote>\n</reference>',
          );
          expect(submitted[0]!.intent.content).toBe(composeBrowserDraft(saved));
          expect(writes).toBe(1);
        } else if (outcome === 'different reference' || outcome === 'missing reference') {
          await until(() => submitted.length === 1);
          expect(submitted[0]!.draftDocument?.references).toEqual([ref]);
          expect(submitted[0]!.intent.content).toBe(
            '<reference source="message">\n  <quote>原文</quote>\n</reference>',
          );
          expect(writes).toBe(1);
          expect(owner!.references(key)).toEqual([ref]);
          await f.click('Other B');
          await f.click('Original A');
          expect(f.dom.window.document.querySelector('.kite-ref-chip')?.textContent).toContain(
            '原文',
          );
          const reads = () =>
            f.calls.filter((call) => call.method === 'draft.read' && call.sessionId === 'a').length;
          const before = reads();
          await f.click('发送明确的新轮次');
          await until(() => reads() > before);
          expect(writes).toBe(1);
          await until(() => submitted.length === 2);
          expect(submitted[1]!.intent.content).toBe(submitted[0]!.intent.content);
          expect(submitted[1]!.intent.commandId).not.toBe(submitted[0]!.intent.commandId);
        } else {
          await until(() => submitted.length === 1);
          expect(submitted[0]!.intent.content).toBe(
            '<reference source="message">\n  <quote>原文</quote>\n</reference>',
          );
          expect(saved.references).toEqual([ref]);
          expect(writes).toBe(outcome === 'lost reply' ? 1 : 2);
        }
      } finally {
        BrowserAnnotationDrafts.prototype.restore = restore;
        await f.close();
      }
    });
  }

  test('an existing window annotation stays separate from prompt text, scoped across sessions and sealed on unknown send', async () => {
    // Seed a pre-existing in-memory draft without reintroducing the retired browser picker.
    const restore = BrowserAnnotationDrafts.prototype.restore;
    let owner: BrowserAnnotationDrafts | undefined;
    BrowserAnnotationDrafts.prototype.restore = function (key, saved) {
      restore.call(this, key, saved);
      if (key === JSON.stringify(['store', 'a'])) owner = this;
    };
    const images = new NativeInputImages();
    const drafts = new Map<
      string,
      {
        revision: number;
        content: string;
        browserAnnotations?: readonly BrowserSavedAnnotation[];
        annotationImageOffset?: number;
      }
    >([
      ['a', { revision: 1, content: 'original text' }],
      ['b', { revision: 1, content: 'other text' }],
    ]);
    const submitted: Extract<NativeRequest, { method: 'submit' }>[] = [];
    const f = fixture((request) => {
      if (request.method === 'input.images.begin') {
        images.begin(request);
        return null;
      }
      if (request.method === 'input.images.append') {
        images.append(request.id, request.offset, request.data);
        return null;
      }
      if (request.method === 'input.images.finish') {
        images.finish(request.id);
        return null;
      }
      if (request.method === 'input.images.release') {
        images.release(request.id);
        return null;
      }
      if (request.method === 'draft.read')
        return {
          id: 'a'.repeat(64),
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: request.sessionId,
          ...drafts.get(request.sessionId)!,
        };
      if (request.method === 'draft.write') {
        const previous = drafts.get(request.sessionId)!;
        if (previous.revision !== request.revision) throw Error('draft_revision_conflict');
        const saved = {
          content: request.content,
          revision: request.revision + 1,
          browserAnnotations: request.browserAnnotations,
          annotationImageOffset: request.annotationImageOffset,
        };
        drafts.set(request.sessionId, saved);
        return {
          id: 'a'.repeat(64),
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: request.sessionId,
          ...saved,
        };
      }
      if (request.method === 'submit') {
        submitted.push(request);
        return {
          sessionId: request.sessionId,
          intent: {
            kind: request.intent.kind,
            commandId: request.intent.commandId,
            expectedStoreId: request.intent.expectedStoreId,
          },
          phase: submitted.length === 1 ? 'failed' : 'unknown',
        };
      }
      return undefined;
    }, true);
    try {
      await f.render();
      await f.click('Original A');
      await f.chooseModel();
      await until(() => !!owner);
      const { input } = annotationFixture();
      await act(async () => {
        owner!.add(JSON.stringify(['store', 'a']), input);
      });
      await until(() => !!drafts.get('a')?.browserAnnotations?.length);
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('original text');
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '1 条网页注释',
      );
      expect(JSON.stringify(drafts.get('a'))).not.toContain(input.frame.data);
      const prepares = f.calls.filter((request) => request.method === 'input.images.begin').length;
      await f.click('编辑');
      const editor =
        f.dom.window.document.querySelector<HTMLTextAreaElement>('[aria-label="编辑注释"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          f.dom.window.HTMLTextAreaElement.prototype,
          'value',
        )!.set!.call(editor, '编辑后注释全文');
        editor.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
      });
      await f.click('保存');
      await until(() => drafts.get('a')?.browserAnnotations?.[0]?.version === 2);
      expect(f.calls.filter((request) => request.method === 'input.images.begin')).toHaveLength(
        prepares,
      );
      await f.click('Other B');
      expect(f.dom.window.document.querySelector('.browser-note-context')).toBeNull();
      await f.click('Original A');
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '编辑后注释全文',
      );
      await f.click('发送明确的新轮次');
      await until(() => submitted.length === 1);
      expect(submitted[0]!.intent.content).toContain('original text');
      expect(submitted[0]!.intent.content).toContain('编辑后注释全文');
      expect(submitted[0]!.imageIds).toHaveLength(1);
      await until(
        () =>
          !f.dom.window.document
            .querySelector('.browser-note-context')
            ?.textContent?.includes('正在提交'),
      );
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '编辑后注释全文',
      );
      await act(async () =>
        setPromptText(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]')!,
          '',
        ),
      );
      await f.click('发送明确的新轮次');
      await until(() => submitted.length === 2);
      expect(submitted[1]!.intent.content).toContain('编辑后注释全文');
      expect(submitted[1]!.intent.content).not.toContain('original text');
      await until(
        () =>
          f.dom.window.document
            .querySelector('.browser-note-context')
            ?.textContent?.includes('原发送结果待核实') === true,
      );
      const send = [...f.dom.window.document.querySelectorAll('button')].find(
        (button) => button.getAttribute('aria-label') === '发送明确的新轮次',
      )!;
      expect(send.disabled).toBe(true);
      send.click();
      expect(submitted).toHaveLength(2);
      expect(f.calls.some((request) => request.method === 'extensions.invoke')).toBe(false);
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '编辑后注释全文',
      );
    } finally {
      BrowserAnnotationDrafts.prototype.restore = restore;
      await f.close();
      images.close();
    }
  });

  test('cold unknown annotation keeps missing pixels and locks cards; accepted original receipt preserves and saves newer prompt', async () => {
    const { saved: note } = annotationFixture();
    let phase: 'unknown' | 'accepted' = 'unknown',
      revision = 1;
    let saved: NativeDraft = {
      id: 'a'.repeat(64),
      storeId: 'store',
      workspaceId: 'w',
      rootSessionId: 'a',
      revision: 1,
      content: 'cold original',
      browserAnnotations: [note],
      annotationImageOffset: 0,
    };
    const proof = nativeDraftProof(saved),
      writes: Extract<NativeRequest, { method: 'draft.write' }>[] = [];
    const f = fixture(
      (request) => {
        if (request.method === 'draft.read' && request.sessionId === 'a') return saved;
        if (request.method === 'draft.write') {
          expect(request.revision).toBe(revision);
          revision++;
          writes.push(request);
          return {
            ...saved,
            content: request.content,
            browserAnnotations: request.browserAnnotations,
            annotationImageOffset: request.annotationImageOffset,
            revision,
          };
        }
        return undefined;
      },
      false,
      () => [
        {
          scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
          request: { kind: 'run.start', expectedStoreId: 'store', commandId: 'cold-original' },
          subjectId: 'owner',
          target: { kind: 'session', id: 'a' },
          bodyDigest: 'b'.repeat(64),
          requestDigest: 'c'.repeat(64),
          draft: proof,
          phase,
        },
      ],
    );
    try {
      await f.render();
      await f.click('Original A');
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '快照未恢复',
      );
      expect(f.dom.window.document.querySelector('.browser-note-context')?.textContent).toContain(
        '原发送结果待核实',
      );
      const remove = [...f.dom.window.document.querySelectorAll('button')].find(
        (button) => button.textContent === '删除',
      )!;
      expect(remove.disabled).toBe(true);
      expect(f.calls.filter((request) => request.method.startsWith('input.images.'))).toHaveLength(
        0,
      );
      await act(async () =>
        setPromptText(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]')!,
          'newer edit',
        ),
      );
      phase = 'accepted';
      revision = 2;
      saved = {
        ...saved,
        revision,
        content: '',
        browserAnnotations: [],
        consumedFrom: { commandId: 'cold-original', revision: 1 },
      };
      await f.notify();
      await until(() => writes.some((write) => write.content === 'newer edit'));
      expect(f.dom.window.document.querySelector('.browser-note-card')).toBeNull();
      expect(
        promptValue(
          f.dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('newer edit');
      expect(writes.at(-1)!.browserAnnotations).toEqual([]);
      expect(f.calls.filter((request) => request.method === 'submit')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  for (const outcome of ['confirmed', 'intervening edit', 'missing proof'] as const) {
    test(`cold plain draft checks the original receipt with ${outcome}`, async () => {
      const original: NativeDraft = {
        id: 'original-draft',
        storeId: 'store',
        workspaceId: 'w',
        rootSessionId: 'a',
        revision: 1,
        content: '已提交的原正文',
      };
      const receipt: NativeCallerMetadata = {
        scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
        request: { kind: 'run.start', expectedStoreId: 'store', commandId: 'original-accepted' },
        subjectId: 'owner',
        target: { kind: 'session', id: 'a' },
        bodyDigest: 'b'.repeat(64),
        requestDigest: 'c'.repeat(64),
        draft: nativeDraftProof(original),
        phase: 'unknown',
      };
      const readBack = deferred<NativeDraft>();
      let restored = false;
      const f = fixture(
        (request) => {
          if (request.method !== 'draft.read' || request.sessionId !== 'a') return;
          if (restored) return readBack.promise;
          restored = true;
          return original;
        },
        false,
        () => [receipt],
      );
      try {
        await f.render();
        await f.click('Original A');
        const prompt = f.dom.window.document.querySelector(
          '[role="textbox"][aria-label="当前会话私有草稿"]',
        )!;
        expect(promptValue(prompt)).toBe(original.content);
        receipt.phase = 'applied';
        await f.notify();
        await until(
          () =>
            f.calls.filter(
              (request) => request.method === 'draft.read' && request.sessionId === 'a',
            ).length === 2,
        );
        expect(promptValue(prompt)).toBe(original.content);
        if (outcome === 'intervening edit')
          await act(async () => setPromptText(prompt, '独立的新正文'));
        await act(async () =>
          readBack.resolve({
            ...original,
            revision: 2,
            content: '',
            consumedFrom:
              outcome === 'missing proof'
                ? undefined
                : { commandId: 'original-accepted', revision: 1 },
          }),
        );
        expect(promptValue(prompt)).toBe(
          { confirmed: '', 'intervening edit': '独立的新正文', 'missing proof': original.content }[
            outcome
          ],
        );
        expect(f.calls.filter((request) => request.method === 'draft.write')).toHaveLength(0);
        expect(f.calls.filter((request) => request.method === 'submit')).toHaveLength(0);
      } finally {
        await f.close();
      }
    });
  }

  test('cold plain draft saves the next edit after Main consumes the selected revision', async () => {
    let saved: NativeDraft = {
      id: 'original-draft',
      storeId: 'store',
      workspaceId: 'w',
      rootSessionId: 'a',
      revision: 1,
      content: '已提交的原正文',
    };
    const writes: number[] = [];
    const f = fixture((request) => {
      if (request.method === 'draft.read' && request.sessionId === 'a') return saved;
      if (request.method === 'draft.write' && request.sessionId === 'a') {
        writes.push(request.revision);
        if (request.revision !== saved.revision) throw Error('draft_revision_conflict');
        saved = {
          ...saved,
          revision: saved.revision + 1,
          content: request.content,
          consumedFrom: undefined,
        };
        return saved;
      }
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      const prompt = f.dom.window.document.querySelector(
        '[role="textbox"][aria-label="当前会话私有草稿"]',
      )!;
      expect(promptValue(prompt)).toBe('已提交的原正文');
      saved = {
        ...saved,
        revision: 2,
        content: '',
        consumedFrom: { commandId: 'original-accepted', revision: 1 },
      };
      await act(async () => setPromptText(prompt, '独立的新正文'));
      await until(() => saved.revision === 3);
      expect(writes).toEqual([1, 2]);
      expect(saved.content).toBe('独立的新正文');
      expect(promptValue(prompt)).toBe('独立的新正文');
      expect(f.calls.filter((request) => request.method === 'submit')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('cold plain draft saves retyped original text after an obsolete conflict read', async () => {
    const original: NativeDraft = {
      id: 'original-draft',
      storeId: 'store',
      workspaceId: 'w',
      rootSessionId: 'a',
      revision: 1,
      content: '已提交的原正文',
    };
    let saved = original;
    const conflictRead = deferred<NativeDraft>();
    let held = false;
    const writes: { revision: number; content: string }[] = [];
    const nextText = '独立的新正文';
    const f = fixture((request) => {
      if (request.method === 'draft.read' && request.sessionId === 'a') {
        if (writes.length && !held) {
          held = true;
          return conflictRead.promise;
        }
        return saved;
      }
      if (request.method === 'draft.write' && request.sessionId === 'a') {
        writes.push({ revision: request.revision, content: request.content });
        if (request.revision !== saved.revision) throw Error('draft_revision_conflict');
        saved = {
          ...saved,
          revision: saved.revision + 1,
          content: request.content,
          consumedFrom: undefined,
        };
        return saved;
      }
      return undefined;
    });
    try {
      await f.render();
      await f.click('Original A');
      const prompt = f.dom.window.document.querySelector(
        '[role="textbox"][aria-label="当前会话私有草稿"]',
      )!;
      expect(promptValue(prompt)).toBe(original.content);
      saved = {
        ...original,
        revision: 2,
        content: '',
        consumedFrom: { commandId: 'original-accepted', revision: 1 },
      };
      await act(async () => setPromptText(prompt, nextText));
      await until(() => held);
      expect(writes).toEqual([{ revision: 1, content: nextText }]);
      await act(async () => setPromptText(prompt, original.content));
      expect(promptValue(prompt)).toBe(original.content);
      expect(saved.content).toBe('');
      await act(async () => conflictRead.resolve(saved));
      await until(() => saved.revision === 3);
      expect(writes).toEqual([
        { revision: 1, content: nextText },
        { revision: 2, content: original.content },
      ]);
      expect(saved.content).toBe(original.content);
      expect(promptValue(prompt)).toBe(original.content);
      expect(f.calls.filter((request) => request.method === 'submit')).toHaveLength(0);
    } finally {
      conflictRead.resolve(saved);
      await f.close();
    }
  });
}
