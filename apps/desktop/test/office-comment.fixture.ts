import assert from 'node:assert/strict';
import type { WebContents, WebContentsView } from 'electron';
import type JSZip from 'jszip';
import type { InlineEditor } from '../electron/inline-ai';
import type { NativeRootWindow } from '../electron/native-root-window';
import type { NativeOutputPreview } from '../electron/output-preview';

export async function seedPin(zip: JSZip) {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const ns = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const authors = 'ppt/_rels/presentation.xml.rels';
  const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
  zip.file(
    'ppt/commentAuthors.xml',
    `<p:cmAuthorLst xmlns:p="${ns}"><p:cmAuthor id="0" name="Kite" initials="KT" lastIdx="${slides.length}" clrIdx="0"/></p:cmAuthorLst>`,
  );
  zip.file(
    authors,
    (await zip.file(authors)!.async('string')).replace(
      '</Relationships>',
      `<Relationship Id="rIdComments" Type="${rel}/commentAuthors" Target="commentAuthors.xml"/></Relationships>`,
    ),
  );
  const overrides = [
    '<Override PartName="/ppt/commentAuthors.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml"/>',
  ];
  for (const [index, slide] of slides.entries()) {
    const filename = 'comment' + (index + 1) + '.xml';
    const links = slide.name.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
    const existing =
      (await zip.file(links)?.async('string')) ??
      `<Relationships xmlns="${packageRel}"></Relationships>`;
    zip.file(
      links,
      existing
        .replace(/(<Relationships\b[^>]*)\/>/u, '$1></Relationships>')
        .replace(
          '</Relationships>',
          `<Relationship Id="rIdComments" Type="${rel}/comments" Target="../comments/${filename}"/></Relationships>`,
        ),
    );
    zip.file(
      'ppt/comments/' + filename,
      `<p:cmLst xmlns:p="${ns}"><p:cm authorId="0" idx="${index + 1}" dt="2026-01-01T00:00:00Z"><p:pos x="1728" y="1296"/><p:text>定位评论 &lt;A&gt; &amp; B</p:text></p:cm></p:cmLst>`,
    );
    overrides.push(
      `<Override PartName="/ppt/comments/${filename}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>`,
    );
  }
  const types = '[Content_Types].xml';
  zip.file(
    types,
    (await zip.file(types)!.async('string')).replace('</Types>', overrides.join('') + '</Types>'),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
export async function verifySlidePin(
  action: (name: string) => Promise<void>,
  wait: (test: string) => Promise<void>,
  replace: (selector: string, value: string) => Promise<void>,
) {
  const note = '定位评论 <A> & B';
  await wait("!!document.querySelector('.deck-pins button')");
  await action('pin');
  await wait(
    `document.querySelector('.deck-comment[open] textarea')?.value===${JSON.stringify(note)}`,
  );
  await replace('.deck-comment textarea', 'edited');
  await action('pin-save');
  await wait("document.querySelector('.deck-pins button')?.title==='Kite · edited'");
  await action('undo');
  await wait(
    `document.querySelector('.deck-pins button')?.title===${JSON.stringify('Kite · ' + note)}`,
  );
  await action('pin');
  await action('pin-delete');
  await wait("!document.querySelector('.deck-pins button')");
  await action('undo');
  await wait(
    `document.querySelector('.deck-pins button')?.title===${JSON.stringify('Kite · ' + note)}`,
  );
  await action('redo');
  await wait("!document.querySelector('.deck-pins button')");
}
async function finishInlineTurn(view: WebContents, poll: () => Promise<boolean>, count: number) {
  for (let i = 0; i < 45; i++) {
    assert.ok(await poll());
    if (
      await view.executeJavaScript(
        `document.querySelectorAll('[data-answer=accepted]').length===${count}`,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw Error(await view.executeJavaScript('document.body.innerText'));
}

async function closeInline(view: WebContents, poll: () => Promise<boolean>) {
  const port = view.debugger;
  port.attach('1.3');
  try {
    await port.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
  } finally {
    port.detach();
  }
  assert.equal(await poll(), false);
}

export function checkInline() {
  const batches: string[][] = [];
  const multi: InlineEditor = async (context) => {
    assert.ok(context.document?.page);
    assert.equal(context.document.targets?.length, context.items.length);
    batches.push(context.items.map((item) => item.id));
    return context.items.map((item) => ({
      id: item.id,
      text: item.text!.map((v, i) => (i === 0 ? 'Batch ' + item.id : v)),
      format: {
        textOutline: { color: '123456', width: 1, opacity: 80 },
        textGlow: { color: '33BBFF', width: 3, opacity: 50 },
        textGradient: {
          angle: 35,
          stops: [
            { position: 0, color: '16425B' },
            { position: 100, color: '26B89E', opacity: 80 },
          ],
        },
      },
    }));
  };
  const calls: Parameters<InlineEditor>[] = [];
  const edit: InlineEditor = async (...args) => {
    assert.ok(args[0].document?.pages);
    if (args[1] === '你好') return { kind: 'answer', message: '你好！' };
    if (args[1] === '这个图表怎么样？') {
      assert.equal(args[3][0]?.message, '你好！');
      return { kind: 'answer', message: '建议调整为三月数据。' };
    }
    if (args[1] === '按建议修改') assert.equal(args[3].at(-1)?.message, '建议调整为三月数据。');
    calls.push(args);
    const item = args[0].items[0]!;
    if (calls.length === 3) return [{ id: 'outside-selection', text: ['invalid'] }];
    if (calls.length === 4)
      await new Promise<void>((resolve) =>
        args[2].addEventListener('abort', () => resolve(), { once: true }),
      );
    return [
      {
        id: item.id,
        rows: [
          [calls.length === 1 ? 'March' : 'April', '42'],
          ['May', '23'],
        ],
      },
    ];
  };
  const inserted: InlineEditor = async ({ items }) => {
    assert.equal(items.length, 1);
    const item = items[0]!;
    assert.equal(item.kind, 'bar');
    return [{ id: item.id, options: { palette: ['154F46'], grid: true } }];
  };
  return {
    inserted,
    async verifyControls(wait: (test: string) => Promise<void>) {
      await wait(`(()=>{
        const dialog=document.querySelector('.deck-data[open][data-slot=dialog-content]');
        const field=dialog?.querySelector('textarea[data-slot=textarea]');
        return field && getComputedStyle(field).resize==='none' &&
          dialog.querySelector('[data-action=data-apply][data-variant=default]') &&
          dialog.querySelector('[data-action=data-cancel][data-variant=ghost]') &&
          [...document.querySelectorAll('.kite-deck :is(input,textarea,button)')].every(el=>
            el.dataset.slot && getComputedStyle(el).fontSize==='13px');
      })()`);
    },
    async verifyInserted(
      preview: NativeOutputPreview,
      window: NativeRootWindow,
      action: (name: string) => Promise<void>,
      ready: () => Promise<void>,
      wait: (test: string) => Promise<void>,
    ) {
      const poll = async () => (await preview.readInteraction('after-delete', 1)).requestOpen;
      await action('inline-selection');
      assert.ok(await poll());
      const view = (window.contentView.children.at(-1) as WebContentsView).webContents;
      await typeOfficeComment(view);
      await finishInlineTurn(view, poll, 1);
      assert.match(
        await view.executeJavaScript("document.querySelector('[data-answer]').textContent"),
        /配色.*网格线/,
      );
      await closeInline(view, poll);
      await ready();
      await wait("document.querySelector('[data-format=series-0]').value==='154F46'");
      await wait("document.querySelector('.deck-picture').textContent.includes('48')");
      await action('undo');
      await ready();
      await wait("document.querySelector('[data-format=series-0]').value!=='154F46'");
    },
    edit,
    multi,
    async verifyMulti(
      preview: NativeOutputPreview,
      window: NativeRootWindow,
      action: (name: string) => Promise<void>,
      ready: () => Promise<void>,
      wait: (test: string) => Promise<void>,
    ) {
      await action('inline-selection');
      const poll = async () => {
        const state = await preview.readInteraction('B', 1);
        assert.equal(state.inlineRequest, undefined);
        return state.requestOpen;
      };
      assert.ok(await poll());
      const view = (window.contentView.children.at(-1) as WebContentsView).webContents;
      await typeOfficeComment(view);
      await finishInlineTurn(view, poll, 1);
      await closeInline(view, poll);
      assert.deepEqual(batches, [['2', '3']]);
      await ready();
      await wait(
        `['2','3'].every(id=>document.querySelector('.deck-picture [data-object="'+id+'"]').textContent.includes('Batch '+id))`,
      );
      await wait(
        `['2','3'].every(id=>[...document.querySelectorAll('.deck-picture [data-object="'+id+'"] span')].some(span=>{
          const style = getComputedStyle(span);
          return style.backgroundImage.includes('linear-gradient') && style.backgroundClip==='text' &&
            style.textShadow!=='none' && parseFloat(style.webkitTextStrokeWidth)>0;
        }))`,
      );
      await action('undo');
      await ready();
      await wait("!document.querySelector('.deck-picture').textContent.includes('Batch ')");
    },
    async verify(
      preview: NativeOutputPreview,
      window: NativeRootWindow,
      action: (s: string) => Promise<void>,
      ready: () => Promise<void>,
      wait: (test: string) => Promise<void>,
    ) {
      assert.equal(calls.length, 0);
      const poll = async () => {
        const result = await preview.readInteraction('charts', 1);
        assert.equal(result.inlineRequest, undefined);
        return result.requestOpen;
      };
      await action('inline-selection');
      assert.ok(await poll());
      const thread = (window.contentView.children.at(-1) as WebContentsView).webContents;
      for (const [i, prompt] of ['你好', '这个图表怎么样？'].entries()) {
        await typeOfficeComment(thread, prompt);
        await finishInlineTurn(thread, poll, i + 1);
        await wait(
          "document.querySelector('.deck-picture').textContent.includes('Jan') && document.querySelector('[data-action=inline-selection]').textContent.includes('请求修改')",
        );
      }
      for (const month of ['March', 'April']) {
        const view = thread;
        assert.equal(
          await view.executeJavaScript("!!document.querySelector('[data-draft]')"),
          false,
        );
        const instruction = await typeOfficeComment(
          view,
          month === 'March' ? '按建议修改' : undefined,
        );
        await finishInlineTurn(view, poll, month === 'March' ? 3 : 4);
        await ready();
        await wait(
          `document.querySelector('.deck-picture').textContent.includes('${month}')&&document.querySelector('[data-action=inline-selection]').textContent.includes('继续修改')`,
        );
        assert.equal(calls.at(-1)?.[1], instruction);
      }
      await closeInline(thread, poll);
      assert.equal(calls.length, 2);
      assert.equal(calls[1]![0].items[0]?.rows?.[0]?.[0], 'March');
      assert.deepEqual(calls[1]![0].previous, []);
      assert.equal(calls[1]![3].at(-1)?.instruction, calls[0]![1]);
      assert.equal(calls[1]![4], calls[0]![4]);
      await wait(
        "document.querySelector('[data-action=inline-selection]').textContent.includes('请求修改')",
      );
      await action('undo');
      await ready();
      await wait("document.querySelector('.deck-picture').textContent.includes('March')");
      await wait("!document.querySelector('.deck-tools [data-action=inline-edit]')");
      await action('inline-selection');
      assert.ok(await poll());
      const surface = window.contentView.children.at(-1) as WebContentsView;
      surface.setVisible(true);
      surface.setBounds({ x: 20, y: 20, width: 420, height: 82 });
      const view = surface.webContents;
      await view.executeJavaScript(`
        window.sawOuterScroll = false;
        const monitor = () => {
          if ([document.documentElement,document.body].some(el=>getComputedStyle(el).overflowY!=='hidden'))
            window.sawOuterScroll = true;
          if (!document.querySelector('[data-answer=failed]')) requestAnimationFrame(monitor);
        };
        monitor();
      `);
      const prompt = await typeOfficeComment(view);
      await poll();
      for (
        let i = 0;
        i < 35 && (await view.executeJavaScript("document.querySelector('textarea').readOnly"));
        i++
      )
        await new Promise((r) => setTimeout(r, 30));
      assert.equal(
        await view.executeJavaScript("document.querySelector('textarea').value"),
        prompt,
      );
      assert.deepEqual(calls[2]![0].previous, []);
      assert.deepEqual(calls[2]![3], []);
      assert.notEqual(calls[2]![4], calls[1]![4]);
      assert.match(
        await view.executeJavaScript("document.querySelector('[data-answer=failed]').textContent"),
        /选区不匹配/,
      );
      const measure = () =>
        view.executeJavaScript(`
        ({
          scroll: window.sawOuterScroll,
          height: innerHeight, body:document.body.scrollHeight,
          bottom: document.querySelector('[data-send]').getBoundingClientRect().bottom
        })
      `);
      let layout = await measure();
      for (let i = 0; i < 20 && (layout.height <= 82 || layout.bottom > layout.height); i++) {
        await new Promise((r) => setTimeout(r, 25));
        layout = await measure();
      }
      assert.ok(
        !layout.scroll && layout.height > 82 && layout.bottom <= layout.height,
        JSON.stringify(layout),
      );
      const port = view.debugger;
      port.attach('1.3');
      try {
        await port.sendCommand('Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
        });
        assert.ok(await poll());
        for (let i = 0; i < 35 && calls.length < 4; i++)
          await new Promise((r) => setTimeout(r, 30));
        await port.sendCommand('Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
      } finally {
        port.detach();
      }
      assert.equal(await poll(), true);
      assert.ok(calls[3]?.[2].aborted);
      assert.deepEqual(calls[3]?.[3], []);
      assert.equal(
        await view.executeJavaScript("document.querySelector('textarea').value"),
        prompt,
      );
      assert.ok(await view.executeJavaScript("!!document.querySelector('[data-answer=stopped]')"));
      await closeInline(view, poll);
      await wait("document.querySelector('.deck-picture').textContent.includes('March')");
    },
  };
}
export async function typeOfficeComment(contents: WebContents, prompt?: string) {
  const port = contents.debugger;
  port.attach('1.3');
  try {
    await port.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await contents.executeJavaScript("document.querySelector('textarea').focus()");
    if (prompt) {
      await port.sendCommand('Input.insertText', { text: prompt });
      await port.sendCommand('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
      });
      return prompt;
    }
    await port.sendCommand('Input.imeSetComposition', {
      text: 'gai',
      selectionStart: 3,
      selectionEnd: 3,
    });
    await port.sendCommand('Input.insertText', { text: '改' });
    const punctuation = '，。！？：“引号”、；（）……';
    await port.sendCommand('Input.insertText', { text: punctuation });
    for (const key of ',.!?') {
      await port.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
      await port.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key });
    }
    const expected = '改' + punctuation + ',.!?';
    assert.equal(
      await contents.executeJavaScript("document.querySelector('textarea').value"),
      expected,
    );
    await port.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
    return expected;
  } finally {
    port.detach();
  }
}
