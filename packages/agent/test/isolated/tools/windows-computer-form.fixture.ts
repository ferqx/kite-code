// Run in a separate Bun process: the simulated CLI must not replace the
// process launcher used by any other test. There is no desktop interaction.
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Json, ToolContext } from '../../../src/extensions';
import { launchIdentity } from '../../../src/jobs/launch-identity';

const path = Bun.resolveSync(
  'agent-desktop/bin/agent-desktop-win32-x64.exe',
  join(import.meta.dir, '../../../../../apps/service'),
);
const digest = launchIdentity(path, true).digest!;
const windowId = 'w-46';
const entry = { x: 50, y: 60, width: 80, height: 30 };
const button = { ...entry, y: 95 };
let value = '',
  label = 'Draft',
  clicks = 0,
  missing = false,
  edits = 0,
  delayed = 0,
  changeAtReview = false;
const reviews: Record<string, Json>[] = [];
const savedRecords = new Map<string, { revision: string; value: Json }>();
const batchItems = ['One', 'Two'].map((key) => ({
  key,
  requireText: key + ' queued',
  expectText: key + ' posted',
  steps: [{ action: 'click', name: 'Save' }],
}));
const notices: string[] = [];
let queue = false;
function response(command: string, args: string[], text?: string) {
  if (command === 'list-windows')
    return [
      {
        id: windowId,
        title: 'Synthetic form',
        pid: process.pid,
        process_instance: 'windows-proc-v1:9:1',
      },
    ];
  if (command === 'snapshot' && delayed > 0 && --delayed === 0) label = 'Receipt';
  if (command === 'snapshot')
    return {
      window: { id: windowId },
      complete: true,
      tree: {
        role: 'window',
        children: [
          {
            role: 'textfield',
            name: 'Note',
            bounds: entry,
            value,
            ref_id: '@s:e1',
            native_id: { kind: 'automation_id', value: 'field' },
            available_actions: ['SetValue'],
          },
          {
            role: 'button',
            name: 'Save',
            bounds: button,
            ref_id: '@s:e2',
            native_id: { kind: 'automation_id', value: 'save' },
            available_actions: ['Click'],
          },
          { role: 'statictext', name: label },
          ...notices.map((name) => ({ role: 'statictext', name })),
        ],
      },
    };
  if (command === 'get')
    return {
      ref: args[3],
      property: args[5],
      value: args[5] === 'value' ? value : args[3] === '@s:e1' ? entry : button,
    };
  if (command === 'set-value') {
    edits++;
    value = text!;
    return { action: command, disposition: { delivery: 'delivered_verified' } };
  }
  if (command === 'click') {
    clicks++;
    if (queue) {
      const key = batchItems[notices.length / 2]!.key;
      notices.push(key + ' posted #ok', key + ' posted #ok');
      label = batchItems[notices.length / 2]?.requireText ?? 'Done';
    } else delayed = 2;
    return {
      action: command,
      disposition: { delivery: missing ? 'unknown' : 'delivered_unverified' },
    };
  }
  throw Error('unexpected command');
}
const original = await import('node:child_process');
mock.module('node:child_process', () => ({
  ...original,
  execFile(
    file: string,
    args: string[],
    _options: unknown,
    done: (err: null, result: string) => void,
  ) {
    assert.equal(file, path);
    return {
      stdin: {
        on() {},
        end(text?: string) {
          const command = args[0]!;
          const data = response(command, args, text);
          queueMicrotask(() => done(null, JSON.stringify({ command, ok: true, data })));
        },
      },
    };
  },
}));
// Pin the simulated application to this fixture's executable. Enumerating
// unrelated Bun jobs races other test workers exiting. Keep the real image
// stamp and PID-to-image verification for every lookup.
const identity = await import('../../../src/tools/windows-target-identity');
const identify = identity.windowsTargetIdentity;
mock.module('../../../src/tools/windows-target-identity', () => ({
  ...identity,
  windowsTargetIdentity(name: string) {
    assert.equal(name, 'bun');
    return identify(name, undefined, undefined, () => process.execPath);
  },
}));
const { createWindowsComputerTool, windowsComputerCapability } = await import(
  '../../../src/tools/windows-computer'
);
const app = 'bun';
const cap = windowsComputerCapability({ app }, digest);
assert(cap.guiTarget);
async function run(runId: string, method: string) {
  const executionId = crypto.randomUUID();
  const tool = createWindowsComputerTool(
    async () => ({
      execute: async ({ call }) => {
        if (method === 'batch')
          return {
            value: await call('batch', {
              action: 'run',
              name: 'sequence',
              items: batchItems,
              options: { allowWrite: true, windowId },
            }),
            output: '',
          };
        const view = (await call('snapshot', { windowId })) as { controls: { ref: string }[] };
        if (method === 'write' || method === 'quantity')
          await call('setValue', {
            ref: view.controls[0]!.ref,
            text: method === 'quantity' ? '37' : 'private note',
          });
        if (method === 'save' || method === 'retry') {
          await call('click', { ref: view.controls[1]!.ref });
          const next = (await call('snapshot', { windowId })) as { controls: { ref: string }[] };
          if (method === 'retry') await call('click', { ref: next.controls[1]!.ref });
        }
        return { value: null, output: '' };
      },
      close: async () => ({ confirmed: true }),
    }),
    { reviewComputer: true },
    path,
    digest,
  );
  return tool.execute({ app, code: 'test' }, {
    sessionId: 'session',
    runId,
    executionId,
    signal: new AbortController().signal,
    records: {
      async get(key: string) {
        return savedRecords.get(key) ?? null;
      },
      async write(r: { key: string; expectedRevision: string | null; value: Json }) {
        const prior = savedRecords.get(r.key);
        assert.equal(prior?.revision ?? null, r.expectedRevision);
        const entry = { ...structuredClone(r), revision: String(Number(prior?.revision ?? 0) + 1) };
        savedRecords.set(r.key, entry);
        return entry;
      },
    },
    dispatchAuthorization: {
      acceptedGrant: {
        contractId: 'builtin.gui.session',
        scope: { tool: 'computer.execute', ...cap.guiTarget },
      },
      snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'auto' } },
    },
    operations: {
      async ensure({ request }: { request: { input: Record<string, Json> } }) {
        reviews.push(request.input);
        if (changeAtReview && (request.input.method === 'click' || request.input.numericRelation))
          label = 'Other edit';
        return { id: 'approval' };
      },
      async wait() {
        return {
          status: 'succeeded',
          sessionId: 'session',
          parentExecutionId: executionId,
          definitionId: 'computer.action',
          authorization: { dispatched: true },
        };
      },
    },
  } as unknown as ToolContext);
}
const written = await run('first', 'write');
assert.equal(written.outcome, 'succeeded', written.content);
const saved = await run('first', 'save');
assert.equal(saved.outcome, 'succeeded', saved.content);
assert.equal((reviews.at(-1)?.formEvidence as Record<string, Json>)?.changedFields, 1);
assert(!JSON.stringify(reviews.at(-1)).includes('private note'));
assert.equal(JSON.parse(saved.content).verification, 'same_window_changed');
const scope = (result: typeof saved) =>
  (result.details as { computerAction: Record<string, Json> }).computerAction;
assert.equal(scope(saved).delivery, 'delivered_unverified');
assert.equal(scope(saved).applicationEffect, 'unverified');
assert.equal(scope(saved).readOnly, undefined);
const read = await run('first', 'read');
assert.equal(scope(read).readOnly, true);
assert.equal(scope(read).windowIdentity, scope(saved).windowIdentity);
assert(BigInt(String(scope(read).hostOrder)) > BigInt(String(scope(saved).hostOrder)));
assert.equal(clicks, 1);
const requests = reviews.length;
assert.equal((await run('first', 'save')).outcome, 'failed');
assert.equal(reviews.length, requests);
assert.equal(clicks, 1);
const retry = await run('second', 'retry');
assert.equal(retry.outcome, 'failed');
assert.equal(clicks, 2);
value = '';
assert.equal((await run('third', 'write')).outcome, 'succeeded');
missing = true;
const lost = await run('third', 'save');
assert.equal(lost.outcome, 'outcome_unknown', JSON.stringify({ message: lost.content, clicks }));
assert.equal(scope(lost).delivery, 'outcome_unknown');
assert.equal(scope(lost).windowIdentity, scope(await run('third', 'read')).windowIdentity);
assert.equal(clicks, 3);
const repeated = await run('third', 'save');
assert.equal(
  clicks,
  3,
  JSON.stringify({ message: repeated.content, evidence: reviews.at(-1)?.formEvidence }),
);
assert.equal(repeated.outcome, 'failed', repeated.content);
value = '';
label = 'Draft';
missing = false;
assert.equal((await run('fourth', 'write')).outcome, 'succeeded');
changeAtReview = true;
assert.equal((await run('fourth', 'save')).outcome, 'failed');
assert.equal(edits, 3);
assert.equal(clicks, 3);
value = '';
label = 'Note Current21 Minimum31 Planned58';
const drift = await run('fifth', 'quantity');
assert.deepEqual(reviews.at(-1)?.numericRelation, {
  lower: 'Current',
  higher: 'Planned',
  aboveLower: ['Minimum'],
});
assert.equal(drift.outcome, 'failed');
assert.equal(value, '');
assert.equal(edits, 3);
queue = true;
changeAtReview = false;
label = 'One queued';
const sent = await run('queue', 'batch');
assert.equal(sent.outcome, 'succeeded', sent.content);
assert.equal(JSON.parse(sent.content).value.verified, 2);
assert.equal(clicks, 5);
assert.equal((await run('queue', 'batch')).outcome, 'succeeded');
assert.equal(clicks, 5);
assert.equal((await run('queue', 'save')).outcome, 'failed');
assert.equal(clicks, 5);
