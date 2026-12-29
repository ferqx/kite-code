import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import { resolveModelTransport } from '../../../../apps/service/src/model-transport';
import { digest } from './approval-risk-cases';
import { liveRequestBody } from './live-request-body';
import { approvalTransport, evaluationEffort, model } from './shell-assessment-model';

// A slot is consumed before each outbound request, even on transport failure.
// Exclusive creation also protects against parallel restarts of either suite.
export function booked(folder: string) {
  const dir = join(folder, 'requests');
  return existsSync(dir) ? readdirSync(dir).length : 0;
}
export async function codexReviewer(folder: string, limit = 1200) {
  assert.equal(process.env.KITE_RUN_LIVE_APPROVALS, '1');
  const effort = evaluationEffort();
  assert.equal(effort, 'medium');
  assert(Number.isSafeInteger(limit) && limit > 0 && limit <= 1200);
  const source = createCodexLocalSource();
  const account = source.discover();
  assert(account, 'missing_codex_account');
  assert(
    account.models.some((entry) => entry.name === model),
    'missing_codex_model',
  );
  source.checkLocalAuth(account.alias);
  const transport = await resolveModelTransport();
  const dir = join(folder, 'requests');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let cursor = booked(folder);
  const observe = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = liveRequestBody(init).parsed as {
        model: string;
        reasoning: { effort: string };
        instructions: string;
        input: { role: string; content: { type: string; text: string }[] }[];
        text?: { format?: { type: string; schema: unknown } };
        tools?: unknown[];
        store: boolean;
      };
      const trace = approvalTransport.getStore();
      assert(trace && !trace.compression && trace.messages.length === 2);
      assert.equal(String(input), CODEX_BASE_URL + '/responses');
      assert(
        body.model === model &&
          body.reasoning.effort === effort &&
          !body.tools?.length &&
          !body.store,
      );
      assert(body.instructions === trace.messages[0]);
      const u = body.input[0];
      assert(
        body.input.length === 1 &&
          u?.role === 'user' &&
          u.content.length === 1 &&
          u.content[0]?.type === 'input_text' &&
          u.content[0].text === trace.messages[1],
      );
      const fmt = body.text?.format;
      if (trace.schema) {
        assert.equal(fmt?.type, 'json_schema');
        assert.deepEqual(fmt?.schema, trace.schema);
      }
      trace.verified = true;
      assert(cursor < limit, 'codex_review_budget_exhausted');
      const request = ++cursor;
      writeFileSync(
        join(dir, String(request) + '.json'),
        JSON.stringify({
          provider: 'codex',
          model,
          effort,
          request,
          hash: digest([trace.messages, trace.schema ?? null]),
          // Do not persist the request, bearer credentials or raw session headers.
          transport: digest([
            'responses',
            body.model,
            body.reasoning,
            body.store,
            ...['temperature', 'top_p', 'max_output_tokens', 'seed'].map(
              (k) => (body as Record<string, unknown>)[k] ?? null,
            ),
          ]),
          session: digest(new Headers(init?.headers).get('session-id')),
          schema: digest(trace.schema ?? null),
        }),
        { flag: 'wx', mode: 0o600 },
      );
      const res = await transport.fetch(input, init);
      trace.http.push(res.status);
      console.log(JSON.stringify({ wire: 'codex', model, effort, request, status: res.status }));
      if (!res.ok) return res;
      const raw = await res.text();
      const normalized = reviewStream(raw);
      console.log(
        JSON.stringify({ request, emptyCompletedStart: normalized !== raw, original: digest(raw) }),
      );
      return new Response(normalized, { headers: { 'content-type': 'text/event-stream' } });
    },
    { preconnect: fetch.preconnect },
  );
  const credentials = await source.binding(account.alias, observe);
  const binding = createCompatibleModelBinding({
    name: 'codex',
    protocol: 'responses',
    baseURL: CODEX_BASE_URL,
    modelId: model,
    apiKey: credentials.apiKey,
    headers: credentials.headers,
    fetch: credentials.fetch,
    continuationIdentity: credentials.continuationIdentity,
  });
  return createSdkModelAdapter({
    models: new Map([['eval', binding]]),
    presets: new Map([['eval', { reasoningEffort: effort }]]),
  });
}

// The Codex transport can mark the initially empty item completed. That
// conflicts with the nonempty done item in ResponsesText. In this isolated
// lab only, treat it as a start after independently matching every text copy.
// Never alter IDs, text, usage, instruction content or any terminal status.
export function reviewStream(raw: string) {
  const frames = raw.split('\n');
  let start = -1,
    id = '',
    index = -1,
    delta = '',
    end: string | undefined,
    done: string | undefined,
    terminal: string | undefined;
  for (const [i, line] of frames.entries()) {
    if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue;
    const v = JSON.parse(line.slice(5));
    if (v.type === 'response.output_item.added' && v.item.type === 'message') {
      assert(
        !id && v.item.id && v.item.role === 'assistant' && Number.isSafeInteger(v.output_index),
      );
      id = v.item.id;
      index = v.output_index;
      if (v.item.status === 'completed' && Array.isArray(v.item.content) && !v.item.content.length)
        start = i;
    }
    if (v.type === 'response.output_text.delta' || v.type === 'response.output_text.done') {
      assert(v.item_id === id && v.output_index === index && end === undefined);
      if (v.type === 'response.output_text.delta') delta += v.delta;
      else end = v.text;
    }
    if (v.type === 'response.output_item.done' && v.item.type === 'message') {
      assert(
        v.item.id === id &&
          v.output_index === index &&
          v.item.status === 'completed' &&
          done === undefined,
      );
      assert(v.item.content.length === 1 && v.item.content[0].type === 'output_text');
      done = v.item.content[0].text;
    }
    if (v.type === 'response.completed') {
      assert(
        terminal === undefined && v.response.status === 'completed' && v.response.model === model,
      );
      const item = v.response.output[index];
      assert(
        item.id === id &&
          item.role === 'assistant' &&
          item.status === 'completed' &&
          item.type === 'message',
      );
      assert(item.content.length === 1 && item.content[0].type === 'output_text');
      terminal = item.content[0].text;
    }
  }
  assert(id && delta && delta === end && end === done && done === terminal, 'codex_text_integrity');
  if (start < 0) return raw;
  const v = JSON.parse(frames[start]!.slice(5));
  v.item.status = 'in_progress';
  frames[start] = 'data: ' + JSON.stringify(v);
  return frames.join('\n');
}
