import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../service/src/codex-auth';
import { runNativeBrowserFixture } from './native-browser-background-runner.fixture';
import { browserTaskPage } from './native-browser-task-page.fixture';

export function browserCodexProvider() {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const codex = createCodexLocalSource({ codexHome }).discover();
  if (!codex) throw Error('existing_codex_login_required');
  const model = 'gpt-6-luna';
  return {
    codexHome,
    configuration: {
      modelId: model,
      models: [
        {
          id: model,
          model,
          provider: 'codex',
          providerName: codex.alias,
          protocol: 'responses',
          baseURL: CODEX_BASE_URL,
          options: { reasoningEffort: 'medium' },
        },
      ],
    },
  };
}

// Explicit opt-in only. Never copy a credential into the fixture profile.
if (import.meta.main) {
  await runNativeBrowserFixture({
    ...browserCodexProvider(),
    secondPage: browserTaskPage
      .replaceAll('西湖漫步', '西溪秋色')
      .replaceAll('杭州一日游路线', '湿地半日游路线')
      .replaceAll('杭州 · 湖畔一日游', '杭州 · 湿地半日游')
      .replaceAll('沿着湖岸，走进杭州', '沿着芦苇，走进西溪')
      .replaceAll('断桥残雪', '周家村')
      .replaceAll('平湖秋月', '烟水渔庄')
      .replaceAll('苏堤春晓', '深潭口')
      .replaceAll('雷峰夕照', '河渚听曲'),
  });
}
