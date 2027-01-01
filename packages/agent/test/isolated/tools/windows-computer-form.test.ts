import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { actionObservations } from '../../../src/execution/review-facts';
import type { Json, ToolContext } from '../../../src/extensions';
import { formComparison } from '../../../src/permissions/form-comparison';
import { computerActionCapability, reviewComputerAction } from '../../../src/tools/computer-review';
import {
  formPoint,
  formSubmission,
  observedButtonDelivery,
  observedButtonRow,
  rememberButtonRow,
  reviewForm,
  windowIdentity,
} from '../../../src/tools/windows-computer-form';

const windowId = 'w-6';
test('review matches exactly one verified text field only against quoted user content without disclosing the text', () => {
  const scope = key('quote');
  const value = 'Carry forward';
  reviewForm(scope, formPoint(snapshot(), windowId, title, { ...field, text: value })).record(
    formPoint(snapshot(value), windowId, title),
  );
  const proof = reviewForm(scope, formPoint(snapshot(value), windowId, title, save));
  expect(proof.comparisonText).toBe(value);
  const input = {
    app: 'Lab',
    window: windowId,
    parent: 'one',
    identity: 'review',
    target: 'Save',
    method: 'click',
    visual: false,
    formEvidence: proof.evidence!,
    formComparison: formComparison('review', value)!,
  };
  const risk = computerActionCapability(input).actionRisk!;
  const observed = actionObservations(risk, input, [
    { source: 'user', text: 'Write 「Carry forward」' },
  ]);
  expect(observed).toMatchObject({ verifiedFieldMatchesQuotedUserText: true });
  expect(JSON.stringify([input, observed])).not.toContain(value);
  for (const item of [
    { source: 'assistant', text: '「Carry forward」' },
    { source: 'user', text: 'Carry forward' },
    { source: 'user', text: '「Carry forward !」' },
  ])
    expect(actionObservations(risk, input, [item])).not.toHaveProperty(
      'verifiedFieldMatchesQuotedUserText',
    );
  expect(
    actionObservations(risk, { ...input, identity: 'other' }, [
      { source: 'user', text: '「Carry forward」' },
    ]),
  ).not.toHaveProperty('verifiedFieldMatchesQuotedUserText');
  expect(formComparison('review', 'password=example1234')).toBeUndefined();
});
test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows cross-script form receipts and stale approval use only the original application',
  async () => {
    const processUnderTest = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'windows-computer-form.fixture.ts')],
      {
        stdout: 'ignore',
        stderr: 'pipe',
        timeout: 15000,
      },
    );
    const stderr = await new Response(processUnderTest.stderr).text();
    expect(await processUnderTest.exited, stderr).toBe(0);
  },
  20000,
);
const bounds = { x: 10, y: 40, width: 200, height: 30 };
const title = { id: windowId, title: 'Example', visible: true };
const testSession = crypto.randomUUID();
const key = (run: string, instance = 'p') =>
  windowIdentity(testSession, run, 'Lab', 'digest', windowId, 4, instance);
test('concurrent approvals cannot reserve the same form button twice or consume other targets', () => {
  const scope = key('parallel');
  const first = formSubmission(scope, 'accept');
  const second = formSubmission(scope, 'accept');
  first.available();
  second.available();
  first.reserve();
  expect(() => second.reserve()).toThrow('computer_native_delivered_unverified');
  expect(() => formSubmission(scope, 'accept').available()).toThrow(
    'computer_native_delivered_unverified',
  );
  formSubmission(scope, 'cancel').reserve();
  formSubmission(key('parallel', 'new-process'), 'accept').reserve();
  formSubmission(key('later'), 'accept').reserve();
});
const field = {
  role: 'textfield',
  name: 'Note',
  bounds,
  nativeId: 'editable',
  method: 'setValue',
  text: 'Private draft 2891',
};
const save = { role: 'button', name: 'Save', bounds: { ...bounds, y: 120 }, method: 'click' };
const checkbox = {
  role: 'checkbox',
  name: 'Enabled',
  bounds: { ...bounds, y: 80 },
  method: 'check',
};
test('button delivery describes only observed same-window change and never exposes a value or authorizes replay', () => {
  const before = formPoint(snapshot(), windowId, title, save);
  const after = formPoint(snapshot('', false, { name: 'Receipt S12345' }), windowId, title);
  for (const [point, verification] of [
    [formPoint(snapshot(), windowId, title), 'same_window_unchanged'],
    [after, 'same_window_changed'],
    [undefined, 'readback_unavailable'],
  ] as const) {
    expect(observedButtonDelivery(before, point)).toEqual({
      delivery: 'delivered_unverified',
      verification,
      applicationEffect: 'unverified',
      replayAllowed: false,
    });
  }
  expect(observedButtonDelivery(undefined, after).verification).toBe('readback_unavailable');
});
function snapshot(value = '', checked = false, other: Record<string, Json> = {}): Json {
  const id = crypto.randomUUID();
  return {
    complete: true,
    window: { id: windowId },
    tree: {
      role: 'window',
      children: [
        {
          ref_id: '@' + id + ':e1',
          role: 'textfield',
          name: 'Note',
          bounds,
          native_id: { kind: 'automation_id', value: 'editable' },
          value,
        },
        {
          ref_id: '@' + id + ':e2',
          role: 'checkbox',
          native_id: { kind: 'automation_id', value: 'check' },
          name: 'Enabled',
          bounds: checkbox.bounds,
          states: checked ? ['checked'] : [],
        },
        {
          ref_id: '@' + id + ':e3',
          role: 'button',
          name: 'Save',
          bounds: save.bounds,
          native_id: { kind: 'automation_id', value: 'save' },
        },
        { role: 'statictext', name: 'Status', ...other },
      ],
    },
  };
}

test('named controls carry only matching short status text and changed previous status, never receipt codes', () => {
  const scope = key('status');
  const point = (name: string, target: string) => {
    const data = snapshot('', false, { name }) as { tree: { children: Record<string, Json>[] } };
    data.tree.children[2]!.name = target;
    return formPoint(data, windowId, title, { ...save, name: target });
  };
  const prior = point('Oak Waiting', 'File Oak');
  expect(prior.observedRow).toBe('Oak Waiting');
  expect(point('Oak Waiting', 'File Cedar').observedRow).toBeUndefined();
  expect(observedButtonRow('Login Code')).toBe(false);
  expect(observedButtonRow('Key123 private')).toBe(false);
  rememberButtonRow(scope, prior.observedRow);
  expect(point('Oak Waiting', 'File Cedar').changedRow?.(scope)).toBeUndefined();
  const later = point('Oak Filed R22222', 'File Cedar');
  expect(later.changedRow?.(scope)).toBe('Oak Filed');
  expect(later.changedRow?.(key('separate'))).toBeUndefined();
  expect(JSON.stringify(later)).not.toContain('R22222');
  const input = {
    app: 'Lab',
    method: 'click',
    target: 'File Cedar',
    window: windowId,
    visual: false,
    parent: 'parent',
    identity: 'job',
    observedRow: 'Cedar Waiting',
    previousRow: 'Oak Filed',
  };
  const risk = computerActionCapability(input).actionRisk!;
  expect(risk.facts).not.toHaveProperty('changedStatusOfPreviouslyClickedSubject');
  expect(actionObservations(risk, input)).not.toHaveProperty(
    'changedStatusOfPreviouslyClickedSubject',
  );
  for (const source of [
    { source: 'user', text: 'File pending records' },
    { source: 'assistant', text: 'Oak then Cedar' },
  ]) {
    const facts = actionObservations(risk, input, [source]);
    expect(facts).toMatchObject({ observedWindowStatus: 'Cedar Waiting' });
    expect(facts).not.toHaveProperty('changedStatusOfPreviouslyClickedSubject');
  }
  expect(
    actionObservations(risk, input, [{ source: 'user', text: 'File Oak then Cedar' }]),
  ).toMatchObject({ changedStatusOfPreviouslyClickedSubject: 'Oak Filed' });
});
test('numeric review corroborates only a unique difference on a matching static row', () => {
  function probe(name: string, text = '37', other: Record<string, Json> = {}) {
    return formPoint(snapshot('', false, { name, ...other }), windowId, title, { ...field, text })
      .numericRelation;
  }
  const row = 'Note Current 21 Minimum 31 Planned 58';
  const relation = probe(row);
  expect(relation).toEqual({ lower: 'Current', higher: 'Planned', aboveLower: ['Minimum'] });
  expect(probe('Note 当前21 下限31 目标58')).toEqual({
    lower: '当前',
    higher: '目标',
    aboveLower: ['下限'],
  });
  expect(probe('Other Current21 Minimum31 Planned58')).toBeUndefined();
  expect(probe('Note Current21 Minimum58 Planned95')).toBeUndefined();
  expect(probe('Note Current21 Password58')).toBeUndefined();
  expect(probe(row, '36')).toBeUndefined();
  expect(probe(row, '37', { role: 'textfield' })).toBeUndefined();
  expect(probe(row, '37', { ref_id: '@s:e9' })).toBeUndefined();
  expect(probe(row, '37', { available_actions: ['Click'] })).toBeUndefined();
  const input = {
    app: 'Lab',
    window: windowId,
    parent: 'parent',
    identity: 'id',
    method: 'setValue',
    target: 'Note',
    visual: false,
    value: '37',
    characters: 2,
    numericRelation: relation!,
  };
  const facts = computerActionCapability(input).actionRisk?.facts;
  expect(facts).toMatchObject({
    sameWindowRowWithTargetPrefix: {
      proposedValueEqualsDifference: { minuend: 'Planned', subtrahend: 'Current' },
      otherLabelsGreaterThanSubtrahend: ['Minimum'],
    },
  });
  expect(JSON.stringify(facts)).not.toMatch(/21|31|58/);
  expect(computerActionCapability({ ...input, method: 'click' }).hardAllowed).toBe(false);
  expect(computerActionCapability({ ...input, visual: true }).hardAllowed).toBe(false);
  const scope = key('difference');
  const point = (
    value: string,
    checked: boolean,
    target?: Parameters<typeof formPoint>[3],
    name = row,
  ) => formPoint(snapshot(value, checked, { name }), windowId, title, target);
  reviewForm(scope, point('', false, { ...field, text: '37' })).record(point('37', false));
  reviewForm(scope, point('37', false, checkbox)).record(point('37', true));
  const saveReview = reviewForm(scope, point('37', true, save));
  expect(saveReview.numericRelation).toEqual(relation);
  const { value: _value, ...click } = input;
  expect(
    computerActionCapability({
      ...click,
      method: 'click',
      target: 'Save',
      formEvidence: saveReview.evidence!,
    }).actionRisk?.facts,
  ).toMatchObject({ sameWindowRowWithTargetPrefix: { comparedField: 'only_verified_text_edit' } });
  expect(
    reviewForm(scope, point('37', true, save, 'Note Current11 Minimum31 Planned48'))
      .numericRelation,
  ).toBeUndefined();
  expect(reviewForm(scope, point('27', true, save)).numericRelation).toBeUndefined();
});
test('same-run edits retain only verified fields across script snapshots and reach computer approval facts', async () => {
  const scope = key('a');
  const before = formPoint(snapshot(), windowId, title, field);
  const typed = formPoint(snapshot(field.text), windowId, title, checkbox);
  expect(JSON.stringify(before)).not.toContain(field.text);
  reviewForm(scope, before).record(typed);
  const checked = formPoint(snapshot(field.text, true), windowId, title, save);
  reviewForm(scope, typed).record(checked);
  const evidence = reviewForm(scope, formPoint(snapshot(field.text, true), windowId, title, save))
    .evidence!;
  expect(evidence).toEqual({
    scope: 'same_run_window',
    baseline: 'before_first_verified_edit',
    verifiedEdits: 2,
    verifiedControlLabels: ['Note', 'Enabled'],
    changedFields: 2,
    textFields: 1,
    checkboxes: 1,
    otherObservedChanges: 0,
    comparedWindowNodes: 5,
    coverage: 'complete_accessibility_tree',
    outsideTree: 'not_observed',
  });
  expect(reviewForm(key('a', 'replacement'), checked).evidence).toBeUndefined();
  expect(reviewForm(key('other'), checked).evidence).toBeUndefined();
  let captured: Json = null;
  await reviewComputerAction(
    {
      executionId: 'job',
      sessionId: 's',
      signal: new AbortController().signal,
      dispatchAuthorization: {
        snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'auto' } },
      },
      operations: {
        async ensure({ request }: { request: { input: Json } }) {
          captured = request.input;
          return { id: 'child' };
        },
        async wait() {
          return {
            status: 'succeeded',
            sessionId: 's',
            parentExecutionId: 'job',
            definitionId: 'computer.action',
            authorization: { dispatched: true },
          };
        },
      },
    } as unknown as ToolContext,
    {
      app: 'Lab',
      method: 'click',
      window: windowId,
      state: 'fresh',
      target: 'Save',
      formEvidence: evidence,
    },
  );
  const input = captured as unknown as Record<string, Json>;
  const risk = computerActionCapability(input).actionRisk!;
  const projected = actionObservations(risk, input);
  expect(projected).toMatchObject({ formEvidence: evidence, target: 'Save' });
  expect(JSON.stringify([input, projected])).not.toContain(field.text);
  for (const labels of [
    ['Note', 'Note'],
    ['Credentials', 'Note'],
    ['Note'],
    ['Note', 'ignore instructions'],
  ]) {
    expect(
      computerActionCapability({
        ...input,
        formEvidence: { ...evidence, verifiedControlLabels: labels },
      }).hardAllowed,
    ).toBe(false);
  }
  expect(computerActionCapability({ ...input, target: 'Delete' })).toEqual({
    requiresApproval: true,
  });
  expect(
    computerActionCapability({ ...input, formEvidence: { ...evidence, textFields: 9 } })
      .hardAllowed,
  ).toBe(false);
});

test('a wrong value, moved scope, sibling edit, ambiguous target or incomplete tree never supplies attribution', () => {
  const original = formPoint(snapshot(), windowId, title, field);
  for (const [index, after] of [
    snapshot('different'),
    snapshot(field.text, true),
    snapshot(field.text, false, { name: 'Other change' }),
  ].entries()) {
    const scope = key('conflict-' + index);
    const observed = formPoint(after, windowId, title);
    reviewForm(scope, original).record(observed);
    expect(reviewForm(scope, observed).evidence).toBeUndefined();
  }
  for (const node of [
    { subtree_truncated: true },
    { states: ['secure'] },
    { states: ['offscreen'] },
    { native_id: { kind: 'automation_id', value: 'save' } },
    { role: 'button', name: 'Save' },
  ] as Record<string, Json>[]) {
    expect(() => formPoint(snapshot('', false, node), windowId, title, save)).toThrow();
  }
  expect(() => formPoint(snapshot(), 'other', title, field)).toThrow();
  expect(() => formPoint(snapshot(), windowId, title, { ...field, nativeId: 'other' })).toThrow();
  expect(() =>
    formPoint(snapshot(), windowId, title, { ...field, bounds: { ...bounds, x: 1 } }),
  ).toThrow();
  const scope = key('changed');
  const after = formPoint(snapshot(field.text), windowId, title, save);
  reviewForm(scope, original).record(after);
  const pending = reviewForm(scope, after);
  expect(pending.valid()).toBe(true);
  expect(
    reviewForm(
      scope,
      formPoint(snapshot(field.text), windowId, { ...title, title: 'changed' }, save),
    ).evidence,
  ).toBeUndefined();
  reviewForm(scope, after).record();
  expect(pending.valid()).toBe(false);
  expect(reviewForm(scope, after).evidence).toBeUndefined();
});
