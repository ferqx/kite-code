import { expect, test } from 'bun:test';
import { act } from 'react';
import { pendingAttachmentBytesMissing } from '../../../src/input-images-bridge';
import type { NativeRequest } from '../../../src/native-bridge';
import { promptValue, setPromptText } from '../../native-page-dom.fixture';
import { deferred, durableHost, fixture, reference, sendButton } from './fixture';

export function registerDraftsTests() {
  test('durable mixed attachments survive unmount and restore exact session, workspace and Store scopes without submitting', async () => {
    const f = await fixture();
    try {
      await act(async () => f.attachments.restore('a', 'session-a', 'workspace'));
      await act(async () => {
        await f.attachments.add('a', [f.file()]);
        const prepared = await f.attachments.fileReferences([
          f.file('report.pdf', 'application/pdf'),
        ]);
        f.attachments.addFiles('a', [...prepared, reference('notes.txt')]);
        await f.attachments.flush('a');
      });
      const originals = [...f.attachments.get('a'), ...f.attachments.files('a')].map(
        ({ id, name }) => ({ id, name }),
      );
      const durable = f.main.read('session-a', 'workspace');
      expect(durable.attachments.map((item) => item.kind)).toEqual(['image', 'file', 'reference']);
      expect(durable.attachments.map(({ id, name }) => ({ id, name }))).toEqual(originals);
      expect(f.main.bytes.get(originals[0]!.id)).toEqual([1, 2, 3]);
      expect(f.main.bytes.get(originals[1]!.id)).toEqual([1, 2, 3]);
      await act(async () => {
        await f.attachments.restore('b', 'session-b', 'workspace');
        f.attachments.addFiles('b', [reference('other.txt')]);
        await f.attachments.flush('b');
      });
      await f.remount();
      expect(f.attachments.get('a')).toEqual([]);
      await act(async () => f.attachments.restore('a', 'session-a', 'workspace'));
      expect(
        [...f.attachments.get('a'), ...f.attachments.files('a')].map(({ id, name }) => ({
          id,
          name,
        })),
      ).toEqual(originals);
      expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).toContain(
        'report.pdf',
      );
      expect(
        document.querySelector('[aria-label="待发送附件"] [data-document-icon="pdf"]'),
      ).not.toBeNull();
      expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).not.toContain(
        'other.txt',
      );
      expect(f.attachments.files('a')[1]?.uri).toBe('file:///local/notes.txt');
      const source = f.attachments.get('a')[0]?.previewSource;
      expect(source?.load).toBeDefined();
      let blob!: Blob;
      await act(async () => {
        blob = await source!.load!(new AbortController().signal);
      });
      const content = await new Promise<ArrayBuffer>((resolve) => {
        const reader = new f.dom.window.FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(blob);
      });
      expect([...new Uint8Array(content)]).toEqual([1, 2, 3]);
      await act(async () => {
        await f.attachments.restore('b', 'session-b', 'workspace');
        await f.attachments.restore('wrong-workspace', 'session-a', 'other-workspace');
      });
      expect(f.attachments.files('b').map((item) => item.name)).toEqual(['other.txt']);
      expect(f.attachments.files('wrong-workspace')).toEqual([]);
      expect(f.attachments.get('wrong-workspace')).toEqual([]);
      await f.render('a', 3);
      await act(async () => f.attachments.restore('a', 'session-a', 'workspace'));
      expect(f.attachments.files('a')).toEqual([]);
      expect(f.attachments.get('a')).toEqual([]);
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('a restored animated attachment keeps first-frame metadata and original gallery bytes without reuploading', async () => {
    const f = await fixture();
    const display = f.dom.window.kiteNativeImageDisplay!;
    const render = display.render;
    const sources: Uint8Array[] = [];
    display.render = async (request) => {
      sources.push(request.bytes.slice());
      expect(request.mediaType).toBe('image/gif');
      expect(request.edge).toBe(512);
      const result = await render(request);
      return result.ok
        ? { ok: true, value: { ...result.value, animated: true, frame: 'first' } }
        : result;
    };
    try {
      await act(async () => f.attachments.restore('a', 'session-a', 'workspace'));
      await act(async () => {
        await f.attachments.add('a', [f.file('animated.gif', 'image/gif')]);
        await f.attachments.flush('a');
      });
      const saved = f.main.read('session-a', 'workspace');
      const original = f.attachments.get('a')[0]!;
      expect(original.previewFrame).toBe('first');
      expect(document.querySelector('.composer-attachments')?.textContent).toContain('动画首帧');
      const uploadCount = f.main.calls.filter(
        (call) => call.method === 'input.images.begin',
      ).length;
      sources.length = 0;
      await f.remount();
      await act(async () => f.attachments.restore('a', 'session-a', 'workspace'));
      for (let attempt = 0; attempt < 100 && !f.attachments.get('a')[0]?.url; attempt++)
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
      const restored = f.attachments.get('a')[0]!;
      expect(restored.id).toBe(original.id);
      expect(restored.previewFrame).toBe('first');
      expect(restored.previewError).toBeUndefined();
      expect(document.querySelector('.composer-attachments')?.textContent).toContain('动画首帧');
      expect(sources.map((bytes) => [...bytes])).toEqual([[1, 2, 3]]);
      const thumbnail = f.previewBlobs.get(restored.url)!;
      expect(thumbnail.type).toBe('image/webp');
      expect(new TextDecoder().decode(await thumbnail.arrayBuffer())).toBe('derived');
      const gallerySource = await restored.previewSource!.load!(new AbortController().signal);
      expect(gallerySource.type).toBe('image/gif');
      expect([...new Uint8Array(await gallerySource.arrayBuffer())]).toEqual([1, 2, 3]);
      expect(f.main.bytes.get(restored.id)).toEqual([1, 2, 3]);
      expect(f.main.read('session-a', 'workspace')).toEqual(saved);
      expect(f.main.calls.filter((call) => call.method === 'input.images.begin')).toHaveLength(
        uploadCount,
      );
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test.each([
    ['image', 'attachment_bytes_unavailable', '附件已失效'],
    ['file', 'attachment_bytes_unavailable', '附件已失效'],
    ['reference', 'attachment_bytes_unavailable', '附件已失效'],
    ['image', pendingAttachmentBytesMissing, '文件 404'],
    ['file', pendingAttachmentBytesMissing, '文件 404'],
  ] as const)('a restored %s with %s stays visible and blocks send until removed', async (kind, error, label) => {
    const main = durableHost();
    main.seed('session-a', [
      {
        id: 'invalid',
        kind,
        name: 'missing.dat',
        state: 'error',
        error,
        ...(kind === 'reference' ? { uri: 'file:///missing.dat' } : {}),
      },
    ]);
    const f = await fixture(main);
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(
        document.querySelector(
          kind === 'image'
            ? '[aria-label="移除图片 missing.dat"]'
            : '[aria-label="移除附件 missing.dat"]',
        ),
      ).not.toBeNull();
      const attachments = () => document.querySelector('[aria-label="待发送附件"]');
      expect(attachments()?.textContent).toContain('missing.dat');
      expect(attachments()?.textContent).toContain(label);
      expect(attachments()?.textContent?.includes('文件 404')).toBe(
        error === pendingAttachmentBytesMissing,
      );
      expect(sendButton().disabled).toBe(true);
      await f.send();
      expect(f.sends).toEqual([]);
      await act(async () => {
        await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
      });
      if (error === pendingAttachmentBytesMissing) {
        await act(async () => {
          f.attachments.addFiles('a', [reference('keep.txt')]);
          await f.attachments.flushForQuit();
        });
        expect(main.read('session-a').attachments[0]?.error).toBe(pendingAttachmentBytesMissing);
        await f.remount();
        await act(async () => f.attachments.restore('a', 'session-a'));
        expect(attachments()?.textContent).toContain(label);
        expect(attachments()?.textContent).toContain('keep.txt');
        expect(sendButton().disabled).toBe(true);
      }
      await act(async () => {
        f.attachments.removeIds(['invalid']);
        await f.attachments.flush('a');
      });
      expect(sendButton().disabled).toBe(false);
      expect(main.read('session-a').attachments.map((item) => item.name)).toEqual(
        error === pendingAttachmentBytesMissing ? ['keep.txt'] : [],
      );
    } finally {
      await f.close();
    }
  });

  test('a removal during image preparation cannot resurrect the image in UI or durable draft', async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    let preparing: ReturnType<typeof f.attachments.add> | undefined;
    f.main.host.before = async (request) => {
      if (request.method === 'input.images.append') {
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
      const id = f.attachments.get('a')[0]!.id;
      expect(sendButton().disabled).toBe(true);
      await act(async () => {
        f.attachments.removeIds([id]);
        await f.attachments.flush('a');
      });
      expect(f.main.read('session-a').attachments).toEqual([]);
      await act(async () => {
        release.resolve();
        await preparing;
      });
      expect(f.attachments.get('a')).toEqual([]);
      expect(f.main.calls.filter((request) => request.method === 'input.images.finish')).toEqual(
        [],
      );
      await f.remount();
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.get('a')).toEqual([]);
    } finally {
      release.resolve();
      await preparing;
      await f.close();
    }
  });

  test('late restore from a retired generation cannot repaint or overwrite the new scope', async () => {
    const main = durableHost();
    main.seed('session-a', [
      { id: 'old', kind: 'reference', name: 'old.txt', state: 'ready', uri: 'file:///old.txt' },
    ]);
    const f = await fixture(main);
    const reached = deferred(),
      release = deferred();
    let restoring: Promise<void> | undefined;
    main.host.before = async (request) => {
      if (request.method === 'input.attachments.read' && request.generation === 1) {
        reached.resolve();
        await release.promise;
      }
    };
    try {
      await act(async () => {
        restoring = f.attachments.restore('a', 'session-a');
        await reached.promise;
      });
      expect(sendButton().disabled).toBe(true);
      await f.render('a', 3);
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        f.attachments.addFiles('a', [reference('new.txt')]);
        await f.attachments.flush('a');
        release.resolve();
        await restoring;
      });
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['new.txt']);
      expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).not.toContain(
        'old.txt',
      );
      expect(main.read('session-a').attachments.map((item) => item.name)).toEqual(['old.txt']);
      expect(main.read('session-a', undefined, 3).attachments.map((item) => item.name)).toEqual([
        'new.txt',
      ]);
      expect(f.sends).toEqual([]);
    } finally {
      release.resolve();
      await restoring;
      await f.close();
    }
  });

  test('CAS write failure retains the draft and permits sending the visible snapshot without a durable revision', async () => {
    const f = await fixture();
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      f.main.host.failure = 'attachment_draft_conflict';
      await act(async () => {
        f.attachments.addFiles('a', [reference('keep.txt')]);
        await setPromptText(document.querySelector('[role="textbox"]')!, '不应丢失的文字');
        await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
      });
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['keep.txt']);
      expect(promptValue(document.querySelector('[role="textbox"]'))).toBe('不应丢失的文字');
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        '附件草稿尚未确认保存',
      );
      expect(sendButton().disabled).toBe(false);
      expect(f.attachments.revisionForSend('a')).toBeUndefined();
      await f.send();
      await f.settleSend();
      expect(f.sends).toEqual([
        {
          scope: 'a',
          revision: undefined,
          ids: [f.attachments.files('a')[0]!.id],
          text: '不应丢失的文字',
        },
      ]);
      expect(f.main.read('session-a').attachments).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('send waits for an in-flight durable save and submits its confirmed revision only once', async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    f.main.host.before = async (request) => {
      if (request.method === 'input.attachments.write') {
        reached.resolve();
        await release.promise;
      }
    };
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      await act(async () => {
        f.attachments.addFiles('a', [reference('pending.txt')]);
        await reached.promise;
      });
      await f.send();
      expect(f.sends).toEqual([]);
      await act(async () => release.resolve());
      await f.settleSend();
      expect(f.sends).toEqual([
        { scope: 'a', revision: 1, ids: [f.attachments.files('a')[0]!.id], text: '草稿 A' },
      ]);
      expect(f.main.read('session-a').revision).toBe(1);
      expect(
        f.main.calls.filter((request) => request.method === 'input.attachments.write'),
      ).toHaveLength(1);
    } finally {
      release.resolve();
      await f.settleSend();
      await f.close();
    }
  });

  test('an accepted revision removes only submitted IDs and preserves later additions through restart', async () => {
    const f = await fixture();
    try {
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        f.attachments.addFiles('a', [reference('sent.txt')]);
        await f.attachments.flush('a');
      });
      await f.send();
      await f.settleSend();
      const receipt = f.sends[0]!;
      expect(f.main.consume('session-a', receipt.revision!)).toBe(true);
      await act(async () => {
        f.attachments.addFiles('a', [reference('later.txt')]);
        f.attachments.accepted('a', receipt.revision, receipt.ids);
        await f.attachments.flush('a');
      });
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['later.txt']);
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['later.txt']);
      await f.remount();
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['later.txt']);
      expect(f.sends).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a successful old receipt cannot erase a newer durable attachment revision', async () => {
    const f = await fixture();
    try {
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        f.attachments.addFiles('a', [reference('sent.txt')]);
        await f.attachments.flush('a');
      });
      await f.send();
      await f.settleSend();
      const receipt = f.sends[0]!;
      await act(async () => {
        f.attachments.addFiles('a', [reference('newer.txt')]);
        await f.attachments.flush('a');
      });
      expect(f.main.read('session-a').revision).toBeGreaterThan(receipt.revision!);
      expect(f.main.consume('session-a', receipt.revision!)).toBe(true);
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['newer.txt']);
      await act(async () => {
        f.attachments.accepted('a', receipt.revision, receipt.ids);
        await f.attachments.flush('a');
      });
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['newer.txt']);
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['newer.txt']);
    } finally {
      await f.close();
    }
  });

  test('removing an image during a held first save keeps staged bytes until the queued write settles', async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    f.main.host.before = async (request) => {
      if (
        request.method === 'input.attachments.write' &&
        request.attachments.some((item) => item.kind === 'image')
      ) {
        reached.resolve();
        await release.promise;
      }
    };
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      await act(async () => {
        f.attachments.addFiles('a', [reference('keep.txt')]);
        await f.attachments.add('a', [f.file()]);
        await reached.promise;
      });
      const id = f.attachments.get('a')[0]!.id;
      await act(async () => f.attachments.removeIds([id]));
      expect(f.attachments.get('a')).toEqual([]);
      expect(
        f.main.calls.some(
          (request) => request.method === 'input.images.release' && request.id === id,
        ),
      ).toBe(false);
      await act(async () => {
        release.resolve();
        await f.attachments.flush('a');
      });
      expect(f.attachments.error('a')).toBeUndefined();
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['keep.txt']);
      expect(
        f.main.calls.some(
          (request) => request.method === 'input.images.release' && request.id === id,
        ),
      ).toBe(true);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  test.each([
    'before commit',
    'after commit',
  ] as const)('a receipt arriving during a newer held write %s preserves later attachments', async (phase) => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    try {
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        f.attachments.addFiles('a', [reference('sent.txt')]);
        await f.attachments.flush('a');
      });
      await f.send();
      await f.settleSend();
      const receipt = f.sends[0]!;
      const hold = async (request: NativeRequest) => {
        if (request.method === 'input.attachments.write' && request.attachments.length === 2) {
          reached.resolve();
          await release.promise;
        }
      };
      if (phase === 'before commit') f.main.host.before = hold;
      else f.main.host.afterWrite = hold;
      await act(async () => {
        f.attachments.addFiles('a', [reference('later.txt')]);
        await reached.promise;
      });
      expect(f.main.consume('session-a', receipt.revision!)).toBe(true);
      await act(async () => f.attachments.accepted('a', receipt.revision, receipt.ids));
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['later.txt']);
      await act(async () => {
        release.resolve();
        await f.attachments.flush('a');
      });
      expect(f.attachments.error('a')).toBeUndefined();
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['later.txt']);
      expect(f.sends).toHaveLength(1);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  test('a failed initial restore can retry on re-entry without submitting or dropping persisted attachments', async () => {
    const main = durableHost();
    main.seed('session-a', [
      {
        id: 'saved',
        kind: 'reference',
        name: 'saved.txt',
        state: 'ready',
        uri: 'file:///saved.txt',
      },
    ]);
    const f = await fixture(main);
    main.host.before = async (request) => {
      if (request.method === 'input.attachments.read') throw Error('temporarily_unavailable');
    };
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.blocked('a')).toBe(true);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('未能恢复');
      await f.render('b');
      main.host.before = undefined;
      await f.render('a');
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.error('a')).toBeUndefined();
      expect(f.attachments.blocked('a')).toBe(false);
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['saved.txt']);
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('re-entry after a failed write retries a compatible durable revision and keeps unsaved local attachments', async () => {
    const f = await fixture();
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      f.main.host.failure = 'temporary_write_failure';
      await act(async () => {
        f.attachments.addFiles('a', [reference('keep.txt')]);
        await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
      });
      expect(f.attachments.blocked('a')).toBe(false);
      expect(f.attachments.revisionForSend('a')).toBeUndefined();
      await f.render('b');
      f.main.host.failure = undefined;
      await f.render('a');
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        await f.attachments.flush('a');
      });
      expect(f.attachments.error('a')).toBeUndefined();
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['keep.txt']);
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['keep.txt']);
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('re-entry never overwrites an unrelated durable revision after a CAS conflict', async () => {
    const f = await fixture();
    try {
      await act(async () => f.attachments.restore('a', 'session-a'));
      f.main.seed('session-a', [
        {
          id: 'other-window',
          kind: 'reference',
          name: 'remote.txt',
          state: 'ready',
          uri: 'file:///remote.txt',
        },
      ]);
      await act(async () => {
        f.attachments.addFiles('a', [reference('local.txt')]);
        await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
      });
      await f.render('b');
      await f.render('a');
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        await expect(f.attachments.flush('a')).rejects.toThrow('attachment_draft_unavailable');
      });
      expect(f.attachments.files('a').map((item) => item.name)).toEqual(['local.txt']);
      expect(f.main.read('session-a').attachments.map((item) => item.name)).toEqual(['remote.txt']);
      expect(f.attachments.blocked('a')).toBe(false);
      expect(f.attachments.revisionForSend('a')).toBeUndefined();
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('a retired restored-image preview cannot repaint after a Store change', async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    try {
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        await f.attachments.add('a', [f.file()]);
        await f.attachments.flush('a');
      });
      await f.remount();
      f.main.host.before = async (request) => {
        if (request.method === 'input.attachments.preview') {
          reached.resolve();
          await release.promise;
        }
      };
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        await reached.promise;
      });
      const retired = f.attachments.get('a')[0]!;
      const source = retired.previewSource!;
      expect(retired.url).toBe('');
      await f.render('a', 3);
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        release.resolve();
      });
      expect(f.attachments.get('a')).toEqual([]);
      expect(document.querySelector('[aria-label="移除图片 photo.png"]')).toBeNull();
      expect(retired.url).toBe('');
      await expect(source.load!(new AbortController().signal)).rejects.toThrow(
        'input_image_draft_inactive',
      );
      expect(f.sends).toEqual([]);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  test('Main consumes only the original descriptors from a newer revision before renderer reconciliation or restart', async () => {
    const f = await fixture();
    const reached = deferred(),
      release = deferred();
    try {
      await act(async () => {
        await f.attachments.restore('a', 'session-a');
        f.attachments.addFiles('a', [reference('sent.txt')]);
        await f.attachments.flush('a');
      });
      await f.send();
      await f.settleSend();
      const receipt = f.sends[0]!;
      await act(async () => {
        f.attachments.addFiles('a', [reference('later.txt')]);
        await f.attachments.flush('a');
      });
      const later = f.attachments.files('a').find((item) => item.name === 'later.txt')!;
      expect(f.main.read('session-a').revision).toBe(receipt.revision! + 1);
      expect(f.main.consume('session-a', receipt.revision!)).toBe(true);
      const consumed = f.main.read('session-a');
      expect(consumed.revision).toBe(receipt.revision! + 2);
      expect(consumed.attachments.map((item) => item.id)).toEqual([later.id]);
      let held = false;
      f.main.host.before = async (request) => {
        if (request.method === 'input.attachments.read' && !held) {
          held = true;
          reached.resolve();
          await release.promise;
        }
      };
      await act(async () => {
        f.attachments.accepted('a', receipt.revision, receipt.ids);
        await reached.promise;
      });
      // Retire the renderer while its accepted-receipt read-back is still suspended.
      await f.remount();
      await act(async () => f.attachments.restore('a', 'session-a'));
      expect(f.attachments.files('a').map((item) => item.id)).toEqual([later.id]);
      expect(document.querySelector('[aria-label="移除附件 sent.txt"]')).toBeNull();
      await act(async () => release.resolve());
      expect(f.attachments.files('a').map((item) => item.id)).toEqual([later.id]);
      expect(f.main.read('session-a')).toEqual(consumed);
      expect(f.main.consume('session-a', receipt.revision!)).toBe(false);
      expect(f.main.read('session-a')).toEqual(consumed);
      expect(f.sends).toHaveLength(1);
    } finally {
      release.resolve();
      await f.close();
    }
  });
}
