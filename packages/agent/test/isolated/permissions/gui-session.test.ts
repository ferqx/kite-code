import { expect, test } from 'bun:test';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import { type CapabilityDescription, createPermissionPolicy } from '@kite-ai/agent/permissions';
import { parseShellCommandInput, shellGuiSchema } from '../../../src/shell-input';
import { windowsComputerCapability } from '../../../src/tools/windows-computer';

const browser: CapabilityDescription = {
  kind: 'tool',
  definitionId: 'browser.execute',
  definitionVersion: '1',
  revision: 'registered',
  safeRead: true,
  hardAllowed: true,
  effects: [],
  approvalExempt: 'builtin.browser',
  guiSession: 'browser.execute',
};
const computer: CapabilityDescription = {
  kind: 'tool',
  definitionId: 'computer.execute',
  definitionVersion: '1',
  revision: 'registered',
  safeRead: false,
  hardAllowed: true,
  effects: ['process', 'external'],
  guiSession: 'computer.execute',
  guiTarget: { app: 'Calculator', identity: 'a'.repeat(64) },
};
const job: CapabilityDescription = {
  ...computer,
  kind: 'job',
  definitionId: 'shell.command',
  requiresApproval: true,
  desktopApplication: '1'.repeat(64),
  macosGuiShell: true,
  executionScope: { filesystem: 'full_access', network: 'internet' },
  autoReview: 'check',
};
for (const mode of ['auto', 'full', 'accept_edits'] as const)
  test(mode + ' requests two independent human GUI scopes without automatic review', async () => {
    const ask = (
      description: CapabilityDescription,
      sessionId = 'a',
      workspaceTrust = true,
      app = 'Calculator',
    ) => {
      const { kind, definitionId, definitionVersion } = description;
      const request: AuthorizationRequest = {
        kind,
        definitionId,
        definitionVersion,
        sessionId,
        executionId: 'e',
        runId: 'r',
        signal: new AbortController().signal,
        input: { app, gui: 'Calculator' },
      };
      return createPermissionPolicy({
        readPolicy: () => ({
          mode,
          revision: 'r',
          allowed: [browser, computer, job],
          workspaceTrust,
        }),
        describeCapability: () => description,
      }).authorize(request);
    };
    const decisions = await Promise.all([browser, computer, job].map((d) => ask(d)));
    for (const d of decisions) {
      expect(d.allowed).toBe(false);
      expect(d.check).toBeUndefined();
      expect(d.approval?.options?.[1]).toMatchObject({
        kind: 'scope',
        contractId: 'builtin.gui.session',
      });
    }
    const [b, c, j] = decisions.map((d) => d.grantOffers![0]!);
    expect(b!.scopeDigest).not.toBe(c!.scopeDigest);
    const calculatorGrant = async (app: string) => {
      const cap = windowsComputerCapability({ app }, 'adapter');
      if (!cap.guiTarget) throw Error('missing target');
      return (
        await ask(
          { ...computer, guiTarget: cap.guiTarget, guiRequestedApp: cap.guiRequestedApp },
          'a',
          true,
          app,
        )
      ).grantOffers?.[0];
    };
    const resolvedGrant = async (app: string, path = 'C:/Apps/Editor.exe', stamp = 'version1') => {
      const cap = windowsComputerCapability(
        { app },
        'adapter',
        () => path.replaceAll('/', '\\'),
        () => stamp,
        () => path,
      );
      if (!cap.guiTarget) throw Error('unresolved application');
      return (
        await ask(
          { ...computer, guiTarget: cap.guiTarget, guiRequestedApp: cap.guiRequestedApp },
          'a',
          true,
          app,
        )
      ).grantOffers?.[0];
    };
    const bound = windowsComputerCapability(
      { app: 'Editor' },
      'adapter',
      undefined,
      () => 'v1',
      () => 'C:/Apps/Editor.exe',
    );
    if (!bound.guiTarget) throw Error('missing target');
    expect(
      (
        await ask(
          { ...computer, guiTarget: bound.guiTarget, guiRequestedApp: bound.guiRequestedApp },
          'a',
          true,
          'Other',
        )
      ).reason,
    ).toBe('computer_target_unavailable');
    const editor = await resolvedGrant('Editor');
    expect(editor?.scope).toMatchObject({ app: 'editor' });
    for (const alias of ['EDITOR.EXE', 'my editor', 'editor-launcher'])
      expect(await resolvedGrant(alias, 'c:/apps/editor.exe')).toEqual(editor);
    expect(await resolvedGrant('Editor', 'D:/Apps/Editor.exe')).not.toEqual(editor);
    expect(await resolvedGrant('Editor', 'C:/Apps/Editor.exe', 'version2')).not.toEqual(editor);
    const chrome = await resolvedGrant('Google Chrome', 'C:/Apps/chrome.exe');
    for (const alias of ['chrome.exe', 'Chrome', 'default-browser'])
      expect(await resolvedGrant(alias, 'C:/Apps/chrome.exe')).toEqual(chrome);
    const first = await calculatorGrant('Calculator');
    expect(first?.scope).toMatchObject({ app: 'CalculatorApp' });
    for (const app of ['CalculatorApp', 'calc.exe', '计算器', '計算機'])
      expect(await calculatorGrant(app)).toEqual(first);
    expect(
      (await ask({ ...computer, guiTarget: { app: 'ChatGPT', identity: 'c'.repeat(64) } })).reason,
    ).toBe('computer_target_unavailable');
    expect(
      (await ask({ ...computer, guiTarget: { app: 'Calculator', identity: 'b'.repeat(64) } }))
        .grantOffers![0]!.scopeDigest,
    ).not.toBe(c!.scopeDigest);
    expect(j!.scopeDigest).not.toBe(c!.scopeDigest);
    expect(
      (await ask({ ...job, desktopApplication: '2'.repeat(64), commandDigest: '3'.repeat(64) }))
        .grantOffers,
    ).toEqual([j!]);
    expect((await ask(browser, 'b')).grantOffers![0]!.policyBindings).not.toEqual(
      b!.policyBindings,
    );
    expect((await ask(computer, 'a', false)).approval).toBeUndefined();
    expect((await ask({ ...browser, hardAllowed: false })).approval).toBeUndefined();
    expect((await ask({ ...job, desktopApplication: undefined })).reason).toBe(
      'capability_metadata_invalid',
    );
    expect((await ask({ ...browser, definitionId: 'browser.open' })).reason).toBe(
      'capability_metadata_invalid',
    );
  });

test('GUI requests require a named application and preserve ordinary shell defaults', () => {
  expect(shellGuiSchema).toEqual({ type: 'string', minLength: 1, maxLength: 128 });
  const base = {
    command: 'printf hello',
    permissions: { filesystem: 'full_access', network: 'internet' } as const,
  };
  const guiOnly = { command: 'open', gui: 'Electron' };
  expect(parseShellCommandInput(guiOnly, 'execute', true)?.executionScope).toEqual(
    base.permissions,
  );
  expect(parseShellCommandInput(guiOnly, 'job', true)).toBeUndefined();
  expect(
    parseShellCommandInput({ ...guiOnly, access: { network: 'localhost' } }, 'execute', true),
  ).toBeUndefined();
  for (const kind of ['execute', 'job'] as const) {
    for (const gui of [true, false, '', '   ', 'a\nb', null, 123])
      expect(parseShellCommandInput({ ...base, gui }, kind, true)).toBeUndefined();
    expect(
      parseShellCommandInput({ ...base, gui: ' Electron ' }, kind, true)?.guiApplicationName,
    ).toBe('Electron');
    expect(parseShellCommandInput(base, kind, true)?.gui).toBe(false);
  }
});
test('named GUI Shell command grants cannot be borrowed by different commands or applications', async () => {
  const ask = async (gui: string, digest: string) => {
    const d: CapabilityDescription = {
      ...job,
      desktopApplication: undefined,
      guiTarget: undefined,
      guiSession: 'shell.command',
      commandDigest: digest,
    };
    const policy = createPermissionPolicy({
      readPolicy: () => ({ mode: 'auto', revision: 'r', workspaceTrust: true, allowed: [job] }),
      describeCapability: () => d,
    });
    const decision = await policy.authorize({
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      runId: 'r',
      sessionId: 's',
      executionId: 'e',
      input: { command: 'printf hi', gui },
      signal: new AbortController().signal,
    });
    expect(decision.check).toBeUndefined();
    expect(decision.approval?.options?.[1]).toMatchObject({
      kind: 'scope',
      scope: { tool: 'shell.command', gui, commandDigest: digest },
    });
    return decision.grantOffers![0]!.scopeDigest;
  };
  const first = await ask('Electron', 'a'.repeat(64));
  expect(await ask('Electron', 'a'.repeat(64))).toBe(first);
  expect(await ask('Chrome', 'a'.repeat(64))).not.toBe(first);
  expect(await ask('Electron', 'b'.repeat(64))).not.toBe(first);
});
