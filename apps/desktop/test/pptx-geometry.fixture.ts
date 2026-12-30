import assert from 'node:assert/strict';
import type { WebContents, WebFrameMain } from 'electron';

export function slideClick(
  host: WebContents,
  current: () => WebFrameMain,
  state: () => Promise<unknown>,
) {
  return async (selector: string, count = 1) => {
    const panel = await current().executeJavaScript(`(() => {
          const el=document.querySelector(${JSON.stringify(selector)});
          if(!el?.closest('.deck-panel'))return false;
          el.scrollIntoView({block:'nearest'});return true;
        })()`);
    // Focusing a format field may scroll the outer fixture viewport.
    if (panel)
      await host.executeJavaScript(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',
      );
    const frame = await host.executeJavaScript(
      "document.querySelector('iframe').getBoundingClientRect().toJSON()",
    );
    const point = (await current().executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().toJSON()`,
    )) as DOMRect;
    if (!point) assert.fail(selector + JSON.stringify(await state()));
    for (let i = 1; i <= count; i++)
      for (const type of ['mousePressed', 'mouseReleased']) {
        await host.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          button: 'left',
          clickCount: i,
          x: frame.x + point.x + point.width / 2,
          y: frame.y + point.y + point.height / 2,
        });
      }
    await current().executeJavaScript('new Promise(resolve => requestAnimationFrame(resolve))');
  };
}

export function slideDrag(
  host: WebContents,
  current: () => WebFrameMain,
  ready: () => Promise<void>,
  pause: () => Promise<unknown>,
) {
  const keyStroke = slideKeys(host);
  return async (selector: string, dx: number, dy: number, modifiers = 0, cancel = false) => {
    await host.executeJavaScript(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',
    );
    const frame = await host.executeJavaScript(
      "document.querySelector('iframe').getBoundingClientRect().toJSON()",
    );
    const rect = (await current().executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`,
    )) as DOMRect;
    const x = frame.x + rect.x + rect.width / 2,
      y = frame.y + rect.y + rect.height / 2;
    for (const [type, factor] of [
      ['mousePressed', 0],
      ['mouseMoved', 0.5],
      ['mouseMoved', 1],
      ['mouseReleased', 1],
    ] as const) {
      if (type === 'mouseReleased' && cancel) await keyStroke('Escape', 27);
      await host.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: 1,
        modifiers,
        x: x + dx * factor,
        y: y + dy * factor,
      });
      if (selector === '.deck-panel-handle' && type === 'mouseMoved') await pause();
    }
    await ready();
  };
}

export function slideKeys(host: WebContents) {
  return async (key: string, code: number, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp'])
      await host.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: code,
        modifiers,
      });
  };
}

export async function verifyOffSlide(
  frame: WebFrameMain,
  drag: ReturnType<typeof slideDrag>,
  key: ReturnType<typeof slideKeys>,
  ready: () => Promise<void>,
) {
  const selector = '.deck-picture [data-object="2"]';
  const measure = () =>
    frame.executeJavaScript(`(()=>{
    const object=document.querySelector('${selector}');
    const box=object.getBoundingClientRect();
    const page=document.querySelector('.deck-page').getBoundingClientRect();
    const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    return {offset:box.bottom-page.top,visible:object.contains(hit),
      thumbnail:getComputedStyle(document.querySelector('.deck-thumbnail')).overflow};
  })()`) as Promise<{ offset: number; visible: boolean; thumbnail: string }>;
  await ready();
  const before = await measure();
  const distance = Math.round(before.offset + 14);
  await drag(selector, 0, -distance);
  await key('Escape', 27);
  const outside = await measure();
  assert.ok(outside.offset < 0, JSON.stringify(outside));
  assert.ok(outside.visible, JSON.stringify(outside));
  assert.equal(outside.thumbnail, 'hidden');
  await drag(selector, 0, distance);
  assert.ok(Math.abs((await measure()).offset - before.offset) < 5);
  for (let i = 0; i < 2; i++) {
    await key('KeyZ', 90, 2);
    await ready();
  }
}

export async function verifyMulti(
  host: WebContents,
  frame: WebFrameMain,
  key: (name: string, code: number, modifiers?: number) => Promise<void>,
  ready: () => Promise<void>,
) {
  const count = () => frame.executeJavaScript("document.querySelectorAll('.deck-outline').length");
  const parent = await host.executeJavaScript(
    "document.querySelector('iframe').getBoundingClientRect().toJSON()",
  );
  const page = (await frame.executeJavaScript(
    "document.querySelector('.deck-page').getBoundingClientRect().toJSON()",
  )) as DOMRect;
  const pointer = async (type: string, x: number, y: number, modifiers = 0) => {
    await host.debugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      modifiers,
      x: parent.x + page.left + (x * page.width) / 640,
      y: parent.y + page.top + (y * page.height) / 360,
    });
  };
  await pointer('mousePressed', 490, 160);
  await pointer('mouseMoved', 410, 55);
  await pointer('mouseReleased', 410, 55);
  assert.equal(await count(), 3);
  await key('Escape', 27);
  await pointer('mousePressed', -5, 2);
  await pointer('mouseReleased', 470, 100);
  assert.equal(await count(), 1);
  await pointer('mousePressed', 2, 120, 8);
  await pointer('mouseReleased', 500, 220, 8);
  assert.equal(await count(), 3);
  await pointer('mousePressed', 500, 250);
  await pointer('mouseMoved', 480, 230);
  await key('Escape', 27);
  await pointer('mouseReleased', 480, 230);
  assert.equal(await count(), 3);
  await pointer('mousePressed', 150, 170, 2);
  await pointer('mouseReleased', 150, 170, 2);
  assert.equal(await count(), 1);
  await key('KeyA', 65, 2);
  assert.equal(await count(), 3);
  const boxes = () =>
    frame.executeJavaScript(
      `[...document.querySelectorAll('.deck-picture [data-object]')].map(el=>[parseFloat(el.style.left),parseFloat(el.style.top),el.textContent])`,
    ) as Promise<[number, number, string][]>;
  const initial = await boxes();
  await key('KeyC', 67, 2);
  await key('KeyD', 68, 2);
  await ready();
  assert.deepEqual(
    (await boxes()).slice(2),
    initial.map(([x, y, text]) => [x + 12, y + 12, text]),
  );
  assert.equal(await count(), 3);
  await key('KeyZ', 90, 2);
  await ready();
  assert.deepEqual(await boxes(), initial);
  await key('PageDown', 34);
  await ready();
  const other = await boxes();
  await key('KeyV', 86, 2);
  await ready();
  assert.deepEqual((await boxes()).slice(other.length), initial);
  await key('KeyV', 86, 2);
  await ready();
  assert.deepEqual(
    (await boxes()).slice(-2),
    initial.map(([x, y, text]) => [x + 12, y + 12, text]),
  );
  for (let i = 0; i < 2; i++) {
    await key('KeyZ', 90, 2);
    await ready();
  }
  assert.deepEqual(await boxes(), other);
  await key('PageUp', 33);
  await ready();
  await key('KeyA', 65, 2);
  await key('KeyB', 66, 2);
  await ready();
  const bold = () =>
    frame.executeJavaScript(
      `[...document.querySelectorAll('.deck-picture [data-object]')].every(el=>parseInt(getComputedStyle(el.querySelector('span')).fontWeight)>=600)`,
    );
  assert.ok(await bold());
  await key('KeyZ', 90, 2);
  await ready();
  assert.ok(!(await bold()));
}

export function canRefreshSlides(host: WebContents) {
  return host.executeJavaScript(`new Promise(resolve=>{
    const {port1,port2}=new MessageChannel();
    port1.onmessage=e=>resolve(e.data==='ready');
    document.querySelector('iframe').contentWindow.postMessage('kite:refresh-pptx','*',[port2]);
    setTimeout(()=>{port1.close();resolve(false)},500);
  })`);
}

export async function verifyRotation(
  frame: WebFrameMain,
  click: (selector: string, count?: number) => Promise<void>,
  ready: () => Promise<void>,
) {
  const angle = () =>
    frame.executeJavaScript(
      "parseFloat(document.querySelector('.deck-outline').style.transform.slice(7))",
    );
  const rotated = Number(await angle());
  assert.ok(rotated > 0);
  await click('[data-grip=rotate]', 2);
  await ready();
  assert.equal(await angle(), 0);
  assert.equal(await frame.executeJavaScript("!!document.querySelector('.deck-text')"), false);
  await click('[data-action=undo]');
  await ready();
  assert.equal(await angle(), rotated);
}
export async function watchThumbnails(frame: WebFrameMain) {
  await frame.executeJavaScript(`(()=>{
    const list=document.querySelector('.deck-thumbs');
    const existing=[...list.children].map(btn=>[btn,btn.querySelector('.deck-thumbnail > *')]);
    const left=list.scrollLeft;
    let stable=true;
    const check=()=>existing.every(([btn,node])=>node&&node.isConnected&&btn.contains(node))&&list.scrollLeft===left;
    const observer=new MutationObserver(()=>{stable &&=check()});
    observer.observe(list,{subtree:true,childList:true});
    window.verifyThumbs=()=>{
      observer.disconnect();
      return stable&&check()&&[...list.children].every((btn,i)=>{
        const tile=btn.querySelector('.deck-thumbnail'),child=tile.firstElementChild;
        const r=tile.getBoundingClientRect(),c=child?.getBoundingClientRect();
        return btn.dataset.page===String(i)&&btn.dataset.action==='page-'+i&&btn.querySelector('.button-label')?.textContent===String(i+1)&&
          (!child||(c.left<=r.left&&c.top<=r.top&&c.right>=r.right&&c.bottom>=r.bottom));
      });
    };
  })()`);
  return async () => assert.equal(await frame.executeJavaScript('window.verifyThumbs()'), true);
}
