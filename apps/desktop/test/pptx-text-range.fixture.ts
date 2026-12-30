import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { dialog, type WebContents, type WebFrameMain } from 'electron';
import JSZip from 'jszip';

export async function checkTextRange(
  o: {
    path: string;
    frame: WebFrameMain;
    host: WebContents;
    click: (selector: string, count?: number) => Promise<void>;
    action: (name: string) => Promise<void>;
    format: (key: string, value: string) => Promise<void>;
    keyStroke: (key: string, code: number, modifiers?: number) => Promise<void>;
    waitFor: (predicate: string) => Promise<void>;
    ready: () => Promise<void>;
  },
  original: string,
) {
  const sourceBytes = await readFile(original);
  const { frame, action, waitFor, ready, click, format, keyStroke } = o;
  await click('.deck-picture [data-object="2"] span', 2);
  await waitFor(
    "document.activeElement.isContentEditable && document.querySelector('.deck-context').offsetWidth && document.querySelector('.deck-outline').offsetWidth",
  );
  const bounds = await o.host.executeJavaScript(
    "document.querySelector('iframe').getBoundingClientRect().toJSON()",
  );
  const line = (await frame.executeJavaScript(`(()=>{
   const node=document.querySelector('.deck-text [data-deck-run]').firstChild;
   const r=document.createRange();r.setStart(node,1);r.setEnd(node,3);
   return r.getBoundingClientRect().toJSON();
 })()`)) as DOMRect;
  for (const [type, fraction] of [
    ['mousePressed', 0],
    ['mouseMoved', 0.5],
    ['mouseMoved', 1],
    ['mouseReleased', 1],
  ] as const) {
    await o.host.debugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      x: bounds.x + line.left + line.width * fraction,
      y: bounds.y + line.top + line.height / 2,
    });
  }
  await waitFor("document.getSelection().toString()==='享咖'");
  await waitFor("document.querySelector('[data-action=quick-bold]').offsetWidth>0");
  await action('quick-bold');
  await action('quick-font');
  await format('font', 'Arial');
  await format('size', '22');
  await format('color', 'FAB123');
  const styled = `(()=>{
   const runs=[...document.querySelectorAll('.deck-picture [data-object="2"] span')];
   if(runs.length!==3||runs.map(s=>s.textContent).join('|')!=='轻|享咖|啡 | 从需求洞察到试销复盘')return false;
   const [first,mid,last]=runs.map(s=>getComputedStyle(s));
   return first.color===last.color && first.color==='rgb(255, 255, 255)' && first.fontSize===last.fontSize &&
    first.fontWeight===last.fontWeight&&first.fontWeight==='400'&&first.fontSize==='24px'&&
    mid.fontFamily.includes('Arial')&&mid.fontWeight==='700'&&mid.color==='rgb(250, 177, 35)'&&parseFloat(mid.fontSize)>29;
 })()`;
  await waitFor(styled);
  await waitFor(
    "!!document.querySelector('.deck-text') && document.querySelector('.deck-context').offsetWidth && document.querySelector('.deck-outline').offsetWidth",
  );
  await action('hide-panel');
  await keyStroke('Enter', 13);
  await ready();
  await waitFor(styled);
  await action('undo');
  await ready();
  await waitFor('document.querySelectorAll(\'.deck-picture [data-object="2"] span\').length===1');
  await action('redo');
  await ready();
  await waitFor(styled);
  await waitFor(
    "document.querySelector('.deck-copy[data-dirty]>span')?.textContent==='已编辑' && document.querySelector('.deck-save-caption')?.textContent==='保存' && document.querySelector('[data-action=save-copy]').title==='保存到原文件'",
  );
  const previousWidth = await o.host.executeJavaScript(
    "document.querySelector('iframe').style.width",
  );
  for (const width of [320, 360, 380, 580, 610, 900]) {
    await o.host.executeJavaScript(`document.querySelector('iframe').style.width='${width}px'`);
    await waitFor(
      `innerWidth===${width} && document.querySelector('${width <= 375 ? '.deck-action-group' : '.deck-copy'} [data-action=save-copy]')`,
    );
    if (width <= 375) await action('slide-tools');
    await waitFor(`(() => {
      const save=document.querySelector('[data-action=save-copy]');
      const r=save.getBoundingClientRect();
      return r.width>=27 && r.left>=0 && r.right<=innerWidth && getComputedStyle(save).fontSize==='13px'
        && !!save.querySelector('svg') && save.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    })()`);
    await action('save-options');
    await waitFor(`(()=>{
      const item=document.querySelector('[data-action=save-as]');
      const r=item.getBoundingClientRect();
      return r.width>0 && r.left>=0 && r.right<=innerWidth && item.textContent.includes('另存为') && item.contains(document.elementFromPoint(r.left+8,r.top+10));
    })()`);
    await keyStroke('Escape', 27);
    await waitFor("document.querySelector('.deck-save-menu').hidden");
    if (width <= 375) await action('slide-tools');
  }
  await o.host.executeJavaScript(
    `document.querySelector('iframe').style.width=${JSON.stringify(previousWidth)}`,
  );
  await waitFor(`innerWidth===${Number.parseInt(previousWidth, 10)}`);
  await ready();
  const choose = dialog.showSaveDialog;
  const cancelled = Promise.withResolvers<boolean>();
  try {
    dialog.showSaveDialog = async () => {
      cancelled.resolve(true);
      return { canceled: true, filePath: '' };
    };
    await action('save-options');
    await action('save-as');
    assert.ok(await cancelled.promise);
    await waitFor(
      "!document.querySelector('.deck-tools').inert && document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存'",
    );
    assert.deepEqual(await readFile(original), sourceBytes);
  } finally {
    dialog.showSaveDialog = choose;
  }
  await keyStroke('KeyS', 83, 2);
  await waitFor(
    "!document.querySelector('.deck-tools').inert && !document.querySelector('.deck-copy').hasAttribute('data-dirty')",
  );
  const bytes = await readFile(original);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  const runs = xml.match(/<a:r>.*?<\/a:r>/gs)!;
  assert.equal(runs.length, 3);
  for (const run of [runs[0]!, runs[2]!]) {
    assert.ok(
      run.includes('sz="1800"') &&
        run.includes('val="FFFFFF"') &&
        !run.includes('b="1"') &&
        !run.includes('Arial'),
      run,
    );
  }
  assert.ok(
    ['sz="2200"', 'val="FAB123"', 'b="1"', 'typeface="Arial"', '享咖'].every((token) =>
      runs[1]!.includes(token),
    ),
    runs[1]!,
  );
  assert.notDeepEqual(bytes, sourceBytes);
  await action('undo');
  await ready();
  await action('save-copy');
  await waitFor("!document.querySelector('.deck-copy').hasAttribute('data-dirty')");
  assert.notDeepEqual(await readFile(original), bytes);
  await action('redo');
  await ready();
  // A competing writer replaces the input while our editor has unapplied changes.
  await writeFile(original, sourceBytes);
  await keyStroke('KeyS', 83, 2);
  await waitFor(
    "document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存' && document.querySelector('.kite-deck [role=alert]').textContent.includes('原文件已变化')",
  );
  assert.deepEqual(await readFile(original), sourceBytes);
  await action('save-options');
  await action('save-as');
  await waitFor("!document.querySelector('.deck-copy').hasAttribute('data-dirty')");
  assert.deepEqual(await readFile(original), sourceBytes);
  const recovered = await JSZip.loadAsync(await readFile(o.path), { checkCRC32: true });
  assert.equal(await recovered.file('ppt/slides/slide1.xml')!.async('string'), xml);
  for (const step of ['undo', 'redo']) {
    await action(step);
    await ready();
    await waitFor(
      "document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存'",
    );
    await keyStroke('KeyS', 83, 2);
    await waitFor("!document.querySelector('.deck-copy').hasAttribute('data-dirty')");
    const updated = await JSZip.loadAsync(await readFile(o.path), { checkCRC32: true });
    assert.equal(
      (await updated.file('ppt/slides/slide1.xml')!.async('string')) === xml,
      step === 'redo',
    );
    assert.deepEqual(await readFile(original), sourceBytes);
  }
  return { bytes, styled };
}

export async function checkReopenedRange(
  o: Parameters<typeof checkTextRange>[0],
  styled: string,
  drag: (selector: string, x: number, y: number) => Promise<void>,
) {
  const { frame, click, action, keyStroke, waitFor, ready } = o;
  await click('.deck-picture [data-object="2"] span', 2);
  await waitFor('document.activeElement.isContentEditable');
  await frame.executeJavaScript(`(()=>{
   const spans=document.querySelectorAll('.deck-text [data-deck-run]');
   document.getSelection().setBaseAndExtent(spans[0].firstChild,0,spans[2].firstChild,1);
 })()`);
  await waitFor(
    "document.getSelection().toString()==='轻享咖啡' && document.querySelector('[data-action=quick-bold]').offsetWidth>0",
  );
  await action('quick-bold');
  await waitFor(`(()=>{
   const spans=[...document.querySelectorAll('.deck-text [data-deck-run]')];
   return spans.length===4&&spans.slice(0,3).every(el=>getComputedStyle(el).fontWeight==='700')&&getComputedStyle(spans[3]).fontWeight==='400';
 })()`);
  await keyStroke('Escape', 27);
  await waitFor(styled);
  await click('.deck-picture [data-object="2"] span', 2);
  await waitFor('document.activeElement.isContentEditable');
  await frame.executeJavaScript(
    "document.getSelection().collapse(document.querySelector('.deck-text [data-deck-run]').firstChild,1)",
  );
  await keyStroke('Backspace', 8);
  await o.host.debugger.sendCommand('Input.insertText', { text: '新' });
  await keyStroke('Enter', 13);
  await ready();
  await waitFor(
    "document.querySelector('.deck-picture [data-object=\"2\"]').textContent.startsWith('新享咖啡')",
  );
  await action('undo');
  await ready();
  await waitFor(styled);
  await action('insert-text');
  await waitFor('document.activeElement.isContentEditable');
  await frame.executeJavaScript(`(()=>{
    const text=document.querySelector('.deck-text [data-deck-run]').firstChild;
    document.getSelection().setBaseAndExtent(text,1,text,2);
  })()`);
  await waitFor("document.getSelection().toString()==='本'");
  await action('quick-bold');
  await keyStroke('Enter', 13);
  await ready();
  await waitFor(`(()=>{
    const spans=[...document.querySelectorAll('.deck-picture [data-object="4"] span')];
    return spans.length===3&&spans.map(el=>el.textContent).join('')==='文本框'&&
      spans.every((el,i)=>el.parentElement===spans[0].parentElement&&
        getComputedStyle(el).fontWeight===(i===1?'700':'400'));
  })()`);
  await waitFor(styled);
  await waitFor(
    "document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存'",
  );
  const beforeSave = await readFile(o.path);
  await action('save-copy');
  await waitFor("!document.querySelector('.deck-copy').hasAttribute('data-dirty')");
  const afterSave = await readFile(o.path);
  assert.notDeepEqual(afterSave, beforeSave);
  const position = async (bytes: Buffer) => {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    return xml.split(/<p:cNvPr\b[^>]*\bid="2"/)[1]?.match(/<a:off\b[^>]+/u)?.[0];
  };
  const beforeMove = await position(afterSave);
  assert.ok(beforeMove);
  await drag('.deck-picture [data-object="2"]', 30, 15);
  await ready();
  await waitFor("document.querySelector('.deck-copy[data-dirty] [data-action=save-copy]:enabled')");
  await action('save-copy');
  await waitFor("!document.querySelector('.deck-copy').hasAttribute('data-dirty')");
  const afterMove = await position(await readFile(o.path));
  assert.ok(afterMove && afterMove !== beforeMove);
}
