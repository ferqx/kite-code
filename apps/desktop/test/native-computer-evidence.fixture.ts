import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { expectedDocument } from './native-computer-text.fixture';

/** Independently read the sealed model calls, native receipts, visible steps and file after exit. */
export async function verifyComputerRun(
  root: string,
  route: string,
  inspect: boolean,
  vision = false,
) {
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const runtime = createRuntime({
    store,
    artifacts,
    permissions: {
      authorize: async () => {
        throw Error('unexpected_evidence_dispatch');
      },
    },
  });
  try {
    const { storeId: expectedStoreId } = await store.getMetadata();
    const sessionId = 'computer';
    const rows = await store.listExecutions(sessionId);
    const models = rows.filter((r) => r.kind === 'model');
    assert(models.length);
    const run = await store.getRun(models[0]!.runId!);
    const config = run?.configuration as {
      snapshot: {
        configuration: {
          models: {
            id: string;
            provider: string;
            protocol: string;
            model: string;
            baseURL: string;
          }[];
        };
      };
    };
    const selected = config.snapshot.configuration.models.find((m) => m.id === route);
    assert.equal(selected?.provider, 'openai');
    assert.equal(selected?.model, 'gpt-6.1-terra');
    assert.equal(selected?.protocol, 'responses');
    assert.equal(selected?.baseURL, 'https://api.openai.com/v1');
    const groups: DisplayedGroup[] = inspect
      ? JSON.parse(readFileSync(join(root, 'completed.json'), 'utf8'))
      : [];
    const shown = groups.flatMap((g) => g.steps.map((step) => ({ ...step, label: g.label })));
    let matched = 0;
    let descriptions = 0;
    const ids = new Set<string>();
    let delivered = 0;
    const gestures: string[] = [];

    for (const model of models) {
      assert.equal(model.definitionId, route);
      assert.equal(model.status, 'succeeded');
      const scope = { expectedStoreId, sessionId, subjectId: 'local-user', executionId: model.id };
      const input = await runtime.readModelInput(scope);
      assert.equal(input.confirmation, 'succeeded');
      for (const message of input.request.messages) delivered += message.images?.length ?? 0;
      const { output } = await runtime.readModelOutput(scope);
      assert(output.complete);
      for (const call of output.toolCalls) {
        if (call.name !== 'computer.execute') continue;
        const tool = rows.find(
          (r) => r.runId === model.runId && r.kind === 'tool' && r.callId === call.id,
        );
        assert(tool && tool.definitionId === call.name && !ids.has(tool.id));
        assert.deepEqual(tool.input, JSON.parse(call.arguments));
        ids.add(tool.id);
        if (tool.status === 'succeeded') {
          const { description, app } = JSON.parse(call.arguments);
          if (vision) {
            assert.equal(app, 'Google Chrome');
            const content = JSON.parse((tool.result as { content: string }).content);
            if (content.gesture) gestures.push(content.gesture.action);
          }
          if (description) descriptions++;
          if (!inspect) continue;
          const step = shown[matched++];
          assert(step && step.label === `电脑操控 · ${app}`);
          if (description) {
            assert.equal(step.title, '电脑操作 ' + description.trim());
          }
          const { value, output } = JSON.parse((tool.result as { content: string }).content);
          const expected =
            value === null && output
              ? output
              : typeof value === 'string' && value.length
                ? value
                : JSON.stringify(value, null, 2);
          assert.equal(step.preview, expected);
          assert.equal(step.log, output && value !== null ? output : undefined);
        }
      }
    }
    assert.equal(matched, shown.length);
    assert(!rows.some((r) => r.kind === 'tool' && r.definitionId.startsWith('shell.')));
    if (vision) {
      assert(delivered >= 2);
      assert.deepEqual(gestures, ['point', 'drag']);
      console.log('verified model images and gestures', {
        delivered,
        gestures,
        requests: models.length,
        computerCalls: ids.size,
      });
      return;
    }
    assert.equal(delivered, 0, 'Unexpected visual input on AX-only task');
    for (const r of rows.filter((r) => r.definitionId === 'files.write'))
      assert.equal((r.input as { content: string }).content, '');
    const text = readFileSync(join(root, 'workspace', 'result.txt'), 'utf8');
    assert.deepEqual(
      readFileSync(join(root, 'workspace', 'result.txt')),
      Buffer.from(expectedDocument),
    );
    let inputMatched = false;
    let calculated = false,
      saved = false,
      readBack = false;
    const clicks: string[] = [];
    for (const row of rows) {
      if (row.definitionId === 'files.read' && saved && row.status === 'succeeded') {
        const read = JSON.parse((row.result as { content: string }).content);
        if (read.path === 'result.txt' && read.content === expectedDocument) readBack = true;
      }
      if (row.definitionId !== 'shell.command') continue;
      assert(row.parentExecutionId && ids.has(row.parentExecutionId));
      const { gui } = row.input as { gui: string };
      assert(gui === 'Calculator' || gui === 'TextEdit');
      if (row.status !== 'succeeded') continue;
      const { items } = await store.listExecutionOutput({
        executionId: row.id,
      });
      const receipt = JSON.parse(
        items
          .filter((item) => item.stream === 'stdout')
          .map((item) => item.content)
          .join(''),
      );
      if (gui === 'Calculator' && receipt.action === 'click') {
        clicks.push(receipt.name);
        if (receipt.values?.includes('47 + 38') && receipt.values.includes('85')) calculated = true;
      }
      if (gui === 'TextEdit') {
        const command = (row.input as { command: string }).command;
        const marker = ' --text-json ';
        if (command.includes(marker)) {
          assert.equal(
            JSON.parse(command.slice(command.indexOf(marker) + marker.length)),
            expectedDocument,
          );
          inputMatched = true;
        }
      }
      if (gui === 'TextEdit' && receipt.diskVerified && receipt.file === 'result.txt') {
        assert(calculated);
        assert.equal(receipt.bytes, Buffer.byteLength(text));
        if (receipt.editorValue !== undefined) assert.equal(receipt.editorValue, text);
        saved = true;
      }
    }
    assert(calculated && saved && readBack && inputMatched);
    if (inspect)
      assert(
        shown.some(
          (s) =>
            s.observed === '已核实 result.txt 保存到磁盘' ||
            s.title.includes('已核实 result.txt 保存到磁盘'),
        ),
      );
    console.log('verified', {
      inputMatched,
      bytes: Buffer.byteLength(text),
      requests: models.length,
      computerCalls: ids.size,
      descriptions,
      visibleResults: shown.length,
      clicks,
      calculated,
      saved,
      readBack,
    });
  } finally {
    await runtime.close();
    await artifacts.close();
  }
}

type DisplayedGroup = {
  label: string;
  open: boolean;
  steps: { title: string; observed?: string; preview?: string; log?: string }[];
};

// Passive sampling checks the actual defaults. Detailed DOM comparisons run
// only after completion and only in the explicitly interactive fixture.
export function verifyComputerFrames(root: string, inspect: boolean) {
  const read = (name: string) => readFileSync(join(root, name), 'utf8');
  const completed: DisplayedGroup[] = JSON.parse(read('completed-default.json'));
  const reopened: DisplayedGroup[] = JSON.parse(read('reopened-default.json'));
  assert.deepEqual(reopened, completed);
  assert(completed.some((g) => g.label === '电脑操控 · Calculator'));
  assert(completed.some((g) => g.label === '电脑操控 · TextEdit'));
  const frames: DisplayedGroup[][] = read('live.jsonl')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert(frames.some((frame) => frame.length > 0));
  for (const frame of [...frames, completed, reopened]) {
    for (const group of frame) {
      assert.equal(group.open, false, `unexpected open group: ${group.label}`);
      assert.equal(group.steps.length, 0);
    }
  }
  assert.deepEqual(frames.at(-1), completed);
  if (inspect)
    assert.deepEqual(JSON.parse(read('reopened.json')), JSON.parse(read('completed.json')));
  console.log(
    'verified passive disclosures',
    frames.length,
    completed.map((g) => g.label),
  );
}
