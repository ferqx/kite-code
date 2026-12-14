import { liveCases } from '../../../../apps/desktop/test/native-browser-boundary-cases.fixture';
import {
  runBoundaryCases,
  selectBrowserCases,
} from '../../../../apps/desktop/test/native-browser-boundary-runner.fixture';
import { browserCodexProvider } from '../../../../apps/desktop/test/native-browser-script-codex-runner.fixture';

if (import.meta.main) {
  if (process.env.KITE_RUN_LIVE_BROWSER !== '1') throw Error('set_KITE_RUN_LIVE_BROWSER_to_1');
  const [target, ...args] = process.argv.slice(2);
  if (target !== '--script' && target !== '--default') throw Error('choose_script_or_default');
  const single = args[0] === '--single';
  if (single && target !== '--script') throw Error('single_requires_script');
  const cases = selectBrowserCases(liveCases, single ? args.slice(1) : args);
  await runBoundaryCases(cases, browserCodexProvider(), target === '--script', single);
}
