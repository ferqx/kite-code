import { expect, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeAttachmentRecovery,
  NativePendingAttachment,
} from '../../src/input-images-bridge';
import { promptValue, setPromptText } from '../native-page-dom.fixture';
import { registerDraftsTests } from './native-input-attachments-persistence-dom/drafts.cases';
import {
  acceptedRecoveryFixture,
  attachmentIds,
  createdScope,
  deferred,
  durableHost,
  fixture,
  pendingScope,
  reference,
  sendButton,
} from './native-input-attachments-persistence-dom/fixture';

registerDraftsTests();

test('atomic move durably transfers mixed pending attachments to the created session without resubmission', async () => {
  const f = await fixture();
  f.main.setSessionWorkspace('created-session', 'workspace');
  f.main.seed('created-session', [
    {
      id: 'existing',
      kind: 'reference',
      name: 'existing.txt',
      state: 'ready',
      uri: 'file:///existing.txt',
    },
  ]);
  try {
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.add(pendingScope, [f.file()]);
      const prepared = await f.attachments.fileReferences([
        f.file('report.pdf', 'application/pdf'),
      ]);
      f.attachments.addFiles(pendingScope, [...prepared, reference('local.txt')]);
      await f.attachments.flush(pendingScope);
    });
    const original = f.main.read('new-conversation', 'workspace');
    const imageId = f.attachments.get(pendingScope)[0]!.id;
    const oldSource = f.attachments.get(pendingScope)[0]!.previewSource!;
    await act(async () => {
      await f.attachments.move(pendingScope, createdScope);
      await f.attachments.flush(pendingScope);
      await f.attachments.flush(createdScope);
    });
    expect(f.main.calls.find((request) => request.method === 'input.attachments.move')).toEqual({
      method: 'input.attachments.move',
      generation: 1,
      sessionId: 'created-session',
      workspaceId: 'workspace',
      revision: original.revision,
      targetRevision: 1,
    });
    expect(f.attachments.get(pendingScope)).toEqual([]);
    expect(f.attachments.files(pendingScope)).toEqual([]);
    expect(f.main.read('new-conversation', 'workspace').attachments).toEqual([]);
    const target = f.main.read('created-session');
    expect(target.attachments.map((item) => item.id)).toEqual([
      'existing',
      ...original.attachments.map((item) => item.id),
    ]);
    expect(f.attachments.get(createdScope)[0]?.id).toBe(imageId);
    expect(f.attachments.error(pendingScope)).toBeUndefined();
    expect(f.attachments.error(createdScope)).toBeUndefined();
    await expect(oldSource.load!(new AbortController().signal)).rejects.toThrow(
      'input_image_draft_inactive',
    );
    expect(
      (await f.attachments.get(createdScope)[0]!.previewSource!.load!(new AbortController().signal))
        .size,
    ).toBe(3);
    await f.remount();
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.restore(createdScope, 'created-session');
    });
    expect(f.attachments.get(pendingScope)).toEqual([]);
    expect(f.attachments.files(pendingScope)).toEqual([]);
    expect(f.attachments.get(createdScope).map((item) => item.id)).toEqual([imageId]);
    expect(f.attachments.files(createdScope).map((item) => item.name)).toEqual([
      'existing.txt',
      'report.pdf',
      'local.txt',
    ]);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test('atomic move failure leaves the original durable and visible attachments in place and blocks both scopes', async () => {
  const f = await fixture();
  f.main.setSessionWorkspace('created-session', 'workspace');
  try {
    await f.render(pendingScope);
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      f.attachments.addFiles(pendingScope, [reference('keep.txt')]);
      await f.attachments.flush(pendingScope);
    });
    const original = f.main.read('new-conversation', 'workspace');
    f.main.host.before = async (request) => {
      if (request.method === 'input.attachments.move') throw Error('move_failed');
    };
    await act(async () => f.attachments.move(pendingScope, createdScope));
    expect(f.attachments.files(pendingScope).map((item) => item.name)).toEqual(['keep.txt']);
    expect(f.attachments.files(createdScope)).toEqual([]);
    expect(f.main.read('new-conversation', 'workspace')).toEqual(original);
    expect(f.main.read('created-session').attachments).toEqual([]);
    expect(f.attachments.blocked(pendingScope)).toBe(true);
    expect(f.attachments.blocked(createdScope)).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('附件转入会话尚未确认');
    expect(sendButton().disabled).toBe(true);
    await f.remount();
    await act(async () => f.attachments.restore(pendingScope, 'new-conversation', 'workspace'));
    expect(f.attachments.files(pendingScope).map((item) => item.name)).toEqual(['keep.txt']);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test('attachments added to either scope during a held atomic move survive the frozen migration snapshot and restart', async () => {
  const f = await fixture();
  f.main.setSessionWorkspace('created-session', 'workspace');
  const reached = deferred(),
    release = deferred();
  let moving: Promise<void> | undefined;
  f.main.host.before = async (request) => {
    if (request.method === 'input.attachments.move') {
      reached.resolve();
      await release.promise;
    }
  };
  try {
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      f.attachments.addFiles(pendingScope, [reference('moving.txt')]);
      await f.attachments.flush(pendingScope);
    });
    const movingId = f.attachments.files(pendingScope)[0]!.id;
    await act(async () => {
      moving = f.attachments.move(pendingScope, createdScope);
      await reached.promise;
    });
    expect(f.attachments.blocked(pendingScope)).toBe(true);
    expect(f.attachments.blocked(createdScope)).toBe(true);
    expect(f.attachments.files(pendingScope).map((item) => item.id)).toEqual([movingId]);
    expect(f.attachments.files(createdScope)).toEqual([]);
    await act(async () => {
      f.attachments.addFiles(pendingScope, [reference('source-later.txt')]);
      f.attachments.addFiles(createdScope, [reference('target-later.txt')]);
    });
    expect(f.main.read('new-conversation', 'workspace').attachments.map((item) => item.id)).toEqual(
      [movingId],
    );
    expect(f.main.read('created-session').attachments).toEqual([]);
    await act(async () => {
      release.resolve();
      await moving;
      await f.attachments.flush(pendingScope);
      await f.attachments.flush(createdScope);
    });
    expect(f.attachments.files(pendingScope).map((item) => item.name)).toEqual([
      'source-later.txt',
    ]);
    expect(
      f.attachments
        .files(createdScope)
        .map((item) => item.name)
        .sort(),
    ).toEqual(['moving.txt', 'target-later.txt']);
    expect(
      f.main.read('new-conversation', 'workspace').attachments.map((item) => item.name),
    ).toEqual(['source-later.txt']);
    expect(
      f.main
        .read('created-session')
        .attachments.map((item) => item.name)
        .sort(),
    ).toEqual(['moving.txt', 'target-later.txt']);
    await f.remount();
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.restore(createdScope, 'created-session');
    });
    expect(f.attachments.files(pendingScope).map((item) => item.name)).toEqual([
      'source-later.txt',
    ]);
    expect(
      f.attachments
        .files(createdScope)
        .map((item) => item.name)
        .sort(),
    ).toEqual(['moving.txt', 'target-later.txt']);
    expect(f.sends).toEqual([]);
  } finally {
    release.resolve();
    await moving;
    await f.close();
  }
});

test('a committed move with a lost response cannot rewrite the emptied source on re-entry and cold restore uses Main state', async () => {
  const f = await fixture();
  f.main.setSessionWorkspace('created-session', 'workspace');
  try {
    await f.render(pendingScope);
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      f.attachments.addFiles(pendingScope, [reference('moved.txt')]);
      await f.attachments.flush(pendingScope);
    });
    const originalId = f.attachments.files(pendingScope)[0]!.id;
    f.main.host.afterMove = async () => {
      throw Error('move_response_lost');
    };
    await act(async () => f.attachments.move(pendingScope, createdScope));
    const source = f.main.read('new-conversation', 'workspace');
    const target = f.main.read('created-session');
    expect(source.attachments).toEqual([]);
    expect(target.attachments.map((item) => item.id)).toEqual([originalId]);
    expect(f.attachments.files(pendingScope).map((item) => item.id)).toEqual([originalId]);
    expect(f.attachments.blocked(pendingScope)).toBe(true);
    expect(f.attachments.blocked(createdScope)).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('完全退出并重新打开');
    const writes = f.main.calls.filter(
      (request) => request.method === 'input.attachments.write',
    ).length;
    await f.render(createdScope);
    await f.render(pendingScope);
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.restore(createdScope, 'created-session');
      await expect(f.attachments.flush(pendingScope)).rejects.toThrow(
        'attachment_draft_unavailable',
      );
      await expect(f.attachments.flush(createdScope)).rejects.toThrow(
        'attachment_draft_unavailable',
      );
    });
    expect(
      f.main.calls.filter((request) => request.method === 'input.attachments.write'),
    ).toHaveLength(writes);
    expect(f.main.read('new-conversation', 'workspace')).toEqual(source);
    expect(f.main.read('created-session')).toEqual(target);
    await f.remount();
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.restore(createdScope, 'created-session');
    });
    expect(f.attachments.files(pendingScope)).toEqual([]);
    expect(f.attachments.files(createdScope).map((item) => item.id)).toEqual([originalId]);
    expect(f.attachments.blocked(pendingScope)).toBe(false);
    expect(f.attachments.blocked(createdScope)).toBe(false);
    expect(
      f.main.calls.filter((request) => request.method === 'input.attachments.write'),
    ).toHaveLength(writes);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test('removing an attachment during an atomic move cannot resurrect it in the target draft', async () => {
  const f = await fixture();
  f.main.setSessionWorkspace('created-session', 'workspace');
  const reached = deferred(),
    release = deferred();
  let moving: Promise<void> | undefined;
  f.main.host.before = async (request) => {
    if (request.method === 'input.attachments.move') {
      reached.resolve();
      await release.promise;
    }
  };
  try {
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      f.attachments.addFiles(pendingScope, [reference('removed.txt')]);
      await f.attachments.flush(pendingScope);
    });
    const id = f.attachments.files(pendingScope)[0]!.id;
    await act(async () => {
      moving = f.attachments.move(pendingScope, createdScope);
      await reached.promise;
    });
    await act(async () => f.attachments.removeIds([id]));
    expect(f.attachments.files(pendingScope)).toEqual([]);
    await act(async () => {
      release.resolve();
      await moving;
      await f.attachments.flush(pendingScope);
      await f.attachments.flush(createdScope);
    });
    expect(f.attachments.files(pendingScope)).toEqual([]);
    expect(f.attachments.files(createdScope)).toEqual([]);
    expect(f.main.read('new-conversation', 'workspace').attachments).toEqual([]);
    expect(f.main.read('created-session').attachments).toEqual([]);
    await f.remount();
    await act(async () => f.attachments.restore(createdScope, 'created-session'));
    expect(f.attachments.files(createdScope)).toEqual([]);
  } finally {
    release.resolve();
    await moving;
    await f.close();
  }
});

test('authoritative rejection restores only new prepared IDs and preserves later attachments, text and the confirmed revision', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  const reached = deferred(),
    release = deferred();
  try {
    await act(async () => {
      f.attachments.addFiles('a', [reference('later-B.txt')]);
      await setPromptText(document.querySelector('[role="textbox"]')!, '编辑后的草稿 B');
      await f.attachments.flush('a');
    });
    const laterId = f.attachments.files('a')[0]!.id;
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    f.main.host.before = async (request) => {
      if (request.method === 'input.attachments.read') {
        reached.resolve();
        await release.promise;
      }
    };
    await act(async () => {
      f.attachments.recovery('a', 'command-a', proof);
      await reached.promise;
    });
    await act(async () => {
      await setPromptText(document.querySelector('[role="textbox"]')!, '恢复期间仍然编辑');
      f.attachments.addFiles('a', [reference('later-C.txt')]);
    });
    const newestId = f.attachments.files('a').find((item) => item.name === 'later-C.txt')!.id;
    let revision: number | undefined;
    await act(async () => {
      release.resolve();
      revision = await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([laterId, newestId, ...proof.ids!].sort());
    expect(attachmentIds(f).some((id) => receipt.ids.includes(id))).toBe(false);
    expect(promptValue(document.querySelector('[role="textbox"]'))).toBe('恢复期间仍然编辑');
    expect(f.attachments.error('a')).toBeUndefined();
    expect(f.attachments.blocked('a')).toBe(false);
    expect(revision).toBe(f.main.read('session-a').revision);
    expect(
      f.main
        .read('session-a')
        .attachments.map((item) => item.id)
        .sort(),
    ).toEqual(attachmentIds(f));
    expect(f.attachments.get('a')[0]?.name).toBe('original.png');
    expect(
      f.attachments.files('a').some((item) => item.name === 'original.pdf' && item.prepared),
    ).toBe(true);
    expect(f.sends).toHaveLength(1);
  } finally {
    release.resolve();
    await f.close();
  }
});

test('duplicate restored receipts neither duplicate attachments nor resurrect recovery IDs explicitly removed afterwards', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  try {
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([...proof.ids!].sort());
    const revision = f.main.read('session-a').revision;
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      f.attachments.accepted('a', receipt.revision, receipt.ids);
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([...proof.ids!].sort());
    expect(f.main.read('session-a').revision).toBe(revision);
    await act(async () => {
      f.attachments.removeIds(proof.ids!);
      await f.attachments.flush('a');
    });
    const removed = f.main.read('session-a');
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([]);
    expect(f.main.read('session-a')).toEqual(removed);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('recovery cannot overwrite or adopt an unfamiliar other-window draft and leaves sending blocked', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  try {
    await act(async () => {
      f.attachments.addFiles('a', [reference('local-B.txt')]);
      await f.attachments.flush('a');
    });
    const localId = f.attachments.files('a')[0]!.id;
    f.main.appendDurable(
      'session-a',
      [
        {
          id: 'foreign-window',
          kind: 'reference',
          name: 'foreign.txt',
          uri: 'file:///foreign.txt',
          state: 'ready',
        },
      ],
      'workspace',
    );
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    const durable = f.main.read('session-a');
    const writes = f.main.calls.filter(
      (request) => request.method === 'input.attachments.write',
    ).length;
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
    });
    expect(attachmentIds(f)).toContain(localId);
    expect(attachmentIds(f)).not.toContain('foreign-window');
    expect(f.attachments.blocked('a')).toBe(true);
    expect(f.main.read('session-a')).toEqual(durable);
    expect(
      f.main.calls.filter((request) => request.method === 'input.attachments.write'),
    ).toHaveLength(writes);
    expect(sendButton().disabled).toBe(true);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a late recovery stays in its exact original session and cannot repaint the selected other session', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  const reached = deferred(),
    release = deferred();
  try {
    f.main.setSessionWorkspace('session-b', 'workspace');
    await act(async () => {
      await f.attachments.restore('b', 'session-b', 'workspace');
      f.attachments.addFiles('b', [reference('scope-B.txt')]);
      await f.attachments.flush('b');
    });
    const second = f.main.read('session-b');
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    f.main.host.before = async (request) => {
      if (request.method === 'input.attachments.read' && request.sessionId === 'session-a') {
        reached.resolve();
        await release.promise;
      }
    };
    await act(async () => {
      f.attachments.recovery('a', 'command-a', proof);
      await reached.promise;
    });
    await f.render('b');
    await act(async () => {
      await setPromptText(document.querySelector('[role="textbox"]')!, '会话 B 的新文字');
      release.resolve();
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f, 'a')).toEqual([...proof.ids!].sort());
    expect(f.attachments.files('b').map((item) => item.name)).toEqual(['scope-B.txt']);
    expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).toBe('scope-B.txt');
    expect(promptValue(document.querySelector('[role="textbox"]'))).toBe('会话 B 的新文字');
    expect(f.main.read('session-b')).toEqual(second);
    expect(f.sends).toHaveLength(1);
  } finally {
    release.resolve();
    await f.close();
  }
});

test('recovery proof for another session or workspace cannot affect the current scope', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  try {
    await act(async () => {
      f.attachments.addFiles('a', [reference('local.txt')]);
      await f.attachments.flush('a');
    });
    const ids = attachmentIds(f),
      durable = f.main.read('session-a');
    const calls = f.main.calls.length;
    const proof: NativeAttachmentRecovery = {
      phase: 'restored',
      sessionId: 'other-session',
      workspaceId: 'workspace',
      revision: receipt.revision,
      ids: ['foreign-recovery'],
    };
    await act(async () => {
      await f.attachments.recovery('a', 'foreign-command', proof);
      await f.attachments.recovery('a', 'foreign-command', {
        ...proof,
        sessionId: 'session-a',
        workspaceId: 'other-workspace',
      });
    });
    expect(attachmentIds(f)).toEqual(ids);
    expect(f.main.read('session-a')).toEqual(durable);
    expect(f.main.calls).toHaveLength(calls);
    expect(f.attachments.error('a')).toBeUndefined();
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('unavailable recovery preserves later work and its error until an authoritative restored proof arrives', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  try {
    await act(async () => {
      f.attachments.addFiles('a', [reference('later.txt')]);
      await f.attachments.flush('a');
    });
    const laterId = f.attachments.files('a')[0]!.id;
    const unavailable: NativeAttachmentRecovery = {
      phase: 'unavailable',
      sessionId: 'session-a',
      workspaceId: 'workspace',
      error: 'attachment_recovery_unavailable',
    };
    await act(async () => f.attachments.recovery('a', 'command-a', unavailable));
    expect(f.attachments.blocked('a')).toBe(true);
    expect(f.attachments.error('a')).toMatch(/附件.*恢复|恢复.*附件/);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(f.attachments.error('a'));
    expect(attachmentIds(f)).toEqual([laterId]);
    await act(async () => {
      await f.attachments.restore('a', 'session-a', 'workspace');
      await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
    });
    expect(f.attachments.blocked('a')).toBe(true);
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([laterId, ...proof.ids!].sort());
    expect(f.attachments.error('a')).toBeUndefined();
    expect(f.attachments.blocked('a')).toBe(false);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a transient recovery read failure can retry the same proof without resending or duplicating original attachments', async () => {
  const { f, receipt } = await acceptedRecoveryFixture();
  try {
    const proof = f.main.recoverRejected('session-a', receipt.revision!, 'workspace', 'command-a');
    f.main.host.before = async (request) => {
      if (request.method === 'input.attachments.read') throw Error('read_unavailable');
    };
    await act(async () => f.attachments.recovery('a', 'command-a', proof));
    expect(f.attachments.blocked('a')).toBe(true);
    await act(async () => {
      await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
    });
    expect(attachmentIds(f)).toEqual([]);
    f.main.host.before = undefined;
    await act(async () => {
      await f.attachments.recovery('a', 'command-a', proof);
      await f.attachments.flush('a');
    });
    expect(attachmentIds(f)).toEqual([...proof.ids!].sort());
    expect(f.attachments.error('a')).toBeUndefined();
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a retired attachment owner cannot consume a new generation receipt or suppress its read-back', async () => {
  const f = await fixture();
  try {
    await act(async () => {
      await f.attachments.restore('a', 'session-a');
      f.attachments.addFiles('a', [reference('sent.txt')]);
      await f.attachments.flush('a');
    });
    const retired = f.attachments;
    const ids = retired.files('a').map((item) => item.id);
    await f.render('a', 2);
    await act(async () => f.attachments.restore('a', 'session-a'));
    expect(f.main.consume('session-a', 1)).toBe(true);
    const before = f.main.calls.length;
    await act(async () => retired.accepted('a', 1, ids));
    expect(f.attachments.files('a').map((item) => item.id)).toEqual(ids);
    expect(f.main.calls).toHaveLength(before);
    await act(async () => {
      f.attachments.accepted('a', 1, ids);
      await f.attachments.flush('a');
    });
    expect(f.attachments.files('a')).toEqual([]);
    expect(f.attachments.error('a')).toBeUndefined();
    expect(f.main.read('session-a')).toEqual({
      kind: 'input.attachments',
      revision: 2,
      attachments: [],
    });
    expect(
      f.main.calls.slice(before).filter((input) => input.method === 'input.attachments.read'),
    ).toHaveLength(1);
    expect(
      f.main.calls.slice(before).filter((input) => input.method === 'input.attachments.write'),
    ).toEqual([]);
    await act(async () => {
      retired.accepted('a', undefined, ids);
      f.attachments.accepted('a', 1, ids);
      f.attachments.addFiles('a', [reference('newer.txt')]);
      await f.attachments.flush('a');
    });
    expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['newer.txt']);
    await f.remount();
    await act(async () => f.attachments.restore('a', 'session-a'));
    expect(f.attachments.files('a').map((item) => item.name)).toEqual(['newer.txt']);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a retired receipt cannot remove an identical attachment ID in another Store', async () => {
  const f = await fixture();
  const entry: NativePendingAttachment = {
    id: 'same-id',
    kind: 'reference',
    name: 'other-store.txt',
    uri: 'file:///other-store.txt',
    state: 'ready',
  };
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    const retired = f.attachments;
    f.main.seed('session-a', [entry], undefined, 3);
    await f.render('a', 3);
    await act(async () => f.attachments.restore('a', 'session-a'));
    const before = f.main.calls.length;
    await act(async () => {
      retired.accepted('a', 1, ['same-id']);
      retired.accepted('a', undefined, ['same-id']);
      await f.attachments.flush('a');
    });
    expect(f.attachments.files('a').map((item) => item.id)).toEqual(['same-id']);
    expect(f.main.read('session-a', undefined, 3)).toEqual({
      kind: 'input.attachments',
      revision: 1,
      attachments: [entry],
    });
    expect(f.main.calls.slice(before)).toEqual([]);
    expect(f.attachments.error('a')).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('quit waits for a hidden workspace image preparation and saves every scope before cold restoration', async () => {
  const f = await fixture();
  const reached = deferred(),
    release = deferred();
  let preparing: ReturnType<typeof f.attachments.add> | undefined;
  let quit: Promise<void> | undefined;
  let done = false;
  f.main.host.before = async (input) => {
    if (input.method === 'input.images.finish') {
      reached.resolve();
      await release.promise;
    }
  };
  try {
    await act(async () => f.attachments.restore(pendingScope, 'new-conversation', 'workspace'));
    await f.render(pendingScope);
    await act(async () => {
      preparing = f.attachments.add(pendingScope, [f.file()]);
      await reached.promise;
    });
    await act(async () => {
      await f.attachments.restore('b', 'session-b', 'workspace');
      f.attachments.addFiles('b', [reference('B.txt')]);
    });
    await f.render('b');
    await act(async () => {
      quit = f.attachments.flushForQuit().then(() => {
        done = true;
      });
    });
    expect(done).toBe(false);
    expect(f.attachments.get(pendingScope)[0]?.loading).toBe(true);
    await act(async () => {
      release.resolve();
      await preparing;
      await quit;
    });
    expect(done).toBe(true);
    expect(
      f.main.read('new-conversation', 'workspace').attachments.map((item) => item.name),
    ).toEqual(['photo.png']);
    expect(f.main.read('session-b', 'workspace').attachments.map((item) => item.name)).toEqual([
      'B.txt',
    ]);
    await f.remount();
    await act(async () => {
      await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
      await f.attachments.restore('b', 'session-b', 'workspace');
    });
    expect(f.attachments.get(pendingScope)).toHaveLength(1);
    expect(f.attachments.files('b').map((item) => item.name)).toEqual(['B.txt']);
    expect(f.sends).toEqual([]);
  } finally {
    release.resolve();
    await preparing;
    await quit;
    await f.close();
  }
});

for (const localFileReferences of [false, true]) {
  test(`quit waits for ${localFileReferences ? 'local reference' : 'prepared file'} adoption and deduplication, not just preparation`, async () => {
    const f = await fixture(undefined, { localFileReferences });
    let quit: Promise<void> | undefined;
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      const refs = await f.attachments.fileReferences([f.file('chosen.txt', 'text/plain')]);
      let done = false;
      await act(async () => {
        quit = f.attachments.flushForQuit().then(() => {
          done = true;
        });
      });
      expect(done).toBe(false);
      await act(async () => {
        f.attachments.addFiles('a', refs);
        await quit;
      });
      expect(done).toBe(true);
      const first = f.main.read('session-a');
      expect(first.attachments.map((item) => item.name)).toEqual(['chosen.txt']);
      const duplicate = await f.attachments.fileReferences([f.file('chosen.txt', 'text/plain')]);
      done = false;
      await act(async () => {
        quit = f.attachments.flushForQuit().then(() => {
          done = true;
        });
      });
      expect(done).toBe(false);
      await act(async () => {
        f.attachments.addFiles('a', duplicate);
        await quit;
      });
      expect(f.main.read('session-a')).toEqual(first);
      expect(f.attachments.files('a')).toHaveLength(1);
      await f.remount();
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.files('a')).toHaveLength(1);
      expect(f.sends).toEqual([]);
    } finally {
      await quit;
      await f.close();
    }
  });
}

test('quit accepts an explicitly cancelled unclaimed file handoff without saving or resurrecting it', async () => {
  const f = await fixture();
  const abort = new AbortController();
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    const refs = await f.attachments.fileReferences(
      [f.file('cancelled.txt', 'text/plain')],
      abort.signal,
    );
    let done = false;
    let quit!: Promise<void>;
    await act(async () => {
      quit = f.attachments.flushForQuit().then(() => {
        done = true;
      });
    });
    expect(done).toBe(false);
    await act(async () => {
      abort.abort();
      await quit;
    });
    expect(done).toBe(true);
    expect(f.main.read('session-a').attachments).toEqual([]);
    expect(f.main.calls.filter((input) => input.method === 'input.files.release')).toContainEqual({
      method: 'input.files.release',
      generation: 1,
      id: refs[0]!.id,
    });
    expect(f.attachments.files('a')).toEqual([]);
  } finally {
    abort.abort();
    await f.close();
  }
});

test('an image preparation failure cancels that quit, but its durable error does not permanently prevent closing', async () => {
  const f = await fixture();
  const reached = deferred(),
    release = deferred();
  let preparing: ReturnType<typeof f.attachments.add> | undefined;
  let quit: Promise<void> | undefined;
  f.main.host.before = async (input) => {
    if (input.method === 'input.images.append') {
      reached.resolve();
      await release.promise;
      throw Error('disk_unavailable');
    }
  };
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    await act(async () => {
      preparing = f.attachments.add('a', [f.file()]);
      await reached.promise;
    });
    await act(async () => {
      quit = f.attachments.flushForQuit();
      void quit.catch(() => {});
    });
    await act(async () => {
      release.resolve();
      await preparing;
      await expect(quit!).rejects.toThrow('attachment_preparation_failed');
    });
    expect(f.attachments.get('a')[0]?.error).toContain('图片准备失败');
    expect(f.main.read('session-a').attachments[0]?.state).toBe('error');
    await act(async () => f.attachments.flushForQuit());
    await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
    await f.remount();
    await act(async () => {
      await f.attachments.restore('a', 'session-a');
      await f.attachments.flushForQuit();
    });
    expect(f.attachments.get('a')[0]?.error).toContain('附件已失效');
  } finally {
    release.resolve();
    await preparing;
    await quit?.catch(() => {});
    await f.close();
  }
});

test('quit retries a hidden uncertain write only against known durable snapshots and never overwrites another window', async () => {
  const f = await fixture();
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    f.main.host.failure = 'disk_unavailable';
    await act(async () => f.attachments.addFiles('a', [reference('unsaved.txt')]));
    await f.render('b');
    await act(async () => {
      await f.attachments.restore('b', 'session-b');
      await expect(f.attachments.flushForQuit()).rejects.toThrow('attachment_draft_unavailable');
    });
    f.main.host.failure = undefined;
    f.main.seed('session-a', [
      {
        id: 'foreign',
        kind: 'reference',
        name: 'foreign.txt',
        uri: 'file:///foreign.txt',
        state: 'ready',
      },
    ]);
    await act(async () => {
      await expect(f.attachments.flushForQuit()).rejects.toThrow('attachment_draft_unavailable');
    });
    expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['foreign.txt']);
    f.main.seed('session-a', []);
    await act(async () => f.attachments.flushForQuit());
    expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['unsaved.txt']);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test('quit preserves durable invalid attachments and tolerates an untouched read-only restore failure', async () => {
  const main = durableHost();
  main.seed('session-a', [
    {
      id: 'invalid',
      kind: 'image',
      name: 'invalid.png',
      state: 'error',
      error: 'expired',
      size: 0,
    },
  ]);
  const f = await fixture(main);
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    main.host.before = async (input) => {
      if (input.method === 'input.attachments.read' && input.sessionId === 'session-b')
        throw Error('read_unavailable');
    };
    await act(async () => f.attachments.restore('b', 'session-b'));
    const writes = main.calls.filter((input) => input.method === 'input.attachments.write').length;
    await act(async () => f.attachments.flushForQuit());
    expect(main.calls.filter((input) => input.method === 'input.attachments.write')).toHaveLength(
      writes,
    );
    expect(main.read('session-a').attachments[0]?.state).toBe('error');
    await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
    expect(f.attachments.error('b')).toContain('待发送附件未能恢复');
  } finally {
    await f.close();
  }
});

test('a removal while quit waits for image preparation stays removed through cold restore', async () => {
  const f = await fixture();
  const reached = deferred(),
    release = deferred();
  let preparing: ReturnType<typeof f.attachments.add> | undefined;
  let quit: Promise<void> | undefined;
  f.main.host.before = async (input) => {
    if (input.method === 'input.images.finish') {
      reached.resolve();
      await release.promise;
    }
  };
  try {
    await act(async () => f.attachments.restore('a', 'session-a'));
    await act(async () => {
      preparing = f.attachments.add('a', [f.file()]);
      await reached.promise;
    });
    await act(async () => {
      quit = f.attachments.flushForQuit();
      f.attachments.removeIds([f.attachments.get('a')[0]!.id]);
      release.resolve();
      await preparing;
      await quit;
    });
    expect(f.main.read('session-a').attachments).toEqual([]);
    await f.remount();
    await act(async () => f.attachments.restore('a', 'session-a'));
    expect(f.attachments.get('a')).toEqual([]);
  } finally {
    release.resolve();
    await preparing;
    await quit;
    await f.close();
  }
});

for (const nextGeneration of [2, 3]) {
  test(`quit waiting on an old image is cancelled by connection ${nextGeneration} without blocking its new owner`, async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    let preparing: ReturnType<typeof f.attachments.add> | undefined;
    let quit: Promise<void> | undefined;
    f.main.host.before = async (input) => {
      if (input.method === 'input.images.finish') {
        reached.resolve();
        await release.promise;
      }
    };
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      await act(async () => {
        preparing = f.attachments.add('a', [f.file()]);
        await reached.promise;
      });
      await act(async () => {
        quit = f.attachments.flushForQuit();
        void quit.catch(() => {});
      });
      await f.render('b', nextGeneration);
      await expect(quit!).rejects.toThrow('attachment_draft_inactive');
      await act(async () => f.attachments.flushForQuit());
      await act(async () => {
        release.resolve();
        await preparing;
      });
      expect(f.attachments.get('a')).toEqual([]);
      expect(f.main.calls.filter((input) => input.method === 'input.attachments.write')).toEqual(
        [],
      );
    } finally {
      release.resolve();
      await preparing;
      await quit?.catch(() => {});
      await f.close();
    }
  });
}

for (const laterEdit of [false, true]) {
  test(`quit waits for an atomic move and preserves its unknown recovery path (later edit: ${laterEdit})`, async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    f.main.setSessionWorkspace('created-session', 'workspace');
    let move: Promise<void> | undefined, quit: Promise<void> | undefined;
    f.main.host.afterMove = async () => {
      reached.resolve();
      await release.promise;
      throw Error('lost_move_response');
    };
    try {
      await act(async () => {
        await f.attachments.restore(pendingScope, 'new-conversation', 'workspace');
        f.attachments.addFiles(pendingScope, [reference('moved.txt')]);
        await f.attachments.flush(pendingScope);
      });
      await act(async () => {
        move = f.attachments.move(pendingScope, createdScope);
        await reached.promise;
      });
      let done = false;
      await act(async () => {
        quit = f.attachments.flushForQuit().then(() => {
          done = true;
        });
        void quit.catch(() => {});
      });
      expect(done).toBe(false);
      if (laterEdit)
        await act(async () => f.attachments.addFiles(pendingScope, [reference('later.txt')]));
      await act(async () => {
        release.resolve();
        await move;
        if (laterEdit) await expect(quit!).rejects.toThrow('attachment_draft_unavailable');
        else await quit;
      });
      expect(done).toBe(!laterEdit);
      expect(
        f.main.read('created-session', 'workspace').attachments.map((item) => item.name),
      ).toEqual(['moved.txt']);
      if (!laterEdit) {
        await f.remount();
        await act(async () => f.attachments.restore(createdScope, 'created-session'));
        expect(f.attachments.files(createdScope).map((item) => item.name)).toEqual(['moved.txt']);
      } else
        expect(f.attachments.files(pendingScope).map((item) => item.name)).toContain('later.txt');
      expect(f.sends).toEqual([]);
    } finally {
      release.resolve();
      await move;
      await quit?.catch(() => {});
      await f.close();
    }
  });
}

test('an empty unattached owner may quit, but a local attachment without durable scope cannot', async () => {
  const f = await fixture(undefined, { generation: 0 });
  try {
    await act(async () => f.attachments.flushForQuit());
    await f.render('a', 1);
    await act(async () => f.attachments.addFiles('unrestored', [reference('local.txt')]));
    await expect(f.attachments.flushForQuit()).rejects.toThrow('attachment_draft_unavailable');
    expect(f.main.calls.filter((input) => input.method === 'input.attachments.write')).toEqual([]);
  } finally {
    await f.close();
  }
});
