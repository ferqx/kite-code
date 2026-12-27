import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dialog } from 'electron';
import type { NativeRootWindow } from '../electron/native-root-window';
import type { NativeOutputPreview } from '../electron/output-preview';
import { openLocalSlides } from './pptx-working-copy.fixture';

export async function editOfficeDocuments(
  root: string,
  window: NativeRootWindow,
  preview: NativeOutputPreview,
  checks: string[],
  captures: string[],
) {
  const contents = window.webContents;
  window.focus();
  contents.focus();
  const frame = () =>
    contents.mainFrame.frames.find((child) => child.url.startsWith('kite-office-preview:'))!;
  async function wait(expression: string) {
    for (let i = 0; i < 100; i++) {
      if (await frame().executeJavaScript(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    const details = await frame().executeJavaScript('document.body.innerText.slice(0,400)');
    throw Error(expression + ' ' + details);
  }
  async function open(file: string) {
    const { anchored, local } = await openLocalSlides(preview, window, file);
    assert.equal(anchored.status, 'frame');
    if (anchored.status !== 'frame') throw Error('preview_expected');
    await contents.executeJavaScript(`new Promise(resolve=>{
      const node=document.createElement("iframe");
      node.setAttribute("sandbox","allow-scripts");
      node.style.cssText="width:640px;height:600px;border:0;position:fixed;top:0;left:0;z-index:1000";
      node.onload=resolve;
      node.src=${JSON.stringify(anchored.url)};
      document.querySelector('#root').hidden=true;
      document.querySelector('#manual-editor')?.remove();
      node.id='manual-editor';
      document.body.append(node);
    })`);
    await preview.attachFrame('anchored', 1);
    await wait('!!document.querySelector(".kite-document-edit")');
    const read = () => preview.readLocalInteraction('anchored', 1, local.id, false);
    assert.equal((await read()).documentEditor, true);
    return read;
  }
  async function click(selector: string, twice = false) {
    const point = (await frame().executeJavaScript(`(()=>{
      const element=document.querySelector(${JSON.stringify(selector)});
      const rect=element.getBoundingClientRect();
      return {x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)};
    })()`)) as { x: number; y: number };
    const mouse = (type: string, clickCount: number) =>
      contents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        button: 'left',
        clickCount,
        ...point,
      });
    for (let clickCount = 1; clickCount <= (twice ? 2 : 1); clickCount++) {
      await mouse('mousePressed', clickCount);
      await mouse('mouseReleased', clickCount);
    }
  }
  async function key(key: string) {
    const params = {
      key,
      code: key === 's' ? 'KeyS' : key,
      modifiers: key === 's' ? (process.platform === 'darwin' ? 4 : 2) : 0,
      windowsVirtualKeyCode: { Enter: 13, Escape: 27, F2: 113, s: 83 }[key],
    };
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }
  async function capture(name: string) {
    const path = name + '-host.png';
    await new Promise((resolve) => setTimeout(resolve, 180));
    await writeFile(join(root, path), (await contents.capturePage()).toPNG());
    captures.push(path);
  }
  async function edit(selector: string, value: string, cancel = false) {
    await click(selector, true);
    await wait('document.activeElement?.matches(".kite-document-edit textarea")');
    await contents.debugger.sendCommand('Input.insertText', { text: value });
    await wait(`document.activeElement?.value === ${JSON.stringify(value)}`);
    if (!cancel) await capture(selector.startsWith('article') ? 'word-editing' : 'excel-editing');
    await key(cancel ? 'Escape' : 'Enter');
    await wait('!document.querySelector(".kite-document-edit").open');
  }
  const word = join(root, 'editable.docx');
  const before = await readFile(word);
  const readWord = await open(word);
  const paragraph = 'article p[data-path="/body/p[1]"]';
  await edit(paragraph, 'Cancelled', true);
  assert.equal(
    await frame().executeJavaScript(`document.querySelector('${paragraph}').textContent`),
    'First paragraph',
  );
  await frame().executeJavaScript(
    `window.getSelection().selectAllChildren(document.querySelector('${paragraph}'))`,
  );
  assert.equal((await readWord()).documentSelection, true);
  await preview.control('anchored', 1, { kind: 'document-edit' });
  await wait('document.activeElement?.matches(".kite-document-edit textarea")');
  await contents.debugger.sendCommand('Input.insertText', { text: 'Revised & approved' });
  await wait('document.activeElement?.value === "Revised & approved"');
  await capture('word-editing');
  await key('Enter');
  await wait('!document.querySelector(".kite-document-edit").open');
  assert.equal((await readWord()).selection, null);
  assert.deepEqual(await readFile(word), before);
  await click('[data-action="save-document"]');
  await wait(
    'document.querySelector(".kite-document-tools [role=status]")?.textContent.includes("已保存")',
  );
  await capture('word-saved');
  assert.notDeepEqual(await readFile(word), before);
  await edit(paragraph, 'Unsaved');
  await click('[data-action="undo-document"]');
  await wait(`document.querySelector('${paragraph}').textContent === 'Revised & approved'`);
  checks.push('word-edit');
  const workbook = join(root, 'fixture.xlsx');
  const readExcel = await open(workbook);
  const cell = '.xlsx-cell[data-row="1"][data-col="1"]';
  await click(cell);
  assert.equal((await readExcel()).documentSelection, true);
  await preview.control('anchored', 1, { kind: 'document-edit' });
  await wait('document.activeElement?.matches(".kite-document-edit textarea")');
  await key('Escape');
  await click(cell);
  await key('F2');
  await wait('document.activeElement?.matches(".kite-document-edit textarea")');
  await key('Escape');
  await edit(cell, 'Latest');
  await wait(`document.querySelector('${cell}').textContent === 'Latest'`);
  await writeFile(workbook, 'external');
  await key('s');
  await wait(
    'document.querySelector(".kite-document-tools [role=alert]")?.textContent.includes("另存为")',
  );
  await capture('excel-conflict');
  const showSaveDialog = dialog.showSaveDialog;
  try {
    let cancel = true;
    dialog.showSaveDialog = async () => ({ canceled: cancel, filePath: join(root, 'copy.xlsx') });
    await click('[data-action="save-document-as"]');
    await wait('!document.querySelector("[data-action=save-document-as]").disabled');
    cancel = false;
    await click('[data-action="save-document-as"]');
    await wait(
      'document.querySelector(".kite-document-tools [role=status]")?.textContent.includes("copy.xlsx")',
    );
    assert.equal(await readFile(workbook, 'utf8'), 'external');
  } finally {
    dialog.showSaveDialog = showSaveDialog;
  }
  checks.push('excel-edit');
}
