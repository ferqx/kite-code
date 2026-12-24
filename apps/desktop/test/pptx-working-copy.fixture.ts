import assert from 'node:assert/strict';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dialog } from 'electron';
import { LocalFilePreview } from '../electron/local-file-preview';
import type { NativeRootWindow } from '../electron/native-root-window';
import type { NativeOutputPreview } from '../electron/output-preview';
export function linkedSlides(directory: string, bytes: Buffer) {
  return async (hash: string, signal: AbortSignal, destination: string) => {
    const source = join(directory, 'partial-text.pptx');
    await writeFile(source, bytes, { flag: 'wx' });
    const handle = await LocalFilePreview.create(
      (use) => use(source),
      () => {},
    );
    const snapshot = await handle.materialize(destination, signal);
    assert.notEqual(snapshot.sourceHash, hash);
    return { ...handle.startSlideSession(signal, snapshot.sourceHash), snapshot };
  };
}
export async function openLocalSlides(
  preview: NativeOutputPreview,
  window: NativeRootWindow,
  path: string,
) {
  const local = await LocalFilePreview.create(
    async (use) => use(path),
    () => {},
  );
  const anchored = await preview.open({
    id: 'anchored',
    generation: 1,
    localHandleId: local.id,
    localSlides: local,
    localEditRequests: true,
    window,
    bounds: { x: 0, y: 0, width: 900, height: 600 },
    check: () => local.checkCanvas(),
    verifyAccess: () => local.verifyCanvasAccess(),
    materialize: (path, signal) => local.materialize(path, signal),
  });
  return { local, anchored };
}
export async function firstSave(
  prompts: () => number,
  key: (key: string, code: number, modifiers: number) => Promise<void>,
  wait: (s: string) => Promise<void>,
  existing: string,
  action: (name: string) => Promise<void>,
  copyPath: () => Promise<string>,
) {
  assert.equal(prompts(), 0);
  await wait(
    "document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存' && document.querySelector('[data-action=save-copy]').disabled",
  );
  await key('KeyS', 83, 2);
  await wait(
    "document.querySelector('.kite-deck [role=alert]').textContent.includes('未关联可写原件')",
  );
  assert.equal(prompts(), 0);
  const saveAs = async () => {
    await action('save-options');
    await action('save-as');
  };
  await saveAs();
  await wait(
    "!document.querySelector('.deck-tools').inert && document.querySelector('.deck-copy').hasAttribute('data-dirty')",
  );
  assert.equal(prompts(), 1);
  await saveAs();
  await wait("!!document.querySelector('.kite-deck [role=alert]').textContent");
  assert.equal(await readFile(existing, 'utf8'), 'untouched');
  await saveAs();
  await wait(
    "!document.querySelector('.deck-tools').inert && !document.querySelector('.deck-copy').hasAttribute('data-dirty')",
  );
  return copyPath();
}

export async function verifySlideSaves(o: {
  root: string;
  working: string;
  original: string;
  input: Buffer;
  save: () => Promise<string>;
  exportFile: () => Promise<unknown>;
  undo: () => Promise<void>;
  retry: () => Promise<void>;
}) {
  const { root, working } = o;
  const snapshot = join(root, 'edited.pptx');
  const original = dialog.showSaveDialog;
  try {
    // A regular save must not present the export dialog.
    let exports = 0;
    dialog.showSaveDialog = async () => ({ canceled: ++exports === 1, filePath: working });
    await o.exportFile();
    await o.exportFile();
    assert.equal(exports, 2);
    assert.notDeepEqual(await readFile(working), o.input);
    await writeFile(snapshot, await readFile(working));
    await o.undo();
    const moved = join(root, 'saved.pptx');
    await rename(working, moved);
    await writeFile(working, 'external change', { flag: 'wx' });
    await o.retry();
    assert.equal(await readFile(working, 'utf8'), 'external change');
    await rename(working, join(root, 'replacement.pptx'));
    await rename(moved, working);
    assert.equal(await o.save(), working);
    assert.equal(exports, 2);
    assert.deepEqual(await readFile(o.original), o.input);
    assert.equal((await readdir(join(root, 'chosen'))).length, 1);
    return snapshot;
  } finally {
    dialog.showSaveDialog = original;
  }
}
