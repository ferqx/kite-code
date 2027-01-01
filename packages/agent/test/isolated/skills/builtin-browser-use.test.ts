import { expect, test } from 'bun:test';
import { createBuiltinBrowserUseSkillSource } from '../../../src/skills';

test('packaged browser-use knowledge is versioned, capability-gated and immutable', async () => {
  const source = createBuiltinBrowserUseSkillSource();
  try {
    await expect(source.load({ id: 'builtin:browser-use' })).rejects.toMatchObject({
      code: 'skill_not_discovered',
    });
    const first = (await source.list()).entries[0]!;
    expect(first.name).toBe('browser-use');
    expect(first.requiredCapabilities).toEqual(['browser.execute']);
    first.name = 'changed';
    first.requiredCapabilities.length = 0;
    const original = (await source.list()).entries[0]!;
    const preview = await source.readDocument({
      id: original.id,
      version: original.version,
      maxTextBytes: 1048576,
    });
    expect(preview.body).toContain('browser_execute');
    expect('resources' in preview).toBe(false);
    await expect(source.load({ id: original.id })).rejects.toMatchObject({
      code: 'skill_capability_missing',
    });
    await expect(
      source.load({
        id: original.id,
        version: '0'.repeat(64),
        availableCapabilities: ['browser.execute'],
      }),
    ).rejects.toMatchObject({ code: 'skill_version_changed' });
    const loaded = await source.load({
      id: original.id,
      availableCapabilities: ['browser.execute'],
    });
    expect(loaded.resources).toHaveLength(1);
    const request = {
      skillId: original.id,
      version: original.version,
      path: loaded.resources[0]!.path,
      availableCapabilities: ['browser.execute'],
    };
    const resource = await source.readResource(request);
    expect(resource.id).toBe(loaded.resources[0]!.id);
    expect(resource.version).toMatch(/^[a-f0-9]{64}$/);
    await expect(source.readResource({ ...request, path: '../private' })).rejects.toMatchObject({
      code: 'skill_resource_not_declared',
    });
    await expect(
      source.readResource({ ...request, availableCapabilities: [] }),
    ).rejects.toMatchObject({
      code: 'skill_capability_missing',
    });
  } finally {
    await source.dispose();
  }
  await expect(source.list()).rejects.toMatchObject({ code: 'knowledge_source_closed' });
});

test('browser-use exposes a single script API', async () => {
  const scripted = createBuiltinBrowserUseSkillSource();
  try {
    const { version, ...entry } = (await scripted.list()).entries[0]!;
    const request = { id: entry.id, version, availableCapabilities: ['browser.execute'] };
    const script = await scripted.load(request);
    expect(script.body).not.toContain('browser_tabs');
    expect(script.body).toContain('browser.finish(');
    expect(script.body).toContain('browser.handoff(');
    expect(script.body).toContain('browser.observePages(');
    for (const name of [
      'tab.frames()',
      'browser.batch.read(',
      'browser.batch.status(',
      'tab.batch.run(',
      'tab.batch.status(',
      'tab.batch.review(',
      'tab.batch.frames(',
      'browser.batch.tabs(',
      'child.snapshot()',
      'tab.keyboard.press(',
      'selectOption({label:',
      'matchesLastSelection',
    ])
      expect(script.body).toContain(name);
    for (const api of [
      'browser.windows.new(',
      'tab.keep("frozen"',
      'webMCP:true',
      'tab.webMCP.list(',
      'tab.webMCP.invoke(',
      'tab.webMCP.result(',
      'tab.webMCP.cancel(',
      'browser.page(id)',
      'waitUntil:"networkidle"',
    ])
      expect(script.body).toContain(api);
    expect(script.body).toContain('without replay');
    expect(script.body).toContain('tab.snapshot({expectUrl:requiredUrl})');
    expect(script.body).toContain('if (view.userAction) return await browser.handoff(');
    expect(script.body).toContain('canReattach');
    expect(script.body).toContain('verify each prerequisite');
    expect(script.body).toContain('waiting_for_user');
    expect(script.body).toContain('no further browser calls');
    expect(script.body).toContain('unrelated message');
    expect(script.body).toContain('matches.length !== 1');
    expect(script.body).toContain('browser.tabs.select(matches[0].id)');
    expect(script.body).toContain('browser_tab_stale');
    expect(script.body).toContain('distinct ids for distinct pages');
    expect(script.body).toContain('confirmedInputs');
    expect(script.body).toContain('Verify business success separately');
    expect(script.body).toContain('actionExecuted');
    expect(script.body).toContain('replayAllowed');
    expect(script.body).toContain('requested non-secret');
    expect(script.body).toContain('Treat variables as local to this call');
    expect(script.body).toContain('matching evidence across all requested pages');
    expect(script.body).toContain('every letter, digit and leading zero');
    expect(script.body).not.toMatch(/BETA-42|\bV28\b|\bQ59\b|\bD26\b/);
    expect(script.body).toContain('cleanup result alone');
    expect(script.body).toContain('await tab.navigate(nextUrl)');
    expect(script.body).toContain('tab.pointer({action:"click",imageRef,from:{x,y}})');
    expect(script.body).toContain('view.text for plain text');
    expect(script.body).toContain('invalidates those refs');
    expect(script.body).toContain('only {dialogRef, type}');
    expect(script.body).toContain('before any snapshot or wait');
    expect(script.body).toContain('handle the new reference separately');
    const reference = await scripted.readResource({
      ...request,
      skillId: entry.id,
      path: script.resources[0]!.path,
    });
    expect(reference.body).toContain('browser.tabs.select(id)');
    expect(reference.body).toContain('tab.batch.review(');
    expect(reference.body).toContain('browser.batch.read(');
    expect(reference.body).toContain('tab.fill(matches[0].ref, requestedText)');
    expect(reference.body).toContain('tab.snapshot({expectUrl:formUrl})');
    expect(script.body).toContain('Never use another click or a page reload as a wait');
    expect(script.body + reference.body).not.toMatch(/agent-browser |npx |--cdp|--headed|Bash\(/);
    expect(reference.body).toContain('browser_tab_stale');
    expect(reference.body).toContain('waiting_for_user');
  } finally {
    await scripted.dispose();
  }
});
