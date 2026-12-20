import { expect, test } from 'bun:test';
import { createTranslator, type Resources, resources, translate } from '@kite-ai/i18n';
import {
  createLocaleResolver,
  formatMessage,
  type Language,
  languages,
  resolveLanguage,
} from '@kite-ai/i18n/locale';
import { plurals } from '../src/resources';

test('desktop locale selection respects explicit scripts and falls back to English', () => {
  for (const [device, expected] of [
    ['zh-HK', 'zh-TW'],
    ['zh-Hant-CN', 'zh-TW'],
    ['zh-Hans-TW', 'zh-CN'],
    ['zh-SG', 'zh-CN'],
    ['ja', 'ja-JP'],
    ['ko', 'ko-KR'],
    ['und-x-invalid_tag', 'en-US'],
    ['bad_tag', 'en-US'],
  ] as const) {
    expect(resolveLanguage(device)).toBe(expected);
  }
  expect(formatMessage('Value {id}', { id: '$&{id}' })).toBe('Value $&{id}');
});

test('a new language only needs metadata and resources', () => {
  const metadata = { ...languages, 'fr-CA': 'Français (Canada)' };
  const resolve = createLocaleResolver(Object.keys(metadata) as (keyof typeof metadata)[], 'en-US');
  const base = resources['en-US'];
  const french: Resources = {
    ...base,
    common: { ...base.common, newChat: 'Nouvelle conversation' },
    language: { ...base.language, system: '' },
  };
  const t = createTranslator({ ...resources, 'fr-CA': french }, 'en-US');
  expect(resolve('fr')).toBe('fr-CA');
  expect(t(resolve('fr-CA'), 'common', 'newChat')).toBe('Nouvelle conversation');
  expect(t('fr-CA', 'language', 'system')).toBe(base.language.system);
});

test('all desktop catalogs preserve the English keys and parameters', () => {
  expect(Object.keys(resources).sort()).toEqual(Object.keys(languages).sort());
  const params = (value: string) =>
    Array.from(value.matchAll(/\{(\w+)\}/g), (m) => m[1])
      .sort()
      .join(',');
  const issues: string[] = [];
  for (const lang of Object.keys(languages) as Language[]) {
    for (const name of Object.keys(resources['en-US']) as (keyof Resources)[]) {
      const reference: Record<string, string> = resources['en-US'][name];
      const entries: Record<string, string> = resources[lang][name];
      for (const key of new Set([...Object.keys(reference), ...Object.keys(entries)])) {
        const value = entries[key],
          base = reference[key];
        if (!value?.trim() || !base || params(value) !== params(base))
          issues.push([lang, name, key].join('.'));
      }
    }
    for (const [path, forms] of Object.entries(plurals[lang] ?? {})) {
      const separator = path.indexOf('.');
      const namespace = path.slice(0, separator);
      const key = path.slice(separator + 1);
      const entries: Record<string, string> = resources[lang][namespace as keyof Resources];
      const base = entries[key] ?? '';
      expect(base).toContain('{' + forms.count + '}');
      for (const [category, value] of Object.entries(forms)) {
        if (category !== 'count' && params(value) !== params(base))
          issues.push([lang, path, category].join('.'));
      }
    }
    expect(translate(lang, 'common', 'newChat')).toBe(resources[lang].common.newChat);
  }
  expect(issues).toEqual([]);
});

test('English count forms preserve numbers and other locales keep their own word order', () => {
  for (const [count, expected] of [
    [0, '0 runs'],
    [1, '1 run'],
    [2, '2 runs'],
  ] as const) {
    expect(translate('en-US', 'content', 'runs', { count })).toBe(expected);
  }
  expect(translate('en-US', 'activity', 'daysAgo', [1])).toBe('1 day ago');
  expect(translate('en-US', 'activity', 'daysAgo', [2])).toBe('2 days ago');
  expect(translate('en-US', 'activity', 'workspaceChangePanelsFiles', [1])).toBe('1 file');
  expect(translate('en-US', 'settings', 'add0Models', { 0: '1' })).toBe('Add 1 model');
  expect(translate('ja-JP', 'content', 'runs', { count: 1 })).toBe('実行 1 回');
  expect(translate('en-US', 'content', 'next', { time: '09:00' })).toBe('Next run: 09:00');
  for (const lang of Object.keys(languages) as Language[]) {
    expect(translate(lang, 'common', 'schedule')).toBe(
      translate(lang, 'content', 'scheduledTasks'),
    );
  }
});

test('desktop counters localize complete phrases in each language', () => {
  for (const [language, expected] of [
    ['en-US', '1 message queued'],
    ['zh-CN', '已排队 1 条'],
    ['zh-TW', '已排隊 1 則'],
    ['ja-JP', '1 件のメッセージが待機中'],
    ['ko-KR', '메시지 1개 대기 중'],
  ] as const)
    expect(translate(language, 'activity', 'queuedCount', { count: 1 })).toBe(expected);
  expect(translate('en-US', 'activity', 'queuedCount', { count: 0 })).toBe('0 messages queued');
  expect(translate('en-US', 'content', 'libraryFileCount', { count: 1 })).toBe('1 file');
  expect(translate('en-US', 'settings', 'foundModelCount', { count: 1 })).toBe('Found 1 model');
  expect(translate('en-US', 'settings', 'modelCount', { count: 2 })).toBe('2 models');
  expect(translate('en-US', 'activity', 'attachmentCount', { count: 1 })).toBe('1 attachment');
  expect(translate('en-US', 'activity', 'interactionCount', { count: 1 })).toBe(
    'Loaded 1 interaction.',
  );
  expect(translate('en-US', 'settings', 'item01Files', ['0', '1'])).toBe('0 / 1 file');
});
