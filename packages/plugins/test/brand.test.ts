import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pluginBrandIdentity } from '../src/brand.js';
import { apps } from '../src/catalogue/apps';
import { appConnectionGuides } from '../src/catalogue/guides';

const google = [
  [
    'google-drive',
    'google-drive',
    'png',
    '39e2c15449e7fa75ebe3a29f3f99e2e9ee11b5ef36aebf4dda3d30e484635495',
  ],
  [
    'google-calendar',
    'google-calendar',
    'svg',
    '7f55cd877b2261948168db3d2e9468c0cf3f07766789489e853a0f9931dff8ea',
  ],
  [
    'gmail',
    'google-gmail',
    'svg',
    '0a242131424b796a26247a8edd41d66fa294da6d177897526a19b7e81aedfdb8',
  ],
  [
    'google-docs',
    'google-docs',
    'svg',
    '5e9bbbba853ebe62ddce006e41465f9d44e7a6a7cb083a770d1667bdd6e87140',
  ],
  [
    'google-sheets',
    'google-sheets',
    'svg',
    '3538632f4b58f1b5f5bd9490b69f6eda036d8a4c544b1b336121c07fd6d040cf',
  ],
] as const;

test('Google integrations have distinct original locally bundled product icons', () => {
  const css = readFileSync(new URL('../src/brand/brand-identities.css', import.meta.url), 'utf8');
  const sources = readFileSync(
    new URL('../src/brand/plugin-brand-icons/SOURCES.md', import.meta.url),
    'utf8',
  );
  for (const [id, brand, extension, hash] of google) {
    expect(pluginBrandIdentity(`guide:${id}`)).toBe(brand);
    expect(css).toContain(`./plugin-brand-icons/${brand}.${extension}`);
    const bytes = readFileSync(
      new URL(`../src/brand/plugin-brand-icons/${brand}.${extension}`, import.meta.url),
    );
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
    expect(sources).toContain(hash);
  }
  const maskExclusions = css.match(/\.kite-plugin-brand-icon:not\(([\s\S]*?)\)\s*\{/);
  expect(maskExclusions?.[1]).toContain('[data-brand^="google-"] > .kite-plugin-brand-icon');
});

test('undeclared or unverified marks retain neutral fallback', () => {
  for (const id of [
    'google-drive',
    'other:google-drive',
    'guide:google',
    'guide:unknown',
    'kite-apps:dingtalk',
  ]) {
    expect(pluginBrandIdentity(id)).toBeUndefined();
  }
});

test('GitHub and Linear use unchanged vendor originals without CSS recoloring', () => {
  const css = readFileSync(new URL('../src/brand/brand-identities.css', import.meta.url), 'utf8');
  const exclusions = css.match(/\.kite-plugin-brand-icon:not\(([\s\S]*?)\)\s*\{/);
  for (const [brand, hash] of [
    ['github', 'ccd84c89b1056345608fc3489357f8acc7397e49a3cdc2d418b6c8016911d47b'],
    ['linear', '32f9883452188b39787f8242c7bfce723ded255f35f13254e727871d3dae2fd1'],
  ] as const) {
    expect(pluginBrandIdentity(`kite-apps:${brand}`)).toBe(brand);
    const bytes = readFileSync(
      new URL(`../src/brand/plugin-brand-icons/${brand}.svg`, import.meta.url),
    );
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
    expect(exclusions?.[1]).toContain(`[data-brand="${brand}"] > .kite-plugin-brand-icon`);
  }
});

test('additional integration marks remain original locally bundled vendor assets', () => {
  const css = readFileSync(new URL('../src/brand/brand-identities.css', import.meta.url), 'utf8');
  const exclusions = css.match(/\.kite-plugin-brand-icon:not\(([\s\S]*?)\)\s*\{/);
  for (const [namespace, brand, extension, hash] of [
    [
      'kite-apps',
      'firecrawl',
      'png',
      '507efc22fae6dfe75505ac9d1ed9c028f2db18f75d49cee969b5d536ec9817e5',
    ],
    [
      'kite-apps',
      'tavily',
      'svg',
      '320ef37b5a13331bee4d756c6aed45422e61e73a02816ac3a4768815f6ed5153',
    ],
    [
      'kite-apps',
      'context7',
      'png',
      '1165942109f480ebab72741a84da4dba83e2d2a9872682bc1683d3bb12d51cc1',
    ],
    [
      'kite-apps',
      'hugging-face',
      'svg',
      '942cad1ccda905ac5a659dfd2d78b344fccfb84a8a3ac3721e08f488205638a0',
    ],
    ['guide', 'stripe', 'svg', '7253e3eb4657773723a696a1f4ad9c8f62794191b9f09c1359db74a51d2d3ae5'],
    ['kite-apps', 'exa', 'svg', 'df218d571607bf11e87cec3f886a48984f85a1ab455f9ccafa4b7d884100fba4'],
  ] as const) {
    expect(pluginBrandIdentity(`${namespace}:${brand}`)).toBe(brand);
    const otherNamespace = namespace === 'guide' ? 'kite-apps' : 'guide';
    expect(pluginBrandIdentity(`${otherNamespace}:${brand}`)).toBeUndefined();
    const bytes = readFileSync(
      new URL(`../src/brand/plugin-brand-icons/${brand}.${extension}`, import.meta.url),
    );
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
    expect(exclusions?.[1]).toContain(`[data-brand="${brand}"] > .kite-plugin-brand-icon`);
    expect(css).toContain(`./plugin-brand-icons/${brand}.${extension}`);
  }
  expect(pluginBrandIdentity('kite-apps:bailian-search')).toBe('alibabacloud');
  expect(pluginBrandIdentity('kite-apps:gitbook')).toBe('gitbook');
  expect(pluginBrandIdentity('guide:gitbook')).toBeUndefined();
  expect(exclusions?.[1]).toContain('[data-brand="gitbook"] > .kite-plugin-brand-icon');
  expect(css).toContain('./plugin-brand-icons/gitbook.png');
  const gitbook = readFileSync(
    new URL('../src/brand/plugin-brand-icons/gitbook.png', import.meta.url),
  );
  expect(createHash('sha256').update(gitbook).digest('hex')).toBe(
    '5781832f1d1f60b9c3b401425a7982e2ced078b0c26e98dd584592b66040d6ee',
  );
});

test('every built-in application and guide has an explicit local icon', () => {
  const css = readFileSync(new URL('../src/brand/brand-identities.css', import.meta.url), 'utf8');
  const inlineBrands = new Set(['slack', 'wps-office']);
  const ids = [
    ...apps.map(({ entryId }) => entryId),
    ...appConnectionGuides.map(({ id }) => `guide:${id}`),
  ];
  for (const id of ids) {
    const brand = pluginBrandIdentity(id);
    expect(brand, id).toBeDefined();
    if (brand && !inlineBrands.has(brand)) expect(css, id).toContain(`[data-brand="${brand}"]`);
  }
});

test('PandaDoc uses the original registered MCP icons and a local upstream license', () => {
  expect(pluginBrandIdentity('kite-apps:pandadoc')).toBe('pandadoc');
  expect(pluginBrandIdentity('guide:pandadoc')).toBeUndefined();
  const css = readFileSync(new URL('../src/brand/brand-identities.css', import.meta.url), 'utf8');
  for (const [theme, sha] of [
    ['light', '6cbbd87b73ee6f911196bf2c1494bf8564b0ecfdfe353ad6cc355e057447bac1'],
    ['dark', 'c90b270419c272d3d275f90a03c87b98218dd9dc8cceb45633a9ad78125f9f52'],
  ] as const) {
    const asset = `./plugin-brand-icons/pandadoc-${theme}.png`;
    expect(css).toContain(asset);
    const bytes = readFileSync(new URL(`../src/brand/${asset}`, import.meta.url));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha);
  }
  expect(
    readFileSync(
      new URL('../src/brand/plugin-brand-icons/pandadoc-LICENSE.txt', import.meta.url),
      'utf8',
    ),
  ).toContain('Copyright (c) 2026 PandaDoc');
});

test('publisher artwork stays pinned and restricted to its declared catalogue identity', () => {
  const root = new URL('../src/brand/plugin-brand-icons/', import.meta.url);
  const docs = readFileSync(new URL('SOURCES.md', root), 'utf8');
  const entries = docs
    .split('## Publisher artwork selected for the catalogue')[1]!
    .matchAll(
      /^\| `((?:kite-apps|guide):[a-z0-9-]+)` \| \[([a-z0-9-]+\.(?:ico|jpg|png|svg))\]\((https:[^)]+)\) \| `([a-f0-9]{64})` \|$/gm,
    );
  const covered = new Set<string>();
  for (const [, id, file, _url, sha] of entries) {
    const identity = id!;
    expect(pluginBrandIdentity(identity)).toBe(file!.split('.')[0]);
    expect(pluginBrandIdentity(`custom:${identity.split(':')[1]}`)).toBeUndefined();
    expect(
      createHash('sha256')
        .update(readFileSync(new URL(file!, root)))
        .digest('hex'),
    ).toBe(sha!);
    covered.add(identity);
  }
  expect([...covered]).toContain('kite-apps:tencent-docs');
  expect([...covered]).toContain('guide:gamma');
  expect([...covered]).toContain('kite-apps:maxcompute-cn');
  expect(covered.size).toBeGreaterThanOrEqual(17);
});
