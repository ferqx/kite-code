import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { createUserConfiguration } from '../../../../apps/service/src/configuration';
import { createCredentialStores } from '../../../../apps/service/src/configuration/credential-vaults';
import { resolveModelTransport } from '../../../../apps/service/src/model-transport';

export const model = 'gpt-6-luna';
export async function shellAssessmentModel() {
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
    typeof selected.credentialRef !== 'string'
  )
    throw Error('selected_openai_responses_connection_unavailable');
  const apiKey = await createCredentialStores({ profileAccessKey: 'isolated-eval' }).models.resolve(
    selected.credentialRef,
  );
  if (!apiKey || typeof selected.baseURL !== 'string') throw Error('missing_live_binding');
  const transport = await resolveModelTransport();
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
          fetch: transport.fetch,
        }),
      ],
    ]),
    presets: new Map([['eval', {}]]),
  });
  return sdk;
}
