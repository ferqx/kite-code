import { expect, test } from 'bun:test';
import type { OwnedDocumentPort } from '../../src/browser-script/page-driver';
import { accessibilityEvidence, pageEvidence } from '../../src/browser-script/page-evidence';

function fixture() {
  const state = { url: 'https://site.invalid/private', title: 'private title', navigation: 42 };
  const calls: string[] = [];
  const data = { after: () => {} };
  const port: OwnedDocumentPort = {
    async read() {
      calls.push('read');
      return { ...state };
    },
    async send(method, params, _signal, navigation) {
      calls.push(method);
      expect(params).toEqual({});
      expect(navigation).toBe(42);
      data.after();
      return {
        nodes: [
          { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2', '3', '4', '5', '6'] },
          { nodeId: '2', role: { value: 'main' } },
          { nodeId: '3', role: { value: 'heading' }, name: { value: 'private heading' } },
          { nodeId: '4', role: { value: 'heading' } },
          {
            nodeId: '5',
            backendDOMNodeId: 5,
            role: { value: 'textbox' },
            value: { value: 'private value' },
            childIds: ['7'],
          },
          {
            nodeId: '6',
            backendDOMNodeId: 6,
            role: { value: 'button' },
            name: { value: 'private\n- main' },
          },
          {
            nodeId: '7',
            backendDOMNodeId: 7,
            role: { value: 'button' },
            name: { value: 'private child' },
          },
        ],
      };
    },
  };
  return { state, calls, data, port };
}

test('a11y reports only AX counts and hints, ignoring field content, embedded role text and private names', async () => {
  const f = fixture();
  const result = await pageEvidence(f.port, 'a11y', new AbortController().signal);
  expect(result).toMatchObject({
    scope: 'ax_snapshot',
    controls: 2,
    unnamedControls: 1,
    headings: 2,
    unnamedHeadings: 1,
    mainLandmarks: 1,
    incomplete: false,
    issues: ['unnamed_controls', 'unnamed_headings'],
    skippedRules: ['heading_order'],
    findings: [
      { rule: 'unnamed_controls', line: 5, role: 'textbox' },
      { rule: 'unnamed_headings', line: 4, role: 'heading' },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('private');
  expect(f.calls).toEqual(['read', 'Accessibility.getFullAXTree', 'read']);
});
test('incomplete AX projections cannot prove a missing heading or main landmark', () => {
  const view = { snapshot: '- rootwebarea', refs: {} };
  expect(accessibilityEvidence(view)).toMatchObject({
    issues: ['no_main_landmark', 'no_headings'],
  });
  for (const partial of [
    { truncated: true },
    { snapshot: 'x'.repeat(65537) },
    {
      refs: Object.fromEntries(
        Array.from({ length: 201 }, (_, i) => [i, { role: 'button', name: 'Save' }]),
      ),
    },
  ]) {
    expect(accessibilityEvidence({ ...view, ...partial })).toMatchObject({
      incomplete: true,
      issues: [],
    });
  }
  expect(
    accessibilityEvidence({ ...view, snapshot: '- main\n- main\n- heading "Title"' }),
  ).toMatchObject({ issues: ['multiple_main_landmarks'] });
});
test('no live timing capture and no AX result after cancellation or document replacement', async () => {
  const f = fixture();
  const controller = new AbortController();
  await expect(pageEvidence(f.port, 'vitals', controller.signal)).rejects.toThrow(
    'browser_api_unavailable',
  );
  expect(f.calls).toEqual([]);
  f.data.after = () => {
    f.state.navigation++;
  };
  await expect(pageEvidence(f.port, 'a11y', controller.signal)).rejects.toThrow(
    'browser_page_observation_changed',
  );
  const g = fixture();
  g.data.after = () => controller.abort(Error('cancelled'));
  await expect(pageEvidence(g.port, 'a11y', controller.signal)).rejects.toThrow('cancelled');
  expect(g.calls).toEqual(['read', 'Accessibility.getFullAXTree']);
});

function auditFixture() {
  const f = fixture();
  const role = (value: string) => ({ value });
  const level = (value: number) => [{ name: 'level', value: { value } }];
  f.state.title = '';
  const nodes = [
    { nodeId: '1', role: role('RootWebArea'), childIds: ['2', '9', '10'] },
    {
      nodeId: '2',
      role: role('main'),
      name: role('Private main'),
      childIds: ['3', '4', '5', '6', '7', '8'],
    },
    { nodeId: '4', role: role('heading'), name: role('Private subtitle'), properties: level(3) },
    { nodeId: '3', role: role('heading'), name: role('Private title'), properties: level(1) },
    { nodeId: '5', role: role('image'), backendDOMNodeId: 33 },
    { nodeId: '6', role: role('navigation'), name: role('Private links') },
    { nodeId: '7', role: role('navigation'), name: role('Private links') },
    { nodeId: '8', role: role('button'), backendDOMNodeId: 34 },
    { nodeId: '9', role: role('main'), name: role('Elsewhere'), childIds: ['11'] },
    {
      nodeId: '10',
      role: role('textbox'),
      backendDOMNodeId: 35,
      name: role('City'),
      value: role('Private field'),
      childIds: ['12'],
    },
    { nodeId: '11', role: role('heading'), name: role('Other'), properties: level(2) },
    { nodeId: '12', role: role('heading'), name: role('Private field'), properties: level(5) },
  ];
  f.port.send = async () => ({ nodes });
  return {
    nodes,
    run: (options?: Parameters<typeof pageEvidence>[3]) =>
      pageEvidence(f.port, 'a11y', new AbortController().signal, options),
  };
}

test('heading jumps, title, image and landmark findings refer to document-order lines without disclosing names', async () => {
  const f = auditFixture();
  const result = await f.run();
  expect(result).toMatchObject({
    scope: 'ax_snapshot',
    controls: 2,
    headings: 3,
    images: 1,
    landmarks: 4,
    incomplete: false,
    issues: [
      'unnamed_controls',
      'multiple_main_landmarks',
      'heading_order',
      'unnamed_images',
      'duplicate_landmark_names',
      'no_page_title',
    ],
    findings: [
      { rule: 'unnamed_controls', line: 8, role: 'button' },
      { rule: 'multiple_main_landmarks', line: 9, previousLine: 2, role: 'main' },
      {
        rule: 'heading_order',
        line: 4,
        previousLine: 3,
        level: 3,
        previousLevel: 1,
        role: 'heading',
      },
      { rule: 'unnamed_images', line: 5, role: 'image' },
      { rule: 'duplicate_landmark_names', line: 7, previousLine: 6, role: 'navigation' },
      { rule: 'no_page_title', line: 1 },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/private|https?:|nodeId|ref=|City/i);
});

test('a subtree requires one exact match, limits evidence and skips page-wide absence checks', async () => {
  const f = auditFixture();
  const scope = { role: 'main', name: 'Private main' };
  expect(await f.run({ scope, rules: ['heading_order', 'no_page_title'] })).toMatchObject({
    scope: 'ax_subtree',
    scopeLine: 2,
    controls: 1,
    headings: 2,
    rules: ['heading_order'],
    skippedRules: ['no_page_title'],
    issues: ['heading_order'],
    findings: [
      {
        rule: 'heading_order',
        line: 4,
        previousLine: 3,
        level: 3,
        previousLevel: 1,
        role: 'heading',
      },
    ],
  });
  expect(await f.run({ scope: { role: 'main', name: 'Elsewhere' } })).toMatchObject({
    scopeLine: 9,
    headings: 1,
    controls: 0,
    issues: [],
  });
  await expect(f.run({ scope: { role: 'main' } })).rejects.toThrow('browser_locator_ambiguous');
  await expect(f.run({ scope: { role: 'heading', name: 'Private field' } })).rejects.toThrow(
    'browser_locator_not_found',
  );
  f.nodes[0]!.childIds!.push('missing');
  await expect(f.run({ scope })).rejects.toThrow('browser_locator_incomplete');
});

test('invalid AX filters fail before page access, findings reserve evidence for each rule at the output cap', async () => {
  const f = fixture();
  const invalid: Parameters<typeof pageEvidence>[3][] = [
    { rules: [] },
    { rules: ['axe'] },
    { rules: ['no_headings', 'no_headings'] },
    { scope: { role: 'main', css: 'main' } },
    { scope: { name: 'x' } },
    { tags: ['wcag2a'] },
  ];
  for (const options of invalid)
    await expect(
      pageEvidence(f.port, 'a11y', new AbortController().signal, options),
    ).rejects.toThrow('browser_control_arguments_invalid');
  expect(f.calls).toEqual([]);
  const refs = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [`e${i + 1}`, { role: 'button', name: '' }]),
  );
  const result = accessibilityEvidence({
    snapshot: `- rootwebarea\n${Object.keys(refs)
      .map((ref) => `  - button [ref=${ref}]`)
      .join('\n')}`,
    refs,
  }) as { findings: unknown[] };
  expect(result.findings).toHaveLength(64);
  expect(result).toMatchObject({
    findingsTruncated: true,
    issues: ['unnamed_controls', 'no_main_landmark', 'no_headings'],
  });
  expect(result.findings).toContainEqual({ rule: 'no_headings', line: 1 });
});
