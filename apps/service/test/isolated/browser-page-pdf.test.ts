import { expect, test } from 'bun:test';
import type { OwnedDocumentPort } from '../../src/browser-script/page-driver';
import { readPagePdf } from '../../src/browser-script/page-pdf';

function fixture() {
  const controller = new AbortController();
  const state = { navigation: 7, url: 'https://example.test/report', title: 'Report' };
  const bytes = Buffer.from('%PDF-1.7\nreport\n%%EOF\n');
  const receipt = { url: state.url, navigation: state.navigation, data: bytes.toString('base64') };
  let prints = 0;
  const f = {
    label: 'Results',
    afterPrint: () => {},
    state,
    bytes,
    receipt,
    controller,
    prints: () => prints,
  };
  const port: OwnedDocumentPort = {
    async read() {
      return { ...state };
    },
    async send(method, _params, _signal, navigation) {
      expect(method).toBe('Accessibility.getFullAXTree');
      expect(navigation).toBe(7);
      return {
        nodes: [
          { nodeId: 'a', role: { value: 'RootWebArea' }, childIds: ['b'] },
          { nodeId: 'b', role: { value: 'StaticText' }, name: { value: f.label } },
        ],
      };
    },
  };
  return Object.assign(f, {
    print: () =>
      readPagePdf(port, 7, controller.signal, async () => {
        prints++;
        f.afterPrint();
        return receipt;
      }),
  });
}

test('page PDF returns verified bytes of the exact navigation without sending a path', async () => {
  const f = fixture();
  expect(await f.print()).toEqual(f.bytes);
  expect(f.prints()).toBe(1);
});
test('the verification screen, a navigation or cancellation invalidates the whole PDF', async () => {
  const f = fixture();
  f.label = '短信验证码';
  await expect(f.print()).rejects.toThrow('browser_user_action_required');
  expect(f.prints()).toBe(0);
  for (const action of ['challenge', 'url', 'navigation', 'abort']) {
    const f = fixture();
    f.afterPrint = () => {
      if (action === 'challenge') f.label = '短信验证码';
      else if (action === 'url') f.state.url += '/changed';
      else if (action === 'navigation') f.state.navigation++;
      else f.controller.abort(Error('cancelled'));
    };
    await expect(f.print()).rejects.toThrow(
      action === 'challenge'
        ? 'browser_user_action_required'
        : action === 'abort'
          ? 'cancelled'
          : 'browser_page_observation_changed',
    );
    expect(f.prints()).toBe(1);
  }
});
test('invalid or oversized bytes and foreign page acknowledgements never produce a PDF', async () => {
  for (const patch of [
    { navigation: 8 },
    { url: 'https://other.test/' },
    { data: 'bad' },
    { data: Buffer.from('%PDF-1.7').toString('base64') },
    { data: Buffer.from('not a document %%EOF').toString('base64') },
    { data: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64') },
  ]) {
    const f = fixture();
    Object.assign(f.receipt, patch);
    await expect(f.print()).rejects.toThrow('browser_page_pdf_invalid');
    expect(f.prints()).toBe(1);
  }
});
