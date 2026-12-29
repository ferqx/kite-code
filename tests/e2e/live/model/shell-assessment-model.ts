import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { createUserConfiguration } from '../../../../apps/service/src/configuration';
import { createCredentialStores } from '../../../../apps/service/src/configuration/credential-vaults';
import { resolveModelTransport } from '../../../../apps/service/src/model-transport';

import { liveRequestBody } from './live-request-body';

export const approvalTransport = new AsyncLocalStorage<{
  messages: string[];
  compression?: boolean;
  schema?: unknown;
  schemaMismatch?: boolean;
  http: number[];
  verified: boolean;
}>();
export const model = 'gpt-6-luna';
export function evaluationEffort() {
  const requested = process.env.KITE_LIVE_APPROVAL_EFFORT;
  if (!requested) return undefined;
  if (requested !== 'medium') throw Error('expected_medium_effort');
  return requested;
}
export function liveApprovalConnection() {
  if (process.env.KITE_RUN_LIVE_APPROVALS !== '1') throw Error('expected_live_opt_in');
  const config = createUserConfiguration().read().value;
  const match = (Array.isArray(config.models) ? config.models : []).filter(
    (m) =>
      m &&
      typeof m === 'object' &&
      !Array.isArray(m) &&
      m.enabled !== false &&
      m.provider === 'openai' &&
      m.protocol === 'responses' &&
      m.model === model &&
      typeof m.baseURL === 'string' &&
      /^https:\/\/api\.openai\.com\/v1\/?$/.test(m.baseURL),
  );
  const selected = match[0];
  if (
    match.length !== 1 ||
    !selected ||
    typeof selected !== 'object' ||
    Array.isArray(selected) ||
    typeof selected.baseURL !== 'string' ||
    typeof selected.credentialRef !== 'string'
  )
    throw Error('selected_openai_responses_connection_unavailable');
  return { baseURL: selected.baseURL, credentialRef: selected.credentialRef };
}
export async function shellAssessmentModel() {
  const selected = liveApprovalConnection();
  const apiKey = await createCredentialStores({ profileAccessKey: 'isolated-eval' }).models.resolve(
    selected.credentialRef,
  );
  if (!apiKey || typeof selected.baseURL !== 'string') throw Error('missing_live_binding');
  const transport = await resolveModelTransport();
  const effort = evaluationEffort();
  const observed = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = liveRequestBody(init).parsed as {
        model?: string;
        reasoning?: { effort?: string };
        tools?: unknown[];
      };
      if (body.model !== model || body.reasoning?.effort !== effort || body.tools?.length)
        throw Error('unexpected_live_review_binding');
      const record = approvalTransport.getStore();
      if (record) {
        const messages = (
          body as { input?: { role: string; content: string | { type: string; text: string }[] }[] }
        ).input;
        const user = messages?.[1]?.content;
        if (record.compression) {
          const roles = ['user', 'assistant', 'user'];
          if (
            messages?.length !== 3 ||
            record.messages.length !== 3 ||
            messages.some((m, i) => {
              const parts = m.content;
              const text =
                typeof parts === 'string' ? parts : parts.length === 1 ? parts[0]?.text : undefined;
              return m.role !== roles[i] || text !== record.messages[i];
            })
          )
            throw Error('compression_wire_messages_changed');
        } else if (
          record.messages.length !== 2 ||
          messages?.length !== 2 ||
          messages[0]?.role !== 'developer' ||
          messages[0]?.content !== record.messages[0] ||
          messages[1]?.role !== 'user' ||
          !Array.isArray(user) ||
          user.length !== 1 ||
          user[0]?.type !== 'input_text' ||
          user[0]?.text !== record.messages[1]
        )
          throw Error('review_wire_messages_changed');
        if (record.schema) {
          const format = (body as { text?: { format?: { type?: string; schema?: unknown } } }).text
            ?.format;
          if (format?.type !== 'json_schema' || !isDeepStrictEqual(format.schema, record.schema)) {
            record.schemaMismatch = true;
            throw Error('scope_wire_schema_changed');
          }
        }
        record.verified = true;
      }
      const response = await transport.fetch(input, init);
      record?.http.push(response.status);
      console.log(
        JSON.stringify({
          wire: 'openai',
          model: body.model,
          effort: body.reasoning?.effort,
          status: response.status,
        }),
      );
      return response;
    },
    { preconnect: fetch.preconnect },
  );
  const sdk = createSdkModelAdapter({
    models: new Map([
      [
        'eval',
        createCompatibleModelBinding({
          name: 'openai',
          baseURL: selected.baseURL,
          modelId: model,
          protocol: 'responses',
          apiKey,
          fetch: effort ? observed : transport.fetch,
        }),
      ],
    ]),
    presets: new Map([['eval', effort ? { reasoningEffort: effort } : {}]]),
  });
  return sdk;
}
